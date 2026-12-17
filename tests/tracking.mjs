// Run after the game page loads with await import('./tests/tracking.mjs').
// Uses isolated game state and synthetic camera data. No GPS or camera access.
import { TrailApp } from '../js/app.js';
import { ARRenderer } from '../js/ar-renderer.js';
import { SensorController } from '../js/sensors.js';
import { OpticalFlowStabilizer } from '../js/optical-flow.js';
import { angleDeltaDeg, bearingDeg, latLngToLocalENU, offsetLatLng } from '../js/geo.js';

function near(actual, expected, label) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > 0.001) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function start() {
  const app = Object.create(TrailApp.prototype);
  const ar = Object.assign(Object.create(ARRenderer.prototype), {
    buddy: {}, buddyState: { yaw: 0 }, clearDuoMeetup() {},
  });
  const sensors = new SensorController(null, (_, change) => app._onSensorUpdate(change));
  Object.assign(app, {
    ar, sensors, duo: { status: 'offline' }, _soloChapterIdx: 0,
    _clearPendingRouteRetry() {}, _saveActiveTrail() {}, _onDuoStatus() {},
  });
  app.spawnDemoTrail({ auto: true, silent: true });
  ar.buddyState.pos = offsetLatLng(sensors.position, 0, 11);
  const fix = () => {
    sensors.livePos = { lat: 19, lng: 73, accuracy: 25 };
    sensors.lastValidGpsAt = Date.now();
    sensors._emit();
  };
  const point = (heading, absolute = true) =>
    sensors._onOrientation({ alpha: (360 - heading) % 360, beta: 90, gamma: 0, absolute });
  return { app, sensors, ar, fix, point };
}

for (const gpsFirst of [false, true]) {
  const { app, sensors, ar, fix, point } = start();
  if (gpsFirst) fix();
  point(90);
  point(180);
  if (!gpsFirst) fix();
  near(bearingDeg(sensors.position, app.waypoints[0]), 90, 'starter bearing');
  const pos = latLngToLocalENU(sensors.position, ar.buddyState.pos);
  near(pos.east, 11, 'Bibo keeps progress');
  near(pos.north, 0, 'turn does not drag Bibo');
}

{
  const { sensors, point } = start();
  point(90);
  point(0, false);
  near(sensors.heading, 90, 'relative events cannot override live compass');
  sensors._lastAbsoluteAt -= 1000;
  point(60, false);
  near(sensors.heading, 150, 'relative gyro takes over in the same reference frame');
  sensors._lastOrientationAt -= 1000;
  sensors.applyOpticalFlow(5, 3, 1);
  near(sensors.heading, 155, 'optical recovery');
  if (sensors.cameraQuaternion) throw new Error('Stale gyro still overrides optical motion');
  point(160);
  sensors.applyOpticalFlow(5, 3, 1);
  near(sensors.heading, 160, 'live gyro resumes without double-counting');
}

{
  const { sensors, point } = start();
  sensors.cameraActive = true;
  sensors._videoFrameId = 1;
  point(350);
  point(10);
  const now = performance.now();
  sensors._poseHistory[0].at = now - 60;
  sensors._poseHistory[1].at = now - 20;
  sensors._captureTime = now - 40;
  near(angleDeltaDeg(0, sensors.videoPose.heading), 0, 'capture time across north');
  sensors._captureTime -= 1000;
  if (sensors.videoPose) throw new Error('Expired frame locks orientation');
}

{
  const { ar, sensors, fix } = start();
  ar.xrSession = {};
  ar.xrNorthOffsetRad = 0;
  const move = (x) => ar._updateXRPosition({ x, z: 0 }, sensors.position, sensors.lastValidGpsAt);
  move(0);
  move(2);
  fix();
  move(2);
  near(ar.xrAnchorPos.x, 0, 'XR origin after sideways movement');
  near(latLngToLocalENU(ar.xrAnchorGps, ar.buddyState.pos).east, 0, 'XR first GPS fix');
  sensors.livePos.accuracy = 5;
  move(20);
  near(latLngToLocalENU(sensors.position, ar.xrLastEffectivePos).east, 18, 'old fix cannot pull XR back');
}

{
  const flow = new OpticalFlowStabilizer();
  const video = { readyState: 3, videoWidth: 720, videoHeight: 1280 };
  const data = new Uint8ClampedArray(64 * 48 * 4);
  flow.ctx = { drawImage() {}, getImageData: () => ({ data }) };
  function sample(shift, flat = false) {
    for (let i = 0; i < 64 * 48; i++) {
      const x = i % 64 + shift;
      const y = Math.floor(i / 64);
      const value = flat ? 80 : 120 + 55 * Math.sin(x * 0.56 + y * 0.3) + 50 * Math.sin(y - x * 0.1)
        + 20 * Math.cos(x * 1.4 + y * 0.1);
      data.fill(value, 4 * i, 4 * i + 3);
    }
    flow.lastTickAt = performance.now() - 40;
    return flow.sample(video, 64);
  }
  sample(0);
  const pan = sample(5);
  const width = 2 * Math.tan(32 * Math.PI / 180) * window.innerWidth / window.innerHeight;
  near(pan.deltaYawDeg, Math.atan(5 * width / 64) * 180 / Math.PI, 'fast pan');
  near(pan.deltaPitchDeg, 0, 'pan introduces no tilt');
  near(sample(5).deltaYawDeg, 0, 'still camera');
  near(sample(0, true).confidence, 0, 'no tracking on blank frames');
}
console.log('Bibo tracking tests passed.');
