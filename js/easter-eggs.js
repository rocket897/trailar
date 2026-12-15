// bibo.run — Site-wide Easter Eggs, Secret Field Tape, Bibo Parade & Manga Ink Mode
// Pure ES module with zero external dependencies (works across index, market, comics, blog & art).

import {
  playBeaconChord,
  playBreadcrumbChime,
  playMascotBoop,
  playPetSqueak,
  playSecretChime,
  playVictoryFanfare,
  unlockAudio,
} from './sound.js?v=38';
import {
  getAnimatedSpriteSet,
  getNanoBananaSprite,
  loadMarketArtwork,
  loadProfile,
} from './wardrobe.js?v=49';
import { initPWA } from './pwa.js?v=46';

const EGG_STORAGE_KEY = 'bibo_easter_eggs_v1';

export const EASTER_EGGS = [
  {
    id: 'hero-overdrive',
    icon: '💙',
    title: 'Golden Beacon Overdrive',
    hint: 'Tickle the big Bibo badge on the title screen 5 times in a row.',
    lore: 'Blue Bibo peeked out from the bottom edge just like in Issue #01!',
  },
  {
    id: 'bibo-parade',
    icon: '🎺',
    title: 'The 432M Bibo Parade',
    hint: 'Type "bibo", enter the Konami Code, or tap the BIBO.RUN tag 5×.',
    lore: 'Every Bibo and trail pet in town marched past your screen.',
  },
  {
    id: 'secret-field-tape',
    icon: '📼',
    title: 'Secret Field Tape',
    hint: 'Tap the version number on the title screen 7 times like an explorer dev.',
    lore: 'Found the hidden sunlit field dossier and pocket soundboard!',
  },
  {
    id: 'manga-ink',
    icon: '🖋️',
    title: 'Phantom Manga Ink',
    hint: 'Triple-tap the vermilion ".RUN" or page stamp badge on any page.',
    lore: 'Switched the world into classic G-pen halftone manga paper!',
  },
  {
    id: 'summit-beacon',
    icon: '📡',
    title: 'Summit Beacon Signal',
    hint: 'Catch the pulsing red Summit Beacon on the title map (or tap the Beacon badge in Comics).',
    lore: 'Locked onto one of the Six Hidden Beacons across the bay!',
  },
  {
    id: 'secret-coords',
    icon: '🧭',
    title: 'Secret Trail Coordinates',
    hint: 'Search "chonk", "beacon", "kenji", "party", or "blue bibo" inside Pick a Trail.',
    lore: 'Decoded secret field coordinates from the Bibo Lore Archive.',
  },
  {
    id: 'ar-boop',
    icon: '🐾',
    title: 'Field Boop & Fitting Tickle',
    hint: 'Tap directly on Bibo or your Pet in AR — or tickle Bibo 5× in the Market Fitting Room.',
    lore: 'Ji-hoon in Seoul still holds the 500-boop bus-stop record, though!',
  },
];

let _options = {};
let _paradeActive = false;
let _stylesInjected = false;
let _consolePrinted = false;
let _toastTimer = null;

function loadEggState() {
  try {
    const raw = localStorage.getItem(EGG_STORAGE_KEY);
    if (!raw) {
      return { found: [], mangaMode: false, beaconClaimedDate: '' };
    }
    const parsed = JSON.parse(raw);
    return {
      found: Array.isArray(parsed.found) ? parsed.found : [],
      mangaMode: Boolean(parsed.mangaMode),
      beaconClaimedDate: typeof parsed.beaconClaimedDate === 'string' ? parsed.beaconClaimedDate : '',
    };
  } catch {
    return { found: [], mangaMode: false, beaconClaimedDate: '' };
  }
}

