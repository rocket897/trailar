// bibo.run — Zero-Dependency Standard QR Version 2-L Generator & Camera QR Scanner
// Enables physical in-person QR + 6-char handshake confirmation at Public Golden Beacons
// so remote GPS spoofers can NEVER forge physical meetups!

// GF(256) tables for QR Reed-Solomon (primitive poly 0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

/**
 * Encode an ASCII string (up to 32 chars, e.g. "BIBO:B7K4M9") into a spec-compliant
 * 25x25 QR Version 2-L boolean matrix (mask pattern 0, scannable by standard QR scanners!).
 */
export function encodeQrMatrixV2L(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text).slice(0, 32)));
  const size = 25;
  const dataCap = 34; // Version 2-L data codewords
  const ecCap = 10;   // Version 2-L EC codewords

  // Build bitstream: mode 0100 (byte), 8-bit length, payload, terminator, pad bytes
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCap * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    codewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < dataCap) {
    codewords.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  const ec = rsEncode(codewords, ecCap);
  const full = [...codewords, ...ec];

  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, val, isFunc = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mat[r][c] = val ? 1 : 0;
    if (isFunc) reserved[r][c] = 1;
  };

  // Finder patterns + separators
  const placeFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark =
          inside &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setModule(r0 + r, c0 + c, dark, true);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Version 2 alignment pattern centered at (18, 18)
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      setModule(18 + r, 18 + c, dark, true);
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  // Dark module
  setModule(size - 8, 8, true, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = 1;
    reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  // Place data bits in upward/downward zigzag with mask 0 ((r + c) % 2 === 0)
  const dataBits = [];
  for (const cw of full) {
    for (let b = 7; b >= 0; b--) dataBits.push((cw >> b) & 1);
  }
  let bitIdx = 0;
  let dirUp = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // Skip vertical timing column
    for (let step = 0; step < size; step++) {
      const r = dirUp ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const bit = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0;
        const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        mat[r][c] = masked;
      }
    }
    dirUp = !dirUp;
  }

  // Format bits for EC Level L (01) + Mask 0 (000) -> 15-bit BCH string = 0x77c4 (111011111000100)
  // Bit 14 is MSB, Bit 0 is LSB (ISO/IEC 18004 Figure 25):
  //   Copy 1 (top-left):
  //     Row 8, cols [0, 1, 2, 3, 4, 5, 7, 8] -> bits 14..7
  //     Col 8, rows [7, 5, 4, 3, 2, 1, 0]    -> bits 6..0
  //   Copy 2 (bottom-left + top-right):
  //     Col 8, rows [size-1 .. size-7]       -> bits 14..8  (row size-8 is always-dark module!)
  //     Row 8, cols [size-8 .. size-1]       -> bits 7..0
  const fmt = 0x77c4;
  const fBit = (idx) => (fmt >> idx) & 1;

  const topLeftH = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) {
    mat[8][topLeftH[i]] = fBit(14 - i);
  }
  const topLeftV = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 7; i++) {
    mat[topLeftV[i]][8] = fBit(6 - i);
  }

  for (let i = 0; i < 7; i++) {
    mat[size - 1 - i][8] = fBit(14 - i);
  }
  mat[size - 8][8] = 1; // Always-dark module (4*V + 9, 8) = (17, 8)
  for (let i = 0; i < 8; i++) {
    mat[8][size - 8 + i] = fBit(7 - i);
  }

  return mat;
}

/**
 * Draw a crisp sunlit hand-inked QR code for physical in-person Bibo handshake verification!
 */
export function drawHandshakeQrCanvas(canvas, code) {
  if (!canvas || !code) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const mat = encodeQrMatrixV2L(`BIBO:${code}`);
  const n = mat.length;
  const quiet = 4;
  const cell = Math.floor(Math.min(w, h) / (n + quiet * 2));
  const total = cell * (n + quiet * 2);
  const offX = Math.floor((w - total) / 2);
  const offY = Math.floor((h - total) / 2);

  ctx.fillStyle = '#fffdf8';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#141914';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        ctx.fillRect(offX + (c + quiet) * cell, offY + (r + quiet) * cell, cell, cell);
      }
    }
  }
}

export function formatHandshakeCode(code) {
  const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 6) return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  return clean;
}

export function parseHandshakePayload(rawText) {
  const txt = String(rawText || '').trim().toUpperCase();
  const match = txt.match(/(?:BIBO:)?([A-Z0-9]{3})-?([A-Z0-9]{3})/);
  return match ? `${match[1]}${match[2]}` : null;
}

/**
 * Use browser-native BarcodeDetector on the live camera <video> element to scan a partner's Bibo QR!
 */
export async function scanBiboQrFromVideo(videoEl, { timeoutMs = 12000 } = {}) {
  if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
    return { ok: false, unsupported: true };
  }
  if (!videoEl || videoEl.readyState < 2) {
    return { ok: false, error: 'camera-not-ready' };
  }

  let detector;
  try {
    detector = new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch {
    return { ok: false, unsupported: true };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const codes = await detector.detect(videoEl);
      for (const item of codes) {
        const parsed = parseHandshakePayload(item.rawValue);
        if (parsed) return { ok: true, code: parsed };
      }
    } catch {
      // retry next frame
    }
    await new Promise((r) => setTimeout(r, 220));
  }
  return { ok: false, error: 'timeout' };
}
