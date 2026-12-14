import { initPwaAndOffline, getInstallEnvironment } from './pwa-install.js';
import { ImuSensorController } from './imu-sensor.js';
import { OnDeviceCvEngine } from './cv-engine.js';
import { SCENE_PRESETS, PhotographyCoachEvaluator } from './coach-rules.js';
import { CantoneseAudioCoach } from './audio-coach.js';
import { SimulationPreviewRenderer } from './sim-scene.js';
import { PhotoVault } from './photo-vault.js';
import { ArHudRenderer } from './ar-hud.js';

const APP_URL_FALLBACK = 'https://frebericwong.github.io/ying-leng-tai-pwa/';

const dom = {
  // Stage & video/canvases
  stage: document.getElementById('viewfinder-stage'),
  viewfinderViewport: document.getElementById('viewfinder-viewport'),
  cameraVideo: document.getElementById('camera-video'),
  simCanvas: document.getElementById('sim-canvas'),
  arHudCanvas: document.getElementById('ar-hud-canvas'),
  shutterFlash: document.getElementById('shutter-flash'),
  toastBanner: document.getElementById('toast-banner'),

  // Top telemetry & actions
  angleReadout: document.getElementById('angle-readout'),
  pitchVal: document.getElementById('pitch-val'),
  rollVal: document.getElementById('roll-val'),
  offlineBadge: document.getElementById('offline-badge'),
  btnHudMode: document.getElementById('btn-hud-mode'),
  btnAudioMode: document.getElementById('btn-audio-mode'),
  btnCalibrateZero: document.getElementById('btn-calibrate-zero'),
  btnInstallGuide: document.getElementById('btn-install-guide'),

  // Guidance capsule
  coachCapsule: document.getElementById('coach-capsule'),
  stageDots: Array.from(document.querySelectorAll('#stage-dots .stage-dot')),
  stageLabel: document.getElementById('stage-label'),
  coachCueText: document.getElementById('coach-cue-text'),
  btnSkipLighting: document.getElementById('btn-skip-lighting'),
  btnHideCoach: document.getElementById('btn-hide-coach'),
  burstStatusPill: document.getElementById('burst-status-pill'),
  burstStatusText: document.getElementById('burst-status-text'),

  // Simulation controls
  simDrawer: document.getElementById('sim-drawer'),
  btnToggleSimDrawer: document.getElementById('btn-toggle-sim-drawer'),
  simDrawerChevron: document.getElementById('sim-drawer-chevron'),
  btnSimResetIdeal: document.getElementById('btn-sim-reset-ideal'),
  simDistance: document.getElementById('sim-distance'),
  simDistanceVal: document.getElementById('sim-distance-val'),
  simOffsetX: document.getElementById('sim-offset-x'),
  simOffsetXVal: document.getElementById('sim-offset-x-val'),
  simPitch: document.getElementById('sim-pitch'),
  simPitchVal: document.getElementById('sim-pitch-val'),
  simRoll: document.getElementById('sim-roll'),
  simRollVal: document.getElementById('sim-roll-val'),
  simLighting: document.getElementById('sim-lighting'),
  simBlink: document.getElementById('sim-blink'),
  simHeadPole: document.getElementById('sim-head-pole'),
  simPasserby: document.getElementById('sim-passerby'),
  simStiff: document.getElementById('sim-stiff'),
  simSmile: document.getElementById('sim-smile'),

  // Bottom deck
  scenePills: Array.from(document.querySelectorAll('.scene-pill')),
  btnFocal1x: document.getElementById('btn-focal-1x'),
  btnFocal2x: document.getElementById('btn-focal-2x'),
  btnToggleAutoburst: document.getElementById('btn-toggle-autoburst'),
  btnToggleSmile: document.getElementById('btn-toggle-smile'),
  btnOpenVault: document.getElementById('btn-open-vault'),
  vaultMiniThumb: document.getElementById('vault-mini-thumb'),
  vaultCount: document.getElementById('vault-count'),
  vaultUnexportedPill: document.getElementById('vault-unexported-pill'),
  btnShutter: document.getElementById('btn-shutter'),
  btnSwitchSource: document.getElementById('btn-switch-source'),
  sourceSwitchIcon: document.getElementById('source-switch-icon'),
  sourceSwitchLabel: document.getElementById('source-switch-label'),

  // Startup modal
  startupModal: document.getElementById('startup-modal'),
  startupOfflineBar: document.getElementById('startup-offline-bar'),
  startupOfflineText: document.getElementById('startup-offline-text'),
  startupOfflinePct: document.getElementById('startup-offline-pct'),
  startupOfflineFill: document.getElementById('startup-offline-fill'),
  btnStartCamera: document.getElementById('btn-start-camera'),
  btnStartSim: document.getElementById('btn-start-sim'),
  btnOpenInstallFromStart: document.getElementById('btn-open-install-from-start'),

  // Post-burst bottom sheet
  postBurstSheet: document.getElementById('post-burst-sheet'),
  postBurstTitle: document.getElementById('post-burst-title'),
  postBurstGrid: document.getElementById('post-burst-grid'),
  btnClosePostBurst: document.getElementById('btn-close-post-burst'),
  btnShareAllBurst: document.getElementById('btn-share-all-burst'),
  btnShareBestBurst: document.getElementById('btn-share-best-burst'),

  // Vault modal
  vaultModal: document.getElementById('vault-modal'),
  vaultCountLabel: document.getElementById('vault-count-label'),
  vaultBatchPanel: document.getElementById('vault-batch-panel'),
  vaultUnexportedSummary: document.getElementById('vault-unexported-summary'),
  btnBatchExportBest: document.getElementById('btn-batch-export-best'),
  btnBatchExportAll: document.getElementById('btn-batch-export-all'),
  androidAutodlRow: document.getElementById('android-autodl-row'),
  btnToggleAndroidAutodl: document.getElementById('btn-toggle-android-autodl'),
  btnAndroidUseShare: document.getElementById('btn-android-use-share'),
  vaultSafetyNote: document.getElementById('vault-safety-note'),
  vaultList: document.getElementById('vault-list'),
  btnVaultClearExported: document.getElementById('btn-vault-clear-exported'),
  btnVaultClear: document.getElementById('btn-vault-clear'),
  btnCloseVault: document.getElementById('btn-close-vault'),

  // Lightbox modal
  lightboxModal: document.getElementById('lightbox-modal'),
  lightboxMeta: document.getElementById('lightbox-meta'),
  lightboxImg: document.getElementById('lightbox-img'),
  btnCloseLightbox: document.getElementById('btn-close-lightbox'),
  btnLightboxShare: document.getElementById('btn-lightbox-share'),
  btnLightboxDelete: document.getElementById('btn-lightbox-delete'),

  // Install modal
  installModal: document.getElementById('install-modal'),
  installEnvStatus: document.getElementById('install-env-status'),
  btnCloseInstall: document.getElementById('btn-close-install'),
  appUrlDisplay: document.getElementById('app-url-display'),
  btnCopyAppUrl: document.getElementById('btn-copy-app-url')
};

const ANDROID_AUTODL_KEY = 'ylt_android_autodl';

const imu = new ImuSensorController();
const cvEngine = new OnDeviceCvEngine();
const evaluator = new PhotographyCoachEvaluator();
const audio = new CantoneseAudioCoach();
const photoVault = new PhotoVault();
const hud = new ArHudRenderer(dom.arHudCanvas);
const simRenderer = new SimulationPreviewRenderer(dom.simCanvas);

const state = {
  mode: 'idle', // 'idle' | 'camera' | 'sim'
  sceneMode: 'fullbody',
  focalMode: '1x',
  hudMode: 'minimal', // 'minimal' | 'clean'
  coachHidden: false,
  autoBurstEnabled: true,
  requireSmile: false,
  skipLighting: false,
  audioMode: 'voice', // 'voice' | 'chime' | 'mute'
  calibrated: false,

  stream: null,
  videoTrack: null,
  hwZoomSupported: false,
  hwZoomMin: 1,
  hwZoomMax: 1,
  usingHardwareZoom2x: false,

  imuState: imu.getState(),
  lastCvResult: null,
  lastEvalResult: null,
  cvAnalyzing: false,
  cvReadyState: 'loading',
  offlineReady: false,

  rafId: null,
  lastCueId: null,
  wasAligned: false,
  lastHeartbeatMs: 0,
  isCapturingBurst: false,
  autoBurstCooldownUntil: 0,
  burstCountdownState: { active: false, shotIndex: 0, totalShots: 3 },

  latestBurstRecords: [],
  latestBurstFiles: [],
  latestBestFile: null,
  postBurstObjectUrls: [],
  vaultObjectUrls: [],
  miniThumbObjectUrl: null,
  preparedBatches: null,
  androidAutoDownload: false,
  androidUseShareSheet: false,
  isExporting: false,
  vaultBounceTimer: null,
  lightboxShot: null,
  lightboxObjectUrl: null,
  toastTimer: null
};