function saveEggState(state) {
  try {
    localStorage.setItem(EGG_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function getDiscoveredEggs() {
  return loadEggState().found;
}

export function hasClaimedBeaconToday() {
  const today = new Date().toISOString().slice(0, 10);
  return loadEggState().beaconClaimedDate === today;
}

export function markBeaconClaimedToday() {
  const st = loadEggState();
  st.beaconClaimedDate = new Date().toISOString().slice(0, 10);
  saveEggState(st);
}

export function isMangaInkMode() {
  return loadEggState().mangaMode;
}

function injectEasterEggStyles() {
  if (_stylesInjected || document.getElementById('bibo-easter-egg-styles')) {
    _stylesInjected = true;
    return;
  }
  _stylesInjected = true;
  const style = document.createElement('style');
  style.id = 'bibo-easter-egg-styles';
  style.textContent = `
    /* Secret Discovery Sticker Toast */
    .bibo-egg-toast {
      position: fixed;
      top: max(16px, env(safe-area-inset-top));
      left: 50%;
      transform: translateX(-50%) translateY(-16px) scale(0.94);
      z-index: 9999;
      display: flex;
      align-items: center;
      gap: 10px;
      max-width: min(92vw, 400px);
      padding: 10px 14px;
      background: #fffdf8;
      color: #141914;
      border: 3px solid #141914;
      border-radius: 14px;
      box-shadow: 0 6px 0 #141914;
      font-family: "Bricolage Grotesque", -apple-system, BlinkMacSystemFont, sans-serif;
      opacity: 0;
      pointer-events: none;
      transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.22s ease;
    }
    .bibo-egg-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0) scale(1);
    }
    .bibo-egg-toast-badge {
      flex-shrink: 0;
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: #f4b400;
      border: 2px solid #141914;
      box-shadow: 0 2px 0 #141914;
      display: grid;
      place-items: center;
      font-size: 18px;
    }
    .bibo-egg-toast-copy {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .bibo-egg-toast-kicker {
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #ff4d1a;
      text-transform: uppercase;
    }
    .bibo-egg-toast-msg {
      font-size: 13px;
      font-weight: 800;
      line-height: 1.25;
      color: #141914;
    }

    /* Floating Secret Egg Tracker Pill (only shown after 1st discovery, hidden in live AR) */
    .bibo-egg-pill {
      position: fixed;
      right: 14px;
      bottom: max(14px, env(safe-area-inset-bottom));
      z-index: 950;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      background: #f4b400;
      color: #141914;
      border: 2.5px solid #141914;
      border-radius: 999px;
      box-shadow: 0 4px 0 #141914;
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      cursor: pointer;
      transition: transform 0.14s ease, box-shadow 0.14s ease;
    }
    .bibo-egg-pill:hover {
      transform: translateY(-2px);
      box-shadow: 0 6px 0 #141914;
    }
    .bibo-egg-pill:active {
      transform: translateY(2px);
      box-shadow: 0 2px 0 #141914;
    }
    .bibo-egg-pill.hidden {
      display: none !important;
    }
    body.bibo-ar-running .bibo-egg-pill {
      display: none !important;
    }

    /* Secret Field Tape Modal */
    .bibo-tape-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9990;
      background: rgba(20, 25, 20, 0.56);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      backdrop-filter: blur(2px);
    }
    .bibo-tape-card {
      width: 100%;
      max-width: 440px;
      max-height: 86vh;
      overflow-y: auto;
      background: #f4eee2;
      color: #141914;
      border: 3px solid #141914;
      border-radius: 20px;
      box-shadow: 0 9px 0 #141914;
      padding: 18px;
      font-family: "Bricolage Grotesque", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .bibo-tape-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .bibo-tape-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.02em;
    }
    .bibo-tape-tag {
      padding: 2px 7px;
      background: #ff4d1a;
      color: #f4eee2;
      border: 2px solid #141914;
      border-radius: 6px;
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 10px;
      font-weight: 700;
    }
    .bibo-tape-close {
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: #fffdf8;
      border: 2px solid #141914;
      box-shadow: 0 3px 0 #141914;
      font-size: 15px;
      font-weight: 800;
      color: #141914;
      cursor: pointer;
    }
    .bibo-tape-close:active {
      transform: translateY(2px);
      box-shadow: 0 1px 0 #141914;
    }
    .bibo-tape-sub {
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 11px;
      color: #434b42;
      margin-bottom: 12px;
    }
    .bibo-tape-section-lbl {
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #434b42;
      margin: 12px 0 7px;
      text-transform: uppercase;
    }
    .bibo-synth-row {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 6px;
    }
    .bibo-synth-btn {
      padding: 8px 4px;
      background: #fffdf8;
      color: #141914;
      border: 2px solid #141914;
      border-radius: 10px;
      box-shadow: 0 3px 0 #141914;
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 10px;
      font-weight: 700;
      cursor: pointer;
    }
    .bibo-synth-btn:active {
      transform: translateY(2px);
      box-shadow: 0 1px 0 #141914;
      background: #f4b400;
    }
    .bibo-mod-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .bibo-mod-btn {
      flex: 1 1 120px;
      padding: 9px 10px;
      background: #e7decb;
      color: #141914;
      border: 2px solid #141914;
      border-radius: 11px;
      box-shadow: 0 3px 0 #141914;
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }
    .bibo-mod-btn.active {
      background: #141914;
      color: #f4b400;
    }
    .bibo-mod-btn.gold {
      background: #f4b400;
    }
    .bibo-mod-btn:active {
      transform: translateY(2px);
      box-shadow: 0 1px 0 #141914;
    }
    .bibo-egg-list {
      display: flex;
      flex-direction: column;
      gap: 7px;
      margin-top: 4px;
    }
    .bibo-egg-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 9px 11px;
      background: #fffdf8;
      border: 2px solid #141914;
      border-radius: 12px;
      box-shadow: 0 3px 0 #141914;
    }
    .bibo-egg-item.locked {
      background: #e7decb;
      opacity: 0.85;
    }
    .bibo-egg-ico {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 2px solid #141914;
      background: #f4b400;
      display: grid;
      place-items: center;
      font-size: 14px;
      flex-shrink: 0;
    }
    .bibo-egg-item.locked .bibo-egg-ico {
      background: #f4eee2;
    }
    .bibo-egg-meta h4 {
      font-size: 13.5px;
      font-weight: 800;
      margin-bottom: 2px;
    }
    .bibo-egg-meta p {
      font-size: 12px;
      font-weight: 600;
      line-height: 1.35;
      color: #434b42;
    }

    /* Full-Screen Bibo Parade */
    .bibo-parade-stage {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 150px;
      z-index: 9985;
      pointer-events: none;
      overflow: hidden;
    }
    .bibo-parade-banner {
      position: fixed;
      left: 50%;
      bottom: 128px;
      transform: translateX(-50%);
      z-index: 9986;
      padding: 6px 14px;
      background: #ff4d1a;
      color: #f4eee2;
      border: 2.5px solid #141914;
      border-radius: 10px;
      box-shadow: 0 4px 0 #141914;
      font-family: "Space Mono", ui-monospace, monospace;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      pointer-events: none;
      animation: biboParadeBanner 5.2s ease forwards;
    }
    @keyframes biboParadeBanner {
      0% { opacity: 0; transform: translateX(-50%) translateY(14px) scale(0.85); }
      10% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1.04); }
      84% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
      100% { opacity: 0; transform: translateX(-50%) translateY(-10px) scale(0.95); }
    }
    .bibo-parade-marcher {
      position: absolute;
      bottom: 10px;
      left: -120px;
      width: 88px;
      height: 88px;
      filter: drop-shadow(0 5px 0 rgba(20, 25, 20, 0.28));
      animation: biboParadeMarch var(--dur, 4.8s) linear var(--delay, 0s) forwards;
    }
    .bibo-parade-marcher canvas {
      width: 100%;
      height: 100%;
      display: block;
      animation: biboParadeHop 0.42s ease-in-out infinite alternate;
    }
    @keyframes biboParadeMarch {
      0% { transform: translateX(0); }
      100% { transform: translateX(calc(100vw + 240px)); }
    }
    @keyframes biboParadeHop {
      0% { transform: translateY(0) rotate(-5deg) scale(1.04, 0.96); }
      100% { transform: translateY(-18px) rotate(6deg) scale(0.96, 1.05); }
    }

    /* Phantom Manga Ink Mode (authentic Bibo Mystery halftone paper vibe!) */
    html.bibo-manga-mode body {
      background-color: #f4eee2 !important;
      background-image: radial-gradient(rgba(20, 25, 20, 0.14) 1px, transparent 1px) !important;
      background-size: 9px 9px !important;
    }
    html.bibo-manga-mode .splash-screen {
      background-color: #f4eee2 !important;
      background-image: radial-gradient(rgba(20, 25, 20, 0.15) 1.1px, transparent 1.1px) !important;
      background-size: 9px 9px !important;
    }
    html.bibo-manga-mode img:not(.manga-img),
    html.bibo-manga-mode .mascot-art,
    html.bibo-manga-mode #hero-bibo-canvas {
      filter: grayscale(0.82) contrast(1.22);
    }
    html.bibo-manga-mode .game-title,
    html.bibo-manga-mode h1,
    html.bibo-manga-mode h2 {
      text-shadow: 2px 2px 0 rgba(20, 25, 20, 0.16);
    }
  `;
  document.head.appendChild(style);
}

function showSecretToast(egg, customMessage, isNew) {
  injectEasterEggStyles();
  let el = document.getElementById('bibo-egg-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'bibo-egg-toast';
    el.className = 'bibo-egg-toast';
    document.body.appendChild(el);
  }
  const foundCount = getDiscoveredEggs().length;
  const total = EASTER_EGGS.length;
  const kicker = isNew
    ? `SECRET FOUND · ${foundCount}/${total}`
    : `EASTER EGG · ${foundCount}/${total}`;
  const msg = customMessage || (egg ? `${egg.title}! ${egg.lore}` : 'Secret unlocked!');
  el.innerHTML = `
    <div class="bibo-egg-toast-badge">${egg ? egg.icon : '✨'}</div>
    <div class="bibo-egg-toast-copy">
      <span class="bibo-egg-toast-kicker">${kicker}</span>
      <span class="bibo-egg-toast-msg">${msg}</span>
    </div>
  `;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3800);
}

function updateEggPill() {
  const pill = document.getElementById('bibo-egg-pill');
  if (!pill) return;
  const count = getDiscoveredEggs().length;
  if (count <= 0) {
    pill.classList.add('hidden');
  } else {
    pill.classList.remove('hidden');
    pill.textContent = `🥚 ${count}/${EASTER_EGGS.length}`;
  }
}

export function discoverEgg(id, { message = '', playSound = true } = {}) {
  injectEasterEggStyles();
  const st = loadEggState();
  const isNew = !st.found.includes(id);
  if (isNew) {
    st.found.push(id);
    saveEggState(st);
  }
  const egg = EASTER_EGGS.find((e) => e.id === id) || null;
  if (playSound) {
    unlockAudio();
    if (isNew) {
      playSecretChime();
    } else {
      playBreadcrumbChime();
    }
  }
  showSecretToast(egg, message, isNew);
  updateEggPill();
  return { isNew, totalFound: st.found.length, total: EASTER_EGGS.length };
}

export function toggleMangaInkMode(force) {
  injectEasterEggStyles();
  const st = loadEggState();
  const next = typeof force === 'boolean' ? force : !st.mangaMode;
  st.mangaMode = next;
  saveEggState(st);
  document.documentElement.classList.toggle('bibo-manga-mode', next);
  return next;
}

export function launchBiboParade() {
  if (_paradeActive) return;
  _paradeActive = true;
  injectEasterEggStyles();
  unlockAudio();
  playVictoryFanfare();

  const stage = document.createElement('div');
  stage.className = 'bibo-parade-stage';
  document.body.appendChild(stage);

  const banner = document.createElement('div');
  banner.className = 'bibo-parade-banner';
  banner.textContent = '★ 432M BIBO PARADE!! ★';
  document.body.appendChild(banner);

  const profile = loadProfile();
  const lineup = [
    profile.equipped.skin || 'skin-blaze',
    'pet-duck',
    'skin-courier',
    'pet-shiba',
    'skin-gold',
    'pet-kitsune',
    'skin-matcha',
    'pet-tanuki',
  ];

  loadMarketArtwork().then(() => {
    lineup.forEach((itemId, idx) => {
      const marcher = document.createElement('div');
      marcher.className = 'bibo-parade-marcher';
      const isPet = itemId.startsWith('pet-');
      if (isPet) {
        marcher.style.width = '64px';
        marcher.style.height = '64px';
      }
      marcher.style.setProperty('--dur', `${(4.4 + (idx % 2) * 0.25).toFixed(2)}s`);
      marcher.style.setProperty('--delay', `${(idx * 0.34).toFixed(2)}s`);

      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 160;
      const ctx = c.getContext('2d');

      const anim = getAnimatedSpriteSet(itemId);
      const frames = anim && Array.isArray(anim.walk) && anim.walk.length
        ? anim.walk
        : [getNanoBananaSprite(itemId)].filter(Boolean);

      let frameIdx = 0;
      const drawFrame = () => {
        ctx.clearRect(0, 0, 160, 160);
        const spr = frames[frameIdx % Math.max(1, frames.length)];
        if (spr) {
          ctx.drawImage(spr, 8, 8, 144, 144);
        } else {
          // Crisp fallback smiley Bibo orb if art hasn't loaded
          ctx.fillStyle = isPet ? '#f4b400' : '#ff4d1a';
          ctx.strokeStyle = '#141914';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.arc(80, 86, 52, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        frameIdx++;
      };
      drawFrame();
      const iv = setInterval(drawFrame, 170);
      marcher._iv = iv;

      marcher.appendChild(c);
      stage.appendChild(marcher);
    });
  });

  setTimeout(() => {
    stage.querySelectorAll('.bibo-parade-marcher').forEach((m) => clearInterval(m._iv));
    stage.remove();
    banner.remove();
    _paradeActive = false;
  }, 7600);
}

export function openSecretFieldTape(extraOpts = {}) {
  injectEasterEggStyles();
  const opts = { ..._options, ...extraOpts };
  const existing = document.getElementById('bibo-tape-backdrop');
  if (existing) existing.remove();

  const found = getDiscoveredEggs();
  const mangaOn = isMangaInkMode();
  const chonkOn = typeof opts.isMegaChonk === 'function' ? opts.isMegaChonk() : false;

  const backdrop = document.createElement('div');
  backdrop.id = 'bibo-tape-backdrop';
  backdrop.className = 'bibo-tape-backdrop';

  const card = document.createElement('div');
  card.className = 'bibo-tape-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Bibo Secret Field Tape');

  const itemsHtml = EASTER_EGGS.map((egg) => {
    const unlocked = found.includes(egg.id);
    return `
      <div class="bibo-egg-item${unlocked ? '' : ' locked'}">
        <div class="bibo-egg-ico">${unlocked ? egg.icon : '?'}</div>
        <div class="bibo-egg-meta">
          <h4>${unlocked ? egg.title : '??? (UNDISCOVERED)'}</h4>
          <p>${unlocked ? egg.lore : `Hint: ${egg.hint}`}</p>
        </div>
      </div>
    `;
  }).join('');

  card.innerHTML = `
    <div class="bibo-tape-head">
      <div class="bibo-tape-title">
        <span>📼 FIELD TAPE</span>
        <span class="bibo-tape-tag">${found.length}/${EASTER_EGGS.length}</span>
      </div>
      <button type="button" class="bibo-tape-close" aria-label="Close">✕</button>
    </div>
    <p class="bibo-tape-sub">BIBO.RUN SECRET ARCHIVE · SIX HIDDEN BEACONS EDITION</p>

    <div class="bibo-tape-section-lbl">POCKET SOUNDBOARD</div>
    <div class="bibo-synth-row">
      <button type="button" class="bibo-synth-btn" data-sfx="boop">BOOP</button>
      <button type="button" class="bibo-synth-btn" data-sfx="orb">ORB</button>
      <button type="button" class="bibo-synth-btn" data-sfx="beacon">BEACON</button>
      <button type="button" class="bibo-synth-btn" data-sfx="pet">PET</button>
      <button type="button" class="bibo-synth-btn" data-sfx="secret">SECRET</button>
    </div>

    <div class="bibo-tape-section-lbl">SECRET MODIFIERS</div>
    <div class="bibo-mod-row">
      <button type="button" class="bibo-mod-btn${mangaOn ? ' active' : ''}" data-mod="manga">
        🖋️ MANGA INK: ${mangaOn ? 'ON' : 'OFF'}
      </button>
      <button type="button" class="bibo-mod-btn gold" data-mod="parade">
        🎺 LAUNCH PARADE
      </button>
      ${
        typeof opts.onMegaChonkToggle === 'function'
          ? `<button type="button" class="bibo-mod-btn${chonkOn ? ' active' : ''}" data-mod="chonk">
               🐻 AR MEGA CHONK: ${chonkOn ? 'ON' : 'OFF'}
             </button>`
          : ''
      }
    </div>

    <div class="bibo-tape-section-lbl">DISCOVERED EASTER EGGS (${found.length}/${EASTER_EGGS.length})</div>
    <div class="bibo-egg-list">${itemsHtml}</div>
  `;

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  card.querySelector('.bibo-tape-close').addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  let synthCombo = 1;
  card.querySelectorAll('.bibo-synth-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      unlockAudio();
      const sfx = btn.dataset.sfx;
      if (sfx === 'boop') playMascotBoop(synthCombo++);
      else if (sfx === 'orb') playBreadcrumbChime();
      else if (sfx === 'beacon') playBeaconChord();
      else if (sfx === 'pet') playPetSqueak();
      else if (sfx === 'secret') playSecretChime();
    });
  });

  const mangaBtn = card.querySelector('[data-mod="manga"]');
  if (mangaBtn) {
    mangaBtn.addEventListener('click', () => {
      const next = toggleMangaInkMode();
      mangaBtn.classList.toggle('active', next);
      mangaBtn.textContent = `🖋️ MANGA INK: ${next ? 'ON' : 'OFF'}`;
      discoverEgg('manga-ink', {
        message: next ? 'Phantom Manga Ink Mode ON!' : 'Returned to Sunlit Field Paper!',
      });
    });
  }

  const paradeBtn = card.querySelector('[data-mod="parade"]');
  if (paradeBtn) {
    paradeBtn.addEventListener('click', () => {
      close();
      launchBiboParade();
      discoverEgg('bibo-parade', {
        message: '432M Bibo Parade deployed!',
        playSound: false,
      });
    });
  }

  const chonkBtn = card.querySelector('[data-mod="chonk"]');
  if (chonkBtn && typeof opts.onMegaChonkToggle === 'function') {
    chonkBtn.addEventListener('click', () => {
      const next = opts.onMegaChonkToggle();
      chonkBtn.classList.toggle('active', Boolean(next));
      chonkBtn.textContent = `🐻 AR MEGA CHONK: ${next ? 'ON' : 'OFF'}`;
      playMascotBoop(5);
    });
  }
}

