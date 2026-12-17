// Lightweight Web Audio API sound effects + haptic feedback (no external assets required).

let audioCtx = null;

function ensureContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq, startOffset, duration, type = 'sine', gainPeak = 0.14) {
  const ctx = ensureContext();
  if (!ctx) return;

  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function vibrate(pattern) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore on unsupported browsers
    }
  }
}

export function playBreadcrumbChime() {
  playTone(587.33, 0, 0.14, 'triangle', 0.12); // D5
  playTone(880.0, 0.09, 0.22, 'sine', 0.13); // A5
  vibrate(45);
}

export function playRerouteChime() {
  playTone(440, 0, 0.12, 'sawtooth', 0.06);
  playTone(523.25, 0.12, 0.18, 'triangle', 0.1);
  vibrate([30, 40, 30]);
}

export function playVictoryFanfare() {
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  notes.forEach((f, i) => {
    playTone(f, i * 0.11, i === notes.length - 1 ? 0.55 : 0.18, 'triangle', 0.14);
  });
  vibrate([80, 60, 80, 60, 160]);
}

export function unlockAudio() {
  ensureContext();
}

/**
 * Ridiculous rubbery boop / squeak / party-honk synth that escalates with boop combo!
 */
export function playMascotBoop(combo = 1) {
  const ctx = ensureContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const pitchBoost = Math.min(1.9, 1 + (combo - 1) * 0.11);

  // Main rubbery pitch-sweep boing!
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = combo % 5 === 0 ? 'sawtooth' : 'triangle';
  osc.frequency.setValueAtTime(240 * pitchBoost, now);
  osc.frequency.exponentialRampToValueAtTime(780 * pitchBoost, now + 0.08);
  osc.frequency.exponentialRampToValueAtTime(360 * pitchBoost, now + 0.19);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.16, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.24);

  // Extra silly squeak / party fanfare on milestone combos
  if (combo % 5 === 0) {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
      playTone(f, 0.05 + i * 0.055, 0.16, 'square', 0.07);
    });
    vibrate([40, 30, 40, 30, 90]);
  } else if (combo % 3 === 0) {
    playTone(920 * pitchBoost, 0.08, 0.12, 'sine', 0.11);
    playTone(1240 * pitchBoost, 0.14, 0.14, 'sine', 0.11);
    vibrate([25, 25, 40]);
  } else {
    vibrate(30);
  }
}

/**
 * Sparkly classic indie discovery jingle when an Easter egg is found!
 */
export function playSecretChime() {
  const notes = [
    { f: 783.99, t: 0.0, d: 0.11, type: 'triangle', g: 0.13 },   // G5
    { f: 739.99, t: 0.09, d: 0.11, type: 'triangle', g: 0.13 },  // F#5
    { f: 622.25, t: 0.18, d: 0.11, type: 'triangle', g: 0.13 },  // D#5
    { f: 440.0, t: 0.27, d: 0.11, type: 'triangle', g: 0.12 },   // A4
    { f: 415.3, t: 0.36, d: 0.11, type: 'triangle', g: 0.12 },   // G#4
    { f: 659.25, t: 0.45, d: 0.13, type: 'sine', g: 0.14 },      // E5
    { f: 830.61, t: 0.56, d: 0.14, type: 'sine', g: 0.14 },      // G#5
    { f: 1046.5, t: 0.68, d: 0.36, type: 'triangle', g: 0.16 },  // C6
  ];
  notes.forEach((n) => playTone(n.f, n.t, n.d, n.type, n.g));
  vibrate([30, 35, 30, 35, 95]);
}

/**
 * Warm harmonic beacon chord inspired by the Six Hidden Beacons!
 */
export function playBeaconChord() {
  playTone(392.0, 0.0, 0.45, 'sine', 0.11);     // G4
  playTone(493.88, 0.06, 0.45, 'sine', 0.11);   // B4
  playTone(587.33, 0.12, 0.48, 'triangle', 0.11); // D5
  playTone(783.99, 0.18, 0.56, 'sine', 0.13);   // G5
  playTone(1174.66, 0.26, 0.6, 'sine', 0.09);   // D6 shimmer
  vibrate([45, 40, 80]);
}

/**
 * Cute bouncy pet squeak for AR & Fitting Room pet boops!
 */
