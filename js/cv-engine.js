/**
 * OnDeviceCvEngine: Dual-Resolution Multi-Rate Anti-Thermal On-Device CV Pipeline.
 *
 * Self-hosted MediaPipe Tasks Vision (@mediapipe/tasks-vision):
 * - Odd frames (~12fps, 4fps in cafe): aspect-preserving 320px long-edge Pose Landmarker (33 pts + mask)
 * - Even frames (~12fps, ~20-24fps in Stage 5): 256x256 full-resolution 1.6x Face ROI crop
 *   running Face Landmarker (478 pts + blendshapes) + BT.709 5-zone lighting analysis
 * - Stage 3-4 every 4th cycle: ROI_HeadTop vertical Sobel column projection (headPole)
 *   + subject-subtracted outer-18% frame differencing (passerby)
 * - Thermal Guard: >45ms inference for 10 consecutive cycles throttles to 6fps & pauses bg scans.
 */

const MEDIAPIPE_BUNDLE_URL = '../vendor/mediapipe/vision_bundle.mjs';
const WASM_BASE_PATH = './vendor/mediapipe/wasm';
const POSE_MODEL_PATH = './models/pose_landmarker_lite.task';
const FACE_MODEL_PATH = './models/face_landmarker.task';

const POSE_LONG_EDGE = 320;
const FACE_ROI_SIZE = 256;
const EDGE_GUARD = 0.035;
const THERMAL_FRAME_BUDGET_MS = 45;
const THERMAL_STREAK_LIMIT = 10;

// MediaPipe 478-pt eye landmark indices (outer, upper1, upper2, inner, lower2, lower1)
const RIGHT_EYE_IDX = [33, 160, 158, 133, 153, 144];
const LEFT_EYE_IDX = [362, 385, 387, 263, 373, 380];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeEar(landmarks, indices) {
  const p1 = landmarks[indices[0]];
  const p2 = landmarks[indices[1]];
  const p3 = landmarks[indices[2]];
  const p4 = landmarks[indices[3]];
  const p5 = landmarks[indices[4]];
  const p6 = landmarks[indices[5]];
  if (!p1 || !p2 || !p3 || !p4 || !p5 || !p6) return null;
  const horiz = dist2D(p1, p4);
  if (horiz < 1e-4) return null;
  const vert = dist2D(p2, p6) + dist2D(p3, p5);
  return vert / (2 * horiz);
}

function createEmptyResult(timestampMs = 0, thermalThrottled = false) {
  return {
    timestampMs,
    poseDetected: false,
    faceDetected: false,
    headTopY: null,
    footBottomY: null,
    bodyHeightRatio: null,
    choppedJoints: [],
    edgeAlerts: { top: false, bottom: false, left: false, right: false },
    stiffPose: false,
    faceCenter: null,
    faceBbox: null,
    ear: null,
    earBaseline: null,
    isBlinking: false,
    smileScore: 0,
    lighting: {
      status: 'ok',
      faceLuma: 128,
      bgLuma: 128,
      deltaEvBg: 0,
      deltaEvSplit: 0,
      deltaEvTop: 0,
      brighterSide: 'left'
    },
    headPoleDetected: false,
    poleDirectionHint: 'left',
    passerbyDetected: false,
    thermalThrottled,
    landmarks: null
  };
}

function percentile(values, q) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp(Math.floor((sorted.length - 1) * q), 0, sorted.length - 1);
  return sorted[idx];
}

export class OnDeviceCvEngine {
  constructor() {
    this._status = {
      state: 'idle',
      delegate: 'NONE',
      message: '尚未初始化端側 AI 模型'
    };
    this._onStatusChange = null;
    this._initPromise = null;

    this._poseLandmarker = null;
    this._faceLandmarker = null;

    // Offscreen canvases (created lazily in browser environments)
    this._poseCanvas = null;
    this._poseCtx = null;
    this._faceCanvas = null;
    this._faceCtx = null;

    // Multi-rate scheduling & MediaPipe monotonic timestamp guards
    this._nextTask = 'pose';
    this._lastPoseRunMs = -Infinity;
    this._lastFaceRunMs = -Infinity;
    this._bgCycleCount = 0;
    this._lastPoseTs = 0;
    this._lastFaceTs = 0;

    // Adaptive EAR & tracking state
    this._earHistory = [];
    this._poseHeadBbox = null;
    this._lastFaceCrop = null; // { sx, sy, sw, sh, srcW, srcH }
    this._latestMask = null; // { data: Float32Array, width, height }
    this._prevPoseLuma = null;
    this._prevPoseDims = null;
    this._passerbyStreak = 0;
    this._passerbyClearStreak = 0;
    this._noPoseStreak = 0;
    this._strictFaceVerified = false;

    // Thermal guard
    this._slowFrameStreak = 0;
    this._thermalThrottled = false;

    this._latestResult = createEmptyResult(0, false);
  }

  getStatus() {
    return { ...this._status };
  }

  resetState() {
    this._latestResult = createEmptyResult(0, this._thermalThrottled);
    this._poseHeadBbox = null;
    this._lastFaceCrop = null;
    this._earHistory = [];
    this._latestMask = null;
    this._prevPoseLuma = null;
    this._prevPoseDims = null;
    this._passerbyStreak = 0;
    this._passerbyClearStreak = 0;
    this._noPoseStreak = 0;
    this._strictFaceVerified = false;
    this._lastPoseRunMs = -Infinity;
    this._lastFaceRunMs = -Infinity;
    this._bgCycleCount = 0;
    this._nextTask = 'pose';
  }

  _setStatus(state, delegate, message) {
    this._status = { state, delegate, message };
    if (this._onStatusChange) {
      try {
        this._onStatusChange({ ...this._status });
      } catch {
        // Ignore listener errors
      }
    }
  }

