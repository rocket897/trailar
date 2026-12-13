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
