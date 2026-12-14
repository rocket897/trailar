// Hand-Inked 2.5D Paper-Bibo Prop Texture Generator (Canvas2D -> THREE.CanvasTexture)
// Matches Nano Banana Bibo sprites with thick #141914 forest-ink outlines, warm #F4EEE2 highlights,
// trail-blaze vermilion #FF4D1A, sun-gold #F4B400, and vivid cobalt #2155CD. Zero extra downloads!

import * as THREE from 'three';

const INK = '#141914';
const PAPER = '#f4eee2';
const BLAZE = '#ff4d1a';
const BLAZE_LIGHT = '#ff7b47';
const BLAZE_DARK = '#c9330a';
const GOLD = '#f4b400';
const GOLD_LIGHT = '#ffe066';
const GOLD_DARK = '#c48600';
const COBALT = '#2155cd';
const COBALT_LIGHT = '#6096ff';
const COBALT_DARK = '#16388a';
const DANGER = '#d92638';

function makeCanvasTexture(size, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function drawFourPointStar(ctx, cx, cy, outerR, innerR, fill) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = Math.max(4, outerR * 0.22);
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function makeDiamondOrbTexture(mainColor, lightColor, darkColor, starColor) {
  return makeCanvasTexture(512, (ctx) => {
    const cx = 256;
    const cy = 264;
    const rx = 144;
    const ry = 186;

    // Soft warm glow halo behind the inked gem
    const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, 220);
    grad.addColorStop(0, lightColor + '66');
    grad.addColorStop(1, lightColor + '00');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 220, 0, Math.PI * 2);
    ctx.fill();

    // Base diamond silhouette
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx - rx, cy);
    ctx.closePath();
    ctx.fillStyle = mainColor;
    ctx.fill();

    // Top-left sunlit highlight facet
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx - rx, cy);
    ctx.lineTo(cx - rx * 0.32, cy - ry * 0.08);
    ctx.closePath();
    ctx.fillStyle = lightColor;
    ctx.fill();

    // Bottom-right shaded facet
    ctx.beginPath();
    ctx.moveTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx + rx * 0.25, cy + ry * 0.08);
    ctx.closePath();
    ctx.fillStyle = darkColor;
    ctx.fill();

    // Inner bevel diamond
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry * 0.56);
    ctx.lineTo(cx + rx * 0.54, cy);
    ctx.lineTo(cx, cy + ry * 0.56);
    ctx.lineTo(cx - rx * 0.54, cy);
    ctx.closePath();
    ctx.fillStyle = lightColor;
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Glossy cream comic highlight pill
    ctx.beginPath();
    ctx.ellipse(cx - 34, cy - 52, 16, 36, 0.45, 0, Math.PI * 2);
    ctx.fillStyle = PAPER;
    ctx.fill();

    // Thick outer forest-ink outline
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx - rx, cy);
    ctx.closePath();
    ctx.lineWidth = 22;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Orbiting cartoon sparkle stars
    drawFourPointStar(ctx, 102, 114, 34, 12, starColor);
    drawFourPointStar(ctx, 412, 148, 24, 9, PAPER);
    drawFourPointStar(ctx, 396, 392, 28, 10, starColor);
  });
}

function makeGroundArrowTexture(fillColor, highlightColor) {
  return makeCanvasTexture(512, (ctx) => {
    // Points toward TOP of canvas (-Z in Three.js when rotated -PI/2 around X)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(256, 46);
    ctx.lineTo(444, 294);
    ctx.lineTo(348, 336);
    ctx.lineTo(256, 212);
    ctx.lineTo(164, 336);
    ctx.lineTo(68, 294);
    ctx.closePath();

    // Hard comic offset drop shadow
    ctx.save();
    ctx.translate(0, 18);
    ctx.fillStyle = 'rgba(20, 25, 20, 0.32)';
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = fillColor;
    ctx.fill();

    // Crisp inner highlight stripe
    ctx.beginPath();
    ctx.moveTo(256, 98);
    ctx.lineTo(392, 276);
    ctx.lineTo(352, 294);
    ctx.lineTo(256, 168);
    ctx.lineTo(160, 294);
    ctx.lineTo(120, 276);
    ctx.closePath();
    ctx.fillStyle = highlightColor;
    ctx.fill();

    // Thick ink border
    ctx.beginPath();
    ctx.moveTo(256, 46);
    ctx.lineTo(444, 294);
    ctx.lineTo(348, 336);
    ctx.lineTo(256, 212);
    ctx.lineTo(164, 336);
    ctx.lineTo(68, 294);
    ctx.closePath();
    ctx.lineWidth = 22;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Trailing dash dot behind chevron (matches title screen dotted trail!)
    ctx.beginPath();
    ctx.roundRect(220, 386, 72, 76, 22);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.lineWidth = 18;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.restore();
  });
}

