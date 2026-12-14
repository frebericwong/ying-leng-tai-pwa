/**
 * ImuSensorController: Zero-Gimbal-Lock 3D Gravity Vector + Gyroscope Stability Controller.
 *
 * Uses DeviceMotion (accelerationIncludingGravity + rotationRate) as primary source
 * with 3D-vector-converted DeviceOrientation fallback so upright ~90° portrait shooting
 * never suffers Euler Gimbal Lock jumps.
 *
 * Angle conventions:
 * - +pitchDeg: camera tilted upward (微仰 / low-angle shot)
 * - -pitchDeg: camera tilted downward (微俯 / cafe top-down shot)
 * -  rollDeg:  clockwise horizon tilt in degrees
 * -  omegaRad: angular velocity magnitude in rad/s (EMA alpha = 0.25)
 * -  isStable: omegaRad < 0.045 sustained continuously for >= 300ms
 */

const EMA_ALPHA = 0.25;
const STABILITY_OMEGA_THRESHOLD_RAD = 0.045;
const STABILITY_HOLD_MS = 300;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round2(val) {
  return Math.round(val * 100) / 100;
}

function detectInitialGravitySign() {
  if (typeof navigator === 'undefined') return 1;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  return isIOS ? -1 : 1;
}

export class ImuSensorController {
  constructor() {
    const hasWindow = typeof window !== 'undefined';
    const hasMotion = hasWindow && 'DeviceMotionEvent' in window;
    const hasOrientation = hasWindow && 'DeviceOrientationEvent' in window;

    this._supported = Boolean(hasMotion || hasOrientation);
    this._needsExplicitPermission =
      hasWindow &&
      ((hasMotion && typeof window.DeviceMotionEvent?.requestPermission === 'function') ||
        (hasOrientation && typeof window.DeviceOrientationEvent?.requestPermission === 'function'));

    this._permissionGranted = this._supported && !this._needsExplicitPermission;
    this._started = false;
    this._simulated = false;
    this._onUpdate = null;

    this._gravitySign = detectInitialGravitySign();
    this._calibratedOffsetDeg = 0;
    this._rawPitchDeg = 0;
    this._rawRollDeg = 0;
    this._simOmegaRad = 0;

    // EMA state for 3D upward vector & angular velocity
    this._filteredUp = null; // { x, y, z }
    this._prevUnitUp = null;
    this._prevMotionSampleMs = null;
    this._lastMotionValidMs = 0;
    this._lastOrientationBeta = null;
    this._filteredOmegaRad = 0;

    // Stability dwell tracker
    this._stableSinceMs = null;
    this._simStabilityTimer = null;

    this._state = {
      pitchDeg: 0,
      rollDeg: 0,
      omegaRad: 0,
      isStable: false,
      calibratedOffsetDeg: 0,
      simulated: false,
      supported: this._supported,
      permissionGranted: this._permissionGranted
    };

    this._handleDeviceMotion = this._handleDeviceMotion.bind(this);
    this._handleDeviceOrientation = this._handleDeviceOrientation.bind(this);
  }

  /**
   * Must be called synchronously at the top of a user tap/click handler on iOS 13+.
   * Both requestPermission() calls are initiated before awaiting.
   */
  async requestPermissionInGesture() {
    if (typeof window === 'undefined' || !this._supported) {
      this._permissionGranted = false;
      this._syncStateFields();
      return false;
    }

    const orientationHasReq =
      typeof window.DeviceOrientationEvent?.requestPermission === 'function';
    const motionHasReq =
      typeof window.DeviceMotionEvent?.requestPermission === 'function';

    if (!orientationHasReq && !motionHasReq) {
      this._permissionGranted = true;
      this._syncStateFields();
      return true;
    }

    let orientationPromise = Promise.resolve('granted');
    let motionPromise = Promise.resolve('granted');

    try {
      if (orientationHasReq) {
        orientationPromise = window.DeviceOrientationEvent.requestPermission();
      }
      if (motionHasReq) {
        motionPromise = window.DeviceMotionEvent.requestPermission();
      }
    } catch {
      this._permissionGranted = false;
      this._syncStateFields();
      return false;
    }

    const results = await Promise.allSettled([orientationPromise, motionPromise]);
    const anyGranted = results.some(
      (res) => res.status === 'fulfilled' && res.value === 'granted'
    );

    this._permissionGranted = anyGranted;
    this._syncStateFields();
    this._emit();
    return this._permissionGranted;
  }

