// bibo.run — Flying Sky Creatures & Multi-Hit AR Boss Monsters Sprite Loader
// Row 0-1 of `assets/art/bibo-sky-pests.jpg`: 4 Nano Banana 1-HP sky pests (2 wing-flap frames each).
// Plus 4 multi-hit complex monsters (Armored Beetle Knight, Cyclops Gargoyle, Lantern Yokai,
// Crowned Sky Wyvern Boss) rendered in matching thick-inked Paper-Mario cel-shaded 2-frame art
// (and automatically upgraded if `assets/art/bibo-boss-monsters.jpg` is present!).

import * as THREE from 'three';

export const SKY_CREATURE_SPECS = [
  // --- 4 Classic 1-HP Nano Banana Sky Pests ---
  {
    id: 'wasp',
    name: 'Buzz Bandit',
    tier: 'pest',
    mechanic: 'basic',
    row: 0,
    colStart: 0,
    scale: 0.78,
    speed: 2.35,
    flapHz: 9.5,
    hp: 1,
    points: 1,
    accent: '#f4b400',
  },
  {
    id: 'crow',
    name: 'Goggle Crow',
    tier: 'pest',
    mechanic: 'basic',
    row: 0,
    colStart: 2,
    scale: 0.92,
    speed: 2.1,
    flapHz: 7.2,
    hp: 1,
    points: 1,
    accent: '#2155cd',
  },
  {
    id: 'cloud',
    name: 'Storm Puff',
    tier: 'pest',
    mechanic: 'basic',
    row: 1,
    colStart: 0,
    scale: 0.86,
    speed: 1.85,
    flapHz: 6.4,
    hp: 1,
    points: 1,
    accent: '#7c3aed',
  },
  {
    id: 'moth',
    name: 'Moss Gremlin',
    tier: 'pest',
    mechanic: 'basic',
    row: 1,
    colStart: 2,
    scale: 0.84,
    speed: 2.2,
    flapHz: 8.4,
    hp: 1,
    points: 1,
    accent: '#1f6e43',
  },

  // --- 4 Multi-Hit Complex Monsters & Mini-Boss ---
  {
    id: 'beetle',
    name: 'Beetle Knight',
    tier: 'monster',
    mechanic: 'armor', // 2 HP: Hit 1 cracks bronze armor + knockback stun, Hit 2 finishes!
    row: 0,
    colStart: 0,
    scale: 1.06,
    speed: 1.95,
    flapHz: 8.2,
    hp: 2,
    points: 2,
    accent: '#d97706',
  },
  {
    id: 'gargoyle',
    name: 'Cyclops Imp',
    tier: 'monster',
    mechanic: 'dodge', // 3 HP: Side-dashes laterally after every hit!
    row: 0,
    colStart: 2,
    scale: 1.12,
    speed: 2.25,
    flapHz: 6.8,
    hp: 3,
    points: 3,
    accent: '#6366f1',
  },
  {
    id: 'lantern',
    name: 'Lantern Yokai',
    tier: 'monster',
    mechanic: 'blink', // 2 HP: Vanishes & teleports to the opposite side of Bibo on Hit 1!
    row: 1,
    colStart: 0,
    scale: 1.04,
    speed: 2.0,
    flapHz: 5.8,
    hp: 2,
    points: 2,
    accent: '#ff4d1a',
  },
  {
    id: 'wyvern',
    name: 'Sky Wyvern',
    tier: 'boss',
    mechanic: 'shield-boss', // 4 HP Mini-Boss: periodically raises magic shield that deflects throws!
    row: 1,
    colStart: 2,
    scale: 1.38,
    speed: 1.8,
    flapHz: 5.2,
    hp: 4,
    points: 5,
    accent: '#e52521',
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
  const minRB = r < b ? r : b;
  const magentaExcess = minRB - g;
  return magentaExcess > 48 && r > 125 && b > 125 && g < 145;
}

function sliceMagentaCell(img, col, row, cols = 4, rows = 2) {
  const cellW = Math.floor(img.naturalWidth / cols);
  const cellH = Math.floor(img.naturalHeight / rows);
  const insetX = Math.floor(cellW * 0.02);
  const insetY = Math.floor(cellH * 0.02);
  const sw = cellW - insetX * 2;
  const sh = cellH - insetY * 2;

  const workSize = 384;
  const work = document.createElement('canvas');
  work.width = workSize;
  work.height = workSize;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, col * cellW + insetX, row * cellH + insetY, sw, sh, 0, 0, workSize, workSize);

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
        const cap = Math.min(r, b, g + 16);
        d[p] = Math.min(r, cap);
        d[p + 2] = Math.min(b, cap);
      } else if (magExcess > 38 && r > 140 && b > 140 && g < 110) {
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

/* ============================================================================
   Hand-Inked Paper-Mario Style 2-Frame Monster Illustrations (384x384 Canvas)
   Matches Bibo's #141914 comic ink + sunlit cel-shading palette!
   ============================================================================ */
function makeMonsterTexture(drawFn) {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 384;
  const ctx = c.getContext('2d');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawFn(ctx);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function drawBeetleKnight(ctx, wingsUp) {
  const wy = wingsUp ? -46 : 38;
  // Translucent buzzing inner wings
  ctx.fillStyle = 'rgba(255, 248, 224, 0.88)';
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 9;
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(192 + s * 46, 175);
    ctx.rotate(s * (wingsUp ? -0.58 : 0.48));
    ctx.beginPath();
    ctx.ellipse(s * 68, wy * 0.25, 76, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // Armored bronze outer elytra wing-shells
  ctx.fillStyle = '#b45309';
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(192 + s * 36, 168);
    ctx.rotate(s * (wingsUp ? -0.9 : 0.35));
    ctx.beginPath();
    ctx.ellipse(s * 54, -8, 62, 30, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Gold armor trim stripe
    ctx.fillStyle = '#f4b400';
    ctx.beginPath();
    ctx.ellipse(s * 54, -14, 38, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#b45309';
    ctx.restore();
  }
  // Plump armored torso
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.ellipse(192, 222, 86, 78, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Bronze breastplate + gold shield emblem
  ctx.fillStyle = '#d97706';
  ctx.beginPath();
  ctx.ellipse(192, 232, 66, 56, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.moveTo(192, 198);
  ctx.lineTo(222, 214);
  ctx.lineTo(214, 256);
  ctx.lineTo(192, 272);
  ctx.lineTo(170, 256);
  ctx.lineTo(162, 214);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Helmet head + curved rhino horn
  ctx.fillStyle = '#92400e';
  ctx.beginPath();
  ctx.ellipse(192, 152, 68, 56, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Big curved golden horn!
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.moveTo(174, 114);
  ctx.quadraticCurveTo(182, 46, 206, 36);
  ctx.quadraticCurveTo(214, 72, 212, 114);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Dark knight visor slit + glowing gold eyes
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.roundRect(142, 138, 100, 32, 14);
  ctx.fill();
  ctx.fillStyle = '#fde047';
  ctx.beginPath();
  ctx.moveTo(154, 146);
  ctx.lineTo(182, 154);
  ctx.lineTo(158, 164);
  ctx.closePath();
  ctx.moveTo(230, 146);
  ctx.lineTo(202, 154);
  ctx.lineTo(226, 164);
  ctx.closePath();
  ctx.fill();
}

function drawCyclopsGargoyle(ctx, wingsUp) {
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 9;
  // Bat-wings
  ctx.fillStyle = '#312e81';
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(192 + s * 54, 186);
    ctx.scale(s, 1);
    ctx.beginPath();
    if (wingsUp) {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(55, -108, 124, -84);
      ctx.quadraticCurveTo(96, -24, 108, 14);
      ctx.quadraticCurveTo(68, -4, 48, 28);
      ctx.quadraticCurveTo(22, 8, 0, 26);
    } else {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(72, -16, 124, 48);
      ctx.quadraticCurveTo(84, 76, 72, 104);
      ctx.quadraticCurveTo(44, 58, 22, 74);
      ctx.quadraticCurveTo(10, 42, 0, 32);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // Curved ivory horns
  ctx.fillStyle = '#f4eee2';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(192 + s * 36, 118);
    ctx.quadraticCurveTo(192 + s * 78, 72, 192 + s * 62, 46);
    ctx.quadraticCurveTo(192 + s * 42, 78, 192 + s * 16, 108);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  // Plump slate-indigo stone body
  ctx.fillStyle = '#4f46e5';
  ctx.beginPath();
  ctx.ellipse(192, 206, 84, 92, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Lighter belly patch
  ctx.fillStyle = '#818cf8';
  ctx.beginPath();
  ctx.ellipse(192, 242, 54, 42, 0, 0, Math.PI * 2);
  ctx.fill();
  // Huge expressive glowing cyclops eye!
  ctx.fillStyle = '#fffdf8';
  ctx.beginPath();
  ctx.arc(192, 174, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.arc(192, 176, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.arc(192, 176, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(182, 164, 7, 0, Math.PI * 2);
  ctx.fill();
  // Cheeky furrowed brow + toothy grin
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(142, 134);
  ctx.lineTo(192, 148);
  ctx.lineTo(242, 134);
  ctx.stroke();
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.arc(192, 236, 30, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fffdf8';
  ctx.beginPath();
  ctx.moveTo(170, 238);
  ctx.lineTo(180, 254);
  ctx.lineTo(188, 238);
  ctx.moveTo(196, 238);
  ctx.lineTo(204, 254);
  ctx.lineTo(214, 238);
  ctx.fill();
}

function drawLanternYokai(ctx, wingsUp) {
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 9;
  // Fluttering cream-and-gold paper ribbon wings
  ctx.fillStyle = '#f4eee2';
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(192 + s * 68, 186);
    ctx.rotate(s * (wingsUp ? -0.45 : 0.42));
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.quadraticCurveTo(s * 68, -42, s * 102, -6);
    ctx.quadraticCurveTo(s * 72, 28, 0, 22);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f4b400';
    ctx.fillRect(s > 0 ? 16 : -66, -4, 50, 10);
    ctx.fillStyle = '#f4eee2';
    ctx.restore();
  }
  // Paper lantern vermilion oval body with horizontal ribs
  ctx.fillStyle = '#ff4d1a';
  ctx.beginPath();
  ctx.ellipse(192, 198, 86, 104, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Warm cream inner glow band
  ctx.fillStyle = '#fde68a';
  ctx.beginPath();
  ctx.ellipse(192, 198, 60, 82, 0, 0, Math.PI * 2);
  ctx.fill();
  // Ribs
  ctx.strokeStyle = 'rgba(20, 25, 20, 0.35)';
  ctx.lineWidth = 5;
  for (const ry of [146, 198, 250]) {
    ctx.beginPath();
    ctx.moveTo(116, ry);
    ctx.quadraticCurveTo(192, ry + 14, 268, ry);
    ctx.stroke();
  }
  // Wooden top & bottom lantern caps
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 9;
  ctx.fillStyle = '#292524';
  ctx.beginPath();
  ctx.roundRect(142, 82, 100, 26, 10);
  ctx.roundRect(148, 290, 88, 24, 10);
  ctx.fill();
  ctx.stroke();
  // Golden hanging ring on top
  ctx.strokeStyle = '#f4b400';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(192, 68, 16, 0, Math.PI * 2);
  ctx.stroke();
  // Goofy Yokai eyes (one winks on frame 1!)
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 8;
  ctx.fillStyle = '#fffdf8';
  ctx.beginPath();
  ctx.arc(162, 168, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.arc(166, 168, 10, 0, Math.PI * 2);
  ctx.fill();
  if (wingsUp) {
    ctx.fillStyle = '#fffdf8';
    ctx.beginPath();
    ctx.arc(222, 168, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#141914';
    ctx.beginPath();
    ctx.arc(218, 168, 10, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(202, 168);
    ctx.quadraticCurveTo(222, 152, 242, 168);
    ctx.stroke();
  }
  // Wide grin + cheeky golden flame tongue!
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.ellipse(192, 224, 48, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.moveTo(176, 226);
  ctx.quadraticCurveTo(192, wingsUp ? 286 : 272, 212, 226);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

function drawSkyWyvernBoss(ctx, wingsUp) {
  ctx.strokeStyle = '#141914';
  ctx.lineWidth = 9;
  // Blazing crimson & gold dragon wings
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(192 + s * 56, 184);
    ctx.scale(s, 1);
    ctx.fillStyle = '#e52521';
    ctx.beginPath();
    if (wingsUp) {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(54, -124, 134, -96);
      ctx.quadraticCurveTo(118, -32, 128, 14);
      ctx.quadraticCurveTo(84, -8, 62, 34);
      ctx.quadraticCurveTo(28, 10, 0, 32);
    } else {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(82, -20, 134, 58);
      ctx.quadraticCurveTo(96, 84, 80, 118);
      ctx.quadraticCurveTo(46, 66, 22, 86);
      ctx.quadraticCurveTo(8, 44, 0, 36);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Gold wing membrane glow
    ctx.fillStyle = '#f4b400';
    ctx.beginPath();
    ctx.arc(54, wingsUp ? -26 : 36, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Plump dragon body + cream belly plates
  ctx.fillStyle = '#ff4d1a';
  ctx.beginPath();
  ctx.ellipse(192, 222, 84, 84, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fef3c7';
  ctx.beginPath();
  ctx.ellipse(192, 244, 52, 54, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Dragon head + snout
  ctx.fillStyle = '#e52521';
  ctx.beginPath();
  ctx.ellipse(192, 146, 68, 56, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Crooked golden boss crown!!
  ctx.save();
  ctx.translate(192, 86);
  ctx.rotate(-0.12);
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.moveTo(-42, 16);
  ctx.lineTo(-48, -28);
  ctx.lineTo(-18, -4);
  ctx.lineTo(0, -36);
  ctx.lineTo(18, -4);
  ctx.lineTo(48, -28);
  ctx.lineTo(42, 16);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // Fierce-cute glowing gold dragon eyes
  for (const s of [-1, 1]) {
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.ellipse(192 + s * 28, 138, 17, 19, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#141914';
    ctx.beginPath();
    ctx.ellipse(192 + s * 26, 140, 7, 11, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Angry brows + roaring ember mouth!
  ctx.beginPath();
  ctx.moveTo(144, 118);
  ctx.lineTo(182, 130);
  ctx.moveTo(240, 118);
  ctx.lineTo(202, 130);
  ctx.stroke();
  ctx.fillStyle = '#141914';
  ctx.beginPath();
  ctx.ellipse(192, 178, 36, wingsUp ? 22 : 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f4b400';
  ctx.beginPath();
  ctx.ellipse(192, 182, 20, wingsUp ? 12 : 7, 0, 0, Math.PI * 2);
  ctx.fill();
}

function buildHandInkedMonsterFrames(id) {
  const drawers = {
    beetle: drawBeetleKnight,
    gargoyle: drawCyclopsGargoyle,
    lantern: drawLanternYokai,
    wyvern: drawSkyWyvernBoss,
  };
  const fn = drawers[id];
  if (!fn) return null;
  return [
    makeMonsterTexture((ctx) => fn(ctx, true)),
    makeMonsterTexture((ctx) => fn(ctx, false)),
  ];
}

/**
 * Load all 8 flying enemy types (4 Nano Banana sky pests + 4 multi-hit complex monsters/bosses).
 * If `assets/art/bibo-boss-monsters.jpg` exists, automatically slices Nano Banana art for the 4 bosses;
 * otherwise seamlessly uses the hand-inked Paper-Mario 2-frame monster textures!
 */
export async function loadSkyCreatureSprites() {
  const pestUrl = new URL('../assets/art/bibo-sky-pests.jpg?v=1', import.meta.url).href;
  const bossUrl = new URL('../assets/art/bibo-boss-monsters.jpg?v=1', import.meta.url).href;

  const [pestImg, bossImg] = await Promise.all([
    loadImage(pestUrl).catch(() => null),
    loadImage(bossUrl).catch(() => null),
  ]);

  const result = [];
  for (const spec of SKY_CREATURE_SPECS) {
    if (spec.tier === 'pest') {
      if (!pestImg) continue;
      result.push({
        ...spec,
        frames: [
          sliceMagentaCell(pestImg, spec.colStart, spec.row, 4, 2),
          sliceMagentaCell(pestImg, spec.colStart + 1, spec.row, 4, 2),
        ],
      });
    } else {
      const frames = bossImg
        ? [
            sliceMagentaCell(bossImg, spec.colStart, spec.row, 4, 2),
            sliceMagentaCell(bossImg, spec.colStart + 1, spec.row, 4, 2),
          ]
        : buildHandInkedMonsterFrames(spec.id);
      if (frames) {
        result.push({ ...spec, frames });
      }
    }
  }
  return result;
}
