// bibo.run — Nano Banana Flying Sky-Creatures Sprite Loader & Chroma-Key Slicer
// Loads the 4x2 #FF00FF magenta-keyed Nano Banana sprite sheet (`assets/art/bibo-sky-pests.jpg`)
// containing 4 mischievous winged sky-pests, each with 2 wing-flap animation frames (wings up / down).

import * as THREE from 'three';

export const SKY_CREATURE_SPECS = [
  {
    id: 'wasp',
    name: 'Buzz Bandit',
    row: 0,
    colStart: 0,
    scale: 0.78,
    speed: 2.35,
    flapHz: 9.5,
    hp: 1,
    accent: '#f4b400',
  },
  {
    id: 'crow',
    name: 'Goggle Crow',
    row: 0,
    colStart: 2,
    scale: 0.92,
    speed: 2.1,
    flapHz: 7.2,
    hp: 1,
    accent: '#2155cd',
  },
  {
    id: 'cloud',
    name: 'Storm Puff',
    row: 1,
    colStart: 0,
    scale: 0.86,
    speed: 1.85,
    flapHz: 6.4,
    hp: 1,
    accent: '#7c3aed',
  },
  {
    id: 'moth',
    name: 'Moss Gremlin',
    row: 1,
    colStart: 2,
    scale: 0.84,
    speed: 2.2,
    flapHz: 8.4,
    hp: 1,
    accent: '#1f6e43',
  },
];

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
  // Broad magenta detector safe against JPEG compression around #FF00FF
  const minRB = r < b ? r : b;
  const magentaExcess = minRB - g;
  return magentaExcess > 48 && r > 125 && b > 125 && g < 145;
}

/**
 * Extract one cell from the 4x2 sheet, flood-fill key out #FF00FF magenta from borders,
 * gently de-fringe edge pixels, and center cleanly onto a 384x384 THREE.CanvasTexture.
 */
function sliceMagentaCell(img, col, row, cols = 4, rows = 2) {
  const cellW = Math.floor(img.naturalWidth / cols);
  const cellH = Math.floor(img.naturalHeight / rows);

  // Small 2% inset avoids bleeding into neighbor cells if sheet margins are tight
  const insetX = Math.floor(cellW * 0.02);
  const insetY = Math.floor(cellH * 0.02);
  const sw = cellW - insetX * 2;
  const sh = cellH - insetY * 2;

  const workSize = 384;
  const work = document.createElement('canvas');
  work.width = workSize;
  work.height = workSize;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(
    img,
    col * cellW + insetX,
    row * cellH + insetY,
    sw,
    sh,
    0,
    0,
    workSize,
    workSize
  );

  const imgData = ctx.getImageData(0, 0, workSize, workSize);
  const d = imgData.data;
  const total = workSize * workSize;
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

  for (let x = 0; x < workSize; x++) {
    tryPush(x);
    tryPush((workSize - 1) * workSize + x);
  }
  for (let y = 0; y < workSize; y++) {
    tryPush(y * workSize);
    tryPush(y * workSize + (workSize - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    d[idx * 4 + 3] = 0;
    const x = idx % workSize;
    const y = (idx - x) / workSize;
    if (x > 0) tryPush(idx - 1);
    if (x < workSize - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - workSize);
    if (y < workSize - 1) tryPush(idx + workSize);
  }

  // Softly de-fringe 1px anti-aliased edge pixels touching transparent magenta
  let minX = workSize;
  let minY = workSize;
  let maxX = 0;
  let maxY = 0;

  for (let y = 1; y < workSize - 1; y++) {
    const rowOff = y * workSize;
    for (let x = 1; x < workSize - 1; x++) {
      const idx = rowOff + x;
      const p = idx * 4;
      if (d[p + 3] === 0) continue;

      const r = d[p];
      const g = d[p + 1];
      const b = d[p + 2];
      const minRB = r < b ? r : b;
      const magExcess = minRB - g;

      const touchesTransparent =
        d[(idx - 1) * 4 + 3] === 0 ||
        d[(idx + 1) * 4 + 3] === 0 ||
        d[(idx - workSize) * 4 + 3] === 0 ||
        d[(idx + workSize) * 4 + 3] === 0;

      if (touchesTransparent && magExcess > 22) {
        const t = Math.min(1, (magExcess - 22) / 55);
        d[p + 3] = Math.round(255 * (1 - t * 0.85));
        // Neutralize magenta halo toward dark ink
        const cap = Math.min(r, b, g + 16);
        d[p] = Math.min(r, cap);
        d[p + 2] = Math.min(b, cap);
      } else if (magExcess > 38 && r > 140 && b > 140 && g < 110) {
        // Interior magenta pocket (e.g. between wing & body)
        d[p + 3] = 0;
        continue;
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

  // Center trimmed sprite evenly in a 384x384 output canvas
  const out = document.createElement('canvas');
  out.width = workSize;
  out.height = workSize;
  const outCtx = out.getContext('2d');

  if (maxX > minX && maxY > minY) {
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const pad = 20;
    const scale = Math.min((workSize - pad * 2) / bw, (workSize - pad * 2) / bh);
    const dw = bw * scale;
    const dh = bh * scale;
    const dx = (workSize - dw) * 0.5;
    const dy = (workSize - dh) * 0.5;
    outCtx.drawImage(work, minX, minY, bw, bh, dx, dy, dw, dh);
  } else {
    outCtx.drawImage(work, 0, 0);
  }

  const tex = new THREE.CanvasTexture(out);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Load all 4 animated Nano Banana sky-creature sprite pairs.
 */
export async function loadSkyCreatureSprites() {
  const url = new URL('../assets/art/bibo-sky-pests.jpg?v=1', import.meta.url).href;
  const img = await loadImage(url);
  return SKY_CREATURE_SPECS.map((spec) => ({
    ...spec,
    frames: [
      sliceMagentaCell(img, spec.colStart, spec.row, 4, 2),
      sliceMagentaCell(img, spec.colStart + 1, spec.row, 4, 2),
    ],
  }));
}