  start(onUpdate) {
    this._onUpdate = typeof onUpdate === 'function' ? onUpdate : null;
    if (this._started) {
      this._emit();
      return;
    }
    this._started = true;

    if (typeof window !== 'undefined' && this._supported) {
      window.addEventListener('devicemotion', this._handleDeviceMotion, { passive: true });
      window.addEventListener('deviceorientation', this._handleDeviceOrientation, {
        passive: true
      });
    }

    this._emit();
  }

  stop() {
    this._started = false;
    if (this._simStabilityTimer !== null) {
      clearTimeout(this._simStabilityTimer);
      this._simStabilityTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('devicemotion', this._handleDeviceMotion);
      window.removeEventListener('deviceorientation', this._handleDeviceOrientation);
    }
  }

  calibrateZero() {
    this._calibratedOffsetDeg = round2(this._rawPitchDeg);
    this._syncStateFields();
    this._emit();
  }

  resetCalibration() {
    this._calibratedOffsetDeg = 0;
    this._syncStateFields();
    this._emit();
  }

  setSimulationMode(enabled) {
    const next = Boolean(enabled);
    if (this._simulated === next) return;
    this._simulated = next;

    if (this._simStabilityTimer !== null) {
      clearTimeout(this._simStabilityTimer);
      this._simStabilityTimer = null;
    }

    if (next) {
      this._updateStability(this._simOmegaRad, this._now());
    } else {
      this._filteredUp = null;
      this._prevUnitUp = null;
      this._stableSinceMs = null;
    }

    this._syncStateFields();
    this._emit();
  }

  setSimulatedAngles({ pitchDeg, rollDeg, omegaRad } = {}) {
    if (Number.isFinite(pitchDeg)) {
      this._rawPitchDeg = Number(pitchDeg);
    }
    if (Number.isFinite(rollDeg)) {
      this._rawRollDeg = Number(rollDeg);
    }
    if (Number.isFinite(omegaRad)) {
      this._simOmegaRad = Math.max(0, Number(omegaRad));
      this._filteredOmegaRad = this._simOmegaRad;
    }

    const now = this._now();
    this._updateStability(this._simOmegaRad, now);
    this._syncStateFields();
    this._emit();

    if (this._simStabilityTimer !== null) {
      clearTimeout(this._simStabilityTimer);
      this._simStabilityTimer = null;
    }

    if (
      this._simulated &&
      this._simOmegaRad < STABILITY_OMEGA_THRESHOLD_RAD &&
      !this._state.isStable
    ) {
      const remainingMs = Math.max(
        10,
        STABILITY_HOLD_MS - (now - (this._stableSinceMs ?? now)) + 15
      );
      this._simStabilityTimer = setTimeout(() => {
        this._simStabilityTimer = null;
        if (this._simulated && this._simOmegaRad < STABILITY_OMEGA_THRESHOLD_RAD) {
          this._syncStateFields();
          this._emit();
        }
      }, remainingMs);
    }
  }

  getState() {
    this._syncStateFields();
    return { ...this._state };
  }

  _now() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  _handleDeviceMotion(event) {
    if (!this._started || this._simulated) return;

    const ag = event?.accelerationIncludingGravity;
    if (!ag) return;

    const ax = ag.x;
    const ay = ag.y;
    const az = ag.z;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return;

    const mag = Math.hypot(ax, ay, az);
    if (mag < 1.5) return;

    const now = this._now();
    this._lastMotionValidMs = now;

    // Auto-verify iOS vs W3C gravity sign when device is roughly upright via beta
    if (
      Number.isFinite(this._lastOrientationBeta) &&
      this._lastOrientationBeta > 20 &&
      this._lastOrientationBeta < 160 &&
      Math.abs(ay) > 3.5
    ) {
      this._gravitySign = ay < 0 ? -1 : 1;
    }

    const ux = (this._gravitySign * ax) / mag;
    const uy = (this._gravitySign * ay) / mag;
    const uz = (this._gravitySign * az) / mag;

    // Compute angular velocity: prefer gyroscope rotationRate, fallback to vector delta
    let omegaSample = null;
    const rr = event?.rotationRate;
    if (
      rr &&
      Number.isFinite(rr.alpha) &&
      Number.isFinite(rr.beta) &&
      Number.isFinite(rr.gamma)
    ) {
      omegaSample = Math.hypot(rr.alpha, rr.beta, rr.gamma) * DEG_TO_RAD;
    } else if (this._prevUnitUp && this._prevMotionSampleMs !== null) {
      const dtSec = Math.max(0.008, (now - this._prevMotionSampleMs) / 1000);
      const dot = clamp(
        ux * this._prevUnitUp.x + uy * this._prevUnitUp.y + uz * this._prevUnitUp.z,
        -1,
        1
      );
      omegaSample = Math.acos(dot) / dtSec;
    }

    this._prevUnitUp = { x: ux, y: uy, z: uz };
    this._prevMotionSampleMs = now;

    this._ingestUpVectorAndOmega(ux, uy, uz, omegaSample, now);
  }