  async init({ onStatusChange } = {}) {
    if (typeof onStatusChange === 'function') {
      this._onStatusChange = onStatusChange;
    }
    if (this._status.state === 'ready' || this._status.state === 'fallback') {
      this._onStatusChange?.({ ...this._status });
      return this.getStatus();
    }
    if (this._initPromise) {
      return this._initPromise;
    }

    this._initPromise = this._performInit();
    return this._initPromise;
  }

  async _performInit() {
    if (typeof document === 'undefined' || typeof WebAssembly === 'undefined') {
      this._setStatus('fallback', 'NONE', '非瀏覽器環境：已啟用安全模擬分析模式');
      return this.getStatus();
    }

    this._setStatus('loading', 'NONE', '正在載入離線 AI 模型（GPU 加速）...');

    try {
      const vision = await import(MEDIAPIPE_BUNDLE_URL);
      const { FilesetResolver, PoseLandmarker, FaceLandmarker } = vision;
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_PATH);

      const delegates = ['GPU', 'CPU'];
      let loadedDelegate = null;
      let lastErr = null;

      for (const delegate of delegates) {
        let pose = null;
        let face = null;
        try {
          if (delegate === 'CPU') {
            this._setStatus('loading', 'CPU', 'GPU 不可用，正切換至 CPU 離線推論...');
          }
          pose = await PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: POSE_MODEL_PATH,
              delegate
            },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.58,
            minPosePresenceConfidence: 0.58,
            minTrackingConfidence: 0.55,
            outputSegmentationMasks: true
          });

