// Optional on-device comparison (?profile=1). Keep timings local to the HUD.
export function createFrameProfiler(bar) {
  const intervals = [];
  const tracking = [];
  let lastTime = 0;
  let startTime = 0;
  let lastMode;

  function p95(times) {
    times.sort((a, b) => a - b);
    return times[Math.ceil(times.length * 0.95) - 1].toFixed(1);
  }

  return (now, mode, trackingMs) => {
    const delta = now - lastTime;
    lastTime = now;
    // Keep WebXR, JS and Wasm runs separate. Discard background/resume gaps.
    if (mode !== lastMode || delta <= 0 || delta > 1000) {
      intervals.length = tracking.length = 0;
      lastMode = mode;
      startTime = now;
      bar.textContent = mode + ' · sampling…';
      return;
    }
    intervals.push(delta);
    if (trackingMs != null) tracking.push(trackingMs);
    if (now - startTime < 3000) return;

    const fps = Math.round(1000 * intervals.length / (now - startTime));
    const track = tracking.length ? ' · track ' + p95(tracking) + 'ms' : '';
    bar.textContent = mode + ' · ' + fps + ' FPS · p95 frame ' + p95(intervals) + 'ms' + track;
    intervals.length = tracking.length = 0;
    startTime = now;
  };
}