  _handleDeviceOrientation(event) {
    if (!this._started || this._simulated) return;
    const { beta, gamma } = event || {};
    if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return;

    this._lastOrientationBeta = beta;
    const now = this._now();

    // Use DeviceOrientation only as fallback when DeviceMotion isn't actively supplying data
    if (now - this._lastMotionValidMs < 400) return;

    const betaRad = beta * DEG_TO_RAD;
    const gammaRad = gamma * DEG_TO_RAD;

    // Convert intrinsic Z-X'-Y'' Euler angles to world-Up vector in device frame:
    // Avoids gamma ±90° Gimbal Lock jumps around upright portrait (beta ≈ 90°).
    const ux = -Math.sin(gammaRad) * Math.cos(betaRad);
    const uy = Math.sin(betaRad);
    const uz = Math.cos(gammaRad) * Math.cos(betaRad);
    const norm = Math.hypot(ux, uy, uz);
    if (norm < 0.01) return;

    const nx = ux / norm;
    const ny = uy / norm;
    const nz = uz / norm;

    let omegaSample = null;
    if (this._prevUnitUp && this._prevMotionSampleMs !== null) {
      const dtSec = Math.max(0.008, (now - this._prevMotionSampleMs) / 1000);
      const dot = clamp(
        nx * this._prevUnitUp.x + ny * this._prevUnitUp.y + nz * this._prevUnitUp.z,
        -1,
        1
      );
      omegaSample = Math.acos(dot) / dtSec;
    }
    this._prevUnitUp = { x: nx, y: ny, z: nz };
    this._prevMotionSampleMs = now;

    this._ingestUpVectorAndOmega(nx, ny, nz, omegaSample, now);
  }

  _ingestUpVectorAndOmega(ux, uy, uz, omegaSample, now) {
    if (!this._filteredUp) {
      this._filteredUp = { x: ux, y: uy, z: uz };
    } else {
      const fx = EMA_ALPHA * ux + (1 - EMA_ALPHA) * this._filteredUp.x;
      const fy = EMA_ALPHA * uy + (1 - EMA_ALPHA) * this._filteredUp.y;
      const fz = EMA_ALPHA * uz + (1 - EMA_ALPHA) * this._filteredUp.z;
      const fNorm = Math.hypot(fx, fy, fz) || 1;
      this._filteredUp = { x: fx / fNorm, y: fy / fNorm, z: fz / fNorm };
    }

    const { x, y, z } = this._filteredUp;
    const planarMag = Math.hypot(x, y);

    // Pitch: camera rear lens (-Z) elevation relative to horizon
    this._rawPitchDeg = Math.atan2(-z, planarMag) * RAD_TO_DEG;

    // Roll: screen-plane horizon tilt; smoothly damp near zenith/nadir (phone flat on table)
    if (planarMag >= 0.16) {
      this._rawRollDeg = Math.atan2(-x, y) * RAD_TO_DEG;
    } else {
      this._rawRollDeg *= 0.85;
    }

    if (Number.isFinite(omegaSample)) {
      this._filteredOmegaRad =
        EMA_ALPHA * omegaSample + (1 - EMA_ALPHA) * this._filteredOmegaRad;
    }

    this._updateStability(this._filteredOmegaRad, now);
    this._syncStateFields();
    this._emit();
  }

  _updateStability(omegaRad, now) {
    if (omegaRad < STABILITY_OMEGA_THRESHOLD_RAD) {
      if (this._stableSinceMs === null) {
        this._stableSinceMs = now;
      }
    } else {
      this._stableSinceMs = null;
    }
  }

  _syncStateFields() {
    const now = this._now();
    const omega = this._simulated ? this._simOmegaRad : this._filteredOmegaRad;
    const isStable =
      omega < STABILITY_OMEGA_THRESHOLD_RAD &&
      this._stableSinceMs !== null &&
      now - this._stableSinceMs >= STABILITY_HOLD_MS;

    this._state = {
      pitchDeg: round2(this._rawPitchDeg - this._calibratedOffsetDeg),
      rollDeg: round2(this._rawRollDeg),
      omegaRad: round2(omega),
      isStable,
      calibratedOffsetDeg: round2(this._calibratedOffsetDeg),
      simulated: this._simulated,
      supported: this._supported,
      permissionGranted: this._permissionGranted
    };
  }

  _emit() {
    if (this._onUpdate) {
      this._onUpdate({ ...this._state });
    }
  }
}
