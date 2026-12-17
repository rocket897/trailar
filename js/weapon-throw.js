// bibo.run — Nano Banana Animated Throwing Weapons (Ninja Star Shuriken & Throwing Kunai)
// Slices the 4x2 #FF00FF magenta-keyed Nano Banana sprite sheet (`assets/art/bibo-weapons.jpg`)
// and animates crisp, fast perspective throws from the bottom edge of the screen straight into creatures!

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function isMagentaBg(r, g, b) {
  const minRB = r < b ? r : b;
  const magentaExcess = minRB - g;
  return magentaExcess > 46 && r > 125 && b > 125 && g < 148;
}

function sliceWeaponCell(img, col, row, cols = 4, rows = 2) {
  const cellW = Math.floor(img.naturalWidth / cols);
  const cellH = Math.floor(img.naturalHeight / rows);
  const insetX = Math.floor(cellW * 0.02);
  const insetY = Math.floor(cellH * 0.02);
  const sw = cellW - insetX * 2;
  const sh = cellH - insetY * 2;

  const size = 256;
  const work = document.createElement('canvas');
  work.width = size;
  work.height = size;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, col * cellW + insetX, row * cellH + insetY, sw, sh, 0, 0, size, size);

  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;
  const total = size * size;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (idx) => {
    if (visited[idx]) return;
    const p = idx * 4;
    if (isMagentaBg(d[p], d[p + 1], d[p + 2])) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < size; x++) {
    tryPush(x);
    tryPush((size - 1) * size + x);
  }
  for (let y = 0; y < size; y++) {
    tryPush(y * size);
    tryPush(y * size + (size - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    d[idx * 4 + 3] = 0;
    const x = idx % size;
    const y = (idx - x) / size;
    if (x > 0) tryPush(idx - 1);
    if (x < size - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - size);
    if (y < size - 1) tryPush(idx + size);
  }

  // De-fringe 1px anti-aliased edge pixels + clean interior magenta holes (e.g. inside kunai ring!)
  let minX = size;
  let minY = size;
  let maxX = 0;
  let maxY = 0;

  for (let y = 1; y < size - 1; y++) {
    const rowOff = y * size;
    for (let x = 1; x < size - 1; x++) {
      const idx = rowOff + x;
      const p = idx * 4;
      if (d[p + 3] === 0) continue;

      const r = d[p];
      const g = d[p + 1];
      const b = d[p + 2];
      const minRB = r < b ? r : b;
      const magExcess = minRB - g;

      // Clear interior magenta ring holes (e.g. shuriken center / kunai pommel ring)
      if (magExcess > 40 && r > 135 && b > 135 && g < 120) {
        d[p + 3] = 0;
        continue;
      }

      const touchesTransparent =
        d[(idx - 1) * 4 + 3] === 0 ||
        d[(idx + 1) * 4 + 3] === 0 ||
        d[(idx - size) * 4 + 3] === 0 ||
        d[(idx + size) * 4 + 3] === 0;

      if (touchesTransparent && magExcess > 20) {
        const t = Math.min(1, (magExcess - 20) / 55);
        d[p + 3] = Math.round(255 * (1 - t * 0.85));
        const cap = Math.min(r, b, g + 14);
        d[p] = Math.min(r, cap);
        d[p + 2] = Math.min(b, cap);
      }

      if (d[p + 3] > 28) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const outCtx = out.getContext('2d');

  if (maxX > minX && maxY > minY) {
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const pad = 16;
    const scale = Math.min((size - pad * 2) / bw, (size - pad * 2) / bh);
    const dw = bw * scale;
    const dh = bh * scale;
    const dx = (size - dw) * 0.5;
    const dy = (size - dh) * 0.5;
    outCtx.drawImage(work, minX, minY, bw, bh, dx, dy, dw, dh);
  } else {
    outCtx.drawImage(work, 0, 0);
  }
  return out;
}

export class WeaponThrowAnimator {
  constructor(fxLayerEl) {
    this.fxLayer = fxLayerEl;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'weapon-fx-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    if (this.fxLayer) {
      this.fxLayer.appendChild(this.canvas);
    }
    this.ctx = this.canvas.getContext('2d');
    this.frames = {
      shuriken: null, // [c0, c1, c2, c3]
      kunai: null,    // [c0, c1, c2, c3]
    };
    this.throws = [];
    this._rafId = null;
    this._throwCount = 0;
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this._loadSprites();
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth || 360;
    const h = window.innerHeight || 640;
    this._vw = w;
    this._vh = h;
    this._dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  async _loadSprites() {
    try {
      const url = new URL('../assets/art/bibo-weapons.jpg?v=1', import.meta.url).href;
      const img = await loadImage(url);
      this.frames.shuriken = [0, 1, 2, 3].map((c) => sliceWeaponCell(img, c, 0, 4, 2));
      this.frames.kunai = [0, 1, 2, 3].map((c) => sliceWeaponCell(img, c, 1, 4, 2));
    } catch (err) {
      console.warn('[WeaponThrow] Could not load Nano Banana weapons sheet:', err);
    }
  }

  /**
   * Launch an animated Nano Banana Ninja Star or Throwing Kunai straight from the bottom edge
   * of the screen (user's hand!) along a perspective arc to (targetX, targetY).
   */
  throwAt({
    targetX,
    targetY,
    getTarget = null,
    weaponType = null,
    durationMs = 195,
    onImpact = null,
  } = {}) {
    const w = this._vw || window.innerWidth || 360;
    const h = this._vh || window.innerHeight || 640;

    // Alternate playfully between Ninja Star and Throwing Kunai!
    const idx = this._throwCount++;
    const type = weaponType || (idx % 2 === 0 ? 'shuriken' : 'kunai');

    // Launch from bottom-center edge (with slight natural aim bias toward targetX)
    const startX = w * 0.5 + (targetX - w * 0.5) * 0.16;
    const startY = h + 28;

    // Gentle upward arc control point so the throw feels physical & juicy
    const ctrlX = (startX + targetX) * 0.5 + (targetX >= startX ? -22 : 22);
    const ctrlY = Math.min(startY, targetY) - Math.max(34, (startY - targetY) * 0.14);

    this.throws.push({
      type,
      startX,
      startY,
      ctrlX,
      ctrlY,
      targetX,
      targetY,
      getTarget,
      startedAt: performance.now(),
      durationMs,
      onImpact,
      impacted: false,
      trail: [],
    });

    this._ensureLoop();
    return type;
  }

  _ensureLoop() {
    if (this._rafId !== null) return;
    const step = (now) => {
      this._render(now);
      if (this.throws.length > 0) {
        this._rafId = requestAnimationFrame(step);
      } else {
        this._rafId = null;
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    };
    this._rafId = requestAnimationFrame(step);
  }

  _evalArc(tr, u) {
    const inv = 1 - u;
    const x = inv * inv * tr.startX + 2 * inv * u * tr.ctrlX + u * u * tr.targetX;
    const y = inv * inv * tr.startY + 2 * inv * u * tr.ctrlY + u * u * tr.targetY;
    // Derivative tangent for aimed kunai orientation
    const dx = 2 * inv * (tr.ctrlX - tr.startX) + 2 * u * (tr.targetX - tr.ctrlX);
    const dy = 2 * inv * (tr.ctrlY - tr.startY) + 2 * u * (tr.targetY - tr.ctrlY);
    return { x, y, dx, dy };
  }

  _drawFallbackWeapon(ctx, type, size) {
    const r = size * 0.42;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.5, size * 0.06);
    ctx.strokeStyle = '#141914';
    if (type === 'kunai') {
      ctx.fillStyle = '#dce6ee';
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.36, -r * 0.05);
      ctx.lineTo(0, r * 0.3);
      ctx.lineTo(-r * 0.36, -r * 0.05);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ff4d1a';
      ctx.fillRect(-r * 0.14, r * 0.25, r * 0.28, r * 0.45);
      ctx.strokeRect(-r * 0.14, r * 0.25, r * 0.28, r * 0.45);
    } else {
      ctx.fillStyle = '#f4b400';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? r : r * 0.36;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  _render(now) {
    const ctx = this.ctx;
    const dpr = this._dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this._vw, this._vh);

    for (let i = this.throws.length - 1; i >= 0; i--) {
      const tr = this.throws[i];
      if (typeof tr.getTarget === 'function') {
        const live = tr.getTarget();
        if (live && Number.isFinite(live.sx) && Number.isFinite(live.sy)) {
          tr.targetX = live.sx;
          tr.targetY = live.sy;
        }
      }
      const rawT = (now - tr.startedAt) / tr.durationMs;
      const t = Math.min(1, Math.max(0, rawT));

      // Snappy fast-launch easing (feels like a real hard throw from your hand!)
      const u = 1 - Math.pow(1 - t, 1.55);
      const pos = this._evalArc(tr, u);

      // Perspective scale: HUGE right near your hand at the bottom edge -> smaller as it flies away!
      const size = 128 - u * 78;
      const frameList = this.frames[tr.type];
      const frameIdx = Math.floor((now - tr.startedAt) / 34) % 4;
      const sprite = frameList && frameList[frameIdx];

      const angle =
        tr.type === 'shuriken'
          ? u * Math.PI * 5.5
          : Math.atan2(pos.dy, pos.dx) + Math.PI * 0.5;

      // Record motion trail afterimages
      tr.trail.push({ x: pos.x, y: pos.y, size, angle, sprite });
      if (tr.trail.length > 5) tr.trail.shift();

      // Draw crisp comic speed streak behind weapon
      if (tr.trail.length >= 2) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(tr.trail[0].x, tr.trail[0].y);
        for (let k = 1; k < tr.trail.length; k++) {
          ctx.lineTo(tr.trail[k].x, tr.trail[k].y);
        }
        ctx.strokeStyle =
          tr.type === 'shuriken'
            ? 'rgba(244, 180, 0, 0.52)'
            : 'rgba(255, 77, 26, 0.55)';
        ctx.lineWidth = Math.max(3, size * 0.14);
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }

      // Draw fading ghost afterimages
      for (let k = 0; k < tr.trail.length - 1; k++) {
        const g = tr.trail[k];
        const alpha = ((k + 1) / tr.trail.length) * 0.34;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(g.x, g.y);
        ctx.rotate(g.angle);
        if (g.sprite) {
          ctx.drawImage(g.sprite, -g.size * 0.5, -g.size * 0.5, g.size, g.size);
        }
        ctx.restore();
      }

      // Draw crisp foreground Nano Banana weapon frame
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(angle);
      ctx.shadowColor = 'rgba(20, 25, 20, 0.38)';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 4;
      if (sprite) {
        ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
      } else {
        this._drawFallbackWeapon(ctx, tr.type, size);
      }
      ctx.restore();

      if (t >= 1) {
        if (!tr.impacted) {
          tr.impacted = true;
          if (typeof tr.onImpact === 'function') {
            tr.onImpact();
          }
        }
        this.throws.splice(i, 1);
      }
    }
  }
}