const captureCanvas = document.createElement('canvas');
const captureCtx = captureCanvas.getContext('2d');
const zoom2xCanvas = document.createElement('canvas');
const zoom2xCtx = zoom2xCanvas.getContext('2d');

function getCameraCvSource() {
  const video = dom.cameraVideo;
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  if (state.focalMode === '2x' && !state.usingHardwareZoom2x && zoom2xCtx) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const sw = Math.max(2, Math.round(vw * 0.5));
    const sh = Math.max(2, Math.round(vh * 0.5));
    const sx = Math.round((vw - sw) * 0.5);
    const sy = Math.round((vh - sh) * 0.5);
    const scale = Math.min(1, 720 / Math.max(sw, sh));
    const cw = Math.max(64, Math.round(sw * scale));
    const ch = Math.max(64, Math.round(sh * scale));
    if (zoom2xCanvas.width !== cw || zoom2xCanvas.height !== ch) {
      zoom2xCanvas.width = cw;
      zoom2xCanvas.height = ch;
    }
    zoom2xCtx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
    return zoom2xCanvas;
  }
  return video;
}

function showToast(message, durationMs = 2600) {
  if (!dom.toastBanner) return;
  clearTimeout(state.toastTimer);
  dom.toastBanner.textContent = message;
  dom.toastBanner.hidden = false;
  state.toastTimer = setTimeout(() => {
    dom.toastBanner.hidden = true;
  }, durationMs);
}

function isOverlayBlockingAutoCapture() {
  return (
    !dom.startupModal.hidden ||
    !dom.postBurstSheet.hidden ||
    !dom.vaultModal.hidden ||
    !dom.lightboxModal.hidden ||
    !dom.installModal.hidden
  );
}

function formatSignedDeg(deg) {
  const num = Number.isFinite(deg) ? deg : 0;
  const sign = num > 0.05 ? '+' : num < -0.05 ? '-' : '';
  return `${sign}${Math.abs(num).toFixed(1)}°`;
}

function getScenePreset(sceneMode) {
  return SCENE_PRESETS[sceneMode] || SCENE_PRESETS.fullbody || {
    pitchMin: 3,
    pitchMax: 8,
    suggestedFocal: '1x'
  };
}

function getIdealPitchForScene(sceneMode) {
  const preset = getScenePreset(sceneMode);
  const min = Number.isFinite(preset.pitchMin) ? preset.pitchMin : 3;
  const max = Number.isFinite(preset.pitchMax) ? preset.pitchMax : 8;
  return Number(((min + max) / 2).toFixed(1));
}

function updateOfflineUi({ state: cacheState, cachedCount, totalCount, label }) {
  const pct = totalCount > 0 ? Math.round((cachedCount / totalCount) * 100) : 0;
  const safePct = cacheState === 'ready' ? 100 : Math.max(8, pct);

  if (dom.startupOfflineBar) {
    dom.startupOfflineBar.dataset.state = cacheState;
  }
  if (dom.startupOfflineText) {
    dom.startupOfflineText.textContent = label || '正在檢查離線 AI 模型...';
  }
  if (dom.startupOfflinePct) {
    dom.startupOfflinePct.textContent = `${cacheState === 'ready' ? 100 : pct}%`;
  }
  if (dom.startupOfflineFill) {
    dom.startupOfflineFill.style.width = `${safePct}%`;
  }

  state.offlineReady = cacheState === 'ready';
  refreshTopBadge();
}

function refreshTopBadge() {
  if (!dom.offlineBadge) return;
  const cvStatus = cvEngine.getStatus?.() || {};
  const delegateTag = cvStatus.delegate && cvStatus.delegate !== 'NONE'
    ? ` · ${cvStatus.delegate}`
    : '';
  if (state.offlineReady) {
    dom.offlineBadge.dataset.state = 'ready';
    dom.offlineBadge.textContent = '✓ AI';
    dom.offlineBadge.title = `離線 AI 模型就緒${delegateTag}`;
  } else {
    dom.offlineBadge.dataset.state = 'checking';
    dom.offlineBadge.textContent = '⏳ AI';
    dom.offlineBadge.title = cvStatus.message || '正在檢查離線 AI 模型...';
  }
}

function updateAudioButtonUi() {
  const icons = {
    voice: '🎧',
    chime: '🔔',
    mute: '🔇'
  };
  const labels = {
    voice: '切換語音提示模式（目前：粵語）',
    chime: '切換語音提示模式（目前：提示音）',
    mute: '切換語音提示模式（目前：靜音）'
  };
  dom.btnAudioMode.textContent = icons[state.audioMode] || '🎧';
  dom.btnAudioMode.setAttribute('aria-label', labels[state.audioMode] || '切換語音提示模式');
  dom.btnAudioMode.title = labels[state.audioMode] || '切換語音提示模式';
  dom.btnAudioMode.classList.toggle('is-active', state.audioMode !== 'mute');
}

function applyHudMode(mode) {
  state.hudMode = mode === 'clean' ? 'clean' : 'minimal';
  hud.setHudMode?.(state.hudMode);

  if (state.hudMode === 'clean') {
    state.coachHidden = true;
    if (dom.coachCapsule) dom.coachCapsule.hidden = true;
    if (dom.btnHudMode) {
      dom.btnHudMode.textContent = '👁️ 淨畫面';
      dom.btnHudMode.classList.add('is-active');
      dom.btnHudMode.setAttribute('aria-pressed', 'true');
    }
  } else {
    state.coachHidden = false;
    if (dom.coachCapsule) dom.coachCapsule.hidden = false;
    if (dom.btnHudMode) {
      dom.btnHudMode.textContent = '👁️ 輔助';
      dom.btnHudMode.classList.remove('is-active');
      dom.btnHudMode.setAttribute('aria-pressed', 'false');
    }
  }

  resizeCanvases();
}

function syncSimControlsFromState() {
  const params = simRenderer.getParams?.() || {};
  const idealPitch = getIdealPitchForScene(state.sceneMode);

  if (Number.isFinite(params.distance)) {
    dom.simDistance.value = String(params.distance);
    dom.simDistanceVal.textContent = Number(params.distance).toFixed(2);
  }
  if (Number.isFinite(params.offsetX)) {
    dom.simOffsetX.value = String(params.offsetX);
    dom.simOffsetXVal.textContent = Number(params.offsetX).toFixed(2);
  }
  if (params.lighting) {
    dom.simLighting.value = params.lighting;
  }

  const currentPitch = Number.isFinite(state.imuState?.pitchDeg)
    ? state.imuState.pitchDeg
    : idealPitch;
  const currentRoll = Number.isFinite(state.imuState?.rollDeg)
    ? state.imuState.rollDeg
    : 0;

  dom.simPitch.value = String(currentPitch);
  dom.simPitchVal.textContent = formatSignedDeg(currentPitch);
  dom.simRoll.value = String(currentRoll);
  dom.simRollVal.textContent = `${currentRoll.toFixed(1)}°`;

  setToggleChipState(dom.simBlink, Boolean(params.blinkTest));
  setToggleChipState(dom.simHeadPole, Boolean(params.headPole));
  setToggleChipState(dom.simPasserby, Boolean(params.passerby));
  setToggleChipState(dom.simStiff, Boolean(params.stiffPose));
  setToggleChipState(dom.simSmile, params.smiling !== undefined ? Boolean(params.smiling) : true);
}

function setToggleChipState(button, active) {
  if (!button) return;
  button.classList.toggle('is-active', active);
  button.setAttribute('aria-pressed', active ? 'true' : 'false');
}

