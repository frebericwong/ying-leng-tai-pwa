/**
 * ArHudRenderer: Minimal, non-intrusive Leica/Halide-inspired AR reticle & warning HUD.
 * Supports 'minimal' (default) and 'clean' (zero HUD except active burst arc) modes.
 */

import { SCENE_PRESETS } from './coach-rules.js';

const COLORS = {
  amber: '#e5a93c',
  amberSoft: 'rgba(229, 169, 60, 0.32)',
  emerald: '#22c55e',
  emeraldSoft: 'rgba(34, 197, 94, 0.28)',
  coral: '#ef4444',
  coralSoft: 'rgba(239, 68, 68, 0.28)',
  grid: 'rgba(255, 255, 255, 0.11)',
  gridCross: 'rgba(255, 255, 255, 0.22)',
  whiteSoft: 'rgba(243, 244, 246, 0.72)',
  darkPill: 'rgba(11, 13, 14, 0.72)'
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export class ArHudRenderer {
  /**
   * @param {HTMLCanvasElement} canvasElement
   */
  constructor(canvasElement) {
    this.canvas = canvasElement;
    this.ctx = canvasElement ? canvasElement.getContext('2d') : null;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.hudMode = 'minimal';
  }

  setHudMode(mode) {
    this.hudMode = mode === 'clean' ? 'clean' : 'minimal';
  }

  resize(width, height) {
    if (!this.canvas || !this.ctx) return;
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetBackingW = Math.round(safeW * dpr);
    const targetBackingH = Math.round(safeH * dpr);

    if (
      this.canvas.width !== targetBackingW ||
      this.canvas.height !== targetBackingH ||
      this.width !== safeW ||
      this.height !== safeH
    ) {
      this.canvas.width = targetBackingW;
      this.canvas.height = targetBackingH;
      this.width = safeW;
      this.height = safeH;
      this.dpr = dpr;
    }
  }

  render({
    imuState = {},
    cvResult = null,
    evalResult = null,
    sceneMode = 'fullbody',
    focalMode = '1x',
    burstCountdownState = null
  } = {}) {
    if (!this.canvas || !this.ctx) return;

    const clientW = this.canvas.clientWidth || this.width || 390;
    const clientH = this.canvas.clientHeight || this.height || 844;
    if (clientW !== this.width || clientH !== this.height) {
      this.resize(clientW, clientH);
    }

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const now = performance.now();
    const pulse = 0.5 + 0.5 * Math.sin(now * 0.008);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (this.hudMode === 'clean') {
      if (burstCountdownState?.active) {
        this._drawBurstCountdownArc(ctx, w / 2, h / 2, 20, burstCountdownState);
      }
      ctx.restore();
      return;
    }

    this._drawRuleOfThirds(ctx, w, h);
    this._drawSceneFramingTicks(ctx, w, h, sceneMode, evalResult, cvResult);
    this._draw1xStretchZone(ctx, w, h, focalMode, cvResult, evalResult, pulse);
    this._drawEdgeChoppedWarnings(ctx, w, h, cvResult, evalResult, pulse);
    this._drawFaceMeteringBox(ctx, w, h, cvResult, evalResult, focalMode);
    this._drawHeadPoleIndicator(ctx, w, h, cvResult);
    this._drawSpiritLevelAndReticle(
      ctx,
      w,
      h,
      imuState,
      evalResult,
      sceneMode,
      burstCountdownState
    );

    ctx.restore();
  }

  _drawRuleOfThirds(ctx, w, h) {
    ctx.save();
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;

    const x1 = Math.round(w / 3) + 0.5;
    const x2 = Math.round((w * 2) / 3) + 0.5;
    const y1 = Math.round(h / 3) + 0.5;
    const y2 = Math.round((h * 2) / 3) + 0.5;

    ctx.beginPath();
    ctx.moveTo(x1, 0);
    ctx.lineTo(x1, h);
    ctx.moveTo(x2, 0);
    ctx.lineTo(x2, h);
    ctx.moveTo(0, y1);
    ctx.lineTo(w, y1);
    ctx.moveTo(0, y2);
    ctx.lineTo(w, y2);
    ctx.stroke();

    // Subtle intersection cross ticks
    ctx.strokeStyle = COLORS.gridCross;
    const tick = 5;
    for (const px of [x1, x2]) {
      for (const py of [y1, y2]) {
        ctx.beginPath();
        ctx.moveTo(px - tick, py);
        ctx.lineTo(px + tick, py);
        ctx.moveTo(px, py - tick);
        ctx.lineTo(px, py + tick);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawSceneFramingTicks(ctx, w, h, sceneMode, evalResult, cvResult) {
    const cueId = evalResult?.activeCue?.id || '';
    const edgeAlerts = {
      ...(cvResult?.edgeAlerts || {}),
      ...(evalResult?.activeCue?.edgeAlerts || {})
    };
    const chopped = Array.isArray(cvResult?.choppedJoints) ? cvResult.choppedJoints : [];

    const showHeadTicks =
      cueId.startsWith('headroom') ||
      Boolean(edgeAlerts.top) ||
      chopped.includes('head');

    const showFootTicks =
      sceneMode === 'fullbody' &&
      (cueId.startsWith('foot-too-') ||
        Boolean(edgeAlerts.bottom) ||
        chopped.includes('ankles') ||
        chopped.includes('knees'));

    if (!showHeadTicks && !showFootTicks) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(229, 169, 60, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);

    // Headroom target zone (approx 12%)
    if (showHeadTicks) {
      const headLineY = Math.round(h * 0.12) + 0.5;
      ctx.beginPath();
      ctx.moveTo(14, headLineY);
      ctx.lineTo(44, headLineY);
      ctx.moveTo(w - 44, headLineY);
      ctx.lineTo(w - 14, headLineY);
      ctx.stroke();
    }

    // Foot bottom placement zone for fullbody mode (approx 92%)
    if (showFootTicks) {
      const footLineY = Math.round(h * 0.92) + 0.5;
      ctx.beginPath();
      ctx.moveTo(14, footLineY);
      ctx.lineTo(54, footLineY);
      ctx.moveTo(w - 54, footLineY);
      ctx.lineTo(w - 14, footLineY);
      ctx.stroke();
    }
    ctx.restore();
  }

  _draw1xStretchZone(ctx, w, h, focalMode, cvResult, evalResult, pulse) {
    if (focalMode !== '1x') return;

    const fc = cvResult?.faceCenter;
    const nearLeft = fc ? fc.x < 0.2 : false;
    const nearRight = fc ? fc.x > 0.8 : false;
    const nearTop = fc ? fc.y < 0.14 : false;
    const nearBottom = fc ? fc.y > 0.86 : false;
    const flagged =
      Boolean(evalResult?.activeCue?.faceInStretchZone) ||
      nearLeft ||
      nearRight ||
      nearTop ||
      nearBottom;

    if (!flagged) return;

    ctx.save();
    const borderX = w * 0.2;
    const alpha = 0.12 + 0.12 * pulse;

    if (nearLeft || (!nearRight && !nearTop && !nearBottom)) {
      const gradL = ctx.createLinearGradient(0, 0, borderX, 0);
      gradL.addColorStop(0, `rgba(239, 68, 68, ${alpha})`);
      gradL.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = gradL;
      ctx.fillRect(0, 0, borderX, h);
    }
    if (nearRight || (!nearLeft && !nearTop && !nearBottom)) {
      const gradR = ctx.createLinearGradient(w, 0, w - borderX, 0);
      gradR.addColorStop(0, `rgba(239, 68, 68, ${alpha})`);
      gradR.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = gradR;
      ctx.fillRect(w - borderX, 0, borderX, h);
    }
    if (nearTop) {
      const gradT = ctx.createLinearGradient(0, 0, 0, h * 0.14);
      gradT.addColorStop(0, `rgba(239, 68, 68, ${alpha})`);
      gradT.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = gradT;
      ctx.fillRect(0, 0, w, h * 0.14);
    }
    if (nearBottom) {
      const gradB = ctx.createLinearGradient(0, h, 0, h * 0.86);
      gradB.addColorStop(0, `rgba(239, 68, 68, ${alpha})`);
      gradB.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = gradB;
      ctx.fillRect(0, h * 0.86, w, h * 0.14);
    }

    if (nearLeft || nearRight) {
      ctx.strokeStyle = `rgba(239, 68, 68, ${0.35 + 0.25 * pulse})`;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      if (nearLeft) {
        ctx.moveTo(borderX, 0);
        ctx.lineTo(borderX, h);
      }
      if (nearRight) {
        ctx.moveTo(w - borderX, 0);
        ctx.lineTo(w - borderX, h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawEdgeChoppedWarnings(ctx, w, h, cvResult, evalResult, pulse) {
    const edgeAlerts = {
      ...(cvResult?.edgeAlerts || {}),
      ...(evalResult?.activeCue?.edgeAlerts || {})
    };
    const chopped = Array.isArray(cvResult?.choppedJoints) ? cvResult.choppedJoints : [];
    const hasBottomJointChop =
      chopped.includes('ankles') || chopped.includes('knees');

    if (hasBottomJointChop && !edgeAlerts.bottom) {
      edgeAlerts.bottom = true;
    }
    if (chopped.includes('head') && !edgeAlerts.top) {
      edgeAlerts.top = true;
    }

    if (!edgeAlerts.top && !edgeAlerts.bottom && !edgeAlerts.left && !edgeAlerts.right) {
      return;
    }

    ctx.save();
    const strokeAlpha = 0.55 + 0.42 * pulse;
    ctx.strokeStyle = `rgba(239, 68, 68, ${strokeAlpha})`;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';

    const inset = 6;
    if (edgeAlerts.top) {
      ctx.beginPath();
      ctx.moveTo(w * 0.22, inset);
      ctx.quadraticCurveTo(w * 0.5, inset + 10, w * 0.78, inset);
      ctx.stroke();
    }
    if (edgeAlerts.bottom) {
      ctx.beginPath();
      ctx.moveTo(w * 0.22, h - inset);
      ctx.quadraticCurveTo(w * 0.5, h - inset - 10, w * 0.78, h - inset);
      ctx.stroke();
    }
    if (edgeAlerts.left) {
      ctx.beginPath();
      ctx.moveTo(inset, h * 0.25);
      ctx.quadraticCurveTo(inset + 10, h * 0.5, inset, h * 0.75);
      ctx.stroke();
    }
    if (edgeAlerts.right) {
      ctx.beginPath();
      ctx.moveTo(w - inset, h * 0.25);
      ctx.quadraticCurveTo(w - inset - 10, h * 0.5, w - inset, h * 0.75);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawFaceMeteringBox(ctx, w, h, cvResult, evalResult, focalMode) {
    if (!cvResult?.faceDetected || !cvResult?.faceBbox) return;

    const { x, y, w: bw, h: bh } = cvResult.faceBbox;
    const fx = x * w;
    const fy = y * h;
    const fw = Math.max(24, bw * w);
    const fh = Math.max(24, bh * h);

    const lightingStatus = cvResult.lighting?.status || 'ok';
    const inStretch =
      focalMode === '1x' &&
      (evalResult?.activeCue?.faceInStretchZone ||
        (cvResult.faceCenter &&
          (cvResult.faceCenter.x < 0.2 || cvResult.faceCenter.x > 0.8)));

    let boxColor = COLORS.emerald;
    if (inStretch || lightingStatus === 'backlight') {
      boxColor = COLORS.coral;
    } else if (cvResult.isBlinking || lightingStatus !== 'ok') {
      boxColor = COLORS.amber;
    }

    ctx.save();
    ctx.strokeStyle = boxColor;
    ctx.lineWidth = 1.75;
    const corner = clamp(Math.min(fw, fh) * 0.24, 7, 16);

    ctx.beginPath();
    // Top-left
    ctx.moveTo(fx, fy + corner);
    ctx.lineTo(fx, fy);
    ctx.lineTo(fx + corner, fy);
    // Top-right
    ctx.moveTo(fx + fw - corner, fy);
    ctx.lineTo(fx + fw, fy);
    ctx.lineTo(fx + fw, fy + corner);
    // Bottom-right
    ctx.moveTo(fx + fw, fy + fh - corner);
    ctx.lineTo(fx + fw, fy + fh);
    ctx.lineTo(fx + fw - corner, fy + fh);
    // Bottom-left
    ctx.moveTo(fx + corner, fy + fh);
    ctx.lineTo(fx, fy + fh);
    ctx.lineTo(fx, fy + fh - corner);
    ctx.stroke();

    // Small status tag underneath face box
    const statusLabel = cvResult.isBlinking
      ? '眨眼中'
      : lightingStatus === 'backlight'
      ? '逆光'
      : lightingStatus === 'split'
      ? '陰陽臉'
      : lightingStatus === 'toplight'
      ? '頂光'
      : cvResult.smileScore > 0.45
      ? '微笑 OK'
      : 'AE 對焦';

    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang HK", sans-serif';
    const textW = ctx.measureText(statusLabel).width;
    const pillW = textW + 10;
    const pillH = 16;
    const pillX = clamp(fx + fw / 2 - pillW / 2, 8, w - pillW - 8);
    const pillY = clamp(fy + fh + 4, 8, h - pillH - 8);

    ctx.fillStyle = COLORS.darkPill;
    this._roundRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fill();

    ctx.fillStyle = boxColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(statusLabel, pillX + pillW / 2, pillY + pillH / 2 + 0.5);

    ctx.restore();
  }

  _drawHeadPoleIndicator(ctx, w, h, cvResult) {
    if (!cvResult?.headPoleDetected) return;

    const headX = (cvResult.faceCenter?.x ?? 0.5) * w;
    const headY = Math.max(24, (cvResult.headTopY ?? 0.18) * h - 18);
    const dir = cvResult.poleDirectionHint === 'left' ? '← 頭頂避柱' : '頭頂避柱 →';

    ctx.save();
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang HK", sans-serif';
    const tw = ctx.measureText(dir).width + 14;
    const px = clamp(headX - tw / 2, 10, w - tw - 10);
    const py = clamp(headY - 22, 10, h - 34);

    ctx.fillStyle = 'rgba(239, 68, 68, 0.88)';
    this._roundRect(ctx, px, py, tw, 22, 11);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(dir, px + tw / 2, py + 11.5);
    ctx.restore();
  }

  _drawSpiritLevelAndReticle(
    ctx,
    w,
    h,
    imuState,
    evalResult,
    sceneMode,
    burstCountdownState
  ) {
    const cx = w / 2;
    const cy = h / 2;
    const pitchDeg = Number.isFinite(imuState?.pitchDeg) ? imuState.pitchDeg : 0;
    const rollDeg = Number.isFinite(imuState?.rollDeg) ? imuState.rollDeg : 0;

    const preset = SCENE_PRESETS[sceneMode] || SCENE_PRESETS.fullbody;
    const targetPitch = Number.isFinite(evalResult?.targetPitchDeg)
      ? evalResult.targetPitchDeg
      : (preset.pitchMin + preset.pitchMax) / 2;
    const pitchMin = Number.isFinite(preset?.pitchMin) ? preset.pitchMin : targetPitch - 2.5;
    const pitchMax = Number.isFinite(preset?.pitchMax) ? preset.pitchMax : targetPitch + 2.5;

    const pitchOk = Boolean(evalResult?.pitchOk);
    const rollOk = Boolean(evalResult?.rollOk);

    ctx.save();

    // 1. Center iPhone-style micro-crosshair (11px half-length, 1.2px stroke)
    const halfLen = 11;
    if (!rollOk) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 17, cy);
      ctx.lineTo(cx - 13, cy);
      ctx.moveTo(cx + 13, cy);
      ctx.lineTo(cx + 17, cy);
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(cx, cy);
    if (!rollOk) {
      ctx.rotate((-rollDeg * Math.PI) / 180);
    }
    ctx.strokeStyle = rollOk
      ? 'rgba(34, 197, 94, 0.22)'
      : 'rgba(229, 169, 60, 0.42)';
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-halfLen, 0);
    ctx.lineTo(halfLen, 0);
    ctx.moveTo(0, -halfLen);
    ctx.lineTo(0, halfLen);
    ctx.stroke();
    ctx.restore();

    // 2. Right-edge Pitch Micro-Gauge (x = w - 11px, 84px tall)
    const gaugeX = w - 11;
    const gaugeH = 84;
    const gaugeHalfH = gaugeH / 2;
    const pxPerDeg = 3; // ±14° span

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gaugeX, cy - gaugeHalfH);
    ctx.lineTo(gaugeX, cy + gaugeHalfH);
    ctx.moveTo(gaugeX - 2.5, cy - gaugeHalfH);
    ctx.lineTo(gaugeX + 2.5, cy - gaugeHalfH);
    ctx.moveTo(gaugeX - 2.5, cy + gaugeHalfH);
    ctx.lineTo(gaugeX + 2.5, cy + gaugeHalfH);
    ctx.stroke();

    const bracketTop =
      cy - clamp((pitchMax - targetPitch) * pxPerDeg, -gaugeHalfH + 2, gaugeHalfH - 2);
    const bracketBot =
      cy - clamp((pitchMin - targetPitch) * pxPerDeg, -gaugeHalfH + 2, gaugeHalfH - 2);
    const bTop = Math.min(bracketTop, bracketBot);
    const bBot = Math.max(bracketTop, bracketBot);

    ctx.fillStyle = pitchOk
      ? 'rgba(34, 197, 94, 0.14)'
      : 'rgba(229, 169, 60, 0.08)';
    ctx.fillRect(gaugeX - 2.5, bTop, 5, Math.max(2, bBot - bTop));

    ctx.strokeStyle = pitchOk
      ? 'rgba(34, 197, 94, 0.72)'
      : 'rgba(229, 169, 60, 0.65)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(gaugeX - 3, bTop);
    ctx.lineTo(gaugeX + 3, bTop);
    ctx.lineTo(gaugeX + 3, bBot);
    ctx.lineTo(gaugeX - 3, bBot);
    ctx.stroke();

    const pitchOffsetPx = clamp(
      (pitchDeg - targetPitch) * pxPerDeg,
      -gaugeHalfH + 3,
      gaugeHalfH - 3
    );
    const dotY = cy - pitchOffsetPx;

    ctx.fillStyle = pitchOk ? COLORS.emerald : COLORS.amber;
    ctx.beginPath();
    ctx.arc(gaugeX, dotY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(11, 13, 14, 0.85)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 3. Stage 5 Lock Progress Arc or 3-Shot Burst Arc (20px radius around micro-crosshair)
    const outerRadius = 20;
    if (burstCountdownState?.active) {
      this._drawBurstCountdownArc(ctx, cx, cy, outerRadius, burstCountdownState);
    } else if (evalResult?.stage === 5) {
      const progress = clamp(evalResult?.lockProgress || 0, 0, 1);
      if (progress > 0.02) {
        ctx.strokeStyle = COLORS.emerald;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(
          cx,
          cy,
          outerRadius,
          -Math.PI / 2,
          -Math.PI / 2 + progress * Math.PI * 2
        );
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawBurstCountdownArc(ctx, cx, cy, radius, burstCountdownState) {
    const total = Math.max(1, burstCountdownState.totalShots || 3);
    const current = clamp(burstCountdownState.shotIndex || 0, 0, total);
    const segGap = 0.22;
    const segAngle = (Math.PI * 2 - segGap * total) / total;

    ctx.save();
    for (let i = 0; i < total; i += 1) {
      const start = -Math.PI / 2 + i * (segAngle + segGap);
      const end = start + segAngle;
      ctx.strokeStyle = i < current ? COLORS.emerald : 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, end);
      ctx.stroke();
    }
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}
