// Camera, GPS, Compass/Orientation & Step Counter (DeviceMotion + GPS fallback).

import { haversineDistance, offsetLatLng } from './geo.js?v=48';

const DEG2RAD = Math.PI / 180;
const SQRT1_2 = Math.SQRT1_2;
const MAX_VALID_GPS_ACCURACY_M = 100; // Reject coarse cell-tower/WiFi fixes (>100m) even on first fix
const MAX_GPS_STALE_MS = 45000; // Invalidate GPS lock if no valid update arrives for 45s
const MAX_WALKING_SPEED_MPS = 16; // > 57 km/h sustained jump indicates GPS spoof or vehicle teleport
const SPOOF_COOLDOWN_MS = 30000;

function qMul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function qNorm(q) {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len };
}

function qSlerp(a, b, t) {
  let dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return qNorm({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const sin0 = Math.sin(theta0);
  const w0 = Math.sin((1 - t) * theta0) / sin0;
  const w1 = Math.sin(t * theta0) / sin0;
  return {
    x: a.x * w0 + bx * w1,
    y: a.y * w0 + by * w1,
    z: a.z * w0 + bz * w1,
    w: a.w * w0 + bw * w1,
  };
}

/**
 * Convert W3C DeviceOrientation (alpha, beta, gamma) + screen rotation into exact Three.js ENU camera quaternion.
 * Eliminates gimbal lock when holding the phone upright in AR camera pose!
 */
function deviceOrientationToCameraQuat(alphaDeg, betaDeg, gammaDeg, screenAngleDeg) {
  const a = alphaDeg * DEG2RAD;
  const b = betaDeg * DEG2RAD;
  const g = -gammaDeg * DEG2RAD;
  const o = -screenAngleDeg * DEG2RAD;

  const qy = { x: 0, y: Math.sin(a * 0.5), z: 0, w: Math.cos(a * 0.5) };
  const qx = { x: Math.sin(b * 0.5), y: 0, z: 0, w: Math.cos(b * 0.5) };
  const qz = { x: 0, y: 0, z: Math.sin(g * 0.5), w: Math.cos(g * 0.5) };
  const q1 = { x: -SQRT1_2, y: 0, z: 0, w: SQRT1_2 }; // -90deg around X (flat -> upright camera)
  const q0 = { x: 0, y: 0, z: Math.sin(o * 0.5), w: Math.cos(o * 0.5) };

  return qNorm(qMul(qMul(qMul(qMul(qy, qx), qz), q1), q0));
}

function extractCameraAnglesFromQuat(q) {
  const { x, y, z, w } = q;
  const m13 = 2 * (x * z + w * y);
  const m23 = 2 * (y * z - w * x);
  const m33 = 1 - 2 * (x * x + y * y);
  const m21 = 2 * (x * y + w * z);
  const m22 = 1 - 2 * (x * x + z * z);

  const pitchSin = Math.max(-1, Math.min(1, -m23));
  const pitchDeg = Math.asin(pitchSin) / DEG2RAD;
  const headingDeg = ((Math.atan2(-m13, m33) / DEG2RAD) % 360 + 360) % 360;
  const rollDeg = Math.atan2(m21, m22) / DEG2RAD;
  return { headingDeg, pitchDeg, rollDeg };
}

// Default fallback location (Central Park, NYC) if GPS isn't granted in simulator mode
const FALLBACK_POS = { lat: 40.771133, lng: -73.974187, accuracy: 5 };

export class SensorController {
  constructor(videoEl, onUpdate) {
    this.videoEl = videoEl;
    this.onUpdate = onUpdate;

    this.mode = 'live'; // 'live' | 'sim'
    this.cameraActive = false;
    this.cameraStream = null;
    this.gpsWatchId = null;

    // Live sensor state
    this.livePos = null;
    this.lastKnownPos = null;
    this.lastValidGpsAt = 0;
    this.gpsPermissionRevoked = false;
    this.gpsAccuracy = null;
    this.gpsStatus = 'Waiting for GPS…';
    this._lastRawFix = null; // { lat, lng, ts } for velocity / teleport spoof detection
    this.spoofFlagUntil = 0;

    this.rawHeading = 0;
    this.smoothHeading = 0;
    this.stabilizedHeading = 0;
    this.headingInitialized = false;
    this.hasCompass = false;
    this.hasOrientation = false;
    this.compassOffset = 0; // Manual calibration offset in degrees
    this._gyroQuat = null;
    this._seenAbsoluteOrientation = false;
    this._relFirstHeading = null;
    this._relEventCount = 0;
    this._relGyroVerified = false;
    this._lastRelAt = 0;
    this._relNorthDeg = null;
    this._northCalibrated = false;
    this._compassNotified = false;
    this._usingAbsoluteFallback = false;
    this._lastAbsHeading = null;
    this._northAlignDeg = 0;
    this._northAlignInit = false;

    this.pitchDeg = -8; // Slight downward default angle to see ground trail well
    this.stabilizedPitch = -8;
    this.rollDeg = 0;
    this.opticalFlowActive = false;

    // Step counter state (band-pass DeviceMotion pedometer + anchored GPS fallback)
    this.steps = 0;
    this.hasStepMotion = false;
    this._lastMotionStepAt = 0;
    this._lpGravity = null;
    this._lpSignal = null;
    this._stepHigh = false;
    this._stepValley = 0;
    this._gpsStepAnchor = null;
    this._gpsStepAccumMeters = 0;

    // Fallback position before GPS lock
    this.simPos = { ...FALLBACK_POS };
    this.simHeading = 15;
    this.simPitch = -12;
    this.simSpeed = 0;
    this.autoWalk = false;

    this._boundOrientation = this._onOrientation.bind(this);
    this._boundMotion = this._onMotion.bind(this);
    this._orientationAttached = false;
    this._motionAttached = false;
  }

  get position() {
    if (this.mode === 'sim') return this.simPos;
    return this.livePos || this.lastKnownPos || this.simPos;
  }

  get hasLastKnownPos() {
    return Boolean(this.livePos || this.lastKnownPos);
  }

  get isMovementSuspicious() {
    return Date.now() < this.spoofFlagUntil;
  }

  get hasRealGps() {
    if (!this.livePos || this.gpsPermissionRevoked || this.isMovementSuspicious) return false;
    if (!Number.isFinite(this.livePos.accuracy) || this.livePos.accuracy > MAX_VALID_GPS_ACCURACY_M) {
      return false;
    }
    if (!this.lastValidGpsAt || Date.now() - this.lastValidGpsAt > MAX_GPS_STALE_MS) {
      return false;
    }
    return true;
  }

  _invalidateLiveGps(statusText, { revoked = false } = {}) {
    // Preserve the most recent valid GPS position across temporary signal drops
    // so the player, Bibo, and trail never snap back to the starting location!
    if (this.livePos && !revoked) {
      this.lastKnownPos = { ...this.livePos };
      this.simPos = {
        lat: this.livePos.lat,
        lng: this.livePos.lng,
        accuracy: this.livePos.accuracy || 6,
      };
    }
    this.livePos = null;
    this.lastValidGpsAt = 0;
    this.gpsAccuracy = null;
    this._gpsStepAnchor = null;
    if (revoked) {
      this.lastKnownPos = null;
      this.gpsPermissionRevoked = true;
      if (this.gpsWatchId !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(this.gpsWatchId);
        this.gpsWatchId = null;
      }
    }
    if (statusText) this.gpsStatus = statusText;
    this._emit();
  }

  get heading() {
    const base = this.mode === 'sim' ? this.simHeading : this.stabilizedHeading;
    return ((base + this.compassOffset) % 360 + 360) % 360;
  }

  get pitch() {
    return this.mode === 'sim' ? this.simPitch : this.stabilizedPitch;
  }

  get roll() {
    return this.mode === 'sim' ? 0 : this.rollDeg;
  }

  /**
   * Full 3D ENU camera quaternion (zero gimbal lock, includes pitch/yaw/roll + North/manual offset).
   * Returns null in simulator mode or before hardware orientation starts.
   */
  get cameraQuaternion() {
    if (this.mode === 'sim' || !this._gyroQuat) return null;
    const yawAlignRad = -((this._northAlignDeg + this.compassOffset) * DEG2RAD);
    const qYaw = {
      x: 0,
      y: Math.sin(yawAlignRad * 0.5),
      z: 0,
      w: Math.cos(yawAlignRad * 0.5),
    };
    return qNorm(qMul(qYaw, this._gyroQuat));
  }

  /**
   * Request camera, GPS, and device orientation/motion permissions inside a user gesture.
   */
  async startLiveSensors({ skipCamera = false } = {}) {
    const results = { camera: false, compass: false, gps: false };

    // 1. Request iOS 13+ DeviceOrientation & DeviceMotion permissions synchronously in same user gesture
    const orientPermPromise =
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
        ? DeviceOrientationEvent.requestPermission().catch(() => 'denied')
        : Promise.resolve('granted');

    const motionPermPromise =
      typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function'
        ? DeviceMotionEvent.requestPermission().catch(() => 'denied')
        : Promise.resolve('granted');

    const [orientPerm, motionPerm] = await Promise.all([
      orientPermPromise,
      motionPermPromise,
    ]);

    if (orientPerm === 'granted') {
      this._attachOrientationListeners();
      results.compass = true;
    }
    if (motionPerm === 'granted') {
      this._attachMotionListener();
    }

    // 2. Rear camera stream (skipped if WebXR owns the camera)
    if (!skipCamera) {
      results.camera = await this.startCamera();
    }

    // 3. GPS tracking
    results.gps = this.startGPS();

    this._emit();
    return results;
  }

  async startCamera() {
    if (this.cameraActive && this.cameraStream) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return false;
    }
    try {
      // Request native 4:3 sensor resolution (full uncropped vertical FOV, no portrait digital zoom!)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      // Ensure optical/digital zoom stays at wide 1x (never stuck zoomed-in on multi-lens phones)
      const track = stream.getVideoTracks && stream.getVideoTracks()[0];
      if (track && typeof track.getCapabilities === 'function' && typeof track.applyConstraints === 'function') {
        try {
          const caps = track.getCapabilities();
          if (caps && caps.zoom && Number.isFinite(caps.zoom.min)) {
            const wideZoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1));
            await track.applyConstraints({ advanced: [{ zoom: wideZoom }] });
          }
        } catch {
          // Ignore unsupported zoom constraint
        }
      }
      this.cameraStream = stream;
      this.videoEl.srcObject = stream;
      await this.videoEl.play().catch(() => {});
      this.cameraActive = true;
      return true;
    } catch {
      this.cameraActive = false;
      return false;
    }
  }

  stopCamera() {
    if (this.cameraStream) {
      this.cameraStream.getTracks().forEach((t) => t.stop());
      this.cameraStream = null;
    }
    this.videoEl.srcObject = null;
    this.cameraActive = false;
  }

  startGPS() {
    if (!('geolocation' in navigator)) {
      this.gpsStatus = 'Geolocation unavailable';
      return false;
    }
    if (this.gpsWatchId !== null) return true;

    this.gpsStatus = 'Acquiring GPS…';
    this.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          return;
        }
        const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : Infinity;
        this.gpsAccuracy = Number.isFinite(acc) ? Math.round(acc) : null;
        this.gpsPermissionRevoked = false;

        // Reject inaccurate fixes (>100m) BOTH on initial lock and during tracking!
        if (acc > MAX_VALID_GPS_ACCURACY_M) {
          this.gpsStatus = Number.isFinite(acc)
            ? `Weak GPS (±${Math.round(acc)}m)`
            : 'Weak GPS signal';
          this._emit();
          return;
        }

        // Detect impossible teleports / GPS spoofing (e.g. jumping >150m at >16 m/s!)
        const nowTs = Date.now();
        if (this._lastRawFix) {
          const dtSec = Math.max(0.25, (nowTs - this._lastRawFix.ts) / 1000);
          const jumpM = haversineDistance(this._lastRawFix, { lat: latitude, lng: longitude });
          const speedMps = jumpM / dtSec;
          if (jumpM > 150 && speedMps > MAX_WALKING_SPEED_MPS) {
            this.spoofFlagUntil = nowTs + SPOOF_COOLDOWN_MS;
            this._lastRawFix = { lat: latitude, lng: longitude, ts: nowTs };
            this.gpsStatus = 'GPS jump detected — stabilizing…';
            this._emit();
            return;
          }
        }
        this._lastRawFix = { lat: latitude, lng: longitude, ts: nowTs };

        if (!this.livePos) {
          this.livePos = { lat: latitude, lng: longitude, accuracy: acc };
          this.lastKnownPos = { ...this.livePos };
          this.simPos = { lat: latitude, lng: longitude, accuracy: 4 };
          this._gpsStepAnchor = { lat: latitude, lng: longitude };
        } else {
          // Hold GPS rock-steady when player is standing still (even right at launch before first step!)
          const stepIdleMs =
            this._lastMotionStepAt > 0 ? Date.now() - this._lastMotionStepAt : Infinity;
          const jumpFromLive = haversineDistance(this.livePos, { lat: latitude, lng: longitude });
          const isStationaryJitter =
            stepIdleMs > 1800 && jumpFromLive < Math.max(5.5, acc * 0.85);
          const alpha = isStationaryJitter ? 0.03 : acc < 12 ? 0.45 : 0.25;
          this.livePos = {
            lat: this.livePos.lat + (latitude - this.livePos.lat) * alpha,
            lng: this.livePos.lng + (longitude - this.livePos.lng) * alpha,
            accuracy: acc,
          };
          this.lastKnownPos = { ...this.livePos };
          this.simPos = { lat: this.livePos.lat, lng: this.livePos.lng, accuracy: acc };

          // Anchored GPS step fallback when motion sensor isn't firing steps
          if (!this._gpsStepAnchor) {
            this._gpsStepAnchor = { lat: this.livePos.lat, lng: this.livePos.lng };
          } else if (Date.now() - this._lastMotionStepAt > 2500 && acc <= 40) {
            const moved = haversineDistance(this._gpsStepAnchor, this.livePos);
            if (moved >= 1.5 && moved <= 30) {
              this._gpsStepAccumMeters += moved;
              this._gpsStepAnchor = { lat: this.livePos.lat, lng: this.livePos.lng };
              if (this._gpsStepAccumMeters >= 0.75) {
                const added = Math.floor(this._gpsStepAccumMeters / 0.75);
                this.steps += added;
                this._gpsStepAccumMeters -= added * 0.75;
              }
            } else if (moved > 30) {
              // Ignore teleport/jump and re-anchor
              this._gpsStepAnchor = { lat: this.livePos.lat, lng: this.livePos.lng };
            }
          } else if (Date.now() - this._lastMotionStepAt <= 2500) {
            // Keep anchor synced while accelerometer pedometer is actively counting
            this._gpsStepAnchor = { lat: this.livePos.lat, lng: this.livePos.lng };
          }
        }

        this.lastValidGpsAt = Date.now();
        this.gpsStatus = `GPS ±${this.gpsAccuracy}m`;
        this._emit();
      },
      (err) => {
        if (err && err.code === 1) {
          // Permission revoked/denied -> immediately invalidate livePos & stop claiming real GPS!
          this._invalidateLiveGps('GPS permission denied', { revoked: true });
        } else {
          this._invalidateLiveGps(
            this.lastKnownPos || this.livePos
              ? 'GPS reconnecting (holding position)'
              : 'GPS unavailable',
            { revoked: false }
          );
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1500,
        timeout: 12000,
      }
    );
    return true;
  }

  _attachOrientationListeners() {
    if (this._orientationAttached) return;
    this._orientationAttached = true;

    // Prefer absolute orientation on Android Chrome
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', this._boundOrientation, true);
    }
    window.addEventListener('deviceorientation', this._boundOrientation, true);
  }

  _attachMotionListener() {
    if (this._motionAttached || typeof window === 'undefined') return;
    this._motionAttached = true;
    window.addEventListener('devicemotion', this._boundMotion, true);
  }

  _onMotion(e) {
    const accG = e.accelerationIncludingGravity;
    const acc = e.acceleration;
    let dyn = null;

    if (
      accG &&
      typeof accG.x === 'number' &&
      typeof accG.y === 'number' &&
      typeof accG.z === 'number' &&
      !Number.isNaN(accG.x)
    ) {
      const mag = Math.hypot(accG.x, accG.y, accG.z);
      if (this._lpGravity === null) {
        this._lpGravity = mag;
        this._lpSignal = mag;
        return;
      }
      // Band-pass: slow gravity baseline (0.02) + smoothed walking signal (0.30)
      this._lpGravity += (mag - this._lpGravity) * 0.02;
      this._lpSignal += (mag - this._lpSignal) * 0.3;
      dyn = this._lpSignal - this._lpGravity;
    } else if (
      acc &&
      typeof acc.x === 'number' &&
      typeof acc.y === 'number' &&
      typeof acc.z === 'number' &&
      !Number.isNaN(acc.x)
    ) {
      const mag = Math.hypot(acc.x, acc.y, acc.z);
      if (this._lpSignal === null) {
        this._lpSignal = mag;
        return;
      }
      this._lpSignal += (mag - this._lpSignal) * 0.3;
      dyn = this._lpSignal;
    }

    if (dyn === null) return;

    const now = Date.now();
    if (!this._stepHigh) {
      if (dyn < this._stepValley) this._stepValley = dyn;
      const crossed =
        (dyn > 0.72 && this._stepValley < -0.22) || dyn > 1.2;
      if (crossed && now - this._lastMotionStepAt >= 280) {
        this._stepHigh = true;
        this._lastMotionStepAt = now;
        this._stepValley = 0;
        this.hasStepMotion = true;
        this.steps += 1;
        this._emit();
      }
    } else if (dyn < 0.25) {
      this._stepHigh = false;
    }
  }

  _onOrientation(e) {
    const hasAngles =
      typeof e.alpha === 'number' &&
      e.alpha !== null &&
      typeof e.beta === 'number' &&
      e.beta !== null &&
      typeof e.gamma === 'number' &&
      e.gamma !== null;

    if (!hasAngles) return;

    const isAbsoluteEvent = e.type === 'deviceorientationabsolute' || e.absolute === true;
    const screenAngle =
      (window.screen && window.screen.orientation && window.screen.orientation.angle) ||
      window.orientation ||
      0;

    const qRaw = deviceOrientationToCameraQuat(e.alpha, e.beta, e.gamma, screenAngle);
    const { headingDeg: rawHeading, pitchDeg: rawPitch } = extractCameraAnglesFromQuat(qRaw);
    const now = performance.now();

    const hasWebkitCompass =
      typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading);

    const prevHeading = this.headingInitialized ? this.heading : null;
    let justCalibratedCompass = false;

    if (isAbsoluteEvent) {
      this._seenAbsoluteOrientation = true;
      this._lastAbsHeading = rawHeading;
      this.hasCompass = true;

      // Once Android's pure relative gyro (GAME_ROTATION_VECTOR) is verified & live,
      // use `deviceorientationabsolute` ONLY to lock North once (zero indoor magnetometer warp!).
      if (this._relGyroVerified && now - this._lastRelAt < 400) {
        if (!this._northCalibrated && this._gyroQuat) {
          const relAngles = extractCameraAnglesFromQuat(this._gyroQuat);
          this._relNorthDeg = ((rawHeading - relAngles.headingDeg + 540) % 360) - 180;
          this._northAlignDeg = this._relNorthDeg;
          this._northAlignInit = true;
          this._northCalibrated = true;
          justCalibratedCompass = true;
          // Fall through so `stabilizedHeading` & listeners update immediately on late compass lock!
        } else {
          return;
        }
      } else {
        // Relative gyro hasn't verified yet or temporarily paused >400ms -> seamless absolute fallback!
        this._usingAbsoluteFallback = true;
        this.hasOrientation = true;
        this._gyroQuat = qRaw;
        this._northAlignDeg = 0;
        this._northAlignInit = true;
        if (!this._northCalibrated) {
          this._northCalibrated = true;
          justCalibratedCompass = true;
        }
      }
    } else {
      // Relative `deviceorientation`: verify yaw actually tracks real motion before switching off absolute!
      this._lastRelAt = now;
      this._relEventCount += 1;

      if (this._relFirstHeading === null) {
        this._relFirstHeading = rawHeading;
      } else if (!this._relGyroVerified && this._relEventCount >= 5) {
        const moved = Math.abs(((rawHeading - this._relFirstHeading + 540) % 360) - 180);
        if (moved > 2.5) {
          this._relGyroVerified = true;
          // ONLY lock `_relNorthDeg` if we ALREADY have a real calibrated compass reading!
          // If compass hasn't arrived yet (late compass), keep `_relNorthDeg = null` & `_northCalibrated = false`
          // so the very first absolute/webkit compass event locks true North accurately!
          if (this._northCalibrated) {
            const refHeading = this.headingInitialized
              ? this.stabilizedHeading
              : this._lastAbsHeading;
            if (refHeading !== null) {
              this._relNorthDeg = ((refHeading - rawHeading + 540) % 360) - 180;
              this._northAlignDeg = this._relNorthDeg;
              this._northAlignInit = true;
            }
          }
          this._usingAbsoluteFallback = false;
        }
      }

      if (this._seenAbsoluteOrientation && !this._relGyroVerified) {
        // Wait until relative gyro proves it tracks real turns before letting it replace absolute
        return;
      }

      // If switching back after an absolute fallback takeover during a >400ms relative-gyro gap,
      // re-sync `_relNorthDeg` to the current calibrated world heading so there is NEVER a jump!
      if (this._usingAbsoluteFallback) {
        if (this._northCalibrated) {
          const refHeading = this.headingInitialized
            ? this.stabilizedHeading
            : this._lastAbsHeading;
          if (refHeading !== null) {
            this._relNorthDeg = ((refHeading - rawHeading + 540) % 360) - 180;
          }
        }
        this._usingAbsoluteFallback = false;
      }

      this.hasOrientation = true;
      this._gyroQuat = qRaw;

      if (hasWebkitCompass) {
        // iOS Safari: lock relative gyro yaw to magnetic North once (never drag camera during turns!)
        this.hasCompass = true;
        if (!this._northCalibrated) {
          this._relNorthDeg = ((e.webkitCompassHeading - rawHeading + 540) % 360) - 180;
          this._northCalibrated = true;
          justCalibratedCompass = true;
        }
      } else if (this._lastAbsHeading !== null && !this._northCalibrated) {
        this.hasCompass = true;
        this._relNorthDeg = ((this._lastAbsHeading - rawHeading + 540) % 360) - 180;
        this._northCalibrated = true;
        justCalibratedCompass = true;
      }

      if (this._northCalibrated && this._relNorthDeg !== null) {
        this._northAlignDeg = this._relNorthDeg;
        this._northAlignInit = true;
      }
    }

    const alignedQuat = this.cameraQuaternion || this._gyroQuat;
    const aligned = extractCameraAnglesFromQuat(alignedQuat);
    this.rawHeading = rawHeading;
    this.smoothHeading = aligned.headingDeg;
    this.stabilizedHeading = ((aligned.headingDeg - this.compassOffset) % 360 + 360) % 360;
    this.headingInitialized = true;
    this.pitchDeg = rawPitch;
    this.stabilizedPitch = Math.max(-75, Math.min(75, aligned.pitchDeg));
    this.rollDeg = aligned.rollDeg;

    // Emit ONE calibration event when true North first locks so startup trail can rotate by exact delta
    // without snapping Bibo to wherever the user turned their camera!
    if (justCalibratedCompass && !this._compassNotified) {
      this._compassNotified = true;
      const headingDeltaDeg =
        prevHeading !== null
          ? ((this.heading - prevHeading + 540) % 360) - 180
          : null;
      this._emit({ type: 'compass-lock', headingDeltaDeg });
    }
  }

  /**
   * Fallback optical-flow integration ONLY when hardware 3D orientation is unavailable
   * (prevents slow 30ms optical flow from fighting the 60Hz hardware gyro!).
   */
  applyOpticalFlow(deltaYawDeg, deltaPitchDeg, confidence) {
    if (this.mode === 'sim' || this.hasOrientation) {
      this.opticalFlowActive = false;
      return;
    }

    if (confidence > 0.2) {
      this.opticalFlowActive = true;
      this.stabilizedHeading =
        ((this.stabilizedHeading + deltaYawDeg) % 360 + 360) % 360;
      this.stabilizedPitch = Math.max(
        -50,
        Math.min(45, this.stabilizedPitch + deltaPitchDeg)
      );
    } else {
      this.opticalFlowActive = false;
    }
  }

  setMode(mode) {
    this.mode = mode === 'sim' ? 'sim' : 'live';
    if (this.mode === 'sim' && this.livePos) {
      // Keep simPos where it is unless uninitialized
    }
    this._emit();
  }

  setSimPosition(lat, lng) {
    this.simPos = { lat, lng, accuracy: 3 };
    this._emit();
  }

  adjustHeadingByDrag(deltaDegX, deltaDegY = 0) {
    if (this.mode === 'sim') {
      this.simHeading = ((this.simHeading + deltaDegX) % 360 + 360) % 360;
      this.simPitch = Math.max(-45, Math.min(35, this.simPitch + deltaDegY));
    } else if (!this.hasOrientation) {
      // Desktop fallback only when hardware orientation is unavailable
      this.smoothHeading = ((this.smoothHeading + deltaDegX) % 360 + 360) % 360;
      this.stabilizedHeading = this.smoothHeading;
      this.pitchDeg = Math.max(-45, Math.min(35, this.pitchDeg + deltaDegY));
      this.stabilizedPitch = this.pitchDeg;
    }
  }

  nudgeCompassOffset(deltaDeg) {
    this.compassOffset = ((this.compassOffset + deltaDeg) % 360 + 360) % 360;
    this._emit();
  }

  /**
   * Step simulator movement forward/backward or along an auto-walk target bearing.
   */
  tickSimulator(dtSeconds, autoWalkTargetBearing = null) {
    if (this.mode !== 'sim') return;

    if (this.autoWalk && autoWalkTargetBearing !== null) {
      // Smoothly steer heading toward next waypoint and walk at brisk pace (~4.5 m/s for demo)
      let diff = ((autoWalkTargetBearing - this.simHeading + 540) % 360) - 180;
      this.simHeading = ((this.simHeading + diff * Math.min(1, dtSeconds * 4.5)) % 360 + 360) % 360;
      this.moveSimForward(5.0 * dtSeconds);
    } else if (this.simSpeed !== 0) {
      this.moveSimForward(this.simSpeed * dtSeconds);
    }
  }

  moveSimForward(distanceMeters) {
    const rad = this.heading * DEG2RAD;
    const east = Math.sin(rad) * distanceMeters;
    const north = Math.cos(rad) * distanceMeters;
    const next = offsetLatLng(this.simPos, east, north);
    this.simPos = { lat: next.lat, lng: next.lng, accuracy: 3 };
    this._emit();
  }

  _emit(meta = null) {
    if (this.onUpdate) this.onUpdate(this, meta);
  }
}