function resetSimToIdeal() {
  const idealPitch = getIdealPitchForScene(state.sceneMode);
  simRenderer.setParams({
    distance: 1.0,
    offsetX: 0.0,
    offsetY: 0.0,
    lighting: 'ok',
    blinkTest: false,
    headPole: false,
    passerby: false,
    stiffPose: false,
    smiling: true
  });
  imu.setSimulatedAngles({
    pitchDeg: idealPitch,
    rollDeg: 0,
    omegaRad: 0.01
  });
  state.imuState = imu.getState();
  state.skipLighting = false;
  evaluator.resetSession();
  syncSimControlsFromState();
  showToast(`已重設為「${getSceneDisplayName(state.sceneMode)}」達標角度 (${formatSignedDeg(idealPitch)})`);
}

function getSceneDisplayName(sceneMode) {
  const map = {
    fullbody: '全身顯高',
    street2x: '2x 街拍',
    cafe: 'Cafe 坐枱',
    night: '夜景人像'
  };
  return map[sceneMode] || sceneMode;
}

function applySceneMode(sceneMode, { autoAdjustFocal = true } = {}) {
  state.sceneMode = sceneMode;
  state.skipLighting = false;
  state.lastCueId = null;
  evaluator.resetSession();

  dom.scenePills.forEach((pill) => {
    const active = pill.dataset.scene === sceneMode;
    pill.classList.toggle('is-active', active);
    pill.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  if (autoAdjustFocal) {
    const preset = getScenePreset(sceneMode);
    const defaultFocal =
      preset.suggestedFocal || (sceneMode === 'street2x' ? '2x' : '1x');
    if (defaultFocal === '1x' || defaultFocal === '2x') {
      applyFocalMode(defaultFocal);
    }
  }

  if (state.mode === 'sim') {
    const idealPitch = getIdealPitchForScene(sceneMode);
    imu.setSimulatedAngles({
      pitchDeg: idealPitch,
      rollDeg: Number(dom.simRoll.value) || 0,
      omegaRad: 0.01
    });
    state.imuState = imu.getState();
    dom.simPitch.value = String(idealPitch);
    dom.simPitchVal.textContent = formatSignedDeg(idealPitch);
  }
}

async function applyFocalMode(focalMode) {
  state.focalMode = focalMode === '2x' ? '2x' : '1x';
  dom.btnFocal1x.classList.toggle('is-active', state.focalMode === '1x');
  dom.btnFocal2x.classList.toggle('is-active', state.focalMode === '2x');

  if (state.mode === 'camera' && state.videoTrack) {
    if (state.hwZoomSupported && state.hwZoomMax >= 2) {
      const targetZoom = state.focalMode === '2x' ? 2 : Math.max(1, state.hwZoomMin);
      try {
        await state.videoTrack.applyConstraints({
          advanced: [{ zoom: targetZoom }]
        });
        state.usingHardwareZoom2x = state.focalMode === '2x';
        dom.cameraVideo.style.transform = 'none';
        return;
      } catch (_) {
        state.usingHardwareZoom2x = false;
      }
    } else {
      state.usingHardwareZoom2x = false;
    }

    // Software lossless center-2x preview matching exact 2x capture crop
    dom.cameraVideo.style.transform =
      state.focalMode === '2x' ? 'scale(2)' : 'none';
    dom.cameraVideo.style.transformOrigin = 'center center';
  } else {
    state.usingHardwareZoom2x = false;
    dom.cameraVideo.style.transform = 'none';
  }
}

function stopCameraStream() {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
  }
  state.stream = null;
  state.videoTrack = null;
  state.hwZoomSupported = false;
  state.usingHardwareZoom2x = false;
  dom.cameraVideo.srcObject = null;
  dom.cameraVideo.style.transform = 'none';
}

function resizeCanvases() {
  const target = dom.viewfinderViewport || dom.stage;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  hud.resize(w, h);

  if (state.mode === 'sim') {
    const simTargetW = 720;
    const aspect = h / Math.max(1, w);
    const simTargetH = Math.max(720, Math.min(1440, Math.round(simTargetW * aspect)));
    if (dom.simCanvas.width !== simTargetW || dom.simCanvas.height !== simTargetH) {
      dom.simCanvas.width = simTargetW;
      dom.simCanvas.height = simTargetH;
    }
  }
}

function ensureRenderLoop() {
  if (state.rafId !== null) return;

  const tick = (timestampMs) => {
    state.rafId = requestAnimationFrame(tick);

    if (state.mode === 'idle') return;

    if (state.mode === 'sim') {
      state.lastCvResult = simRenderer.renderFrame(timestampMs, {
        sceneMode: state.sceneMode,
        focalMode: state.focalMode
      });
      state.imuState = imu.getState();
    } else if (state.mode === 'camera') {
      state.imuState = imu.getState();
      const cvSource = !state.cvAnalyzing ? getCameraCvSource() : null;
      if (cvSource) {
        try {
          const maybeRes = cvEngine.analyzeFrame(cvSource, {
            timestampMs,
            sceneMode: state.sceneMode,
            focalMode: state.focalMode,
            stage: state.lastEvalResult?.stage || 1,
            imuState: state.imuState,
            simState: null
          });
          if (maybeRes && typeof maybeRes.then === 'function') {
            state.cvAnalyzing = true;
            maybeRes
              .then((res) => {
                if (state.mode === 'camera' && res) state.lastCvResult = res;
              })
              .catch(() => {})
              .finally(() => {
                state.cvAnalyzing = false;
              });
          } else if (maybeRes) {
            state.lastCvResult = maybeRes;
          }
        } catch (_) {}
      }
    }

    const evalResult = evaluator.evaluate({
      cvResult: state.lastCvResult,
      imuState: state.imuState,
      sceneMode: state.sceneMode,
      focalMode: state.focalMode,
      requireSmile: state.requireSmile,
      skipLighting: state.skipLighting,
      timestampMs
    });
    state.lastEvalResult = evalResult;

    updateTelemetryAndCoachUi(evalResult, timestampMs);

    hud.render({
      imuState: state.imuState,
      cvResult: state.lastCvResult,
      evalResult,
      sceneMode: state.sceneMode,
      focalMode: state.focalMode,
      burstCountdownState: state.burstCountdownState
    });

    if (
      state.autoBurstEnabled &&
      evalResult.readyToBurst &&
      !state.isCapturingBurst &&
      !isOverlayBlockingAutoCapture() &&
      timestampMs > state.autoBurstCooldownUntil
    ) {
      captureBurstSequence(3);
    }
  };

  state.rafId = requestAnimationFrame(tick);
}

function updateTelemetryAndCoachUi(evalResult, timestampMs) {
  const pitch = state.imuState?.pitchDeg ?? 0;
  const roll = state.imuState?.rollDeg ?? 0;
  dom.pitchVal.textContent = formatSignedDeg(pitch);
  dom.rollVal.textContent = `${roll.toFixed(1)}°`;

  const aligned = Boolean(evalResult?.pitchOk && evalResult?.rollOk);
  dom.angleReadout.classList.toggle('is-aligned', aligned);

  const stage = evalResult?.stage || 1;
  dom.stageDots.forEach((dot, idx) => {
    const s = idx + 1;
    dot.classList.toggle('is-done', s < stage || (stage === 5 && evalResult?.readyToBurst));
    dot.classList.toggle('is-current', s === stage && !(stage === 5 && evalResult?.readyToBurst));
  });

  if (dom.stageLabel) {
    dom.stageLabel.textContent = evalResult?.stageLabel || `Stage ${stage}`;
  }

  const cue = evalResult?.activeCue || {};
  dom.coachCapsule.dataset.severity = cue.severity || 'warn';
  dom.coachCueText.textContent = cue.text || '微調取景中...';

  // Offer skip-lighting button whenever Stage 4 lighting alert is blocking progress
  dom.btnSkipLighting.hidden = !(stage === 4 && !state.skipLighting);

  dom.btnShutter.classList.toggle('is-ready', Boolean(evalResult?.readyToBurst));

  // Audio feedback (only when camera/sim is actively framing and modals closed)
  if (!state.isCapturingBurst && !isOverlayBlockingAutoCapture()) {
    if (aligned && !state.wasAligned) {
      audio.playAlignChime();
    }
    state.wasAligned = aligned;

    if (cue.id && cue.id !== state.lastCueId && cue.voiceText) {
      audio.speakCue(cue.voiceText);
      state.lastCueId = cue.id;
    }

    if (
      stage === 5 &&
      !evalResult.readyToBurst &&
      (evalResult.lockProgress || 0) > 0.25 &&
      timestampMs - state.lastHeartbeatMs > 460
    ) {
      state.lastHeartbeatMs = timestampMs;
      audio.playLockHeartbeat();
    }
  }
}

/**
 * Start Live Camera + IMU inside synchronous user tap gesture.
 */
async function startCameraMode() {
  // 1. Synchronous gesture unlocks first (CRITICAL for iOS Safari)
  audio.unlockInGesture();
  const imuPermPromise = imu
    .requestPermissionInGesture()
    .catch(() => false);

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    await imuPermPromise;
    showToast('此瀏覽器唔支援鏡頭 API，已切換為模擬預覽模式', 3200);
    startSimulationMode();
    return;
  }

  dom.btnStartCamera.disabled = true;
  dom.btnStartCamera.textContent = '正在啟動鏡頭與陀螺儀…';

  try {
    await imuPermPromise;

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 4032 },
        height: { ideal: 3024 }
      },
      audio: false
    });

    stopCameraStream();
    state.stream = stream;
    const [track] = stream.getVideoTracks();
    state.videoTrack = track || null;

    if (track && typeof track.getCapabilities === 'function') {
      const caps = track.getCapabilities();
      if (caps && caps.zoom && typeof caps.zoom.max === 'number') {
        state.hwZoomSupported = true;
        state.hwZoomMin = caps.zoom.min || 1;
        state.hwZoomMax = caps.zoom.max || 1;
      }
    }

    dom.cameraVideo.srcObject = stream;
    await dom.cameraVideo.play().catch(() => {});

    state.mode = 'camera';
    state.lastCvResult = null;
    state.lastEvalResult = null;
    state.lastCueId = null;
    state.wasAligned = false;
    cvEngine.resetState?.();
    evaluator.resetSession();

    dom.startupModal.hidden = true;
    dom.cameraVideo.hidden = false;
    dom.simCanvas.hidden = true;
    dom.simDrawer.hidden = true;

    dom.sourceSwitchIcon.textContent = '🖥️';
    dom.sourceSwitchLabel.textContent = '轉模擬試玩';

    imu.setSimulationMode(false);
    imu.start((imuState) => {
      state.imuState = imuState;
    });

    await applyFocalMode(state.focalMode);
    resizeCanvases();

    // Ensure on-device CV engine is initializing/ready
    cvEngine.init({
      onStatusChange: (status) => {
        state.cvReadyState = status?.state || 'loading';
        refreshTopBadge();
      }
    }).catch(() => {});

    ensureRenderLoop();
    showToast('鏡頭＋陀螺儀已就緒，請跟隨廣東話提示對準準星');
  } catch (err) {
    console.warn('[app] Camera start failed:', err);
    showToast('未取得鏡頭權限或無實體鏡頭，改為「模擬預覽模式」試玩', 3400);
    startSimulationMode();
  } finally {
    dom.btnStartCamera.disabled = false;
    dom.btnStartCamera.textContent = '📷 開始影相（授權鏡頭＋陀螺儀）';
  }
}

