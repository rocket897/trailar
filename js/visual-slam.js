// bibo.run — Gyro-Guided Ground-Plane Visual-Inertial Odometry (6DoF for iOS & Standard Camera Mode)
// Tracks high-contrast corner features on the physical floor/sidewalk in <video> using
// gyro-predicted Lucas-Kanade (KLT) with forward-backward verification, ray-casts them onto
// the horizontal ground plane y = 0, and recovers real metric camera translation (dEast, dNorth)
// so Bibo stays anchored in physical space on BOTH iOS Safari and non-WebXR Android!

const DEG2RAD = Math.PI / 180;

function qConj(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

function qMul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function qRot(q, vx, vy, vz) {
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  return {
    x: vx + q.w * tx + (q.y * tz - q.z * ty),
    y: vy + q.w * ty + (q.z * tx - q.x * tz),
    z: vz + q.w * tz + (q.x * ty - q.y * tx),
  };
}

function qSlerp(a, b, t) {
  let dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    const x = a.x + (bx - a.x) * t;
    const y = a.y + (by - a.y) * t;
    const z = a.z + (bz - a.z) * t;
    const w = a.w + (bw - a.w) * t;
    const len = Math.hypot(x, y, z, w) || 1;
    return { x: x / len, y: y / len, z: z / len, w: w / len };
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const sin0 = Math.sin(theta0);
  const w0 = Math.sin((1 - t) * theta0) / sin0;
  const w1 = Math.sin(t * theta0) / sin0;
  return {
    x: a.x * w0 + bx * w1,
    y: a.y * w0 + by * w1,
    z: a.z * w0 + bz * w1,
    w: a.w * w0 + bw * w1,
  };
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length & 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5;
}

export class GroundPlaneVIO {
  constructor(width = 160, height = 120) {
    this.w = width;
    this.h = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.prevGray = new Float32Array(width * height);
    this.currGray = new Float32Array(width * height);
    this.hasPrev = false;
    this.prevQuat = null;
    this.prevAt = 0;
    // Same-clock quaternion history to match ~42ms mobile camera pipeline shutter delay!
    this._quatHistory = [];
    this.videoLatencyMs = 42;

    // Active tracked 2D corner points in normalized viewport UV [0..1]
    this.features = []; // [{ x, y, age }] in pixel coords [0..w, 0..h]
    this.maxFeatures = 32;
    this.minFeatures = 14;

    // Accumulated metric camera displacement in ENU meters relative to anchor
    this.east = 0;
    this.north = 0;
    this.inlierCount = 0;
    this.isLocked = false;
    this.lastTickAt = 0;
    this.minIntervalMs = 24; // ~40 Hz tracking
    this._lockedUntil = 0;
  }

  reset() {
    this.hasPrev = false;
    this.prevQuat = null;
    this.prevAt = 0;
    this._quatHistory = [];
    this.features = [];
    this.east = 0;
    this.north = 0;
    this.inlierCount = 0;
    this.isLocked = false;
    this._lockedUntil = 0;
  }

  resetOriginOnly() {
    this.east = 0;
    this.north = 0;
  }

  /**
   * Bilinear grayscale sample at sub-pixel (x, y).
   */
  _sample(img, x, y) {
    const x0 = x | 0;
    const y0 = y | 0;
    const fx = x - x0;
    const fy = y - y0;
    const i = y0 * this.w + x0;
    const a = img[i];
    const b = img[i + 1];
    const c = img[i + this.w];
    const d = img[i + this.w + 1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  /**
   * Track one 7x7 patch from imgA (px, py) to imgB starting at initial guess (gx, gy)
   * via 4-iteration inverse-compositional Lucas-Kanade.
   */
  _trackPatch(imgA, imgB, px, py, gx, gy) {
    const w = this.w;
    const h = this.h;
    const r = 3; // 7x7 window
    if (px < r + 2 || px >= w - r - 2 || py < r + 2 || py >= h - r - 2) return null;

    // Precompute template patch & spatial gradients in imgA
    let gxx = 0;
    let gxy = 0;
    let gyy = 0;
    const tpl = new Float32Array(49);
    const ixArr = new Float32Array(49);
    const iyArr = new Float32Array(49);
    let k = 0;

    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const sx = px + dx;
        const sy = py + dy;
        const v = this._sample(imgA, sx, sy);
        const ix = (this._sample(imgA, sx + 1, sy) - this._sample(imgA, sx - 1, sy)) * 0.5;
        const iy = (this._sample(imgA, sx, sy + 1) - this._sample(imgA, sx, sy - 1)) * 0.5;
        tpl[k] = v;
        ixArr[k] = ix;
        iyArr[k] = iy;
        gxx += ix * ix;
        gxy += ix * iy;
        gyy += iy * iy;
        k++;
      }
    }

    const det = gxx * gyy - gxy * gxy;
    if (det < 800) return null; // Flat low-texture patch

    let cx = gx;
    let cy = gy;
    let errSq = 0;

    for (let iter = 0; iter < 4; iter++) {
      if (cx < r + 2 || cx >= w - r - 2 || cy < r + 2 || cy >= h - r - 2) return null;
      let bx = 0;
      let by = 0;
      errSq = 0;
      k = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const diff = this._sample(imgB, cx + dx, cy + dy) - tpl[k];
          errSq += diff * diff;
          bx += ixArr[k] * diff;
          by += iyArr[k] * diff;
          k++;
        }
      }
      const stepX = -(gyy * bx - gxy * by) / det;
      const stepY = -(gxx * by - gxy * bx) / det;
      if (!Number.isFinite(stepX) || !Number.isFinite(stepY)) return null;
      cx += stepX;
      cy += stepY;
      if (stepX * stepX + stepY * stepY < 0.0025) break;
    }

    // Reject poor intensity match (occlusion / motion blur)
    const rmse = Math.sqrt(errSq / 49);
    if (rmse > 26) return null;
    if (Math.hypot(cx - gx, cy - gy) > 10) return null;
    return { x: cx, y: cy };
  }

  /**
   * Detect crisp Shi-Tomasi corners mostly in the lower 70% of the frame (floor / ground region).
   */
  _seedFeatures(gray) {
    const w = this.w;
    const h = this.h;
    const candidates = [];
    const yStart = Math.floor(h * 0.28);
    const yEnd = h - 7;
    const xStart = 7;
    const xEnd = w - 7;

    for (let y = yStart; y < yEnd; y += 4) {
      const row = y * w;
      for (let x = xStart; x < xEnd; x += 4) {
        // Compute 3x3 structure tensor minimum eigenvalue approximation
        let sxx = 0;
        let sxy = 0;
        let syy = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const r = (y + dy) * w;
          for (let dx = -1; dx <= 1; dx++) {
            const idx = r + x + dx;
            const ix = (gray[idx + 1] - gray[idx - 1]) * 0.5;
            const iy = (gray[idx + w] - gray[idx - w]) * 0.5;
            sxx += ix * ix;
            sxy += ix * iy;
            syy += iy * iy;
          }
        }
        const trace = sxx + syy;
        const det = sxx * syy - sxy * sxy;
        const disc = Math.sqrt(Math.max(0, trace * trace - 4 * det));
        const minEig = 0.5 * (trace - disc);
        if (minEig > 260) {
          candidates.push({ x, y, score: minEig });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    const minDistSq = 12 * 12;
    for (let i = 0; i < candidates.length && this.features.length < this.maxFeatures; i++) {
      const c = candidates[i];
      let tooClose = false;
      for (let j = 0; j < this.features.length; j++) {
        const f = this.features[j];
        const dx = f.x - c.x;
        const dy = f.y - c.y;
        if (dx * dx + dy * dy < minDistSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        this.features.push({ x: c.x, y: c.y, age: 0 });
      }
    }
  }

  /**
   * Predict where pixel (x, y) in frame prev moves in frame curr due to pure camera rotation qPrev -> qCurr.
   */
  _predictRotatedPixel(x, y, qRel, tanHalfH, tanHalfV) {
    const ndcX = (x / this.w) * 2 - 1;
    const ndcY = 1 - (y / this.h) * 2;
    const v = qRot(qRel, ndcX * tanHalfH, ndcY * tanHalfV, -1);
    if (v.z >= -0.05) return null;
    const nx = v.x / -v.z / tanHalfH;
    const ny = v.y / -v.z / tanHalfV;
    return {
      x: (nx * 0.5 + 0.5) * this.w,
      y: (0.5 - ny * 0.5) * this.h,
    };
  }

  /**
   * Intersect a camera pixel ray with the horizontal ground plane y = 0 from camera height H.
   */
  _unprojectToGround(x, y, quat, eyeHeight, tanHalfH, tanHalfV) {
    const ndcX = (x / this.w) * 2 - 1;
    const ndcY = 1 - (y / this.h) * 2;
    const d = qRot(quat, ndcX * tanHalfH, ndcY * tanHalfV, -1);
    // Only accept rays clearly pointing downward onto the floor (avoids horizon infinity amplification)
    if (d.y > -0.14) return null;
    const t = eyeHeight / -d.y;
    // Cap max ground distance at 16m so distant noisy rays don't blow up translation estimates
    if (t > 16 || t < 0.35) return null;
    return {
      east: d.x * t,
      north: -d.z * t,
    };
  }

  /**
   * Sample the quaternion at `now - videoLatencyMs` (same performance.now() clock)
   * so gyro rotation stays aligned with the camera pipeline's ~2-3 frame video delay.
   */
  _recordAndMatchQuat(now, currQuat) {
    const qCopy = { x: currQuat.x, y: currQuat.y, z: currQuat.z, w: currQuat.w };
    const hist = this._quatHistory;
    hist.push({ at: now, q: qCopy });
    while (hist.length > 16 || (hist.length > 2 && now - hist[0].at > 260)) {
      hist.shift();
    }
    const targetAt = now - this.videoLatencyMs;
    if (hist.length < 2 || targetAt <= hist[0].at) {
      return hist[0].q;
    }
    for (let i = hist.length - 2; i >= 0; i--) {
      const a = hist[i];
      const b = hist[i + 1];
      if (targetAt >= a.at && targetAt <= b.at && b.at > a.at) {
        return qSlerp(a.q, b.q, (targetAt - a.at) / (b.at - a.at));
      }
    }
    return qCopy;
  }

  /**
   * Process one camera video frame + current 3D ENU camera quaternion to estimate physical translation.
   */
  update(videoEl, currQuat, vFovDeg = 64, eyeHeight = 1.65) {
    const now = performance.now();
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight || !currQuat) {
      this.isLocked = false;
      return { east: this.east, north: this.north, locked: false, inliers: 0 };
    }

    // Always record fresh 60Hz gyro pose even on frames skipped by minIntervalMs!
    const qMatched = this._recordAndMatchQuat(now, currQuat);

    if (now - this.lastTickAt < this.minIntervalMs) {
      return {
        east: this.east,
        north: this.north,
        locked: now < this._lockedUntil,
        inliers: this.inlierCount,
      };
    }
    const dt = this.prevAt > 0 ? Math.max(0.01, (now - this.prevAt) / 1000) : 0.033;
    this.lastTickAt = now;

    // Match CSS `object-fit: cover` crop so pixel geometry matches the Three.js camera exactly!
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const screenAspect = (window.innerWidth || 1) / Math.max(1, window.innerHeight || 1);
    const videoAspect = vw / Math.max(1, vh);
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (videoAspect > screenAspect) {
      sw = vh * screenAspect;
      sx = (vw - sw) * 0.5;
    } else if (videoAspect < screenAspect) {
      sh = vw / screenAspect;
      sy = (vh - sh) * 0.5;
    }

    try {
      this.ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, this.w, this.h);
    } catch {
      return { east: this.east, north: this.north, locked: false, inliers: 0 };
    }

    const rgba = this.ctx.getImageData(0, 0, this.w, this.h).data;
    const curr = this.currGray;
    for (let i = 0, p = 0; i < curr.length; i++, p += 4) {
      curr[i] = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
    }

    const qCopy = qMatched;

    if (!this.hasPrev || !this.prevQuat) {
      this.prevGray.set(curr);
      this.prevQuat = qCopy;
      this.prevAt = now;
      this.hasPrev = true;
      this.features = [];
      this._seedFeatures(curr);
      return { east: this.east, north: this.north, locked: false, inliers: 0 };
    }

    // Relative rotation from prev camera frame into curr camera frame: qRel = conj(qCurr) * qPrev
    const qRel = qMul(qConj(qCopy), this.prevQuat);
    const rotAngleRad = 2 * Math.acos(Math.min(1, Math.abs(qRel.w)));
    const angSpeedDegPerSec = (rotAngleRad / DEG2RAD) / dt;

    const tanHalfV = Math.tan((vFovDeg * DEG2RAD) * 0.5);
    const tanHalfH = tanHalfV * screenAspect;

    const nextFeatures = [];
    const dEasts = [];
    const dNorths = [];

    for (let i = 0; i < this.features.length; i++) {
      const f = this.features[i];
      const pred = this._predictRotatedPixel(f.x, f.y, qRel, tanHalfH, tanHalfV);
      if (!pred) continue;

      // Forward KLT: prev -> curr starting from gyro-predicted pixel
      const fwd = this._trackPatch(this.prevGray, curr, f.x, f.y, pred.x, pred.y);
      if (!fwd) continue;

      // Backward KLT consistency check: curr -> prev (rejects shadows, moving cars & blur!)
      const bwd = this._trackPatch(curr, this.prevGray, fwd.x, fwd.y, f.x, f.y);
      if (!bwd || Math.hypot(bwd.x - f.x, bwd.y - f.y) > 0.9) continue;

      nextFeatures.push({ x: fwd.x, y: fwd.y, age: f.age + 1 });

      // Intersect both frames' rays onto physical floor plane y = 0 -> pure physical translation!
      const pPrev = this._unprojectToGround(f.x, f.y, this.prevQuat, eyeHeight, tanHalfH, tanHalfV);
      const pCurr = this._unprojectToGround(fwd.x, fwd.y, qCopy, eyeHeight, tanHalfH, tanHalfV);
      if (!pPrev || !pCurr) continue;

      const de = pPrev.east - pCurr.east;
      const dn = pPrev.north - pCurr.north;
      if (Math.hypot(de, dn) < 0.45) {
        dEasts.push(de);
        dNorths.push(dn);
      }
    }

    this.features = nextFeatures;
    if (this.features.length < this.minFeatures) {
      this._seedFeatures(curr);
    }

    this.prevGray.set(curr);
    this.prevQuat = qCopy;
    this.prevAt = now;

    // Require strong consensus (>= 5 ground features) + reject rapid wrist-whip latency artifacts
    if (dEasts.length >= 5) {
      const medE = median(dEasts);
      const medN = median(dNorths);

      // Compute inlier spread (MAD) so noisy non-planar scenes never inject wild drift
      let inliers = 0;
      let sumE = 0;
      let sumN = 0;
      for (let i = 0; i < dEasts.length; i++) {
        const err = Math.hypot(dEasts[i] - medE, dNorths[i] - medN);
        if (err < 0.085) {
          inliers++;
          sumE += dEasts[i];
          sumN += dNorths[i];
        }
      }

      this.inlierCount = inliers;
      if (inliers >= 4) {
        const stepE = sumE / inliers;
        const stepN = sumN / inliers;
        const stepDist = Math.hypot(stepE, stepN);

        // Attenuate during brisk pans (>18 deg/s) so any residual camera-latency mismatch never causes fake translation
        const whipGain =
          angSpeedDegPerSec > 50
            ? 0
            : angSpeedDegPerSec > 18
              ? 1 - (angSpeedDegPerSec - 18) / 32
              : 1;

        // Tiny 2.5mm noise deadzone prevents stationary drift while preserving slow physical steps!
        if (stepDist > 0.0025 && stepDist < 0.32 && whipGain > 0) {
          this.east += stepE * whipGain;
          this.north += stepN * whipGain;
        }
        this.isLocked = true;
        this._lockedUntil = now + 450;
      } else {
        this.isLocked = now < this._lockedUntil;
      }
    } else {
      this.inlierCount = dEasts.length;
      this.isLocked = now < this._lockedUntil;
    }

    return {
      east: this.east,
      north: this.north,
      locked: this.isLocked,
      inliers: this.inlierCount,
    };
  }
}