function printConsoleBibo() {
  if (_consolePrinted) return;
  _consolePrinted = true;
  try {
    console.log(
      '%c\n' +
        '   ╭───────────╮\n' +
        '  ╱  ●     ●   ╲   BIBO.RUN — SECRET FIELD LOG\n' +
        ' │   ( ◡ ᴥ ◡ )   │  Psst! Try typing "bibo" anywhere,\n' +
        '  ╲   ═══════   ╱   triple-tapping ".RUN", or searching\n' +
        '   ╰──┬─────┬──╯    "chonk" / "beacon" / "kenji" in Trail!\n',
      'color: #ff4d1a; font-weight: bold; font-family: monospace; font-size: 12px;'
    );
  } catch {
    // ignore console errors
  }
}

export function initGlobalEasterEggs(options = {}) {
  _options = { ..._options, ...options };
  initPWA();
  injectEasterEggStyles();
  printConsoleBibo();

  // Restore Manga Ink Mode across pages if active
  if (isMangaInkMode()) {
    document.documentElement.classList.add('bibo-manga-mode');
  }

  // Create floating egg counter pill (visible once >=1 egg is found)
  if (!document.getElementById('bibo-egg-pill')) {
    const pill = document.createElement('button');
    pill.id = 'bibo-egg-pill';
    pill.type = 'button';
    pill.className = 'bibo-egg-pill hidden';
    pill.setAttribute('aria-label', 'Open Secret Field Tape');
    pill.addEventListener('click', () => {
      unlockAudio();
      playBreadcrumbChime();
      openSecretFieldTape();
    });
    document.body.appendChild(pill);
  }
  updateEggPill();

  // 1) Konami Code + typing "bibo" anywhere outside text inputs -> Bibo Parade!
  const konami = [
    'ArrowUp',
    'ArrowUp',
    'ArrowDown',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'ArrowLeft',
    'ArrowRight',
    'b',
    'a',
  ];
  let kIdx = 0;
  let typedBuf = '';

  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === konami[kIdx]) {
      kIdx++;
      if (kIdx === konami.length) {
        kIdx = 0;
        launchBiboParade();
        discoverEgg('bibo-parade', {
          message: 'KONAMI CODE! The 432M Bibo Parade marches on!',
          playSound: false,
        });
      }
    } else {
      kIdx = key === konami[0] ? 1 : 0;
    }

    if (e.key.length === 1 && /[a-z]/i.test(e.key)) {
      typedBuf = (typedBuf + e.key.toLowerCase()).slice(-8);
      if (typedBuf.endsWith('bibo')) {
        typedBuf = '';
        launchBiboParade();
        discoverEgg('bibo-parade', {
          message: 'You summoned the 432M Bibo Parade!',
          playSound: false,
        });
      } else if (typedBuf.endsWith('manga')) {
        typedBuf = '';
        const next = toggleMangaInkMode();
        discoverEgg('manga-ink', {
          message: next
            ? 'PHANTOM MANGA INK MODE ACTIVATED!'
            : 'Back to Sunlit Field Paper!',
        });
      }
    }
  });

  // 2) Triple-tap ".title-stamp" (Home) or ".stamp" (Market / Comics / Blog / Art) -> Manga Ink Mode!
  const stamps = document.querySelectorAll('.title-stamp, .stamp');
  stamps.forEach((stamp) => {
    stamp.style.cursor = 'pointer';
    let taps = 0;
    let tapTimer = null;
    stamp.addEventListener('click', (e) => {
      // Prevent anchor navigation on rapid multi-taps on subpage brand stamps
      taps += 1;
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => {
        taps = 0;
      }, 900);

      if (taps >= 2) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (taps >= 3) {
        taps = 0;
        const next = toggleMangaInkMode();
        discoverEgg('manga-ink', {
          message: next
            ? 'PHANTOM MANGA INK MODE ON! Triple-tap again to restore.'
            : 'Sunlit Field Paper restored!',
        });
      }
    });
  });
}