function startSimulationMode() {
  audio.unlockInGesture();
  stopCameraStream();

  state.mode = 'sim';
  state.lastCvResult = null;
  state.lastEvalResult = null;
  state.lastCueId = null;
  state.wasAligned = false;
  cvEngine.resetState?.();
  evaluator.resetSession();

  dom.startupModal.hidden = true;
  dom.cameraVideo.hidden = true;
  dom.simCanvas.hidden = false;
  dom.simDrawer.hidden = false;
  const collapseDrawer = window.innerWidth < 520;
  dom.simDrawer.classList.toggle('is-collapsed', collapseDrawer);
  dom.simDrawerChevron.textContent = collapseDrawer ? '▲' : '▼';

  dom.sourceSwitchIcon.textContent = '📷';
  dom.sourceSwitchLabel.textContent = '轉實體鏡頭';

  imu.setSimulationMode(true);
  resetSimToIdeal();
  imu.start((imuState) => {
    state.imuState = imuState;
  });

  resizeCanvases();
  ensureRenderLoop();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function triggerShutterFeedback(shotIndex, totalShots) {
  audio.playShutterSound(shotIndex, totalShots);
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(16);
    } catch (_) {}
  }
  dom.shutterFlash.classList.add('is-flashing');
  setTimeout(() => {
    dom.shutterFlash.classList.remove('is-flashing');
  }, 95);
}

async function captureSingleOriginalFrame(shotIndex) {
  const isSim = state.mode === 'sim';
  const sourceEl = isSim ? dom.simCanvas : dom.cameraVideo;
  const srcW = isSim ? dom.simCanvas.width : dom.cameraVideo.videoWidth;
  const srcH = isSim ? dom.simCanvas.height : dom.cameraVideo.videoHeight;

  if (!srcW || !srcH) {
    throw new Error('相機畫面尚未就緒');
  }

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  // Apply lossless 2x center crop when 2x is requested without hardware optical/sensor zoom
  if (!isSim && state.focalMode === '2x' && !state.usingHardwareZoom2x) {
    sw = Math.max(2, Math.round(srcW * 0.5));
    sh = Math.max(2, Math.round(srcH * 0.5));
    sx = Math.round((srcW - sw) * 0.5);
    sy = Math.round((srcH - sh) * 0.5);
  }

  captureCanvas.width = sw;
  captureCanvas.height = sh;
  captureCtx.imageSmoothingEnabled = true;
  captureCtx.imageSmoothingQuality = 'high';
  captureCtx.drawImage(sourceEl, sx, sy, sw, sh, 0, 0, sw, sh);

  const blob = await new Promise((resolve, reject) => {
    captureCanvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('相片編碼失敗'));
      },
      'image/jpeg',
      0.96
    );
  });

  // Sample per-shot eye-openness & quality
  let frameCv = state.lastCvResult;
  const ts = Date.now();
  if (isSim) {
    frameCv = simRenderer.renderFrame(performance.now(), {
      sceneMode: state.sceneMode,
      focalMode: state.focalMode
    });
  } else if (cvEngine && typeof cvEngine.analyzeFrame === 'function') {
    try {
      const cvSrc = getCameraCvSource() || dom.cameraVideo;
      const fresh = await Promise.resolve(
        cvEngine.analyzeFrame(cvSrc, {
          timestampMs: performance.now(),
          sceneMode: state.sceneMode,
          focalMode: state.focalMode,
          stage: 5,
          imuState: state.imuState,
          simState: null
        })
      );
      if (fresh) frameCv = fresh;
    } catch (_) {}
  }

  const ear = Number.isFinite(frameCv?.ear) ? frameCv.ear : null;
  const earBaseline = Number.isFinite(frameCv?.earBaseline) ? frameCv.earBaseline : 0.27;
  const isBlinking = Boolean(frameCv?.isBlinking);
  const smileScore = Number.isFinite(frameCv?.smileScore) ? frameCv.smileScore : 0;
  const baseEvalQuality = Number.isFinite(state.lastEvalResult?.qualityScore)
    ? state.lastEvalResult.qualityScore
    : 80;

  // Score prioritizes open eyes (no blink), wide EAR, smile, and overall composition score
  let qualityScore = baseEvalQuality;
  if (isBlinking) {
    qualityScore -= 45;
  } else if (ear !== null) {
    const earRatio = Math.min(1.35, ear / Math.max(0.15, earBaseline));
    qualityScore += Math.round(earRatio * 18);
  }
  qualityScore += Math.round(smileScore * 12);
  qualityScore = Math.max(0, Math.min(100, Math.round(qualityScore)));

  return {
    blob,
    width: sw,
    height: sh,
    ear,
    isBlinking,
    qualityScore,
    sceneMode: state.sceneMode,
    focalMode: state.focalMode,
    isBest: false,
    timestampMs: ts + shotIndex
  };
}

