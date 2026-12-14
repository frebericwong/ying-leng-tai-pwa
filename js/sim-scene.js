/**
 * SimulationPreviewRenderer: Interactive Virtual Portrait Studio & CvFrameResult Emitter.
 *
 * Allows desktop & indoor testing of all Stage 1-5 photography coaching rules
 * without needing a camera or live subject. Produces both a realistic stylized
 * canvas preview and an identical CvFrameResult structure to OnDeviceCvEngine.
 */

const EDGE_GUARD = 0.035;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function makePt(x, y, z = 0, visibility = 1) {
  return {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    z: Math.round(z * 10000) / 10000,
    visibility
  };
}

export class SimulationPreviewRenderer {
  /**
   * @param {HTMLCanvasElement|null} canvasElement
   */
  constructor(canvasElement = null) {
    this.canvas = canvasElement;
    this.ctx = canvasElement && typeof canvasElement.getContext === 'function'
      ? canvasElement.getContext('2d')
      : null;

    this._params = {
      distance: 1.0,
      offsetX: 0.0,
      offsetY: 0.0,
      lighting: 'ok',
      blinkTest: false,
      headPole: false,
      passerby: false,
      stiffPose: false,
      smiling: true
    };
  }

  setParams(partial = {}) {
    if (!partial || typeof partial !== 'object') return;
    if (Number.isFinite(partial.distance)) {
      this._params.distance = clamp(Number(partial.distance), 0.45, 2.0);
    }
    if (Number.isFinite(partial.offsetX)) {
      this._params.offsetX = clamp(Number(partial.offsetX), -0.45, 0.45);
    }
    if (Number.isFinite(partial.offsetY)) {
      this._params.offsetY = clamp(Number(partial.offsetY), -0.35, 0.35);
    }
    if (typeof partial.lighting === 'string') {
      const allowed = new Set(['ok', 'backlight', 'split', 'toplight', 'underexposed']);
      if (allowed.has(partial.lighting)) {
        this._params.lighting = partial.lighting;
      }
    }
    if (typeof partial.blinkTest === 'boolean') this._params.blinkTest = partial.blinkTest;
    if (typeof partial.headPole === 'boolean') this._params.headPole = partial.headPole;
    if (typeof partial.passerby === 'boolean') this._params.passerby = partial.passerby;
    if (typeof partial.stiffPose === 'boolean') this._params.stiffPose = partial.stiffPose;
    if (typeof partial.smiling === 'boolean') this._params.smiling = partial.smiling;
  }

  getParams() {
    return { ...this._params };
  }

  renderFrame(timestampMs = 0, { sceneMode = 'fullbody', focalMode = '1x' } = {}) {
    const p = this._params;

    // Resize canvas cleanly to match container or fallback portrait HD 720x1280
    let w = 720;
    let h = 1280;
    if (this.canvas) {
      const cw = this.canvas.clientWidth || 0;
      const ch = this.canvas.clientHeight || 0;
      if (cw > 10 && ch > 10) {
        const dpr = Math.min(
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
          2
        );
        w = Math.round(cw * dpr);
        h = Math.round(ch * dpr);
      } else if (this.canvas.width > 10 && this.canvas.height > 10) {
        w = this.canvas.width;
        h = this.canvas.height;
      }
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
    }

    // Compute normalized subject geometry based on sceneMode, focalMode, distance, offsetX/Y
    const geom = this._computeGeometry(sceneMode, focalMode, p, w, h);

    if (this.ctx) {
      this._drawScene(this.ctx, w, h, timestampMs, sceneMode, focalMode, p, geom);
    }

    return this._buildCvFrameResult(timestampMs, sceneMode, p, geom);
  }

