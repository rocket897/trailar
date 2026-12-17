// bibo.run — Lazy 80-Object Bibo-Style YOLO Sticker Atlas (10 × 4×2 #FF00FF Chroma-Key Sheets)
// Maps COCO classId 0..79 -> assets/yolo/yolo-sheet-<0..9>.jpg (4 cols × 2 rows) on demand,
// cuts out neon #FF00FF background (including interior holes like donut/mug/scissors),
// and caches crisp transparent 128×128 canvases for 60 FPS AR overlay badges.

const SHEET_REV = 'v=71';
const SHEET_COLS = 4;
const SHEET_ROWS = 2;
const WORK_SIZE = 224;
const ICON_SIZE = 128;

const _iconCache = new Map(); // classId -> HTMLCanvasElement
const _sheetPromises = new Map(); // sheetIdx -> Promise<void>
const _failedSheets = new Set();

function isOuterMagenta(r, g, b) {
  return r > 155 && b > 155 && g < 120 && r - g > 65 && b - g > 65;
}

function isStrictInteriorMagenta(r, g, b) {
  // Pure #FF00FF trapped inside enclosed shapes (donut hole, mug handle, scissors loops, chair legs)
  return r > 195 && b > 195 && g < 80 && r - g > 125 && b - g > 125;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function sliceAndKeyCell(img, col, row) {
  const cellW = Math.floor(img.naturalWidth / SHEET_COLS);
  const cellH = Math.floor(img.naturalHeight / SHEET_ROWS);
  const padX = Math.floor(cellW * 0.015);
  const padY = Math.floor(cellH * 0.015);
  const sx = col * cellW + padX;
  const sy = row * cellH + padY;
  const sw = cellW - padX * 2;
  const sh = cellH - padY * 2;

  const work = document.createElement('canvas');
  work.width = WORK_SIZE;
  work.height = WORK_SIZE;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, WORK_SIZE, WORK_SIZE);

  const imgData = ctx.getImageData(0, 0, WORK_SIZE, WORK_SIZE);
  const d = imgData.data;
  const total = WORK_SIZE * WORK_SIZE;
  const keyed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (idx) => {
    if (keyed[idx]) return;
    const p = idx * 4;
    if (isOuterMagenta(d[p], d[p + 1], d[p + 2])) {
      keyed[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // 1) Flood-fill outer #FF00FF magenta from all 4 cell borders
  for (let x = 0; x < WORK_SIZE; x++) {
    tryPush(x);
    tryPush((WORK_SIZE - 1) * WORK_SIZE + x);
  }
  for (let y = 0; y < WORK_SIZE; y++) {
    tryPush(y * WORK_SIZE);
    tryPush(y * WORK_SIZE + (WORK_SIZE - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    d[idx * 4 + 3] = 0;
    const x = idx % WORK_SIZE;
    const y = (idx - x) / WORK_SIZE;
    if (x > 0) tryPush(idx - 1);
    if (x < WORK_SIZE - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - WORK_SIZE);
    if (y < WORK_SIZE - 1) tryPush(idx + WORK_SIZE);
  }

  // 2) Punch out pure #FF00FF trapped in enclosed interior holes (donut, mug handle, scissors)
  for (let idx = 0; idx < total; idx++) {
    if (keyed[idx]) continue;
    const p = idx * 4;
    if (isStrictInteriorMagenta(d[p], d[p + 1], d[p + 2])) {
      keyed[idx] = 1;
      d[p + 3] = 0;
    }
  }

  // 3) Softly de-fringe 1px anti-aliased magenta halo pixels touching keyed transparency
  for (let y = 1; y < WORK_SIZE - 1; y++) {
    for (let x = 1; x < WORK_SIZE - 1; x++) {
      const idx = y * WORK_SIZE + x;
      if (keyed[idx]) continue;
      if (
        keyed[idx - 1] ||
        keyed[idx + 1] ||
        keyed[idx - WORK_SIZE] ||
        keyed[idx + WORK_SIZE]
      ) {
        const p = idx * 4;
        const r = d[p];
        const g = d[p + 1];
        const b = d[p + 2];
        if (r - g > 28 && b - g > 28) {
          d[p + 3] = 0;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  // 4) Tight bounding-box crop & centered draw into final crisp ICON_SIZE × ICON_SIZE canvas
  let minX = WORK_SIZE;
  let minY = WORK_SIZE;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < WORK_SIZE; y++) {
    for (let x = 0; x < WORK_SIZE; x++) {
      if (d[(y * WORK_SIZE + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const out = document.createElement('canvas');
  out.width = ICON_SIZE;
  out.height = ICON_SIZE;
  const octx = out.getContext('2d');

  if (maxX > minX && maxY > minY) {
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const margin = 8;
    const fit = Math.min((ICON_SIZE - margin * 2) / bw, (ICON_SIZE - margin * 2) / bh);
    const dw = bw * fit;
    const dh = bh * fit;
    const dx = (ICON_SIZE - dw) * 0.5;
    const dy = (ICON_SIZE - dh) * 0.5;
    octx.drawImage(work, minX, minY, bw, bh, dx, dy, dw, dh);
  } else {
    octx.drawImage(work, 0, 0, WORK_SIZE, WORK_SIZE, 0, 0, ICON_SIZE, ICON_SIZE);
  }

  return out;
}

function ensureSheetLoaded(sheetIdx, onLoaded) {
  if (_failedSheets.has(sheetIdx)) return;
  if (_sheetPromises.has(sheetIdx)) {
    if (onLoaded) {
      _sheetPromises.get(sheetIdx).then(() => onLoaded()).catch(() => {});
    }
    return;
  }

  const url = `./assets/yolo/yolo-sheet-${sheetIdx}.jpg?${SHEET_REV}`;
  const promise = loadImage(url)
    .then((img) => {
      const baseClassId = sheetIdx * 8;
      for (let cell = 0; cell < 8; cell++) {
        const col = cell & 3;
        const row = cell >> 2;
        _iconCache.set(baseClassId + cell, sliceAndKeyCell(img, col, row));
      }
      if (onLoaded) onLoaded();
    })
    .catch((err) => {
      _failedSheets.add(sheetIdx);
      _sheetPromises.delete(sheetIdx);
      console.warn(`[YOLO] Failed to load Bibo sticker sheet ${sheetIdx}:`, err);
    });

  _sheetPromises.set(sheetIdx, promise);
}

/**
 * Return the cached transparent Bibo-style sticker canvas for a COCO classId (0..79),
 * or trigger lazy loading of its sheet and invoke onLoaded() once ready.
 */
export function getYoloStickerIcon(classId, onLoaded) {
  if (typeof classId !== 'number' || classId < 0 || classId > 79) return null;
  const cached = _iconCache.get(classId);
  if (cached) return cached;
  ensureSheetLoaded(classId >> 3, onLoaded);
  return null;
}