export function playPetSqueak() {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(620, now);
  osc.frequency.exponentialRampToValueAtTime(1280, now + 0.07);
  osc.frequency.exponentialRampToValueAtTime(840, now + 0.15);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.14, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.2);
  vibrate(25);
}

/**
 * Crisp arcade star-zap laser pew when shooting at flying sky pests!
 */
export function playLaserZap() {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(1180, now);
  osc.frequency.exponentialRampToValueAtTime(290, now + 0.11);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.14, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.13);
  vibrate(18);
}

/**
 * Juicy escalating pop + victory sparkle when zapping a flying creature to save Bibo!
 */
export function playCreaturePop(combo = 1) {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const mult = Math.min(1.75, 1 + Math.max(0, combo - 1) * 0.12);

  // Punchy cartoon pop
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(220 * mult, now);
  osc.frequency.exponentialRampToValueAtTime(880 * mult, now + 0.06);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.18, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.15);

  // Sparkle chord
  playTone(659.25 * mult, 0.04, 0.14, 'triangle', 0.11);
  playTone(987.77 * mult, 0.09, 0.18, 'sine', 0.12);
  vibrate([25, 20, 45]);
}

/**
 * Silly cartoon bonk when a swooping creature teases Bibo!
 */
export function playBiboBonk() {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(340, now);
  osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.12, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.2);
  vibrate([40, 30, 40]);
}

/**
 * Snappy ninja-star whizz / throwing-knife swoosh from the player's hand!
 */
export function playWeaponThrow(type = 'shuriken') {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;

  // Filtered white-noise air swoosh
  const len = Math.floor(ctx.sampleRate * 0.14);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = type === 'kunai' ? 3.2 : 2.0;
  filter.frequency.setValueAtTime(type === 'kunai' ? 2400 : 1650, now);
  filter.frequency.exponentialRampToValueAtTime(type === 'kunai' ? 680 : 480, now + 0.13);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.22, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  src.start(now);

  // Subtle metallic spin-zing overtone for shuriken / blade glint for kunai
  const osc = ctx.createOscillator();
  const oGain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(type === 'shuriken' ? 1480 : 1920, now);
  osc.frequency.exponentialRampToValueAtTime(type === 'shuriken' ? 540 : 880, now + 0.11);
  oGain.gain.setValueAtTime(0.001, now);
  oGain.gain.exponentialRampToValueAtTime(0.09, now + 0.015);
  oGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
  osc.connect(oGain);
  oGain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.13);

  vibrate(16);
}

/**
 * Heavy armor-crack / monster damage thud when hitting a multi-HP monster!
 */
export function playMonsterHit(hpLeft = 1, maxHp = 2) {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const progress = 1 - hpLeft / Math.max(1, maxHp);
  const pitch = 210 + progress * 240;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(pitch * 1.4, now);
  osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + 0.11);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.16, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.13);

  playTone(520 + progress * 300, 0.03, 0.09, 'triangle', 0.11);
  vibrate([22, 18, 22]);
}

/**
 * Metallic deflect clang when hitting the Sky Wyvern's active magic shield!
 */
export function playShieldClang() {
  const ctx = ensureContext();
  if (!ctx) return;
  playTone(980, 0, 0.11, 'square', 0.09);
  playTone(1420, 0.015, 0.14, 'triangle', 0.1);
  playTone(740, 0.04, 0.12, 'sine', 0.09);
  vibrate([30, 20, 15]);
}

/**
 * Playful yokai vanish-poof chime when Lantern Ghost blinks to the other side!
 */
export function playBlinkPoof() {
  const ctx = ensureContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(880, now);
  osc.frequency.exponentialRampToValueAtTime(260, now + 0.12);
  osc.frequency.exponentialRampToValueAtTime(1120, now + 0.22);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.13, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.25);
  vibrate(25);
}

/**
 * Dramatic mini-boss arrival horn when the Crowned Sky Wyvern swoops in!
 */
export function playBossAlert() {
  playTone(220, 0.0, 0.16, 'sawtooth', 0.1);
  playTone(261.63, 0.14, 0.16, 'sawtooth', 0.1);
  playTone(329.63, 0.28, 0.26, 'sawtooth', 0.12);
  playTone(440, 0.32, 0.34, 'triangle', 0.13);
  vibrate([50, 40, 50, 40, 110]);
}