  _computeGeometry(sceneMode, focalMode, p, w = 720, h = 1280) {
    const aspectHOverW = clamp(h / Math.max(1, w), 0.5, 2.2);
    // Focal zoom relative to each scene's native framing
    let focalZoom = 1.0;
    if (sceneMode === 'street2x') {
      focalZoom = focalMode === '2x' ? 1.0 : 0.68;
    } else if (sceneMode === 'cafe') {
      focalZoom = focalMode === '2x' ? 1.18 : 1.0;
    } else {
      focalZoom = focalMode === '2x' ? 1.65 : 1.0;
    }

    const scale = (1 / p.distance) * focalZoom;
    const cx = 0.5 + p.offsetX;

    // Base proportions in normalized [0..1] portrait frame at scale=1
    let baseHeadTopY = 0.12;
    let baseBodyH = 0.80; // fullbody height -> footBottomY = 0.92
    let anchorY = 0.52;

    if (sceneMode === 'street2x') {
      baseHeadTopY = 0.12;
      baseBodyH = 1.48; // half/three-quarter mid-thigh crop (knees ~1.20 off-frame, clean mid-thigh cut)
      anchorY = 0.24;
    } else if (sceneMode === 'cafe') {
      baseHeadTopY = 0.13;
      baseBodyH = 1.24; // seated upper-body above cafe tabletop at y = 0.78
      anchorY = 0.36;
    } else if (sceneMode === 'night') {
      baseHeadTopY = 0.12;
      baseBodyH = 0.79;
      anchorY = 0.515;
    }

    const bodyH = baseBodyH * scale;
    const headTopY = anchorY + (baseHeadTopY - anchorY) * scale + p.offsetY;
    const footBottomY = headTopY + bodyH;

    // Proportional human landmarks (horizontally aspect-corrected)
    const headH = bodyH * 0.132;
    const headW = headH * 0.72 * aspectHOverW;
    const chinY = headTopY + headH;
    const faceCenter = {
      x: cx,
      y: headTopY + headH * 0.56
    };
    const faceBbox = {
      x: cx - headW * 0.48,
      y: headTopY + headH * 0.22,
      w: headW * 0.96,
      h: headH * 0.78
    };

    const neckY = chinY + bodyH * 0.02;
    const shoulderY = neckY + bodyH * 0.03;
    const shoulderHalfW = bodyH * (p.stiffPose ? 0.068 : 0.062) * aspectHOverW;
    const elbowY = shoulderY + bodyH * 0.155;
    const wristY = elbowY + bodyH * 0.135;
    const hipY = shoulderY + bodyH * 0.295;
    const kneeY = hipY + bodyH * 0.255;
    const ankleY = footBottomY - bodyH * 0.032;

    const hipHalfW = bodyH * 0.048 * aspectHOverW;
    const leftElbowX = cx - shoulderHalfW * (p.stiffPose ? 1.08 : 1.35);
    const rightElbowX = cx + shoulderHalfW * (p.stiffPose ? 1.08 : 1.32);
    const leftWristX = cx - shoulderHalfW * (p.stiffPose ? 1.04 : 0.96);
    const rightWristX = cx + shoulderHalfW * (p.stiffPose ? 1.04 : 1.28);

    const leftKneeX = cx - hipHalfW * (p.stiffPose ? 0.55 : 0.75);
    const rightKneeX = cx + hipHalfW * (p.stiffPose ? 0.55 : 0.68);
    const leftAnkleX = cx - hipHalfW * (p.stiffPose ? 0.45 : 0.92);
    const rightAnkleX = cx + hipHalfW * (p.stiffPose ? 0.45 : 0.55);

    const landmarks = new Array(33);
    for (let i = 0; i < 33; i += 1) landmarks[i] = makePt(cx, faceCenter.y, 0, 0);

    // Populate primary skeleton landmarks
    const eyeY = headTopY + headH * 0.48;
    const eyeHalf = headW * 0.22;
    landmarks[0] = makePt(cx, headTopY + headH * 0.62, -0.05, 0.98); // nose
    landmarks[2] = makePt(cx - eyeHalf, eyeY, -0.04, 0.98);
    landmarks[5] = makePt(cx + eyeHalf, eyeY, -0.04, 0.98);
    landmarks[7] = makePt(cx - headW * 0.45, eyeY + 0.005, 0.02, 0.92);
    landmarks[8] = makePt(cx + headW * 0.45, eyeY + 0.005, 0.02, 0.92);

    const shoulderZ = p.stiffPose ? 0 : 0.09;
    landmarks[11] = makePt(cx - shoulderHalfW, shoulderY, -shoulderZ, 0.97);
    landmarks[12] = makePt(cx + shoulderHalfW, shoulderY, shoulderZ, 0.97);
    landmarks[13] = makePt(leftElbowX, elbowY, -0.02, 0.95);
    landmarks[14] = makePt(rightElbowX, elbowY, 0.02, 0.95);
    landmarks[15] = makePt(leftWristX, sceneMode === 'cafe' ? Math.min(wristY, 0.72) : wristY, -0.04, 0.93);
    landmarks[16] = makePt(rightWristX, sceneMode === 'cafe' ? Math.min(wristY, 0.71) : wristY, 0.01, 0.93);

    const lowerVis = sceneMode === 'cafe' ? 0.1 : 0.94;
    const kneeVis = sceneMode === 'cafe' || kneeY > 1.03 ? 0.15 : 0.94;
    const ankleVis = sceneMode === 'cafe' || ankleY > 1.03 ? 0.1 : 0.94;

    landmarks[23] = makePt(cx - hipHalfW, hipY, -0.02, lowerVis);
    landmarks[24] = makePt(cx + hipHalfW, hipY, 0.02, lowerVis);
    landmarks[25] = makePt(leftKneeX, kneeY, -0.03, kneeVis);
    landmarks[26] = makePt(rightKneeX, kneeY, 0.02, kneeVis);
    landmarks[27] = makePt(leftAnkleX, ankleY, -0.04, ankleVis);
    landmarks[28] = makePt(rightAnkleX, ankleY, 0.03, ankleVis);
    landmarks[29] = makePt(leftAnkleX - 0.01, footBottomY - 0.008, -0.03, ankleVis);
    landmarks[30] = makePt(rightAnkleX + 0.01, footBottomY - 0.008, 0.04, ankleVis);
    landmarks[31] = makePt(leftAnkleX - 0.02, footBottomY, -0.06, ankleVis);
    landmarks[32] = makePt(rightAnkleX + 0.02, footBottomY, 0.02, ankleVis);

    return {
      cx,
      scale,
      headTopY,
      chinY,
      headH,
      headW,
      bodyH,
      footBottomY,
      shoulderY,
      shoulderHalfW,
      elbowY,
      wristY,
      leftElbowX,
      rightElbowX,
      leftWristX,
      rightWristX,
      hipY,
      hipHalfW,
      kneeY,
      leftKneeX,
      rightKneeX,
      ankleY,
      leftAnkleX,
      rightAnkleX,
      faceCenter,
      faceBbox,
      landmarks
    };
  }