function makeGuideDartTexture(fillColor, highlightColor) {
  return makeCanvasTexture(512, (ctx) => {
    // Sleek comic pointer dart pointing toward TOP (-Z)
    ctx.beginPath();
    ctx.moveTo(256, 36);
    ctx.lineTo(426, 438);
    ctx.lineTo(256, 354);
    ctx.lineTo(86, 438);
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();

    // Left sunlit half highlight
    ctx.beginPath();
    ctx.moveTo(256, 36);
    ctx.lineTo(256, 354);
    ctx.lineTo(86, 438);
    ctx.closePath();
    ctx.fillStyle = highlightColor;
    ctx.fill();

    // Center rib
    ctx.beginPath();
    ctx.moveTo(256, 48);
    ctx.lineTo(256, 348);
    ctx.lineWidth = 14;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Outer ink border
    ctx.beginPath();
    ctx.moveTo(256, 36);
    ctx.lineTo(426, 438);
    ctx.lineTo(256, 354);
    ctx.lineTo(86, 438);
    ctx.closePath();
    ctx.lineWidth = 24;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();
  });
}

function makeGroundRingTexture(ringColor) {
  return makeCanvasTexture(512, (ctx) => {
    const cx = 256;
    const cy = 256;

    // Soft center shadow disc
    ctx.beginPath();
    ctx.arc(cx, cy, 138, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20, 25, 20, 0.22)';
    ctx.fill();

    // Thick outer ink ring
    ctx.beginPath();
    ctx.arc(cx, cy, 198, 0, Math.PI * 2);
    ctx.lineWidth = 52;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Vibrant colored ring inside ink
    ctx.beginPath();
    ctx.arc(cx, cy, 198, 0, Math.PI * 2);
    ctx.lineWidth = 28;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    // Inner dashed cream accents
    ctx.save();
    ctx.setLineDash([28, 28]);
    ctx.beginPath();
    ctx.arc(cx, cy, 142, 0, Math.PI * 2);
    ctx.lineWidth = 12;
    ctx.strokeStyle = PAPER;
    ctx.stroke();
    ctx.restore();
  });
}

function makeSummitTrophyTexture() {
  return makeCanvasTexture(512, (ctx) => {
    const cx = 256;

    // Warm golden sunburst behind crown
    const grad = ctx.createRadialGradient(cx, 240, 30, cx, 240, 230);
    grad.addColorStop(0, 'rgba(255, 224, 102, 0.65)');
    grad.addColorStop(1, 'rgba(255, 224, 102, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, 240, 230, 0, Math.PI * 2);
    ctx.fill();

    // Trophy handles
    ctx.lineWidth = 24;
    ctx.strokeStyle = INK;
    ctx.beginPath();
    ctx.arc(146, 210, 56, Math.PI * 0.55, Math.PI * 1.45);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(366, 210, 56, -Math.PI * 0.45, Math.PI * 0.45);
    ctx.stroke();

    ctx.lineWidth = 10;
    ctx.strokeStyle = GOLD;
    ctx.beginPath();
    ctx.arc(146, 210, 56, Math.PI * 0.55, Math.PI * 1.45);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(366, 210, 56, -Math.PI * 0.45, Math.PI * 0.45);
    ctx.stroke();

    // Pedestal base
    ctx.fillStyle = GOLD_DARK;
    ctx.beginPath();
    ctx.roundRect(168, 396, 176, 54, 16);
    ctx.fill();
    ctx.lineWidth = 18;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Stem
    ctx.fillStyle = GOLD;
    ctx.fillRect(228, 336, 56, 64);
    ctx.strokeRect(228, 336, 56, 64);

    // Crowned Cup body
    ctx.beginPath();
    ctx.moveTo(132, 134);
    ctx.lineTo(188, 176);
    ctx.lineTo(256, 98);
    ctx.lineTo(324, 176);
    ctx.lineTo(380, 134);
    ctx.lineTo(354, 294);
    ctx.quadraticCurveTo(256, 368, 158, 294);
    ctx.closePath();
    ctx.fillStyle = GOLD;
    ctx.fill();

    // Cup highlight
    ctx.beginPath();
    ctx.ellipse(208, 240, 22, 48, -0.15, 0, Math.PI * 2);
    ctx.fillStyle = GOLD_LIGHT;
    ctx.fill();

    ctx.lineWidth = 20;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Center vermilion gem on cup
    ctx.beginPath();
    ctx.moveTo(256, 198);
    ctx.lineTo(292, 244);
    ctx.lineTo(256, 290);
    ctx.lineTo(220, 244);
    ctx.closePath();
    ctx.fillStyle = BLAZE;
    ctx.fill();
    ctx.lineWidth = 14;
    ctx.strokeStyle = INK;
    ctx.stroke();

    drawFourPointStar(ctx, 104, 108, 32, 11, PAPER);
    drawFourPointStar(ctx, 412, 118, 28, 10, BLAZE);
    drawFourPointStar(ctx, 396, 356, 24, 9, GOLD_LIGHT);
  });
}

function makeHazardSignTexture() {
  return makeCanvasTexture(512, (ctx) => {
    const cx = 256;

    // Wooden post anchored at bottom y = 500
    ctx.fillStyle = '#a86b3a';
    ctx.beginPath();
    ctx.roundRect(232, 320, 48, 180, 10);
    ctx.fill();
    ctx.lineWidth = 18;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Chunky warning triangle sign
    ctx.beginPath();
    ctx.moveTo(cx, 54);
    ctx.lineTo(436, 358);
    ctx.lineTo(76, 358);
    ctx.closePath();
    ctx.fillStyle = GOLD;
    ctx.fill();
    ctx.lineWidth = 26;
    ctx.strokeStyle = DANGER;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.lineWidth = 12;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Bold exclamation mark
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(236, 152, 40, 112, 16);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, 304, 22, 0, Math.PI * 2);
    ctx.fill();
  });
}

