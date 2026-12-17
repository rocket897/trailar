// Lightweight Global Optical Flow Stabilizer (Lucas-Kanade on 64x48 grayscale video)
// Tracks frame-to-frame camera pan/tilt to smooth out noisy mobile compass jitter.

export class OpticalFlowStabilizer {
  constructor(width = 64, height = 48) {
    this.w = width;
    this.h = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.prevGray = new Float32Array(width * height);
    this.currGray = new Float32Array(width * height);
    this.hasPrev = false;
    this.lastTickAt = 0;
    this.minIntervalMs = 30; // ~33 FPS cap
    this.active = false;
  }

  reset() {
    this.hasPrev = false;
    this.active = false;
  }

  /**
   * Sample the live <video> element and estimate angular camera motion (deltaYawDeg, deltaPitchDeg).
   * Returns { deltaYawDeg, deltaPitchDeg, confidence } where confidence is in [0, 1].
   */
  sample(videoEl, vFovDeg = 64) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
      this.hasPrev = false;
      this.active = false;
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    const now = performance.now();
    if (now - this.lastTickAt < this.minIntervalMs) {
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: this.active ? 0.5 : 0, skipped: true };
    }
    this.lastTickAt = now;

    const w = this.w;
    const h = this.h;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const screenAspect = (window.innerWidth || 1) / Math.max(1, window.innerHeight || 1);
    const videoAspect = vw / Math.max(1, vh);
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    // Match CSS `object-fit: cover` crop so optical-flow pixel shifts equal visible viewport motion!
    if (videoAspect > screenAspect) {
      sw = vh * screenAspect;
      sx = (vw - sw) * 0.5;
    } else if (videoAspect < screenAspect) {
      sh = vw / screenAspect;
      sy = (vh - sh) * 0.5;
    }
    try {
      this.ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, w, h);
    } catch {
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    const data = this.ctx.getImageData(0, 0, w, h).data;
    const curr = this.currGray;
    for (let i = 0, p = 0; i < curr.length; i++, p += 4) {
      // Fast luma approximation
      curr[i] = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    }

    if (!this.hasPrev) {
      this.prevGray.set(curr);
      this.hasPrev = true;
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    const prev = this.prevGray;

    // Global Lucas-Kanade least-squares over interior 2px-strided grid
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    let sxt = 0;
    let syt = 0;
    let used = 0;

    for (let y = 3; y < h - 3; y += 2) {
      const row = y * w;
      for (let x = 3; x < w - 3; x += 2) {
        const idx = row + x;
        const ix = (curr[idx + 1] - curr[idx - 1]) * 0.5;
        const iy = (curr[idx + w] - curr[idx - w]) * 0.5;
        const gradSq = ix * ix + iy * iy;
        if (gradSq < 36) continue; // Ignore flat sky / blank surfaces

        const it = curr[idx] - prev[idx];
        sxx += ix * ix;
        sxy += ix * iy;
        syy += iy * iy;
        sxt += ix * it;
        syt += iy * it;
        used++;
      }
    }

    // Swap buffers for next frame
    this.prevGray.set(curr);

    if (used < 28) {
      this.active = false;
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    const det = sxx * syy - sxy * sxy;
    if (det < 1e4) {
      this.active = false;
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    // Solve [sxx sxy; sxy syy] * [dx; dy] = -[sxt; syt]
    const dx = -(syy * sxt - sxy * syt) / det;
    const dy = -(sxx * syt - sxy * sxt) / det;

    // Reject motion-blur outliers / sudden occlusions
    const flowMag = Math.hypot(dx, dy);
    if (!Number.isFinite(flowMag) || flowMag > 6.5) {
      this.active = false;
      return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };
    }

    // Ignore sub-pixel sensor noise when phone is held still
    const cleanDx = Math.abs(dx) < 0.04 ? 0 : dx;
    const cleanDy = Math.abs(dy) < 0.04 ? 0 : dy;

    // Convert pixel shift into degrees based on viewport FOV
    const aspect = (window.innerWidth || 1) / Math.max(1, window.innerHeight || 1);
    const hFovDeg = 2 * Math.atan(Math.tan((vFovDeg * Math.PI) / 360) * aspect) * (180 / Math.PI);

    // Camera panning right (+yaw) shifts image pixels left (dx < 0)
    // Camera tilting up (+pitch) shifts image pixels down (dy > 0)
    const deltaYawDeg = -cleanDx * (hFovDeg / w);
    const deltaPitchDeg = cleanDy * (vFovDeg / h);

    const confidence = Math.min(1, used / 140);
    this.active = confidence > 0.25;

    return {
      deltaYawDeg,
      deltaPitchDeg,
      confidence,
    };
  }
}