  _buildCvFrameResult(timestampMs, sceneMode, p, g) {
    const edgeAlerts = { top: false, bottom: false, left: false, right: false };
    const chopped = new Set();

    const inBoundsX = (x) => x >= EDGE_GUARD && x <= 1 - EDGE_GUARD;
    const nearEdge = (pt) =>
      pt.x < EDGE_GUARD || pt.x > 1 - EDGE_GUARD || pt.y < EDGE_GUARD || pt.y > 1 - EDGE_GUARD;

    if (g.headTopY < EDGE_GUARD) {
      edgeAlerts.top = true;
      chopped.add('head');
    }

    const lm = g.landmarks;
    // Check visible upper body & extremities
    for (const idx of [0, 11, 12, 13, 14, 15, 16]) {
      const pt = lm[idx];
      if (!pt || pt.visibility < 0.45) continue;
      if (pt.x < EDGE_GUARD) edgeAlerts.left = true;
      if (pt.x > 1 - EDGE_GUARD) edgeAlerts.right = true;
      if (pt.y < EDGE_GUARD) edgeAlerts.top = true;
      if (pt.y > 1 - EDGE_GUARD) edgeAlerts.bottom = true;
    }

    if (nearEdge(lm[13]) || nearEdge(lm[14])) chopped.add('elbows');
    if (nearEdge(lm[15]) || nearEdge(lm[16])) chopped.add('wrists');

    if (sceneMode === 'fullbody' || sceneMode === 'night') {
      if (lm[25].y > 0.945 && lm[25].y < 1.03) chopped.add('knees');
      if (lm[26].y > 0.945 && lm[26].y < 1.03) chopped.add('knees');
      if (g.footBottomY > 1 - EDGE_GUARD || g.ankleY > 1 - EDGE_GUARD) {
        edgeAlerts.bottom = true;
        chopped.add('ankles');
      }
      if (!inBoundsX(g.leftAnkleX) || !inBoundsX(g.rightAnkleX)) {
        chopped.add('ankles');
      }
    } else if (sceneMode === 'street2x') {
      // Mid-thigh crop is safe; only flag knee chop if frame bottom lands right on knees
      if ((g.kneeY >= 0.94 && g.kneeY <= 1.02) || (g.kneeY < 0.94 && !inBoundsX(g.leftKneeX))) {
        chopped.add('knees');
      }
    }

    const footVisible = sceneMode === 'fullbody' || sceneMode === 'night';
    const validHeadTop = clamp(g.headTopY, 0, 1);
    const validFootBot = footVisible ? clamp(g.footBottomY, 0, 1) : null;
    const bodyHeightRatio =
      validFootBot !== null ? Math.round(clamp(validFootBot - validHeadTop, 0, 1) * 1000) / 1000 : null;

    // Lighting metrics matched to BT.709 EV thresholds
    const lightingMap = {
      ok:
        sceneMode === 'night'
          ? {
              status: 'ok',
              faceLuma: 118,
              bgLuma: 52,
              deltaEvBg: -1.16,
              deltaEvSplit: 0.14,
              deltaEvTop: 0.2,
              brighterSide: 'left'
            }
          : {
              status: 'ok',
              faceLuma: 146,
              bgLuma: 158,
              deltaEvBg: 0.11,
              deltaEvSplit: 0.12,
              deltaEvTop: 0.22,
              brighterSide: 'left'
            },
      backlight: {
        status: 'backlight',
        faceLuma: 38,
        bgLuma: 236,
        deltaEvBg: 2.57,
        deltaEvSplit: 0.1,
        deltaEvTop: 0.15,
        brighterSide: 'left'
      },
      split: {
        status: 'split',
        faceLuma: 108,
        bgLuma: 132,
        deltaEvBg: 0.28,
        deltaEvSplit: 1.62,
        deltaEvTop: 0.24,
        brighterSide: 'left'
      },
      toplight: {
        status: 'toplight',
        faceLuma: 118,
        bgLuma: 165,
        deltaEvBg: 0.48,
        deltaEvSplit: 0.12,
        deltaEvTop: 1.76,
        brighterSide: 'left'
      },
      underexposed: {
        status: 'underexposed',
        faceLuma: 26,
        bgLuma: 28,
        deltaEvBg: 0.1,
        deltaEvSplit: 0.08,
        deltaEvTop: 0.18,
        brighterSide: 'left'
      }
    };

    const earBaseline = 0.29;
    const ear = p.blinkTest ? 0.11 : 0.295;

    return {
      timestampMs,
      poseDetected: true,
      faceDetected: g.faceCenter.y > 0.04 && g.faceCenter.y < 0.96,
      headTopY: Math.round(validHeadTop * 1000) / 1000,
      footBottomY: validFootBot !== null ? Math.round(validFootBot * 1000) / 1000 : null,
      bodyHeightRatio,
      choppedJoints: [...chopped],
      edgeAlerts,
      stiffPose: Boolean(p.stiffPose && sceneMode !== 'cafe'),
      faceCenter: {
        x: Math.round(clamp(g.faceCenter.x, 0, 1) * 1000) / 1000,
        y: Math.round(clamp(g.faceCenter.y, 0, 1) * 1000) / 1000
      },
      faceBbox: {
        x: Math.round(clamp(g.faceBbox.x, 0, 1) * 1000) / 1000,
        y: Math.round(clamp(g.faceBbox.y, 0, 1) * 1000) / 1000,
        w: Math.round(clamp(g.faceBbox.w, 0.02, 1) * 1000) / 1000,
        h: Math.round(clamp(g.faceBbox.h, 0.02, 1) * 1000) / 1000
      },
      ear,
      earBaseline,
      isBlinking: Boolean(p.blinkTest),
      smileScore: p.smiling ? 0.62 : 0.08,
      lighting: lightingMap[p.lighting] || lightingMap.ok,
      headPoleDetected: Boolean(p.headPole),
      poleDirectionHint: p.offsetX >= 0 ? 'right' : 'left',
      passerbyDetected: Boolean(p.passerby),
      thermalThrottled: false,
      landmarks: g.landmarks
    };
  }

