/**
 * SCENE_PRESETS & PhotographyCoachEvaluator:
 * Single-Cue Priority Funnel + 300ms Hysteresis + 4s Passerby Anti-Deadlock.
 *
 * Funnel Stages:
 *   Stage 1: Focal lens / distance / 1x wide-angle edge stretch guard
 *   Stage 2: Pitch angle window / hard anti-nostril max / horizon roll level
 *   Stage 3: Anti-chopped-joints / headroom / foot-bottom / head-pole / passerby / posture
 *   Stage 4: Lighting diagnosis (backlight / split / toplight / underexposed)
 *   Stage 5: Anti-blink gate + optional smile + hand stability lock -> readyToBurst
 */

export const SCENE_PRESETS = {
  fullbody: {
    id: 'fullbody',
    label: '全身顯高',
    recommendedFocal: '1x',
    suggestedFocal: '1x',
    allowedFocals: ['1x', '2x'],
    pitchMin: 3,
    pitchMax: 8,
    hardMaxPitch: 12,
    hardMinPitch: -12,
    rollMax: 1.8,
    headroomMin: 0.08,
    headroomMax: 0.16,
    footBottomMin: 0.88,
    footBottomMax: 0.96,
    requireStrictStability: false
  },
  street2x: {
    id: 'street2x',
    label: '2x 街拍',
    recommendedFocal: '2x',
    suggestedFocal: '2x',
    allowedFocals: ['2x'],
    pitchMin: -2,
    pitchMax: 3,
    hardMaxPitch: 10,
    hardMinPitch: -12,
    rollMax: 1.5,
    headroomMin: 0.08,
    headroomMax: 0.16,
    footBottomMin: null,
    footBottomMax: null,
    requireStrictStability: false
  },
  cafe: {
    id: 'cafe',
    label: 'Cafe 坐枱',
    recommendedFocal: '1x',
    suggestedFocal: '1x',
    allowedFocals: ['1x', '2x'],
    // Inverted law: elevate above eye-line & tilt slightly downward (-3° to -8°)
    pitchMin: -8,
    pitchMax: -3,
    hardMaxPitch: 5,
    hardMinPitch: -14,
    rollMax: 1.8,
    headroomMin: 0.08,
    headroomMax: 0.22,
    footBottomMin: null,
    footBottomMax: null,
    requireStrictStability: false
  },
  night: {
    id: 'night',
    label: '夜景人像',
    recommendedFocal: '1x',
    suggestedFocal: '1x',
    allowedFocals: ['1x'],
    pitchMin: -3,
    pitchMax: 5,
    hardMaxPitch: 10,
    hardMinPitch: -12,
    rollMax: 1.8,
    headroomMin: 0.08,
    headroomMax: 0.18,
    footBottomMin: null,
    footBottomMax: null,
    requireStrictStability: true
  }
};

const STAGE_LABELS = {
  1: '1/5 焦段與距離',
  2: '2/5 機位角度與水平',
  3: '3/5 構圖與背景',
  4: '4/5 光線與面光',
  5: '5/5 防眨眼穩鎖'
};

const HYSTERESIS_MS = 300;
const PASSERBY_TIMEOUT_MS = 4000;

