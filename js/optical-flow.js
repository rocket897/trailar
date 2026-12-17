// Track global motion in the visible part of the video when no gyro pose is available.
// Search several pixels in either direction: a single-step gradient estimate misses
// most of a fast pan, especially on a narrow portrait display.
const RADIUS = 8;
const SIDE = 2 * RADIUS + 1;

function subpixel(left, center, right) {
  const curvature = 2 * center - left - right;
  return curvature > 1e-6 ? (right - left) / (2 * curvature) : 0;
}

function matchFrames(prev, curr, w, h, scores) {
  // Normalized correlation ignores global exposure changes between frames.
  let sum = 0, sumSq = 0, count = 0;
  for (let y = RADIUS; y < h - RADIUS; y += 2) {
    for (let x = RADIUS; x < w - RADIUS; x += 2) {
      const a = prev[y * w + x];
      sum += a;
      sumSq += a * a;
      count++;
    }
  }
  const variance = sumSq * count - sum * sum;
  if (!count || variance < 16 * count * count) return null;

  let best = -1, peak = 0;
  for (let dy = -RADIUS; dy <= RADIUS; dy++) {
    for (let dx = -RADIUS; dx <= RADIUS; dx++) {
      const offset = dy * w + dx;
      let total = 0, squared = 0, product = 0;
      for (let y = RADIUS; y < h - RADIUS; y += 2) {
        for (let x = RADIUS; x < w - RADIUS; x += 2) {
          const idx = y * w + x;
          const b = curr[idx + offset];
          total += b;
          squared += b * b;
          product += prev[idx] * b;
        }
      }
      const v = squared * count - total * total;
      const score = v < 16 * count * count ? 0 :
        (product * count - sum * total) / Math.sqrt(variance * v);
      const index = (dy + RADIUS) * SIDE + dx + RADIUS;
      scores[index] = score;
      if (score > best) {
        best = score;
        peak = index;
      }
    }
  }

  let dx = peak % SIDE - RADIUS;
  let dy = Math.floor(peak / SIDE) - RADIUS;
  if (best < 0.6 || Math.abs(dx) === RADIUS || Math.abs(dy) === RADIUS) return null;
  // Reject ambiguous matches (repeating patterns or a single straight edge).
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] < best - 0.015) continue;
    if (Math.abs(i % SIDE - peak % SIDE) > 1 ||
        Math.abs(Math.floor(i / SIDE) - Math.floor(peak / SIDE)) > 1) return null;
  }
  if (best < 0.9999) {
    dx += subpixel(scores[peak - 1], best, scores[peak + 1]);
    dy += subpixel(scores[peak - SIDE], best, scores[peak + SIDE]);
  }
  return { dx, dy, confidence: Math.min(1, best) };
}

export class OpticalFlowStabilizer {
  constructor(width = 64, height = 48) {
    this.w = width;
    this.h = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.scores = new Float32Array(SIDE * SIDE);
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
    if (now - this.lastTickAt > 250) this.reset();
    this.lastTickAt = now;

    const w = this.w;
    const h = this.h;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const screenAspect = (window.innerWidth || 1) / Math.max(1, window.innerHeight || 1);
    const videoAspect = vw / Math.max(1, vh);
    if (this.screenAspect !== screenAspect || this.videoAspect !== videoAspect) this.reset();
    this.screenAspect = screenAspect;
    this.videoAspect = videoAspect;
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

    const match = matchFrames(this.prevGray, curr, w, h, this.scores);
    this.prevGray.set(curr);
    this.active = Boolean(match);
    if (!match) return { deltaYawDeg: 0, deltaPitchDeg: 0, confidence: 0 };

    // Match the perspective projection at the center of the screen. The video
    // crop is stretched into w by h samples, so each axis has a different scale.
    const span = 2 * Math.tan((vFovDeg * Math.PI) / 360);
    const dx = Math.abs(match.dx) < 0.04 ? 0 : match.dx;
    const dy = Math.abs(match.dy) < 0.04 ? 0 : match.dy;
    return {
      deltaYawDeg: -Math.atan(dx * span * screenAspect / w) * 180 / Math.PI,
      deltaPitchDeg: Math.atan(dy * span / h) * 180 / Math.PI,
      confidence: match.confidence,
    };
  }
}