/**
 * Epic celebratory boss-slain chord when knocking out a multi-HP Sky Wyvern!
 */
export function playBossDefeat() {
  const notes = [392.0, 523.25, 659.25, 783.99, 1046.5, 1318.5];
  notes.forEach((f, i) => {
    playTone(f, i * 0.07, i === notes.length - 1 ? 0.45 : 0.16, 'triangle', 0.14);
  });
  vibrate([60, 40, 60, 40, 140]);
}

/**
 * Tactile 3-stage paper crumple + tight wad crunch + gravity drop swoosh SFX!
 * Syncs with playPosterCrumpleDrop() when the user taps FIND HER on the Missing Poster.
 */
export function playPaperCrumpleDrop() {
  const ctx = ensureContext();
  if (!ctx) {
    vibrate([18, 24, 28, 22, 42]);
    return;
  }
  const now = ctx.currentTime;

  // Helper: procedural crisp crinkling paper burst (high-frequency micro-crackles!)
  const scheduleCrinkle = (offsetSec, durSec, centerFreq, peakGain) => {
    const start = now + offsetSec;
    const len = Math.max(64, Math.floor(ctx.sampleRate * durSec));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    // Modulate white noise with irregular jagged crease spikes so it sounds unmistakably like paper!
    let spike = 0;
    for (let i = 0; i < len; i++) {
      if (Math.random() < 0.018) spike = 0.65 + Math.random() * 0.65;
      else spike *= 0.94;
      const env = Math.sin((i / len) * Math.PI);
      ch[i] = (Math.random() * 2 - 1) * (0.28 + spike) * env;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1100, start);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(centerFreq, start);
    bp.frequency.exponentialRampToValueAtTime(centerFreq * 1.45, start + durSec * 0.65);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + durSec);

    src.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(ctx.destination);
    src.start(start);
  };

  // Stage 1: Initial poster fold & grab crinkle
  scheduleCrinkle(0.0, 0.23, 2100, 0.24);
  // Stage 2A: Crunch #1 into wad
  scheduleCrinkle(0.24, 0.16, 2600, 0.28);
  // Stage 2B: Crunch #2 tight garbage ball squeeze
  scheduleCrinkle(0.39, 0.15, 3100, 0.3);

  // Stage 3: Falling whoosh as the paper ball drops off-screen
  const dropStart = now + 0.55;
  const dropLen = Math.floor(ctx.sampleRate * 0.26);
  const dropBuf = ctx.createBuffer(1, dropLen, ctx.sampleRate);
  const dch = dropBuf.getChannelData(0);
  for (let i = 0; i < dropLen; i++) {
    dch[i] = (Math.random() * 2 - 1) * (1 - i / dropLen);
  }
  const dSrc = ctx.createBufferSource();
  dSrc.buffer = dropBuf;
  const dFilt = ctx.createBiquadFilter();
  dFilt.type = 'bandpass';
  dFilt.Q.value = 1.8;
  dFilt.frequency.setValueAtTime(1350, dropStart);
  dFilt.frequency.exponentialRampToValueAtTime(240, dropStart + 0.25);
  const dGain = ctx.createGain();
  dGain.gain.setValueAtTime(0.001, dropStart);
  dGain.gain.exponentialRampToValueAtTime(0.15, dropStart + 0.04);
  dGain.gain.exponentialRampToValueAtTime(0.0001, dropStart + 0.26);
  dSrc.connect(dFilt);
  dFilt.connect(dGain);
  dGain.connect(ctx.destination);
  dSrc.start(dropStart);

  // Playful soft paper-ball landing thump/pop as Bibo is revealed!
  const thumpAt = now + 0.84;
  const osc = ctx.createOscillator();
  const oGain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(195, thumpAt);
  osc.frequency.exponentialRampToValueAtTime(72, thumpAt + 0.12);
  oGain.gain.setValueAtTime(0.001, thumpAt);
  oGain.gain.exponentialRampToValueAtTime(0.16, thumpAt + 0.014);
  oGain.gain.exponentialRampToValueAtTime(0.0001, thumpAt + 0.14);
  osc.connect(oGain);
  oGain.connect(ctx.destination);
  osc.start(thumpAt);
  osc.stop(thumpAt + 0.15);

  vibrate([18, 22, 26, 20, 40, 140, 16]);
}