          face = await FaceLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: FACE_MODEL_PATH,
              delegate
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            minFaceDetectionConfidence: 0.65,
            minFacePresenceConfidence: 0.65,
            minTrackingConfidence: 0.62,
            outputFaceBlendshapes: true
          });

          this._poseLandmarker = pose;
          this._faceLandmarker = face;
          loadedDelegate = delegate;
          break;
        } catch (err) {
          lastErr = err;
          try {
            pose?.close?.();
          } catch {
            // ignore
          }
          try {
            face?.close?.();
          } catch {
            // ignore
          }
        }
      }

      if (!loadedDelegate) {
        this._setStatus(
          'fallback',
          'NONE',
          `離線模型未能啟動，已轉入安全降級模式 (${lastErr?.message || 'WASM/WebGL unavailable'})`
        );
        return this.getStatus();
      }

      this._ensureCanvases();
      this._setStatus(
        'ready',
        loadedDelegate,
        loadedDelegate === 'GPU'
          ? '端側 AI 就緒（GPU 雙解析度低功耗管線）'
          : '端側 AI 就緒（CPU 雙解析度防過熱管線）'
      );
      return this.getStatus();
    } catch (err) {
      this._setStatus(
        'fallback',
        'NONE',
        `離線 AI 資源未就緒，已啟用安全降級模式 (${err?.message || 'init failed'})`
      );
      return this.getStatus();
    }
  }

  _ensureCanvases() {
    if (typeof document === 'undefined') return false;
    if (!this._poseCanvas) {
      this._poseCanvas = document.createElement('canvas');
      this._poseCtx = this._poseCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this._faceCanvas) {
      this._faceCanvas = document.createElement('canvas');
      this._faceCanvas.width = FACE_ROI_SIZE;
      this._faceCanvas.height = FACE_ROI_SIZE;
      this._faceCtx = this._faceCanvas.getContext('2d', { willReadFrequently: true });
    }
    return Boolean(this._poseCtx && this._faceCtx);
  }

  analyzeFrame(
    sourceElement,
    {
      timestampMs = typeof performance !== 'undefined' ? performance.now() : Date.now(),
      sceneMode = 'fullbody',
      focalMode = '1x',
      stage = 1,
      imuState = null,
      simState = null
    } = {}
  ) {
    // Allow pass-through if a simulation state object already containing CvFrameResult is provided
    if (simState && typeof simState === 'object' && 'poseDetected' in simState) {
      return {
        ...createEmptyResult(timestampMs, this._thermalThrottled),
        ...simState,
        timestampMs
      };
    }

    if (
      !sourceElement ||
      this._status.state !== 'ready' ||
      !this._poseLandmarker ||
      !this._faceLandmarker
    ) {
      return {
        ...this._latestResult,
        timestampMs,
        thermalThrottled: this._thermalThrottled
      };
    }

    const srcW =
      sourceElement.videoWidth || sourceElement.naturalWidth || sourceElement.width || 0;
    const srcH =
      sourceElement.videoHeight || sourceElement.naturalHeight || sourceElement.height || 0;
    const isVideoNotReady =
      typeof HTMLVideoElement !== 'undefined' &&
      sourceElement instanceof HTMLVideoElement &&
      sourceElement.readyState < 2;

    if (srcW <= 0 || srcH <= 0 || isVideoNotReady || !this._ensureCanvases()) {
      return {
        ...this._latestResult,
        timestampMs,
        thermalThrottled: this._thermalThrottled
      };
    }

    // Multi-rate cadence intervals
    const inStage5 = stage >= 5;
    const poseIntervalMs = this._thermalThrottled
      ? 333
      : sceneMode === 'cafe'
      ? 250
      : 80;
    const faceIntervalMs = this._thermalThrottled
      ? 333
      : inStage5
      ? 42
      : 80;

    const poseDue = !inStage5 && timestampMs - this._lastPoseRunMs >= poseIntervalMs;
    const faceDue = timestampMs - this._lastFaceRunMs >= faceIntervalMs;

    if (!poseDue && !faceDue) {
      return {
        ...this._latestResult,
        timestampMs,
        thermalThrottled: this._thermalThrottled
      };
    }

    let runTask = null;
    if (inStage5) {
      runTask = faceDue ? 'face' : null;
    } else if (poseDue && faceDue) {
      runTask = this._nextTask;
      this._nextTask = this._nextTask === 'pose' ? 'face' : 'pose';
    } else if (poseDue) {
      runTask = 'pose';
      this._nextTask = 'face';
    } else if (faceDue) {
      runTask = 'face';
      this._nextTask = 'pose';
    }

    if (!runTask) {
      return {
        ...this._latestResult,
        timestampMs,
        thermalThrottled: this._thermalThrottled
      };
    }

    const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (runTask === 'pose') {
      this._lastPoseRunMs = timestampMs;
      this._runPosePass(sourceElement, srcW, srcH, timestampMs, sceneMode, stage, imuState);
    } else {
      this._lastFaceRunMs = timestampMs;
      this._runFacePass(sourceElement, srcW, srcH, timestampMs, focalMode);
    }

    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStart;
    this._updateThermalGuard(elapsedMs);

    this._latestResult.timestampMs = timestampMs;
    this._latestResult.thermalThrottled = this._thermalThrottled;
    return {
      ...this._latestResult,
      edgeAlerts: { ...this._latestResult.edgeAlerts },
      choppedJoints: [...this._latestResult.choppedJoints],
      lighting: { ...this._latestResult.lighting }
    };
  }

  _updateThermalGuard(elapsedMs) {
    if (elapsedMs > THERMAL_FRAME_BUDGET_MS) {
      this._slowFrameStreak += 1;
      if (this._slowFrameStreak >= THERMAL_STREAK_LIMIT) {
        this._thermalThrottled = true;
      }
    } else {
      this._slowFrameStreak = 0;
    }
  }

  _runPosePass(sourceElement, srcW, srcH, timestampMs, sceneMode, stage, imuState) {
    const scale = Math.min(1, POSE_LONG_EDGE / Math.max(srcW, srcH));
    const poseW = Math.max(32, Math.round(srcW * scale));
    const poseH = Math.max(32, Math.round(srcH * scale));

    if (this._poseCanvas.width !== poseW || this._poseCanvas.height !== poseH) {
      this._poseCanvas.width = poseW;
      this._poseCanvas.height = poseH;
      this._prevPoseLuma = null;
      this._prevPoseDims = null;
    }

    this._poseCtx.drawImage(sourceElement, 0, 0, poseW, poseH);

    const mpTs = Math.max(Math.round(timestampMs), this._lastPoseTs + 1);
    this._lastPoseTs = mpTs;

    let poseResult = null;
    try {
      poseResult = this._poseLandmarker.detectForVideo(this._poseCanvas, mpTs);
      const lm = poseResult?.landmarks?.[0] || null;
      const worldLm = poseResult?.worldLandmarks?.[0] || null;

      // Extract compact copy of segmentation mask before poseResult.close()
      const maskObj = poseResult?.segmentationMasks?.[0];
      if (maskObj && typeof maskObj.getAsFloat32Array === 'function') {
        const rawMask = maskObj.getAsFloat32Array();
        if (rawMask && rawMask.length > 0) {
          this._latestMask = {
            data: new Float32Array(rawMask),
            width: maskObj.width || poseW,
            height: maskObj.height || poseH
          };
        }
      }

      if (!lm || lm.length < 33) {
        this._noPoseStreak += 1;
        this._latestResult.poseDetected = false;
        this._latestResult.landmarks = null;
        this._latestResult.choppedJoints = [];
        this._latestResult.edgeAlerts = { top: false, bottom: false, left: false, right: false };
        this._latestResult.footBottomY = null;
        this._latestResult.bodyHeightRatio = null;
        this._latestResult.stiffPose = false;
        this._poseHeadBbox = null;

        if (
          this._noPoseStreak >= 2 &&
          this._latestResult.faceBbox &&
          this._latestResult.faceBbox.h > 0.45 &&
          !this._strictFaceVerified
        ) {
          this._clearFaceState();
        } else if (!this._latestResult.faceDetected) {
          this._latestResult.headTopY = null;
        }
      } else {
        this._noPoseStreak = 0;
        this._latestResult.poseDetected = true;
        this._latestResult.landmarks = lm.map((p) => ({
          x: p.x,
          y: p.y,
          z: p.z,
          visibility: p.visibility ?? 1
        }));

        this._evaluatePoseGeometry(lm, worldLm, sceneMode);
      }

      // Stage 3-4 background inspection every 4th cycle (skip if thermally throttled)
      this._bgCycleCount += 1;
      if (stage >= 3 && stage <= 4 && !this._thermalThrottled) {
        if (this._bgCycleCount % 4 === 0) {
          this._runBackgroundChecks(poseW, poseH, imuState);
        }
      } else if (stage < 3) {
        this._latestResult.headPoleDetected = false;
        this._latestResult.passerbyDetected = false;
        this._passerbyStreak = 0;
        this._passerbyClearStreak = 0;
      } else if (stage >= 5) {
        // Stage 5 pauses background scanning
        this._latestResult.headPoleDetected = false;
        this._latestResult.passerbyDetected = false;
      }
    } catch {
      // Non-fatal frame failure; keep previous stable frame state
    } finally {
      try {
        poseResult?.close?.();
      } catch {
        // ignore
      }
    }
  }

  _evaluatePoseGeometry(lm, worldLm, sceneMode) {
    const edgeAlerts = { top: false, bottom: false, left: false, right: false };
    const chopped = new Set();

    // Check visible landmarks against outer 3.5% boundary
    for (const p of lm) {
      if ((p.visibility ?? 1) < 0.45) continue;
      if (p.y < EDGE_GUARD) edgeAlerts.top = true;
      if (p.y > 1 - EDGE_GUARD) edgeAlerts.bottom = true;
      if (p.x < EDGE_GUARD) edgeAlerts.left = true;
      if (p.x > 1 - EDGE_GUARD) edgeAlerts.right = true;
    }

    const isNearEdge = (p) =>
      p.x < EDGE_GUARD ||
      p.x > 1 - EDGE_GUARD ||
      p.y < EDGE_GUARD ||
      p.y > 1 - EDGE_GUARD;

    // Head check
    const headIndices = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const visHead = headIndices.map((i) => lm[i]).filter((p) => p && (p.visibility ?? 1) > 0.4);
    if (visHead.length > 0) {
      let minX = 1;
      let maxX = 0;
      let minY = 1;
      let maxY = 0;
      for (const p of visHead) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const rawH = Math.max(0.05, maxY - minY);
      const rawW = Math.max(0.05, maxX - minX);
      const boxTop = clamp(minY - rawH * 0.9, 0, 1);
      const boxBot = clamp(maxY + rawH * 0.85, 0, 1);
      const boxLeft = clamp(minX - rawW * 0.45, 0, 1);
      const boxRight = clamp(maxX + rawW * 0.45, 0, 1);
      this._poseHeadBbox = {
        x: boxLeft,
        y: boxTop,
        w: Math.max(0.08, boxRight - boxLeft),
        h: Math.max(0.08, boxBot - boxTop)
      };

      // Update headTopY fallback from Pose if Face Mesh hasn't provided hairTopY yet
      if (!this._latestResult.faceDetected) {
        const shoulderY = Math.min(lm[11]?.y ?? minY + 0.16, lm[12]?.y ?? minY + 0.16);
        const neckSpan = Math.max(0.05, shoulderY - lm[0].y);
        const estHairTop = clamp(lm[0].y - neckSpan * 0.85, 0, 1);
        this._latestResult.headTopY = estHairTop;
      }

      if ((this._latestResult.headTopY ?? minY) < EDGE_GUARD || minY < EDGE_GUARD) {
        chopped.add('head');
        edgeAlerts.top = true;
      }
    }

    // Forbidden joints: wrists (15,16), elbows (13,14), knees (25,26), ankles (27,28)
    const checkPair = (parentIdx, childIdx, label) => {
      const parent = lm[parentIdx];
      const child = lm[childIdx];
      if (!child) return;
      const cVis = child.visibility ?? 1;
      const pVis = parent ? parent.visibility ?? 1 : 0;
      if (cVis > 0.45 && isNearEdge(child)) {
        chopped.add(label);
      } else if (
        pVis > 0.55 &&
        cVis < 0.35 &&
        (parent.x < 0.14 || parent.x > 0.86 || parent.y > 0.82 || parent.y < 0.12)
      ) {
        chopped.add(label);
      }
    };

    checkPair(11, 13, 'elbows');
    checkPair(12, 14, 'elbows');
    checkPair(13, 15, 'wrists');
    checkPair(14, 16, 'wrists');

    // In cafe seated mode, lower body is naturally behind the table
    if (sceneMode !== 'cafe') {
      // Knees: guard against cropping right through the knee joint ±4%,
      // while allowing clean mid-thigh crop in street2x when knees are off-frame
      for (const [hipIdx, kneeIdx] of [
        [23, 25],
        [24, 26]
      ]) {
        const knee = lm[kneeIdx];
        const hip = lm[hipIdx];
        if (!knee) continue;
        const kVis = knee.visibility ?? 1;
        if (kVis > 0.42 && (isNearEdge(knee) || knee.y > 0.945)) {
          chopped.add('knees');
        } else if (
          sceneMode === 'fullbody' &&
          (hip?.visibility ?? 0) > 0.55 &&
          kVis < 0.35 &&
          hip.y > 0.68
        ) {
          chopped.add('knees');
        }
      }

      // Ankles & feet (27..32)
      for (const [kneeIdx, ankleIdx] of [
        [25, 27],
        [26, 28]
      ]) {
        const knee = lm[kneeIdx];
        const ankle = lm[ankleIdx];
        if (!ankle) continue;
        const aVis = ankle.visibility ?? 1;
        const kVis = knee?.visibility ?? 0;
        if (aVis > 0.42 && isNearEdge(ankle)) {
          chopped.add('ankles');
        } else if (kVis > 0.5 && knee.y > 0.72 && aVis < 0.35) {
          chopped.add('ankles');
        }
      }
      for (const footIdx of [29, 30, 31, 32]) {
        const foot = lm[footIdx];
        if (foot && (foot.visibility ?? 1) > 0.45 && isNearEdge(foot)) {
          chopped.add('ankles');
        }
      }
    }

    // Foot bottom & body height
    const footPoints = [27, 28, 29, 30, 31, 32]
      .map((i) => lm[i])
      .filter((p) => p && (p.visibility ?? 1) > 0.45);
    let footBottomY = null;
    if (footPoints.length > 0 && sceneMode !== 'cafe') {
      const maxFootY = Math.max(...footPoints.map((p) => p.y));
      footBottomY = clamp(maxFootY + 0.015, 0, 1);
    }

    const headTopY = this._latestResult.headTopY;
    const bodyHeightRatio =
      headTopY !== null && footBottomY !== null ? clamp(footBottomY - headTopY, 0, 1) : null;

    // Stiff pose detection (straight shoulders facing camera + straight arms + narrow ankles)
    let stiffPose = false;
    if (
      sceneMode !== 'cafe' &&
      (lm[11]?.visibility ?? 0) > 0.5 &&
      (lm[12]?.visibility ?? 0) > 0.5
    ) {
      const shoulderDepthDelta =
        worldLm && worldLm[11] && worldLm[12]
          ? Math.abs(worldLm[11].z - worldLm[12].z)
          : Math.abs(lm[11].z - lm[12].z) * 0.45;

      const anklesVisible =
        (lm[27]?.visibility ?? 0) > 0.45 && (lm[28]?.visibility ?? 0) > 0.45;
      const refHeight = bodyHeightRatio || Math.max(0.25, (lm[23]?.y ?? 0.6) - (lm[11]?.y ?? 0.25)) * 2;
      const ankleSep = anklesVisible
        ? Math.abs(lm[27].x - lm[28].x) / Math.max(0.2, refHeight)
        : 0.05;

      // Check elbow lateral bend relative to shoulder-hip line
      const leftElbowOffset = Math.abs((lm[13]?.x ?? lm[11].x) - lm[11].x);
      const rightElbowOffset = Math.abs((lm[14]?.x ?? lm[12].x) - lm[12].x);
      const shoulderWidth = Math.max(0.05, Math.abs(lm[11].x - lm[12].x));
      const armsHangingStraight =
        leftElbowOffset < shoulderWidth * 0.35 && rightElbowOffset < shoulderWidth * 0.35;

      stiffPose = shoulderDepthDelta < 0.04 && ankleSep < 0.075 && armsHangingStraight;
    }

    this._latestResult.choppedJoints = [...chopped];
    this._latestResult.edgeAlerts = edgeAlerts;
    this._latestResult.footBottomY = footBottomY;
    this._latestResult.bodyHeightRatio = bodyHeightRatio;
    this._latestResult.stiffPose = stiffPose;
  }

  _runFacePass(sourceElement, srcW, srcH, timestampMs, focalMode) {
    // Determine 1.6x square pixel crop around headBbox (fallback to upper-center frame)
    const box = this._poseHeadBbox || this._latestResult.faceBbox;
    let sx = 0;
    let sy = 0;
    let sw = Math.min(srcW, srcH);
    let sh = sw;

    if (box) {
      const cx = (box.x + box.w * 0.5) * srcW;
      const cy = (box.y + box.h * 0.5) * srcH;
      const maxDimPx = Math.max(box.w * srcW, box.h * srcH);
      const desiredSize = clamp(
        Math.round(maxDimPx * 1.6),
        Math.round(Math.min(srcW, srcH) * 0.16),
        Math.min(srcW, srcH)
      );
      sw = desiredSize;
      sh = desiredSize;
      sx = clamp(Math.round(cx - sw * 0.5), 0, Math.max(0, srcW - sw));
      sy = clamp(Math.round(cy - sh * 0.5), 0, Math.max(0, srcH - sh));
    } else {
      // Upper-center square crop for initial search
      sw = Math.round(Math.min(srcW, srcH) * 0.65);
      sh = sw;
      sx = Math.round((srcW - sw) * 0.5);
      sy = Math.round(Math.max(0, srcH * 0.05));
    }

    this._faceCtx.clearRect(0, 0, FACE_ROI_SIZE, FACE_ROI_SIZE);
    this._faceCtx.drawImage(
      sourceElement,
      sx,
      sy,
      sw,
      sh,
      0,
      0,
      FACE_ROI_SIZE,
      FACE_ROI_SIZE
    );
    this._lastFaceCrop = { sx, sy, sw, sh, srcW, srcH };

    const mpTs = Math.max(Math.round(timestampMs), this._lastFaceTs + 1);
    this._lastFaceTs = mpTs;

    let faceResult = null;
    try {
      faceResult = this._faceLandmarker.detectForVideo(this._faceCanvas, mpTs);
      const flm = faceResult?.faceLandmarks?.[0];

      if (!flm || flm.length < 468) {
        this._clearFaceState();
        return;
      }

      // Stage A (ROI-space): Strict anatomical vertical ordering, eye ratio & aspect ratio
      const geom = this._validateFaceGeometryInRoi(flm);
      if (!geom.valid) {
        this._clearFaceState();
        return;
      }

      // Map 478 landmarks back to full-frame normalized [0..1]
      let minX = 1;
      let maxX = 0;
      let minY = 1;
      let maxY = 0;
      for (const pt of flm) {
        const fx = (sx + pt.x * sw) / srcW;
        const fy = (sy + pt.y * sh) / srcH;
        if (fx < minX) minX = fx;
        if (fx > maxX) maxX = fx;
        if (fy < minY) minY = fy;
        if (fy > maxY) maxY = fy;
      }

      const faceBbox = {
        x: clamp(minX, 0, 1),
        y: clamp(minY, 0, 1),
        w: clamp(maxX - minX, 0.01, 1),
        h: clamp(maxY - minY, 0.01, 1)
      };

      // Stage B (No-pose large bbox guard): reject unverified texture noise when poseDetected === false & h > 0.50
      if (!this._latestResult.poseDetected && faceBbox.h > 0.50 && !geom.passesStrictSymmetry) {
        this._clearFaceState();
        return;
      }

      this._strictFaceVerified = geom.passesStrictSymmetry;

      const faceCenter = {
        x: clamp(faceBbox.x + faceBbox.w * 0.5, 0, 1),
        y: clamp(faceBbox.y + faceBbox.h * 0.5, 0, 1)
      };

      // Compute EAR in isotropic 256x256 ROI space after passing anatomical validation
      const leftEar = computeEar(flm, LEFT_EYE_IDX);
      const rightEar = computeEar(flm, RIGHT_EYE_IDX);
      let ear = null;
      if (leftEar !== null && rightEar !== null) {
        ear = (leftEar + rightEar) * 0.5;
      } else {
        ear = leftEar ?? rightEar;
      }

      if (Number.isFinite(ear)) {
        this._earHistory.push(ear);
        if (this._earHistory.length > 60) {
          this._earHistory.shift();
        }
      }
      const p80 = percentile(this._earHistory, 0.8);
      const earBaseline =
        this._earHistory.length >= 5 && p80 !== null
          ? clamp(p80, 0.18, 0.42)
          : clamp(p80 ?? 0.28, 0.22, 0.42);

      // Blendshapes
      const categories = faceResult?.faceBlendshapes?.[0]?.categories || [];
      let blinkL = 0;
      let blinkR = 0;
      let smileL = 0;
      let smileR = 0;
      for (const cat of categories) {
        if (cat.categoryName === 'eyeBlinkLeft') blinkL = cat.score;
        else if (cat.categoryName === 'eyeBlinkRight') blinkR = cat.score;
        else if (cat.categoryName === 'mouthSmileLeft') smileL = cat.score;
        else if (cat.categoryName === 'mouthSmileRight') smileR = cat.score;
      }

      const isBlinking =
        (ear !== null && ear < 0.65 * earBaseline) || blinkL > 0.42 || blinkR > 0.42;
      const smileScore = clamp((smileL + smileR) * 0.5, 0, 1);

      // Forehead landmark #10 & chin #152 in full-frame coordinates
      const foreheadY = (sy + flm[10].y * sh) / srcH;
      const chinY = (sy + flm[152].y * sh) / srcH;
      const faceHeight = Math.max(0.02, chinY - foreheadY);
      const hairTopY = clamp(foreheadY - 0.35 * faceHeight, 0, 1);

      this._latestResult.faceDetected = true;
      this._latestResult.faceBbox = faceBbox;
      this._latestResult.faceCenter = faceCenter;
      this._latestResult.headTopY = hairTopY;
      if (this._latestResult.footBottomY !== null) {
        this._latestResult.bodyHeightRatio = clamp(
          this._latestResult.footBottomY - hairTopY,
          0,
          1
        );
      }
      if (hairTopY < EDGE_GUARD) {
        this._latestResult.edgeAlerts.top = true;
        if (!this._latestResult.choppedJoints.includes('head')) {
          this._latestResult.choppedJoints.push('head');
        }
      }

      this._latestResult.ear = ear !== null ? Math.round(ear * 1000) / 1000 : null;
      this._latestResult.earBaseline = Math.round(earBaseline * 1000) / 1000;
      this._latestResult.isBlinking = isBlinking;
      this._latestResult.smileScore = Math.round(smileScore * 1000) / 1000;

      // BT.709 5-zone lighting analysis
      this._analyzeLighting(flm, faceBbox, focalMode);
    } catch {
      // Non-fatal frame error
    } finally {
      try {
        faceResult?.close?.();
      } catch {
        // ignore
      }
    }
  }

  _clearFaceState() {
    this._latestResult.faceDetected = false;
    this._latestResult.faceCenter = null;
    this._latestResult.faceBbox = null;
    this._latestResult.ear = null;
    this._latestResult.isBlinking = false;
    this._latestResult.smileScore = 0;
    this._strictFaceVerified = false;
    if (!this._latestResult.poseDetected) {
      this._latestResult.headTopY = null;
    }
  }

  _validateFaceGeometryInRoi(flm) {
    const fail = { valid: false, passesStrictSymmetry: false };
    const forehead = flm[10];
    const nose = flm[1];
    const upperLip = flm[13];
    const chin = flm[152];
    const eyeRightOuter = flm[33];
    const eyeLeftOuter = flm[263];

    const keyPts = [forehead, nose, upperLip, chin, eyeRightOuter, eyeLeftOuter];
    if (keyPts.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
      return fail;
    }

    let cropMinX = Infinity;
    let cropMaxX = -Infinity;
    let cropMinY = Infinity;
    let cropMaxY = -Infinity;
    for (const pt of flm) {
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      if (pt.x < cropMinX) cropMinX = pt.x;
      if (pt.x > cropMaxX) cropMaxX = pt.x;
      if (pt.y < cropMinY) cropMinY = pt.y;
      if (pt.y > cropMaxY) cropMaxY = pt.y;
    }

    const cropFaceW = cropMaxX - cropMinX;
    const cropFaceH = cropMaxY - cropMinY;
    if (!Number.isFinite(cropFaceW) || !Number.isFinite(cropFaceH) || cropFaceW <= 0.02 || cropFaceH <= 0.02) {
      return fail;
    }

    // 1. Strict anatomical vertical order: forehead < eyeMidY < nose < upperLip < chin
    const eyeMidY = (eyeRightOuter.y + eyeLeftOuter.y) * 0.5;
    const minGap = Math.max(0.004, cropFaceH * 0.02);
    const verticalOrderOk =
      forehead.y + minGap < eyeMidY &&
      eyeMidY + minGap < nose.y &&
      nose.y + minGap < upperLip.y &&
      upperLip.y + minGap < chin.y;

    if (!verticalOrderOk) {
      return fail;
    }

    // 2. Inter-ocular proportion & face bbox aspect ratio
    const interOcularW = dist2D(eyeRightOuter, eyeLeftOuter);
    if (!Number.isFinite(interOcularW) || interOcularW <= 1e-4) {
      return fail;
    }
    const eyeWidthRatio = interOcularW / cropFaceW;
    const cropAspect = cropFaceW / cropFaceH;
    if (eyeWidthRatio < 0.16 || eyeWidthRatio > 0.72 || cropAspect < 0.45 || cropAspect > 1.75) {
      return fail;
    }

    // 3. Lateral nose-to-eyes symmetry + ear/cheekbone contour alignment
    const dx = eyeLeftOuter.x - eyeRightOuter.x;
    const dy = eyeLeftOuter.y - eyeRightOuter.y;
    const t = ((nose.x - eyeRightOuter.x) * dx + (nose.y - eyeRightOuter.y) * dy) / interOcularW;
    const rightEyeToNose = Math.abs(t);
    const leftEyeToNose = Math.abs(interOcularW - t);
    const noseAsym = Math.abs(leftEyeToNose - rightEyeToNose) / interOcularW;
    const noseSymOk = noseAsym < 0.45 && Math.abs(dx) > interOcularW * 0.5;

    let contourOk = true;
    const earA = flm[234];
    const earB = flm[454];
    if (earA && earB && Number.isFinite(earA.x) && Number.isFinite(earA.y) && Number.isFinite(earB.x) && Number.isFinite(earB.y)) {
      const earDx = earB.x - earA.x;
      const earDy = earB.y - earA.y;
      const earSpan = Math.hypot(earDx, earDy);
      if (
        earSpan < interOcularW * 1.05 ||
        earDx * dx + earDy * dy <= 0 ||
        Math.abs(earDy) / earSpan >= 0.48
      ) {
        contourOk = false;
      } else {
        const eyeEarDot = (dx * earDx + dy * earDy) / (interOcularW * earSpan);
        const earT = ((nose.x - earA.x) * earDx + (nose.y - earA.y) * earDy) / earSpan;
        const earBalance = Math.abs(Math.abs(earSpan - earT) - Math.abs(earT)) / earSpan;
        if (eyeEarDot < 0.9 || earBalance >= 0.65) {
          contourOk = false;
        }
      }
    }

    const cheekA = flm[50];
    const cheekB = flm[280];
    if (
      contourOk &&
      cheekA &&
      cheekB &&
      Number.isFinite(cheekA.x) &&
      Number.isFinite(cheekA.y) &&
      Number.isFinite(cheekB.x) &&
      Number.isFinite(cheekB.y)
    ) {
      const cheekDx = cheekB.x - cheekA.x;
      const cheekDy = cheekB.y - cheekA.y;
      const cheekSpan = Math.hypot(cheekDx, cheekDy);
      if (
        cheekSpan < interOcularW * 0.65 ||
        cheekDx * dx + cheekDy * dy <= 0 ||
        Math.abs(cheekDy) / cheekSpan >= 0.45
      ) {
        contourOk = false;
      } else {
        const eyeCheekDot = (dx * cheekDx + dy * cheekDy) / (interOcularW * cheekSpan);
        if (eyeCheekDot < 0.88) {
          contourOk = false;
        }
      }
    }

    return {
      valid: true,
      passesStrictSymmetry: Boolean(noseSymOk && contourOk)
    };
  }

  _analyzeLighting(flm, faceBbox) {
    const faceImg = this._faceCtx.getImageData(0, 0, FACE_ROI_SIZE, FACE_ROI_SIZE).data;

    const sampleRoiLuma = (indices, radiusPx = 6) => {
      let sum = 0;
      let count = 0;
      for (const idx of indices) {
        const pt = flm[idx];
        if (!pt) continue;
        const px = Math.round(clamp(pt.x, 0, 0.999) * (FACE_ROI_SIZE - 1));
        const py = Math.round(clamp(pt.y, 0, 0.999) * (FACE_ROI_SIZE - 1));
        for (let dy = -radiusPx; dy <= radiusPx; dy += 2) {
          const yy = py + dy;
          if (yy < 0 || yy >= FACE_ROI_SIZE) continue;
          for (let dx = -radiusPx; dx <= radiusPx; dx += 2) {
            const xx = px + dx;
            if (xx < 0 || xx >= FACE_ROI_SIZE) continue;
            const off = (yy * FACE_ROI_SIZE + xx) * 4;
            const y709 =
              0.2126 * faceImg[off] +
              0.7152 * faceImg[off + 1] +
              0.0722 * faceImg[off + 2];
            sum += y709;
            count += 1;
          }
        }
      }
      return count > 0 ? sum / count : 128;
    };

    // Forehead, image-left cheek, image-right cheek, eye sockets, whole face
    const foreheadLuma = sampleRoiLuma([10, 67, 109, 338, 297, 9], 5);
    const eyeSocketLuma = sampleRoiLuma([223, 224, 230, 443, 444, 450], 4);

    // Split cheeks by actual screen x (so brighterSide: 'left' | 'right' aligns with screen)
    const cheekAIdx = [50, 101, 118, 205];
    const cheekBIdx = [280, 330, 347, 425];
    const cheekAX = flm[118]?.x ?? 0.4;
    const cheekBX = flm[347]?.x ?? 0.6;
    const leftCheekLuma =
      cheekAX <= cheekBX ? sampleRoiLuma(cheekAIdx, 6) : sampleRoiLuma(cheekBIdx, 6);
    const rightCheekLuma =
      cheekAX <= cheekBX ? sampleRoiLuma(cheekBIdx, 6) : sampleRoiLuma(cheekAIdx, 6);

    const faceLuma = sampleRoiLuma([10, 9, 1, 152, 50, 280, 118, 347], 8);

    // Background 75th percentile luma from Pose canvas outside person mask/bbox
    let bgLuma = faceLuma;
    if (this._poseCanvas && this._poseCanvas.width > 0) {
      const pw = this._poseCanvas.width;
      const ph = this._poseCanvas.height;
      const pData = this._poseCtx.getImageData(0, 0, pw, ph).data;
      const bgSamples = [];
      const mask = this._latestMask;
      const step = 4;

      for (let y = 0; y < Math.round(ph * 0.78); y += step) {
        const ny = y / ph;
        for (let x = 0; x < pw; x += step) {
          const nx = x / pw;
          let isSubject = false;
          if (mask && mask.data.length === mask.width * mask.height) {
            const mx = Math.min(mask.width - 1, Math.floor(nx * mask.width));
            const my = Math.min(mask.height - 1, Math.floor(ny * mask.height));
            isSubject = mask.data[my * mask.width + mx] > 0.35;
          } else {
            isSubject =
              nx > faceBbox.x - 0.12 &&
              nx < faceBbox.x + faceBbox.w + 0.12 &&
              ny > faceBbox.y - 0.08;
          }
          if (!isSubject) {
            const off = (y * pw + x) * 4;
            bgSamples.push(
              0.2126 * pData[off] + 0.7152 * pData[off + 1] + 0.0722 * pData[off + 2]
            );
          }
        }
      }

      if (bgSamples.length >= 16) {
        bgLuma = percentile(bgSamples, 0.75) ?? faceLuma;
      }
    }

    const deltaEvBg = Math.log2((bgLuma + 2) / (faceLuma + 2));
    const deltaEvSplit = Math.log2((leftCheekLuma + 2) / (rightCheekLuma + 2));
    const deltaEvTop = Math.log2((foreheadLuma + 2) / (eyeSocketLuma + 2));
    const brighterSide = leftCheekLuma >= rightCheekLuma ? 'left' : 'right';

    let status = 'ok';
    if (deltaEvBg > 2.4) {
      status = 'backlight';
    } else if (deltaEvTop > 1.5) {
      status = 'toplight';
    } else if (Math.abs(deltaEvSplit) > 1.3) {
      status = 'split';
    } else if (faceLuma < 38) {
      status = 'underexposed';
    }

    this._latestResult.lighting = {
      status,
      faceLuma: Math.round(faceLuma * 10) / 10,
      bgLuma: Math.round(bgLuma * 10) / 10,
      deltaEvBg: Math.round(deltaEvBg * 100) / 100,
      deltaEvSplit: Math.round(deltaEvSplit * 100) / 100,
      deltaEvTop: Math.round(deltaEvTop * 100) / 100,
      brighterSide
    };
  }

  _runBackgroundChecks(poseW, poseH, imuState) {
    const img = this._poseCtx.getImageData(0, 0, poseW, poseH).data;
    const totalPx = poseW * poseH;
    const luma = new Uint8Array(totalPx);
    for (let i = 0, p = 0; i < img.length; i += 4, p += 1) {
      luma[p] = (0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2]) | 0;
    }

    // 1. ROI_HeadTop vertical Sobel column projection for poles/trees piercing head
    const headTopY = this._latestResult.headTopY;
    const faceCx =
      this._latestResult.faceCenter?.x ??
      (this._poseHeadBbox ? this._poseHeadBbox.x + this._poseHeadBbox.w * 0.5 : null);
    const headW = this._latestResult.faceBbox?.w ?? this._poseHeadBbox?.w ?? 0.14;

    if (headTopY !== null && faceCx !== null && headTopY > 0.06) {
      const roiW = clamp(headW * 1.3, 0.12, 0.42);
      const x0 = clamp(Math.floor((faceCx - roiW * 0.5) * poseW), 1, poseW - 3);
      const x1 = clamp(Math.ceil((faceCx + roiW * 0.5) * poseW), x0 + 4, poseW - 2);
      const y0 = clamp(Math.floor(Math.max(0.01, headTopY - 0.24) * poseH), 1, poseH - 4);
      const y1 = clamp(Math.floor(Math.max(0.02, headTopY - 0.01) * poseH), y0 + 6, poseH - 2);

      const rw = x1 - x0;
      const rh = y1 - y0;
      if (rw >= 6 && rh >= 8) {
        const colHits = new Float32Array(rw);
        const sobelThresh = 26;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const gx =
              -luma[(y - 1) * poseW + (x - 1)] +
              luma[(y - 1) * poseW + (x + 1)] -
              2 * luma[y * poseW + (x - 1)] +
              2 * luma[y * poseW + (x + 1)] -
              luma[(y + 1) * poseW + (x - 1)] +
              luma[(y + 1) * poseW + (x + 1)];
            if (Math.abs(gx) > sobelThresh * 4) {
              colHits[x - x0] += 1;
            }
          }
        }

        // Look for continuous vertical column runs (>= 70% vertical continuity, spanning 4%..35% width)
        let strongCols = 0;
        let weightedX = 0;
        for (let c = 0; c < rw; c += 1) {
          const continuity = colHits[c] / rh;
          if (continuity >= 0.68) {
            strongCols += 1;
            weightedX += c;
          }
        }
        const spanRatio = strongCols / rw;
        if (strongCols >= 2 && spanRatio >= 0.04 && spanRatio <= 0.38) {
          const poleCenterNorm = weightedX / strongCols / rw;
          this._latestResult.headPoleDetected = true;
          this._latestResult.poleDirectionHint = poleCenterNorm < 0.5 ? 'right' : 'left';
        } else {
          this._latestResult.headPoleDetected = false;
        }
      }
    } else {
      this._latestResult.headPoleDetected = false;
    }

    // 2. Subject-subtracted outer 18% motion diff for passersby
    const fastPanning = (imuState?.omegaRad ?? 0) > 0.16;
    if (
      !fastPanning &&
      this._prevPoseLuma &&
      this._prevPoseDims &&
      this._prevPoseDims.w === poseW &&
      this._prevPoseDims.h === poseH
    ) {
      const mask = this._latestMask;
      const lm = this._latestResult.landmarks;
      let minSubjX = 1;
      let maxSubjX = 0;
      if (lm) {
        for (const p of lm) {
          if ((p.visibility ?? 0) > 0.45) {
            if (p.x < minSubjX) minSubjX = p.x;
            if (p.x > maxSubjX) maxSubjX = p.x;
          }
        }
      }
      minSubjX -= 0.05;
      maxSubjX += 0.05;

      const yStart = Math.floor(poseH * 0.15);
      const yEnd = Math.floor(poseH * 0.88);
      const leftBound = Math.floor(poseW * 0.18);
      const rightBound = Math.floor(poseW * 0.82);

      let outerCount = 0;
      let movingCount = 0;

      for (let y = yStart; y < yEnd; y += 2) {
        const ny = y / poseH;
        for (let x = 0; x < poseW; x += 2) {
          if (x >= leftBound && x <= rightBound) continue;
          const nx = x / poseW;

          let isSubject = false;
          if (mask && mask.data.length === mask.width * mask.height) {
            const mx = Math.min(mask.width - 1, Math.floor(nx * mask.width));
            const my = Math.min(mask.height - 1, Math.floor(ny * mask.height));
            isSubject = mask.data[my * mask.width + mx] > 0.25;
          } else if (lm) {
            isSubject = nx >= minSubjX && nx <= maxSubjX;
          }
          if (isSubject) continue;

          outerCount += 1;
          const idx = y * poseW + x;
          if (Math.abs(luma[idx] - this._prevPoseLuma[idx]) > 24) {
            movingCount += 1;
          }
        }
      }

      const motionRatio = outerCount > 20 ? movingCount / outerCount : 0;
      if (motionRatio > 0.065) {
        this._passerbyStreak += 1;
        this._passerbyClearStreak = 0;
        if (this._passerbyStreak >= 2) {
          this._latestResult.passerbyDetected = true;
        }
      } else {
        this._passerbyStreak = 0;
        this._passerbyClearStreak += 1;
        if (this._passerbyClearStreak >= 2) {
          this._latestResult.passerbyDetected = false;
        }
      }
    }

    this._prevPoseLuma = luma;
    this._prevPoseDims = { w: poseW, h: poseH };
  }

  dispose() {
    try {
      this._poseLandmarker?.close?.();
    } catch {
      // ignore
    }
    try {
      this._faceLandmarker?.close?.();
    } catch {
      // ignore
    }
    this._poseLandmarker = null;
    this._faceLandmarker = null;
  }
}