  _drawScene(ctx, w, h, timestampMs, sceneMode, focalMode, p, g) {
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // 1. Background sky/environment gradient
    this._drawBackdrop(ctx, w, h, timestampMs, sceneMode, focalMode, p);

    // 2. Head pole behind subject if toggled
    if (p.headPole) {
      const poleX = (g.cx - g.headW * 0.14) * w;
      const poleW = Math.max(10, g.headW * w * 0.22);
      const gradPole = ctx.createLinearGradient(poleX, 0, poleX + poleW, 0);
      gradPole.addColorStop(0, '#1c1f24');
      gradPole.addColorStop(0.5, '#3b414b');
      gradPole.addColorStop(1, '#15181c');
      ctx.fillStyle = gradPole;
      ctx.fillRect(poleX, 0, poleW, g.shoulderY * h + 30);

      // Streetlamp crossarm at top
      ctx.fillStyle = '#242830';
      ctx.fillRect(poleX - 4, h * 0.03, poleW * 3.5, Math.max(6, h * 0.01));
    }

    // 3. Passerby silhouette in outer 18% band if toggled
    if (p.passerby) {
      const cycle = ((timestampMs * 0.00035) % 1);
      const px = w * (0.04 + 0.11 * Math.sin(cycle * Math.PI));
      const py = h * 0.38;
      const ph = h * 0.52;
      ctx.save();
      ctx.globalAlpha = 0.62;
      ctx.fillStyle = '#181c22';
      // Head
      ctx.beginPath();
      ctx.arc(px, py, ph * 0.075, 0, Math.PI * 2);
      ctx.fill();
      // Torso & striding legs
      this._roundRectPath(ctx, px - ph * 0.07, py + ph * 0.08, ph * 0.14, ph * 0.36, 12);
      ctx.fill();
      ctx.lineWidth = Math.max(10, ph * 0.055);
      ctx.strokeStyle = '#181c22';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(px - ph * 0.02, py + ph * 0.42);
      ctx.lineTo(px - ph * 0.07, py + ph * 0.85);
      ctx.moveTo(px + ph * 0.02, py + ph * 0.42);
      ctx.lineTo(px + ph * 0.08, py + ph * 0.82);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Draw stylized portrait subject
    this._drawSubject(ctx, w, h, sceneMode, p, g);

    // 5. Cafe tabletop foreground (in cafe mode)
    if (sceneMode === 'cafe') {
      const tableY = h * 0.78;
      const tGrad = ctx.createLinearGradient(0, tableY, 0, h);
      tGrad.addColorStop(0, '#5a3d28');
      tGrad.addColorStop(0.2, '#3d281a');
      tGrad.addColorStop(1, '#24160e');
      ctx.fillStyle = tGrad;
      ctx.fillRect(0, tableY, w, h - tableY);

      // Subtle ceramic coffee cup on foreground corner
      const cupX = w * 0.78;
      const cupY = h * 0.83;
      ctx.fillStyle = '#e7e2d8';
      ctx.beginPath();
      ctx.ellipse(cupX, cupY + 18, 28, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5f2ec';
      ctx.fillRect(cupX - 18, cupY - 8, 36, 26);
      ctx.beginPath();
      ctx.ellipse(cupX, cupY - 8, 18, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6b4226';
      ctx.beginPath();
      ctx.ellipse(cupX, cupY - 8, 15, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Global lighting / underexposure overlay
    if (p.lighting === 'underexposed') {
      ctx.fillStyle = 'rgba(4, 6, 10, 0.62)';
      ctx.fillRect(0, 0, w, h);
    } else if (p.lighting === 'backlight') {
      // Soft lens flare halo from behind
      const flare = ctx.createRadialGradient(
        g.cx * w,
        g.faceCenter.y * h - h * 0.04,
        10,
        g.cx * w,
        g.faceCenter.y * h,
        w * 0.65
      );
      flare.addColorStop(0, 'rgba(255, 250, 228, 0.35)');
      flare.addColorStop(0.5, 'rgba(255, 224, 160, 0.14)');
      flare.addColorStop(1, 'rgba(255, 224, 160, 0)');
      ctx.fillStyle = flare;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
  }

  _drawBackdrop(ctx, w, h, timestampMs, sceneMode, focalMode, p) {
    const isBacklight = p.lighting === 'backlight';
    const skyGrad = ctx.createLinearGradient(0, 0, 0, h);

    if (sceneMode === 'night') {
      skyGrad.addColorStop(0, isBacklight ? '#7b879c' : '#0d1526');
      skyGrad.addColorStop(0.55, isBacklight ? '#9ba7ba' : '#1b263b');
      skyGrad.addColorStop(1, '#12151c');
    } else if (sceneMode === 'cafe') {
      skyGrad.addColorStop(0, isBacklight ? '#f6ebd6' : '#3a2d24');
      skyGrad.addColorStop(0.6, isBacklight ? '#ebd8b7' : '#574233');
      skyGrad.addColorStop(1, '#2d2119');
    } else if (isBacklight) {
      skyGrad.addColorStop(0, '#fff9e8');
      skyGrad.addColorStop(0.58, '#fde8be');
      skyGrad.addColorStop(1, '#7a756c');
    } else {
      skyGrad.addColorStop(0, '#62839e');
      skyGrad.addColorStop(0.58, '#a6bccb');
      skyGrad.addColorStop(0.62, '#6b6f75');
      skyGrad.addColorStop(1, '#3b3e42');
    }

    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    // Bokeh / architectural hints (2x produces larger shallow-DOF bokeh circles)
    const bokehScale = focalMode === '2x' ? 1.7 : 1.0;
    if (sceneMode === 'night' || sceneMode === 'street2x' || sceneMode === 'cafe') {
      const lights = [
        [0.14, 0.24, 22, 'rgba(229, 169, 60, 0.34)'],
        [0.84, 0.19, 28, 'rgba(255, 220, 150, 0.28)'],
        [0.24, 0.48, 18, 'rgba(130, 190, 255, 0.22)'],
        [0.78, 0.42, 24, 'rgba(229, 169, 60, 0.25)'],
        [0.12, 0.64, 15, 'rgba(255, 180, 120, 0.2)'],
        [0.88, 0.62, 20, 'rgba(240, 240, 255, 0.18)']
      ];
      for (const [lx, ly, lr, col] of lights) {
        const pulse = 1 + 0.05 * Math.sin(timestampMs * 0.002 + lx * 10);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(lx * w, ly * h, lr * bokehScale * pulse, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Subtle promenade horizon & perspective pavement lines
      const horizonY = h * 0.62;
      ctx.strokeStyle = isBacklight ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(w, horizonY);
      ctx.stroke();

      for (let i = -3; i <= 3; i += 1) {
        ctx.beginPath();
        ctx.moveTo(w * 0.5 + i * w * 0.08, horizonY);
        ctx.lineTo(w * 0.5 + i * w * 0.34, h);
        ctx.stroke();
      }
    }

    // Backlight blazing sun disc
    if (isBacklight) {
      ctx.fillStyle = 'rgba(255, 252, 235, 0.88)';
      ctx.beginPath();
      ctx.arc(w * 0.52, h * 0.16, w * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawSubject(ctx, w, h, sceneMode, p, g) {
    const cx = g.cx * w;
    const headTopPx = g.headTopY * h;
    const headHPx = g.headH * h;
    const headWPx = g.headW * w;
    const faceCy = g.faceCenter.y * h;

    // Tone modulation for lighting realism
    const isBacklight = p.lighting === 'backlight';
    const skinBase = isBacklight ? '#6e5245' : '#efc7ad';
    const skinShadow = isBacklight ? '#4d372e' : '#d6a489';
    const dressColor = isBacklight ? '#1b222c' : '#2a3441';
    const topColor = isBacklight ? '#888c94' : '#f2ede4';
    const hairColor = '#1f1918';

    // Hair back layer
    ctx.fillStyle = hairColor;
    ctx.beginPath();
    ctx.ellipse(cx, headTopPx + headHPx * 0.58, headWPx * 0.66, headHPx * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    // Long flowing hair behind shoulders
    this._roundRectPath(
      ctx,
      cx - headWPx * 0.62,
      headTopPx + headHPx * 0.48,
      headWPx * 1.24,
      headHPx * 0.92,
      headWPx * 0.35
    );
    ctx.fill();

    // Legs (if not cafe)
    if (sceneMode !== 'cafe') {
      const legWidth = Math.max(8, headWPx * 0.25);
      ctx.lineCap = 'round';
      ctx.strokeStyle = skinBase;
      ctx.lineWidth = legWidth;

      // Left leg
      ctx.beginPath();
      ctx.moveTo((g.cx - g.hipHalfW * 0.55) * w, g.hipY * h);
      ctx.lineTo(g.leftKneeX * w, g.kneeY * h);
      ctx.lineTo(g.leftAnkleX * w, g.ankleY * h);
      ctx.stroke();

      // Right leg
      ctx.beginPath();
      ctx.moveTo((g.cx + g.hipHalfW * 0.55) * w, g.hipY * h);
      ctx.lineTo(g.rightKneeX * w, g.kneeY * h);
      ctx.lineTo(g.rightAnkleX * w, g.ankleY * h);
      ctx.stroke();

      // Shoes
      ctx.fillStyle = '#e8e2d8';
      ctx.beginPath();
      ctx.ellipse(g.leftAnkleX * w - 4, g.footBottomY * h - 5, legWidth * 0.9, legWidth * 0.42, 0, 0, Math.PI * 2);
      ctx.ellipse(g.rightAnkleX * w + 4, g.footBottomY * h - 5, legWidth * 0.9, legWidth * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Arms
    const armWidth = Math.max(6, headWPx * 0.2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = skinBase;
    ctx.lineWidth = armWidth;

    ctx.beginPath();
    ctx.moveTo((g.cx - g.shoulderHalfW) * w, g.shoulderY * h);
    ctx.lineTo(g.leftElbowX * w, g.elbowY * h);
    ctx.lineTo(g.leftWristX * w, g.landmarks[15].y * h);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo((g.cx + g.shoulderHalfW) * w, g.shoulderY * h);
    ctx.lineTo(g.rightElbowX * w, g.elbowY * h);
    ctx.lineTo(g.rightWristX * w, g.landmarks[16].y * h);
    ctx.stroke();

    // Torso blouse + A-line skirt/trousers
    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo((g.cx - g.shoulderHalfW) * w, g.shoulderY * h);
    ctx.lineTo((g.cx + g.shoulderHalfW) * w, g.shoulderY * h);
    ctx.lineTo((g.cx + g.hipHalfW * 0.88) * w, (g.shoulderY + g.bodyH * 0.2) * h);
    ctx.lineTo((g.cx - g.hipHalfW * 0.88) * w, (g.shoulderY + g.bodyH * 0.2) * h);
    ctx.closePath();
    ctx.fill();

    if (sceneMode !== 'cafe') {
      ctx.fillStyle = dressColor;
      ctx.beginPath();
      ctx.moveTo((g.cx - g.hipHalfW * 0.9) * w, (g.shoulderY + g.bodyH * 0.19) * h);
      ctx.lineTo((g.cx + g.hipHalfW * 0.9) * w, (g.shoulderY + g.bodyH * 0.19) * h);
      ctx.lineTo((g.cx + g.hipHalfW * 1.45) * w, (g.hipY + g.bodyH * 0.19) * h);
      ctx.lineTo((g.cx - g.hipHalfW * 1.45) * w, (g.hipY + g.bodyH * 0.19) * h);
      ctx.closePath();
      ctx.fill();
    }

    // Neck
    ctx.fillStyle = skinShadow;
    ctx.fillRect(
      cx - headWPx * 0.16,
      g.chinY * h - 4,
      headWPx * 0.32,
      Math.max(8, g.shoulderY * h - g.chinY * h + 8)
    );

    // Face oval
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, faceCy, headWPx * 0.46, headHPx * 0.44, 0, 0, Math.PI * 2);
    ctx.fillStyle = skinBase;
    ctx.fill();
    ctx.clip();

    // Split lighting shadow on right half of screen
    if (p.lighting === 'split') {
      ctx.fillStyle = 'rgba(20, 14, 12, 0.56)';
      ctx.fillRect(cx, headTopPx, headWPx, headHPx * 1.2);
    }

    // Toplight eye-socket shadow
    if (p.lighting === 'toplight') {
      ctx.fillStyle = 'rgba(22, 14, 12, 0.55)';
      ctx.beginPath();
      ctx.ellipse(cx - headWPx * 0.18, faceCy - headHPx * 0.04, headWPx * 0.13, headHPx * 0.08, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + headWPx * 0.18, faceCy - headHPx * 0.04, headWPx * 0.13, headHPx * 0.08, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Eyes (open with catchlights vs blinking)
    const eyeY = faceCy - headHPx * 0.04;
    const eyeOffX = headWPx * 0.18;
    const eyeR = Math.max(1.8, headWPx * 0.065);

    if (p.blinkTest) {
      ctx.strokeStyle = '#261b18';
      ctx.lineWidth = Math.max(1.5, eyeR * 0.6);
      for (const sx of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(cx + sx * eyeOffX, eyeY - 1, eyeR * 1.15, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
      }
    } else {
      for (const sx of [-1, 1]) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx + sx * eyeOffX, eyeY, eyeR * 1.25, eyeR * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#1f1614';
        ctx.beginPath();
        ctx.arc(cx + sx * eyeOffX, eyeY, eyeR * 0.72, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(cx + sx * eyeOffX - eyeR * 0.25, eyeY - eyeR * 0.25, eyeR * 0.24, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Eyebrows
    ctx.strokeStyle = '#2d201d';
    ctx.lineWidth = Math.max(1.4, headWPx * 0.04);
    for (const sx of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * (eyeOffX - eyeR * 1.4), eyeY - eyeR * 1.8);
      ctx.lineTo(cx + sx * (eyeOffX + eyeR * 1.4), eyeY - eyeR * 2.0);
      ctx.stroke();
    }

    // Nose & lips (smiling vs neutral)
    ctx.strokeStyle = skinShadow;
    ctx.lineWidth = Math.max(1, headWPx * 0.03);
    ctx.beginPath();
    ctx.moveTo(cx, faceCy);
    ctx.lineTo(cx - 1, faceCy + headHPx * 0.09);
    ctx.stroke();

    const mouthY = faceCy + headHPx * 0.21;
    const mouthW = headWPx * 0.16;
    ctx.strokeStyle = '#b85c58';
    ctx.lineWidth = Math.max(1.6, headWPx * 0.045);
    ctx.beginPath();
    if (p.smiling) {
      ctx.arc(cx, mouthY - headHPx * 0.03, mouthW, 0.15 * Math.PI, 0.85 * Math.PI);
    } else {
      ctx.moveTo(cx - mouthW * 0.8, mouthY);
      ctx.lineTo(cx + mouthW * 0.8, mouthY);
    }
    ctx.stroke();
    ctx.restore();

    // Hair bangs framing forehead
    ctx.fillStyle = hairColor;
    ctx.beginPath();
    ctx.arc(cx, headTopPx + headHPx * 0.34, headWPx * 0.48, Math.PI * 1.05, Math.PI * 1.95);
    ctx.fill();
  }

  _roundRectPath(ctx, x, y, w, h, r) {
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