function makeBurstStarTexture(fillColor) {
  return makeCanvasTexture(128, (ctx) => {
    drawFourPointStar(ctx, 64, 64, 52, 20, fillColor);
  });
}

function makeBurstHeartTexture() {
  return makeCanvasTexture(128, (ctx) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(64, 108);
    ctx.bezierCurveTo(18, 76, 12, 34, 38, 22);
    ctx.bezierCurveTo(54, 15, 64, 30, 64, 38);
    ctx.bezierCurveTo(64, 30, 74, 15, 90, 22);
    ctx.bezierCurveTo(116, 34, 110, 76, 64, 108);
    ctx.closePath();
    ctx.fillStyle = '#ff4d6d';
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = INK;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Cute warm highlight pill
    ctx.beginPath();
    ctx.ellipse(42, 42, 8, 13, -0.45, 0, Math.PI * 2);
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.restore();
  });
}

function makeConfettiPieceTexture(fillColor) {
  return makeCanvasTexture(96, (ctx) => {
    ctx.save();
    ctx.translate(48, 48);
    ctx.rotate(-0.32);
    ctx.fillStyle = fillColor;
    ctx.beginPath();
    ctx.roundRect(-28, -16, 56, 32, 8);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.restore();
  });
}

function makeHighFiveStickerTexture() {
  return makeCanvasTexture(256, (ctx) => {
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(-0.07);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(-114, -52 + 12, 228, 104, 24);
    ctx.fill();

    ctx.fillStyle = BLAZE;
    ctx.beginPath();
    ctx.roundRect(-114, -52, 228, 104, 24);
    ctx.fill();
    ctx.lineWidth = 14;
    ctx.strokeStyle = INK;
    ctx.stroke();

    ctx.fillStyle = PAPER;
    ctx.font = '900 46px "Space Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HIGH 5!', 0, 3);
    ctx.restore();
  });
}

function makePlusOneTexture() {
  return makeCanvasTexture(256, (ctx) => {
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(-0.08);
    // Offset ink shadow
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(-96, -54 + 12, 192, 108, 26);
    ctx.fill();

    // Gold comic sticker body
    ctx.fillStyle = GOLD;
    ctx.beginPath();
    ctx.roundRect(-96, -54, 192, 108, 26);
    ctx.fill();
    ctx.lineWidth = 14;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Bold "+1" text
    ctx.fillStyle = INK;
    ctx.font = '900 72px "Space Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('+1', 0, 4);
    ctx.restore();
  });
}

export function createHandInkedPropTextures() {
  return {
    orbNext: makeDiamondOrbTexture(BLAZE, BLAZE_LIGHT, BLAZE_DARK, GOLD),
    orbMilestone: makeDiamondOrbTexture(GOLD, GOLD_LIGHT, GOLD_DARK, BLAZE),
    orbUpcoming: makeDiamondOrbTexture(COBALT, COBALT_LIGHT, COBALT_DARK, GOLD),
    groundArrowNext: makeGroundArrowTexture(BLAZE, BLAZE_LIGHT),
    groundArrowFar: makeGroundArrowTexture(GOLD, GOLD_LIGHT),
    guideDartNormal: makeGuideDartTexture(BLAZE, BLAZE_LIGHT),
    guideDartSteer: makeGuideDartTexture(GOLD, GOLD_LIGHT),
    guideDartStop: makeGuideDartTexture(DANGER, '#ff6b7a'),
    groundRingNext: makeGroundRingTexture(BLAZE),
    groundRingGold: makeGroundRingTexture(GOLD),
    groundRingCobalt: makeGroundRingTexture(COBALT),
    groundRingDanger: makeGroundRingTexture(DANGER),
    summitTrophy: makeSummitTrophyTexture(),
    hazardSign: makeHazardSignTexture(),
    burstStarGold: makeBurstStarTexture(GOLD),
    burstStarBlaze: makeBurstStarTexture(BLAZE),
    burstStarCobalt: makeBurstStarTexture(COBALT),
    burstHeart: makeBurstHeartTexture(),
    burstConfettiGold: makeConfettiPieceTexture(GOLD),
    burstConfettiBlaze: makeConfettiPieceTexture(BLAZE),
    burstConfettiCobalt: makeConfettiPieceTexture(COBALT),
    burstConfettiPaper: makeConfettiPieceTexture(PAPER),
    burstHighFive: makeHighFiveStickerTexture(),
    burstPlusOne: makePlusOneTexture(),
  };
}