const HARD_REGRESS_IDS = new Set([
  'no-subject',
  'pitch-hard-max',
  'cafe-too-low',
  'wide-stretch-1x',
  'chopped-joint',
  'head-pole'
]);

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export class PhotographyCoachEvaluator {
  constructor() {
    this.resetSession();
  }

  resetSession() {
    this._hasFirstFrame = false;
    this._committedStage = 1;
    this._advanceTarget = null;
    this._advanceSinceMs = null;
    this._regressTarget = null;
    this._regressSinceMs = null;

    this._passerbyStartMs = null;
    this._passerbyTimedOut = false;

    this._lastSceneMode = null;
    this._lastFocalMode = null;
  }

  evaluate({
    cvResult = null,
    imuState = null,
    sceneMode = 'fullbody',
    focalMode = '1x',
    requireSmile = false,
    skipLighting = false,
    timestampMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  } = {}) {
    const preset = SCENE_PRESETS[sceneMode] || SCENE_PRESETS.fullbody;

    if (
      (this._lastSceneMode !== null && this._lastSceneMode !== sceneMode) ||
      (this._lastFocalMode !== null && this._lastFocalMode !== focalMode)
    ) {
      this._committedStage = 1;
      this._hasFirstFrame = false;
      this._advanceTarget = null;
      this._advanceSinceMs = null;
      this._regressTarget = null;
      this._regressSinceMs = null;
      this._passerbyStartMs = null;
      this._passerbyTimedOut = false;
    }
    this._lastSceneMode = sceneMode;
    this._lastFocalMode = focalMode;

    const pitchDeg = Number.isFinite(imuState?.pitchDeg) ? imuState.pitchDeg : 0;
    const rollDeg = Number.isFinite(imuState?.rollDeg) ? imuState.rollDeg : 0;
    const isStable = Boolean(imuState?.isStable);
    const targetPitchDeg = Math.round(((preset.pitchMin + preset.pitchMax) / 2) * 10) / 10;

    const pitchOk = pitchDeg >= preset.pitchMin && pitchDeg <= preset.pitchMax;
    const rollOk = Math.abs(rollDeg) <= preset.rollMax;

    const edgeAlerts = {
      top: Boolean(cvResult?.edgeAlerts?.top),
      bottom: Boolean(cvResult?.edgeAlerts?.bottom),
      left: Boolean(cvResult?.edgeAlerts?.left),
      right: Boolean(cvResult?.edgeAlerts?.right)
    };

    const fc = cvResult?.faceCenter || null;
    const faceInStretchZone = Boolean(
      fc &&
        (focalMode === '1x'
          ? fc.x < 0.2 || fc.x > 0.8 || fc.y < 0.14 || fc.y > 0.86
          : fc.x < 0.1 || fc.x > 0.9 || fc.y < 0.08 || fc.y > 0.92)
    );

    // Evaluate funnel sequentially to find rawStage & rawCue
    const evaluated = this._evaluateFunnel({
      cvResult,
      preset,
      sceneMode,
      focalMode,
      pitchDeg,
      rollDeg,
      targetPitchDeg,
      pitchOk,
      rollOk,
      isStable,
      requireSmile,
      skipLighting,
      edgeAlerts,
      faceInStretchZone,
      timestampMs
    });

    const { rawStage, rawCue, rawReadyToBurst } = evaluated;

    // Apply symmetric 300ms Hysteresis (with instant commit on initial frame up to Stage 4)
    if (!this._hasFirstFrame) {
      this._hasFirstFrame = true;
      this._committedStage = Math.min(rawStage, 4);
      if (rawStage === 5) {
        this._advanceTarget = 5;
        this._advanceSinceMs = timestampMs;
      }
    } else if (rawStage > this._committedStage) {
      this._regressTarget = null;
      this._regressSinceMs = null;
      if (this._advanceTarget !== rawStage) {
        this._advanceTarget = rawStage;
        this._advanceSinceMs = timestampMs;
      } else if (timestampMs - (this._advanceSinceMs ?? timestampMs) >= HYSTERESIS_MS) {
        this._committedStage = rawStage;
        this._advanceTarget = null;
        this._advanceSinceMs = null;
      }
    } else if (rawStage < this._committedStage) {
      this._advanceTarget = null;
      this._advanceSinceMs = null;

      const isHard = HARD_REGRESS_IDS.has(rawCue.id);
      if (isHard) {
        this._committedStage = rawStage;
        this._regressTarget = null;
        this._regressSinceMs = null;
      } else {
        // Hold Stage 5 against transient 1-frame noise from Stages 3-4 for 350ms
        const holdMs = this._committedStage === 5 && rawStage >= 3 ? 350 : HYSTERESIS_MS;
        if (this._regressTarget !== rawStage) {
          this._regressTarget = rawStage;
          this._regressSinceMs = timestampMs;
        } else if (timestampMs - (this._regressSinceMs ?? timestampMs) >= holdMs) {
          this._committedStage = rawStage;
          this._regressTarget = null;
          this._regressSinceMs = null;
        }
      }
    } else {
      this._advanceTarget = null;
      this._advanceSinceMs = null;
      this._regressTarget = null;
      this._regressSinceMs = null;
    }

    const activeStage = this._committedStage;
    const readyToBurst = activeStage === 5 && rawStage === 5 && rawReadyToBurst;

    let activeCue = rawCue;
    if (activeStage < 5 && rawStage === 5 && rawReadyToBurst) {
      activeCue = {
        id: 'locking-confirm',
        severity: 'ok',
        text: '構圖與光線達標，保持穩定確認中…',
        voiceText: '',
        edgeAlerts,
        faceInStretchZone
      };
    }

    // Lock progress calculation (0..1)
    let lockProgress = 0;
    if (readyToBurst) {
      lockProgress = 1;
    } else if (activeStage === 5) {
      lockProgress = cvResult?.isBlinking ? 0.78 : isStable ? 0.94 : 0.85;
    } else {
      const base = (activeStage - 1) * 0.2;
      const advancingFrac =
        this._advanceSinceMs !== null
          ? clamp((timestampMs - this._advanceSinceMs) / HYSTERESIS_MS, 0, 1) * 0.2
          : 0;
      lockProgress = clamp(base + advancingFrac, 0, 0.9);
    }

    const qualityScore = this._computeQualityScore({
      cvResult,
      preset,
      pitchDeg,
      rollDeg,
      pitchOk,
      rollOk,
      isStable,
      faceInStretchZone,
      skipLighting
    });

    return {
      stage: activeStage,
      stageLabel: STAGE_LABELS[activeStage] || STAGE_LABELS[1],
      readyToBurst,
      lockProgress: Math.round(lockProgress * 100) / 100,
      targetPitchDeg,
      pitchOk,
      rollOk,
      activeCue: {
        id: activeCue.id,
        severity: activeCue.severity,
        text: activeCue.text,
        voiceText: activeCue.voiceText,
        edgeAlerts,
        faceInStretchZone
      },
      qualityScore
    };
  }

  _evaluateFunnel({
    cvResult,
    preset,
    sceneMode,
    focalMode,
    pitchDeg,
    rollDeg,
    targetPitchDeg,
    pitchOk,
    rollOk,
    isStable,
    requireSmile,
    skipLighting,
    edgeAlerts,
    faceInStretchZone,
    timestampMs
  }) {
    const makeResult = (rawStage, id, severity, text, voiceText, rawReadyToBurst = false) => ({
      rawStage,
      rawReadyToBurst,
      rawCue: {
        id,
        severity,
        text,
        voiceText,
        edgeAlerts,
        faceInStretchZone
      }
    });

    // --- Stage 1: Focal lens / distance / 1x stretch zone ---
    if (!cvResult || (!cvResult.poseDetected && !cvResult.faceDetected)) {
      return makeResult(
        1,
        'no-subject',
        'warn',
        '將太太對入取景框中央，確保人臉清晰可見',
        '請將人物對入畫面'
      );
    }

    if (sceneMode === 'street2x' && focalMode !== '2x') {
      return makeResult(
        1,
        'recommend-2x',
        'warn',
        '半身街拍請切換 2x 鏡，壓縮背景兼防廣角變形',
        '半身街拍轉二倍鏡'
      );
    }

    if (sceneMode === 'night' && focalMode !== '1x') {
      return makeResult(
        1,
        'recommend-1x-night',
        'warn',
        '夜景人像建議用 1x 主鏡，進光量更大畫質更純淨',
        '夜景轉返一倍鏡'
      );
    }

    if (focalMode === '1x' && faceInStretchZone) {
      return makeResult(
        1,
        'wide-stretch-1x',
        'alert',
        '1x 鏡人臉落入邊緣會拉闊面型！移返中間少少或轉 2x 鏡',
        '太貼邊會拉闊，移返中間或轉二倍'
      );
    }

    if (
      sceneMode === 'fullbody' &&
      cvResult.bodyHeightRatio !== null &&
      cvResult.bodyHeightRatio < 0.58
    ) {
      return makeResult(
        1,
        'too-far-fullbody',
        'warn',
        '人像比例偏細，行前兩步令全身佔畫面 75%–84% 更顯高',
        '行前少少，人像太細'
      );
    }

    if (cvResult.faceBbox && cvResult.faceBbox.h > 0.58) {
      return makeResult(
        1,
        'too-close',
        'warn',
        '鏡頭太貼近面孔，退後一步留返構圖呼吸空間',
        '退後一步，太近喇'
      );
    }

    // --- Stage 2: Pitch / Anti-nostril / Horizon Roll ---
    if (pitchDeg > preset.hardMaxPitch) {
      if (sceneMode === 'cafe') {
        return makeResult(
          2,
          'cafe-too-low',
          'alert',
          '坐枱唔好低機位仰拍！會有雙下巴兼影晒枱面雜物，拎高微俯',
          '拎高少少微俯，唔好仰拍'
        );
      }
      return makeResult(
        2,
        'pitch-hard-max',
        'alert',
        '太低太仰喇！會影到鼻孔同雙下巴，升返部機去腰口高度',
        '太低太仰喇，拎高少少'
      );
    }

    if (sceneMode === 'cafe' && pitchDeg < preset.hardMinPitch) {
      return makeResult(
        2,
        'cafe-too-steep',
        'warn',
        '俯角太斜（<-14°）會壓扁比例，放平少少保持 -3° 至 -8°',
        '太俯喇，放平少少'
      );
    }

    if (!pitchOk) {
      if (pitchDeg < preset.pitchMin) {
        if (sceneMode === 'fullbody') {
          return makeResult(
            2,
            'pitch-too-low',
            'warn',
            `放低少少至腰口高度，鏡頭微仰至 +${preset.pitchMin}°~+${preset.pitchMax}° 顯大長腿`,
            '低少少，微仰顯腿長'
          );
        }
        if (sceneMode === 'cafe') {
          return makeResult(
            2,
            'pitch-too-low',
            'warn',
            '坐枱角度偏仰，拎高過視線少少微俯（目標 -5°）更顯臉尖',
            '拎高少少微俯'
          );
        }
        return makeResult(
          2,
          'pitch-too-low',
          'warn',
          `鏡頭微微抬高少少對準目標仰角（${targetPitchDeg > 0 ? '+' : ''}${targetPitchDeg}°）`,
          '鏡頭抬高少少'
        );
      }

      // pitchDeg > preset.pitchMax
      if (sceneMode === 'cafe') {
        return makeResult(
          2,
          'pitch-too-high',
          'warn',
          '坐枱要高過視線微俯（-3° 至 -8°），而家偏高仰望，拎高部機微俯',
          '再拎高微俯少少'
        );
      }
      return makeResult(
        2,
        'pitch-too-high',
        'warn',
        `仰角多咗少少，微壓低鏡頭對入目標圈（${targetPitchDeg > 0 ? '+' : ''}${targetPitchDeg}°）`,
        '鏡頭壓平少少'
      );
    }

    if (!rollOk) {
      const dir = rollDeg > 0 ? '向左' : '向右';
      return makeResult(
        2,
        'horizon-tilt',
        'warn',
        `水平歪咗 ${Math.abs(rollDeg).toFixed(1)}°，${dir}輕轉部機對齊水平線`,
        `${dir}扭正水平`
      );
    }

    // --- Stage 3: Anti-chopped-joints / Headroom / Foot bottom / Head pole / Passerby ---
    const chopped = Array.isArray(cvResult.choppedJoints) ? cvResult.choppedJoints : [];
    if (chopped.length > 0) {
      const jointPriority = ['head', 'ankles', 'knees', 'wrists', 'elbows'];
      const firstJoint = jointPriority.find((j) => chopped.includes(j)) || chopped[0];
      const jointMsgMap = {
        head: ['小心切到頭頂！拎高少少留返 10%–15% 空間', '小心切頭頂'],
        ankles: ['切到腳踝喇！退後半步留出腳底安全邊', '切到腳踝，退後半步'],
        knees: ['切正膝關節最顯矮！包埋腳底或改裁大腿中段', '唔好切正膝頭'],
        wrists: ['切到手腕關節喇，退後半步或橫移留位', '小心切到手腕'],
        elbows: ['切到手肘邊緣，退後少少令雙手自然入框', '唔好切手肘']
      };
      const [msg, voice] = jointMsgMap[firstJoint] || [
        '邊緣切到關節，微調距離避開禁斬位',
        '小心切到關節'
      ];
      return makeResult(3, 'chopped-joint', 'alert', msg, voice);
    }

    if (edgeAlerts.top) {
      return makeResult(
        3,
        'edge-alert',
        'warn',
        '頂邊太貼頭，微抬少少留返頭頂呼吸空間',
        '頭頂太貼邊'
      );
    }
    if (edgeAlerts.bottom) {
      return makeResult(
        3,
        'edge-alert',
        'warn',
        '底邊貼到最盡喇，退後半步留 5%–8% 邊位',
        '底邊太貼，退後半步'
      );
    }
    if (edgeAlerts.left || edgeAlerts.right) {
      const side = edgeAlerts.left ? '左' : '右';
      return makeResult(
        3,
        'edge-alert',
        'warn',
        `人物太貼${side}邊，橫移半步入取景安全區`,
        `太貼${side}邊，移入少少`
      );
    }

    if (cvResult.headTopY !== null) {
      if (cvResult.headTopY < preset.headroomMin) {
        return makeResult(
          3,
          'headroom-tight',
          'warn',
          '頭頂留白偏少，微調整留出 10%–15% 頂部空間',
          '頭頂留多啲位'
        );
      }
      if (cvResult.headTopY > preset.headroomMax && sceneMode !== 'cafe') {
        return makeResult(
          3,
          'headroom-loose',
          'warn',
          '頭頂留太多空位，行近少少或壓低取景拉長身形',
          '頭頂太多空位'
        );
      }
    }

    if (sceneMode === 'fullbody' && cvResult.footBottomY !== null) {
      if (cvResult.footBottomY < preset.footBottomMin) {
        return makeResult(
          3,
          'foot-too-high',
          'warn',
          '腳底離底邊仲有好多空位，移近少少令腳貼底邊顯腿長',
          '腳可以再貼底少少'
        );
      }
      if (cvResult.footBottomY > preset.footBottomMax) {
        return makeResult(
          3,
          'foot-too-low',
          'warn',
          '腳底太貼底邊喇，退後半步免得切到腳尖',
          '退後半步免切腳'
        );
      }
    }

    if (cvResult.headPoleDetected) {
      const hintDir = cvResult.poleDirectionHint === 'left' ? '左' : '右';
      return makeResult(
        3,
        'head-pole',
        'alert',
        `小心頭頂有柱／樹幹穿過！向${hintDir}移半步避開`,
        `頭頂有柱，向${hintDir}移半步`
      );
    }

    if (cvResult.passerbyDetected) {
      if (this._passerbyStartMs === null) {
        this._passerbyStartMs = timestampMs;
      }
      if (timestampMs - this._passerbyStartMs < PASSERBY_TIMEOUT_MS && !this._passerbyTimedOut) {
        return makeResult(
          3,
          'passerby',
          'warn',
          '後面有路人行緊入鏡，等一兩秒避開先影',
          '後面有路人，等兩秒'
        );
      }
      this._passerbyTimedOut = true;
    } else {
      this._passerbyStartMs = null;
      this._passerbyTimedOut = false;
    }

    if (cvResult.stiffPose) {
      return makeResult(
        3,
        'stiff-pose',
        'warn',
        '企姿有啲似證件相，叫太太側身 30°、前腳微伸向鏡頭即顯瘦！',
        '側身三十度會更顯瘦'
      );
    }

    // --- Stage 4: Lighting diagnosis ---
    if (!skipLighting) {
      const lightStatus = cvResult.lighting?.status || 'ok';
      if (lightStatus === 'backlight') {
        return makeResult(
          4,
          'lighting-backlight',
          'alert',
          '大逆光會影成黑面！叫太太轉身 45° 面向光線，或退入簷篷陰影',
          '背光太強，轉身面向光線'
        );
      }
      if (lightStatus === 'split') {
        const brighter = cvResult.lighting?.brighterSide === 'left' ? '左' : '右';
        return makeResult(
          4,
          'lighting-split',
          'warn',
          `陰陽臉一邊光一邊暗，叫太太個頭輕輕擰向${brighter}邊光源`,
          `面光不均，擰向${brighter}邊`
        );
      }
      if (lightStatus === 'toplight') {
        return makeResult(
          4,
          'lighting-toplight',
          'warn',
          '正午頂光眼窩有熊貓眼陰影，叫太太下巴微抬或行入樹蔭／騎樓底',
          '頂光太硬，行入樹蔭位'
        );
      }
      if (lightStatus === 'underexposed') {
        return makeResult(
          4,
          'lighting-underexposed',
          'warn',
          '面部太暗欠曝，轉向明亮窗邊／街燈位置再拍',
          '面太暗，面向光線位'
        );
      }
    }

    // --- Stage 5: Anti-blink + optional smile + stability lock ---
    if (cvResult.isBlinking) {
      return makeResult(
        5,
        'blinking',
        'warn',
        '偵測到眨緊眼，等開眼穩定即刻連拍',
        '等開眼先影',
        false
      );
    }

    if (requireSmile && (cvResult.smileScore ?? 0) < 0.22) {
      return makeResult(
        5,
        'need-smile',
        'warn',
        '已對準！叫太太俾個自然微笑即觸發 3 連拍',
        '微笑少少即影',
        false
      );
    }

    if (!isStable) {
      const msg =
        sceneMode === 'night'
          ? '夜景模式請雙手拎穩部機唔好手震，鎖定中…'
          : '全部達標！拎穩部機半秒即自動 3 連拍…';
      return makeResult(5, 'stabilizing', 'warn', msg, '拎穩部機', false);
    }

    return makeResult(
      5,
      'ready-burst',
      'ok',
      '構圖、光線、開眼全達標！保持穩定 3 連拍中…',
      '達標，影喇',
      true
    );
  }

  _computeQualityScore({
    cvResult,
    preset,
    pitchDeg,
    rollDeg,
    pitchOk,
    rollOk,
    isStable,
    faceInStretchZone,
    skipLighting
  }) {
    if (!cvResult || (!cvResult.poseDetected && !cvResult.faceDetected)) return 0;

    let score = 45;

    // Pitch accuracy (up to +18)
    const target = (preset.pitchMin + preset.pitchMax) * 0.5;
    const pitchErr = Math.abs(pitchDeg - target);
    if (pitchOk) score += 18;
    else if (pitchDeg <= preset.hardMaxPitch) score += Math.max(0, 14 - pitchErr * 1.4);

    // Roll accuracy (up to +10)
    if (rollOk) score += 10;
    else score += Math.max(0, 8 - Math.abs(rollDeg) * 1.2);

    // Composition & joints (up to +15)
    const chopped = cvResult.choppedJoints?.length || 0;
    if (chopped === 0) score += 10;
    else score -= chopped * 8;

    if (!faceInStretchZone) score += 5;
    if (cvResult.headPoleDetected) score -= 8;
    if (cvResult.passerbyDetected) score -= 5;

    // Lighting (up to +7)
    if (skipLighting || cvResult.lighting?.status === 'ok') score += 7;

    // Eye openness & stability (up to +15)
    if (cvResult.faceDetected && !cvResult.isBlinking) {
      const earRatio =
        cvResult.ear && cvResult.earBaseline
          ? clamp(cvResult.ear / cvResult.earBaseline, 0.5, 1.2)
          : 1.0;
      score += Math.round(earRatio * 8);
    } else if (cvResult.isBlinking) {
      score -= 18;
    }

    if (isStable) score += 4;
    if ((cvResult.smileScore ?? 0) > 0.25) score += 3;

    return Math.round(clamp(score, 0, 100));
  }
}