async function captureBurstSequence(totalShots = 3) {
  if (state.isCapturingBurst || state.mode === 'idle') return;
  state.isCapturingBurst = true;
  dom.btnShutter.classList.add('is-capturing');
  dom.burstStatusPill.hidden = false;

  const shots = [];
  try {
    for (let i = 0; i < totalShots; i += 1) {
      state.burstCountdownState = {
        active: true,
        shotIndex: i + 1,
        totalShots
      };
      dom.burstStatusText.textContent = `${totalShots} 連拍原圖中 ${i + 1}/${totalShots}`;
      triggerShutterFeedback(i + 1, totalShots);

      const shot = await captureSingleOriginalFrame(i);
      shots.push(shot);

      if (i < totalShots - 1) {
        await delay(260);
      }
    }

    // Mark highest eye-open / quality score shot as ★ 最佳開眼推薦
    let bestIdx = 0;
    let bestScore = -Infinity;
    shots.forEach((s, idx) => {
      const tieBreakScore = s.qualityScore + (s.ear ?? 0) * 10 - (s.isBlinking ? 100 : 0);
      if (tieBreakScore > bestScore) {
        bestScore = tieBreakScore;
        bestIdx = idx;
      }
    });
    if (shots[bestIdx]) {
      shots[bestIdx].isBest = true;
    }

    // Persist into IndexedDB and pre-build in-memory File[]
    const savedRecords = await photoVault.saveBurst(shots);
    state.latestBurstRecords = savedRecords;
    state.latestBurstFiles = savedRecords.map((r) => r.file);
    const bestRec = savedRecords.find((r) => r.isBest) || savedRecords[0];
    state.latestBestFile = bestRec ? bestRec.file : null;

    const env = getInstallEnvironment();
    if (state.androidAutoDownload && !env.isIOS) {
      const dlRes = await photoVault.shareFilesInGesture(
        savedRecords.map((r) => r.file),
        'YLT',
        { preferDirectDownload: true }
      );
      if (dlRes && (dlRes.status === 'downloaded' || dlRes.status === 'shared')) {
        await photoVault.markAsExported(savedRecords.map((r) => r.id));
        await refreshVaultBadge();
        animateShotToVault(bestRec);
        showToast(`✓ 已自動下載 ${shots.length} 張至手機 Downloads`, 2000);
      } else {
        await refreshVaultBadge();
        animateShotToVault(bestRec);
        showToast(
          `✓ 已暫存 ${shots.length} 張 · ★最佳 #${bestIdx + 1}（收工入相簿一鍵匯出）`,
          2000
        );
      }
    } else {
      await refreshVaultBadge();
      animateShotToVault(bestRec);
      showToast(
        `✓ 已暫存 ${shots.length} 張 · ★最佳 #${bestIdx + 1}（收工入相簿一鍵匯出）`,
        2000
      );
    }
  } catch (err) {
    console.error('[app] Burst capture failed:', err);
    showToast(`影相失敗：${err?.message || '請再試一次'}`);
  } finally {
    state.burstCountdownState = { active: false, shotIndex: 0, totalShots: 3 };
    dom.burstStatusPill.hidden = true;
    dom.btnShutter.classList.remove('is-capturing');
    state.isCapturingBurst = false;
    state.autoBurstCooldownUntil = performance.now() + 2600;
  }
}

