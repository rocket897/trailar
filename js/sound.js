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