function animateShotToVault(bestRecord) {
  if (!bestRecord || !bestRecord.blob || typeof document === 'undefined') return;
  const thumbRect = dom.vaultMiniThumb?.getBoundingClientRect();
  const vpRect = dom.viewfinderViewport?.getBoundingClientRect();

  const startX =
    vpRect && vpRect.width > 0 ? vpRect.left + vpRect.width * 0.5 : window.innerWidth * 0.5;
  const startY =
    vpRect && vpRect.height > 0 ? vpRect.bottom - 54 : window.innerHeight * 0.65;
  const endX =
    thumbRect && thumbRect.width > 0 ? thumbRect.left + thumbRect.width * 0.5 : 36;
  const endY =
    thumbRect && thumbRect.height > 0
      ? thumbRect.top + thumbRect.height * 0.5
      : window.innerHeight - 40;

  const flyUrl = URL.createObjectURL(bestRecord.blob);
  const flyImg = document.createElement('img');
  flyImg.className = 'shot-fly-thumb';
  flyImg.src = flyUrl;
  flyImg.alt = '';
  flyImg.setAttribute('aria-hidden', 'true');
  flyImg.style.left = `${Math.round(startX - 28)}px`;
  flyImg.style.top = `${Math.round(startY - 37)}px`;
  document.body.appendChild(flyImg);

  const dx = endX - startX;
  const dy = endY - startY;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      flyImg.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(0.42)`;
      flyImg.style.opacity = '0.2';
    });
  });

  let cleaned = false;
  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    flyImg.remove();
    URL.revokeObjectURL(flyUrl);
    if (dom.btnOpenVault) {
      clearTimeout(state.vaultBounceTimer);
      dom.btnOpenVault.classList.remove('is-bouncing');
      void dom.btnOpenVault.offsetWidth;
      dom.btnOpenVault.classList.add('is-bouncing');
      state.vaultBounceTimer = setTimeout(() => {
        dom.btnOpenVault?.classList.remove('is-bouncing');
      }, 300);
    }
  };

  flyImg.addEventListener('transitionend', finish, { once: true });
  setTimeout(finish, 360);
}

function loadAndroidPrefs() {
  try {
    const saved = localStorage.getItem(ANDROID_AUTODL_KEY);
    state.androidAutoDownload = saved === '1' || saved === 'true';
  } catch (_) {
    state.androidAutoDownload = false;
  }
}

function shouldPreferDirectDownload() {
  const env = getInstallEnvironment();
  return Boolean(env.isAndroid && !state.androidUseShareSheet);
}

function updateAndroidAutodlUi() {
  const env = getInstallEnvironment();
  if (dom.androidAutodlRow) {
    dom.androidAutodlRow.hidden = Boolean(env.isIOS);
  }
  if (dom.btnToggleAndroidAutodl) {
    dom.btnToggleAndroidAutodl.textContent = state.androidAutoDownload
      ? '⚡ 影完即刻自動下載落機：開'
      : '⚡ 影完即刻自動下載落機：關';
    dom.btnToggleAndroidAutodl.classList.toggle('is-active', state.androidAutoDownload);
    dom.btnToggleAndroidAutodl.setAttribute('aria-pressed', String(state.androidAutoDownload));
  }
  if (dom.btnAndroidUseShare) {
    dom.btnAndroidUseShare.textContent = state.androidUseShareSheet
      ? '改用系統分享選單：開'
      : '改用系統分享選單：關';
    dom.btnAndroidUseShare.classList.toggle('is-active', state.androidUseShareSheet);
    dom.btnAndroidUseShare.setAttribute('aria-pressed', String(state.androidUseShareSheet));
  }
}

function revokePostBurstUrls() {
  state.postBurstObjectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.postBurstObjectUrls = [];
}

function closePostBurstSheet() {
  dom.postBurstSheet.hidden = true;
  revokePostBurstUrls();
  state.autoBurstCooldownUntil = performance.now() + 2600;
  evaluator.resetSession();
}

function handleShareResult(res) {
  if (!res) return;
  if (res.status === 'shared') {
    showToast(`✓ 已送出 ${res.count} 張原圖至系統相簿選單`);
  } else if (res.status === 'downloaded') {
    showToast(`✓ 已下載 ${res.count} 張原圖（可於手機相簿／Downloads 查看）`);
  } else if (res.status === 'cancelled') {
    showToast('已取消匯出，相片仍安全保留於本機相簿');
  }
}

async function handleExportPromise(resPromise, exportedIds) {
  try {
    const res = await resPromise;
    if (!res) return;
    if (res.status === 'shared' || res.status === 'downloaded') {
      if (Array.isArray(exportedIds) && exportedIds.length > 0) {
        await photoVault.markAsExported(exportedIds);
      }
      if (
        state.lightboxShot &&
        Array.isArray(exportedIds) &&
        exportedIds.includes(state.lightboxShot.id)
      ) {
        state.lightboxShot.exportedToAlbum = true;
      }
      handleShareResult(res);
      await refreshVaultBadge();
      if (!dom.vaultModal.hidden) {
        await renderVaultList();
      }
    } else {
      handleShareResult(res);
    }
  } catch (err) {
    console.warn('[app] export failed:', err);
    showToast('匯出過程出現異常，相片仍安全保留於本機相簿');
  } finally {
    state.isExporting = false;
  }
}

function updateVaultBadgeDisplay({ totalCount = 0, unexportedCount = 0 } = {}) {
  if (dom.vaultCount) {
    dom.vaultCount.textContent = String(totalCount);
  }
  if (dom.vaultUnexportedPill) {
    dom.vaultUnexportedPill.textContent = `未存 ${unexportedCount}`;
    dom.vaultUnexportedPill.hidden = unexportedCount <= 0;
  }
}

async function refreshVaultBadge() {
  try {
    const summary = await photoVault.getVaultSummary();
    updateVaultBadgeDisplay(summary);

    if (state.miniThumbObjectUrl) {
      URL.revokeObjectURL(state.miniThumbObjectUrl);
      state.miniThumbObjectUrl = null;
    } else {
      const oldImg = dom.vaultMiniThumb?.querySelector('img');
      if (oldImg && oldImg.src.startsWith('blob:')) {
        URL.revokeObjectURL(oldImg.src);
      }
    }

    if (summary.latestBlob) {
      const previewUrl = URL.createObjectURL(summary.latestBlob);
      state.miniThumbObjectUrl = previewUrl;
      dom.vaultMiniThumb.innerHTML = '';
      const img = document.createElement('img');
      img.src = previewUrl;
      img.alt = '最新相片';
      dom.vaultMiniThumb.appendChild(img);
    } else if (dom.vaultMiniThumb) {
      dom.vaultMiniThumb.textContent = '🖼️';
    }
  } catch (err) {
    console.warn('[app] refreshVaultBadge error:', err);
  }
}

function revokeVaultUrls() {
  state.vaultObjectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.vaultObjectUrls = [];
}

async function openVaultModal() {
  dom.vaultModal.hidden = false;
  updateAndroidAutodlUi();
  await renderVaultList();
}

function closeVaultModal() {
  dom.vaultModal.hidden = true;
  revokeVaultUrls();
  state.preparedBatches = null;
  photoVault.releaseFileCache?.();
}

function updateVaultBatchPanel(batches) {
  const totalCount = batches?.totalCount ?? 0;
  const unexportedCount = batches?.unexportedCount ?? 0;
  const unexportedBestCount = batches?.unexportedBestCount ?? 0;
  const exportedCount = batches?.exportedCount ?? 0;
  const bestBatch = batches?.bestBatch || {
    files: [],
    ids: [],
    batchCount: 0,
    totalPending: 0
  };
  const allBatch = batches?.allUnexportedBatch || {
    files: [],
    ids: [],
    batchCount: 0,
    totalPending: 0
  };

  updateVaultBadgeDisplay({ totalCount, unexportedCount });

  if (dom.vaultCountLabel) {
    dom.vaultCountLabel.textContent = `共 ${totalCount} 張原圖（100% 僅存於此裝置）`;
  }

  if (dom.vaultUnexportedSummary) {
    if (totalCount === 0) {
      dom.vaultUnexportedSummary.textContent = '尚未拍攝相片（連拍原圖會自動暫存於此）';
      dom.vaultUnexportedSummary.dataset.state = 'empty';
    } else if (unexportedCount > 0) {
      dom.vaultUnexportedSummary.textContent = `尚有 ${unexportedCount} 張原圖未存入系統相簿（含 ${unexportedBestCount} 張 ★ 最佳開眼推薦）`;
      dom.vaultUnexportedSummary.dataset.state = 'pending';
    } else {
      dom.vaultUnexportedSummary.textContent = '✓ 全部原圖已存入系統相簿';
      dom.vaultUnexportedSummary.dataset.state = 'done';
    }
  }

  if (dom.btnBatchExportBest) {
    if (bestBatch.totalPending === 0) {
      dom.btnBatchExportBest.hidden = true;
      dom.btnBatchExportBest.disabled = true;
    } else {
      dom.btnBatchExportBest.hidden = false;
      dom.btnBatchExportBest.disabled = false;
      dom.btnBatchExportBest.textContent =
        bestBatch.totalPending > bestBatch.batchCount
          ? `★ 存入最佳相・第 1 批（${bestBatch.batchCount}/${bestBatch.totalPending} 張）`
          : `★ 一鍵存入全部最佳相（${bestBatch.batchCount} 張）`;
    }
  }

  if (dom.btnBatchExportAll) {
    if (allBatch.totalPending === 0) {
      dom.btnBatchExportAll.hidden = true;
      dom.btnBatchExportAll.disabled = true;
    } else {
      dom.btnBatchExportAll.hidden = false;
      dom.btnBatchExportAll.disabled = false;
      dom.btnBatchExportAll.textContent =
        allBatch.totalPending > allBatch.batchCount
          ? `📥 批次存入全部未存原圖・第 1 批（${allBatch.batchCount}/${allBatch.totalPending} 張）`
          : `📥 批次存入全部未存原圖（${allBatch.batchCount} 張）`;
    }
  }

  if (dom.btnVaultClearExported) {
    dom.btnVaultClearExported.disabled = exportedCount === 0;
  }
  if (dom.btnVaultClear) {
    dom.btnVaultClear.disabled = totalCount === 0;
  }
}

async function renderVaultList() {
  revokeVaultUrls();
  const batches = await photoVault.prepareExportBatches();
  state.preparedBatches = batches;
  updateVaultBatchPanel(batches);
  updateAndroidAutodlUi();

  const records = await photoVault.listAll();
  dom.vaultList.innerHTML = '';

  if (records.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'vault-empty';
    empty.textContent = '暫時未有本機相片。影一組 3 連拍試吓啦！';
    dom.vaultList.appendChild(empty);
    return;
  }

  // Group by burstId preserving newest-first order
  const groups = [];
  const groupMap = new Map();
  for (const rec of records) {
    const key = rec.burstId || `single_${rec.id}`;
    if (!groupMap.has(key)) {
      const g = { key, items: [] };
      groupMap.set(key, g);
      groups.push(g);
    }
    groupMap.get(key).items.push(rec);
  }

  groups.forEach((group) => {
    const first = group.items[0];
    const timeStr = new Date(first.timestampMs || Date.now()).toLocaleString('zh-HK', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    const card = document.createElement('div');
    card.className = 'vault-group';

    const head = document.createElement('div');
    head.className = 'vault-group-head';

    const info = document.createElement('span');
    info.textContent = `${timeStr} · ${getSceneDisplayName(first.sceneMode)} ${first.focalMode || '1x'}`;
    head.appendChild(info);

    // Pre-extract File[] and IDs in memory BEFORE tap handler so iOS share is 100% synchronous
    const groupFiles = group.items.map((item) => item.file);
    const groupIds = group.items.map((item) => item.id);
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'vault-group-export';
    exportBtn.textContent = `📥 匯出此組 (${groupFiles.length})`;
    exportBtn.addEventListener('click', () => {
      if (state.isExporting) return;
      state.isExporting = true;
      const resPromise = photoVault.shareFilesInGesture(
        groupFiles,
        'ying-leng-tai-group',
        { preferDirectDownload: shouldPreferDirectDownload() }
      );
      handleExportPromise(resPromise, groupIds);
    });
    head.appendChild(exportBtn);
    card.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'vault-thumbs';

    group.items.forEach((shot) => {
      const thumbUrl = URL.createObjectURL(shot.blob);
      state.vaultObjectUrls.push(thumbUrl);

      const item = document.createElement('div');
      item.className = `vault-item${shot.isBest ? ' is-best' : ''}${shot.exportedToAlbum === true ? ' is-exported' : ''}`;

      const img = document.createElement('img');
      img.src = thumbUrl;
      img.alt = shot.filename || '本機原圖';
      img.addEventListener('click', () => openLightbox(shot));
      item.appendChild(img);

      if (shot.isBest) {
        const star = document.createElement('span');
        star.className = 'vault-item-star';
        star.textContent = '★ 最佳';
        item.appendChild(star);
      }

      if (shot.exportedToAlbum === true) {
        const exportedBadge = document.createElement('span');
        exportedBadge.className = 'vault-item-exported';
        exportedBadge.textContent = '✓ 已存';
        item.appendChild(exportedBadge);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'vault-item-del';
      delBtn.setAttribute('aria-label', '刪除此相片');
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await photoVault.deleteById(shot.id);
        await refreshVaultBadge();
        await renderVaultList();
      });
      item.appendChild(delBtn);

      grid.appendChild(item);
    });

    card.appendChild(grid);
    dom.vaultList.appendChild(card);
  });
}

function openLightbox(shot) {
  if (state.lightboxObjectUrl) {
    URL.revokeObjectURL(state.lightboxObjectUrl);
    state.lightboxObjectUrl = null;
  }
  state.lightboxShot = shot;
  const url = URL.createObjectURL(shot.blob);
  state.lightboxObjectUrl = url;
  dom.lightboxImg.src = url;
  dom.lightboxMeta.textContent = `${getSceneDisplayName(shot.sceneMode)} · ${shot.focalMode || '1x'} · ${shot.width}×${shot.height} · 評分 ${shot.qualityScore}`;
  dom.lightboxModal.hidden = false;
}

function closeLightbox() {
  dom.lightboxModal.hidden = true;
  state.lightboxShot = null;
  if (state.lightboxObjectUrl) {
    URL.revokeObjectURL(state.lightboxObjectUrl);
    state.lightboxObjectUrl = null;
  }
  dom.lightboxImg.src = '';
}

function openInstallModal() {
  const env = getInstallEnvironment();
  if (dom.appUrlDisplay) {
    dom.appUrlDisplay.textContent = env.appUrl || APP_URL_FALLBACK;
  }
  if (dom.installEnvStatus) {
    if (env.isStandalone) {
      dom.installEnvStatus.textContent = '✓ 你已從主畫面 App 模式開啟，離線即開即影';
    } else if (env.isIOS && env.isSafari) {
      dom.installEnvStatus.textContent = '偵測到 iPhone Safari：按下方第 2 步「分享 → 加至主畫面」即可';
    } else if (env.isIOS) {
      dom.installEnvStatus.textContent = '偵測到 iPhone 非 Safari 瀏覽器：請先改用 Safari 開啟本頁';
    } else {
      dom.installEnvStatus.textContent = '可用 iPhone 相機掃描下方 QR Code，或複製網址到 Safari 開啟';
    }
  }
  dom.installModal.hidden = false;
}

function wireEvents() {
  window.addEventListener('resize', resizeCanvases);
  window.addEventListener('orientationchange', () => setTimeout(resizeCanvases, 120));

  // Startup Modal actions
  dom.btnStartCamera.addEventListener('click', () => {
    startCameraMode();
  });
  dom.btnStartSim.addEventListener('click', () => {
    startSimulationMode();
  });
  dom.btnOpenInstallFromStart.addEventListener('click', openInstallModal);

  // Top Bar actions
  if (dom.btnHudMode) {
    dom.btnHudMode.addEventListener('click', () => {
      if (state.hudMode === 'minimal' && state.coachHidden) {
        applyHudMode('minimal');
        return;
      }
      applyHudMode(state.hudMode === 'minimal' ? 'clean' : 'minimal');
    });
  }

  dom.btnAudioMode.addEventListener('click', () => {
    audio.unlockInGesture();
    const order = ['voice', 'chime', 'mute'];
    const next = order[(order.indexOf(state.audioMode) + 1) % order.length];
    state.audioMode = next;
    audio.setMode(next);
    updateAudioButtonUi();
    if (next === 'voice') {
      audio.speakCue('已開啟廣東話實時指引', { force: true });
    } else if (next === 'chime') {
      audio.playAlignChime();
    }
  });

  dom.btnCalibrateZero.addEventListener('click', () => {
    if (!state.calibrated) {
      imu.calibrateZero();
      state.calibrated = true;
      dom.btnCalibrateZero.classList.add('is-active');
      dom.btnCalibrateZero.setAttribute('aria-pressed', 'true');
      dom.btnCalibrateZero.title = '已校零（再按重設為出廠水平基準）';
      showToast('已把目前握持角度設為 0° 水平參考（再按重設）');
    } else {
      imu.resetCalibration();
      state.calibrated = false;
      dom.btnCalibrateZero.classList.remove('is-active');
      dom.btnCalibrateZero.setAttribute('aria-pressed', 'false');
      dom.btnCalibrateZero.title = '水平與仰角零點校正';
      showToast('已重設為出廠水平基準');
    }
  });

  dom.btnInstallGuide.addEventListener('click', openInstallModal);
  dom.btnCloseInstall.addEventListener('click', () => {
    dom.installModal.hidden = true;
  });

  dom.btnCopyAppUrl.addEventListener('click', async () => {
    const url = (getInstallEnvironment().appUrl || APP_URL_FALLBACK).trim();
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(url);
        showToast('✓ 已複製網址，請貼到 iPhone Safari 開啟');
        return;
      }
    } catch (_) {}
    showToast(`請手動複製：${url}`, 3500);
  });

  // Guidance capsule skip-lighting & hide controls
  dom.btnSkipLighting.addEventListener('click', () => {
    state.skipLighting = true;
    dom.btnSkipLighting.hidden = true;
    showToast('已略過光線警告，繼續對準開眼與穩定鎖');
  });

  if (dom.btnHideCoach) {
    dom.btnHideCoach.addEventListener('click', () => {
      state.coachHidden = true;
      if (dom.coachCapsule) dom.coachCapsule.hidden = true;
      resizeCanvases();
      showToast('已隱藏構圖提示列，再按頂部 👁️ 即可喚回', 2000);
    });
  }

  // Scene & Focal controls
  dom.scenePills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const scene = pill.dataset.scene;
      if (scene) applySceneMode(scene, { autoAdjustFocal: true });
    });
  });

  dom.btnFocal1x.addEventListener('click', () => applyFocalMode('1x'));
  dom.btnFocal2x.addEventListener('click', () => applyFocalMode('2x'));

  dom.btnToggleAutoburst.addEventListener('click', () => {
    state.autoBurstEnabled = !state.autoBurstEnabled;
    dom.btnToggleAutoburst.classList.toggle('is-active', state.autoBurstEnabled);
    dom.btnToggleAutoburst.setAttribute('aria-pressed', String(state.autoBurstEnabled));
    dom.btnToggleAutoburst.textContent = state.autoBurstEnabled
      ? '自動3連拍：開'
      : '自動3連拍：關';
  });

  dom.btnToggleSmile.addEventListener('click', () => {
    state.requireSmile = !state.requireSmile;
    dom.btnToggleSmile.classList.toggle('is-active', state.requireSmile);
    dom.btnToggleSmile.setAttribute('aria-pressed', String(state.requireSmile));
    dom.btnToggleSmile.textContent = state.requireSmile ? '微笑鎖：開' : '微笑鎖：關';
  });

  // Manual shutter (fires 3-shot burst if autoBurst is on, or 1-shot if autoBurst is off?
  // Note: manual tap on pro shutter fires 3-burst when autoBurstEnabled is true, or single shot if off;
  // wait: let's always trigger 3-burst when autoBurstEnabled, and 1-shot when off so user controls burst!)
  dom.btnShutter.addEventListener('click', () => {
    audio.unlockInGesture();
    const count = state.autoBurstEnabled ? 3 : 1;
    captureBurstSequence(count);
  });

  // Switch source between Simulation and Live Camera
  dom.btnSwitchSource.addEventListener('click', () => {
    if (state.mode === 'sim') {
      startCameraMode();
    } else {
      startSimulationMode();
    }
  });

  // Simulation Drawer Controls
  dom.btnToggleSimDrawer.addEventListener('click', () => {
    const collapsed = dom.simDrawer.classList.toggle('is-collapsed');
    dom.simDrawerChevron.textContent = collapsed ? '▲' : '▼';
  });

  dom.btnSimResetIdeal.addEventListener('click', resetSimToIdeal);

  dom.simDistance.addEventListener('input', () => {
    const val = parseFloat(dom.simDistance.value);
    dom.simDistanceVal.textContent = val.toFixed(2);
    simRenderer.setParams({ distance: val });
  });

  dom.simOffsetX.addEventListener('input', () => {
    const val = parseFloat(dom.simOffsetX.value);
    dom.simOffsetXVal.textContent = val.toFixed(2);
    simRenderer.setParams({ offsetX: val });
  });

  dom.simPitch.addEventListener('input', () => {
    const val = parseFloat(dom.simPitch.value);
    dom.simPitchVal.textContent = formatSignedDeg(val);
    imu.setSimulatedAngles({
      pitchDeg: val,
      rollDeg: parseFloat(dom.simRoll.value) || 0,
      omegaRad: 0.01
    });
  });

  dom.simRoll.addEventListener('input', () => {
    const val = parseFloat(dom.simRoll.value);
    dom.simRollVal.textContent = `${val.toFixed(1)}°`;
    imu.setSimulatedAngles({
      pitchDeg: parseFloat(dom.simPitch.value) || 0,
      rollDeg: val,
      omegaRad: 0.01
    });
  });

  dom.simLighting.addEventListener('change', () => {
    state.skipLighting = false;
    simRenderer.setParams({ lighting: dom.simLighting.value });
  });

  const bindSimToggle = (btn, paramKey) => {
    btn.addEventListener('click', () => {
      const current = btn.getAttribute('aria-pressed') === 'true';
      const next = !current;
      setToggleChipState(btn, next);
      simRenderer.setParams({ [paramKey]: next });
    });
  };
  bindSimToggle(dom.simBlink, 'blinkTest');
  bindSimToggle(dom.simHeadPole, 'headPole');
  bindSimToggle(dom.simPasserby, 'passerby');
  bindSimToggle(dom.simStiff, 'stiffPose');
  bindSimToggle(dom.simSmile, 'smiling');

  // Post-burst sheet actions (SYNCHRONOUS gesture invocation, ZERO awaits!)
  dom.btnClosePostBurst.addEventListener('click', closePostBurstSheet);
  dom.btnShareAllBurst.addEventListener('click', () => {
    if (state.isExporting) return;
    state.isExporting = true;
    const exportedIds = state.latestBurstRecords.map((r) => r.id);
    const resPromise = photoVault.shareFilesInGesture(
      state.latestBurstFiles,
      'ying-leng-tai-burst',
      { preferDirectDownload: shouldPreferDirectDownload() }
    );
    handleExportPromise(resPromise, exportedIds);
  });
  dom.btnShareBestBurst.addEventListener('click', () => {
    if (state.isExporting || !state.latestBestFile) return;
    state.isExporting = true;
    const bestRec =
      state.latestBurstRecords.find((r) => r.isBest) || state.latestBurstRecords[0];
    const resPromise = photoVault.shareFilesInGesture(
      [state.latestBestFile],
      'ying-leng-tai-best',
      { preferDirectDownload: shouldPreferDirectDownload() }
    );
    handleExportPromise(resPromise, bestRec?.id != null ? [bestRec.id] : []);
  });

  // Vault Modal & Batch Export Center (SYNCHRONOUS gesture invocation, ZERO awaits!)
  dom.btnOpenVault.addEventListener('click', openVaultModal);
  dom.btnCloseVault.addEventListener('click', closeVaultModal);

  dom.btnBatchExportBest?.addEventListener('click', () => {
    if (state.isExporting) return;
    const batch = state.preparedBatches?.bestBatch;
    if (!batch || !Array.isArray(batch.files) || batch.files.length === 0) return;
    state.isExporting = true;
    const exportedIds = [...batch.ids];
    const resPromise = photoVault.shareFilesInGesture(
      batch.files,
      'YLT_BEST',
      { preferDirectDownload: shouldPreferDirectDownload() }
    );
    handleExportPromise(resPromise, exportedIds);
  });

  dom.btnBatchExportAll?.addEventListener('click', () => {
    if (state.isExporting) return;
    const batch = state.preparedBatches?.allUnexportedBatch;
    if (!batch || !Array.isArray(batch.files) || batch.files.length === 0) return;
    state.isExporting = true;
    const exportedIds = [...batch.ids];
    const resPromise = photoVault.shareFilesInGesture(
      batch.files,
      'YLT_BATCH',
      { preferDirectDownload: shouldPreferDirectDownload() }
    );
    handleExportPromise(resPromise, exportedIds);
  });

  dom.btnToggleAndroidAutodl?.addEventListener('click', () => {
    state.androidAutoDownload = !state.androidAutoDownload;
    try {
      localStorage.setItem(ANDROID_AUTODL_KEY, state.androidAutoDownload ? '1' : '0');
    } catch (_) {}
    updateAndroidAutodlUi();
    showToast(
      state.androidAutoDownload
        ? '已開啟：連拍完成會自動下載原圖至手機 Downloads'
        : '已關閉：連拍原圖會先暫存本機相簿，收工再一鍵匯出'
    );
  });

  dom.btnAndroidUseShare?.addEventListener('click', () => {
    state.androidUseShareSheet = !state.androidUseShareSheet;
    updateAndroidAutodlUi();
    showToast(
      state.androidUseShareSheet
        ? '已改用系統分享選單進行批次／單組匯出'
        : '已設為直接下載至手機 Downloads（免彈分享選單）'
    );
  });

  dom.btnVaultClearExported?.addEventListener('click', async () => {
    const res = await photoVault.clearExportedOnly();
    await refreshVaultBadge();
    await renderVaultList();
    if (res.deletedCount > 0) {
      showToast(`✓ 已清理 ${res.deletedCount} 張已存相片（保留 ${res.remainingCount} 張未存）`);
    } else {
      showToast('目前沒有已存入系統相簿的相片可清理');
    }
  });

  dom.btnVaultClear.addEventListener('click', async () => {
    const summary = await photoVault.getVaultSummary();
    if (summary.totalCount === 0) return;
    if (summary.unexportedCount > 0) {
      const confirmed = window.confirm(
        `尚有 ${summary.unexportedCount} 張原圖未存入系統相簿！清空全部將會永久刪除所有相片，確定要繼續嗎？`
      );
      if (!confirmed) return;
    }
    await photoVault.clearAll();
    state.preparedBatches = null;
    await refreshVaultBadge();
    await renderVaultList();
    showToast('已清空本機相簿');
  });

  // Lightbox Modal (SYNCHRONOUS share in gesture!)
  dom.btnCloseLightbox.addEventListener('click', closeLightbox);
  dom.btnLightboxShare.addEventListener('click', () => {
    if (state.isExporting || !state.lightboxShot?.file) return;
    state.isExporting = true;
    const exportedId = state.lightboxShot.id;
    const resPromise = photoVault.shareFilesInGesture(
      [state.lightboxShot.file],
      'ying-leng-tai-photo',
      { preferDirectDownload: shouldPreferDirectDownload() }
    );
    handleExportPromise(resPromise, exportedId != null ? [exportedId] : []);
  });
  dom.btnLightboxDelete.addEventListener('click', async () => {
    if (!state.lightboxShot) return;
    const id = state.lightboxShot.id;
    closeLightbox();
    await photoVault.deleteById(id);
    await refreshVaultBadge();
    await renderVaultList();
    showToast('已刪除相片');
  });
}

async function boot() {
  loadAndroidPrefs();
  wireEvents();
  updateAndroidAutodlUi();
  if (getInstallEnvironment().isStandalone && dom.btnInstallGuide) {
    dom.btnInstallGuide.hidden = true;
  }
  updateAudioButtonUi();
  applyHudMode('minimal');
  applySceneMode('fullbody', { autoAdjustFocal: false });
  resizeCanvases();

  // Initialize IndexedDB PhotoVault and count
  try {
    await photoVault.init();
    await refreshVaultBadge();
  } catch (err) {
    console.warn('[app] PhotoVault init warning:', err);
  }

  // Register Service Worker & warm offline AI models
  initPwaAndOffline({
    onOfflineStatus: updateOfflineUi
  }).catch((err) => {
    console.warn('[app] initPwaAndOffline warning:', err);
  });

  // Pre-warm OnDeviceCvEngine gently after first paint
  setTimeout(() => {
    cvEngine
      .init({
        onStatusChange: (status) => {
          state.cvReadyState = status?.state || 'loading';
          refreshTopBadge();
        }
      })
      .catch(() => {});
  }, 150);
}

boot();
