// Camera, GPS, Compass/Orientation & Step Counter (DeviceMotion + GPS fallback).

import { haversineDistance, offsetLatLng } from './geo.js?v=48';

const DEG2RAD = Math.PI / 180;
const MAX_VALID_GPS_ACCURACY_M = 100; // Reject coarse cell-tower/WiFi fixes (>100m) even on first fix
const MAX_GPS_STALE_MS = 45000; // Invalidate GPS lock if no valid update arrives for 45s
const MAX_WALKING_SPEED_MPS = 16; // > 57 km/h sustained jump indicates GPS spoof or vehicle teleport
const SPOOF_COOLDOWN_MS = 30000;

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
    this.compassOffset = 0; // Manual calibration offset in degrees

    this.pitchDeg = -8; // Slight downward default angle to see ground trail well
    this.stabilizedPitch = -8;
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
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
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
          // Mild exponential smoothing to reduce GPS jitter while staying responsive
          const alpha = acc < 12 ? 0.55 : 0.35;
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
    let heading = null;

    if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
      // iOS Safari magnetic heading
      heading = e.webkitCompassHeading;
    } else if (typeof e.alpha === 'number' && e.alpha !== null) {
      // Only let non-absolute events override if we haven't seen an absolute compass yet
      if (e.type === 'deviceorientation' && this._seenAbsolute && !e.absolute) {
        return;
      }
      if (e.type === 'deviceorientationabsolute' || e.absolute) {
        this._seenAbsolute = true;
      }
      const screenAngle =
        (window.screen && window.screen.orientation && window.screen.orientation.angle) ||
        window.orientation ||
        0;
      heading = (360 - e.alpha + screenAngle) % 360;
    }

    if (heading !== null) {
      this.hasCompass = true;
      this.rawHeading = ((heading % 360) + 360) % 360;

      if (!this.headingInitialized) {
        this.smoothHeading = this.rawHeading;
        this.stabilizedHeading = this.rawHeading;
        this.headingInitialized = true;
      } else {
        // Circular low-pass filter to smoothly wrap across 359° <-> 0°
        let diff = ((this.rawHeading - this.smoothHeading + 540) % 360) - 180;
        this.smoothHeading = ((this.smoothHeading + diff * 0.18) % 360 + 360) % 360;

        // When optical flow isn't stabilizing, track compass directly
        if (!this.opticalFlowActive) {
          let sDiff = ((this.smoothHeading - this.stabilizedHeading + 540) % 360) - 180;
          this.stabilizedHeading =
            ((this.stabilizedHeading + sDiff * 0.28) % 360 + 360) % 360;
        }
      }
    }

    // Extract pitch from beta (portrait upright = 90° -> 0° pitch)
    if (typeof e.beta === 'number' && e.beta !== null) {
      const rawPitch = Math.max(-50, Math.min(45, e.beta - 90));
      this.pitchDeg = this.pitchDeg + (rawPitch - this.pitchDeg) * 0.2;
      if (!this.opticalFlowActive) {
        this.stabilizedPitch += (this.pitchDeg - this.stabilizedPitch) * 0.28;
      }
    }
  }

  /**
   * Complementary filter fusion: integrate fast frame-to-frame optical flow rotation
   * while gently anchoring drift back to the magnetic compass & tilt sensor.
   */
  applyOpticalFlow(deltaYawDeg, deltaPitchDeg, confidence) {
    if (this.mode === 'sim') return;

    if (confidence > 0.2) {
      this.opticalFlowActive = true;
      this.stabilizedHeading =
        ((this.stabilizedHeading + deltaYawDeg) % 360 + 360) % 360;
      this.stabilizedPitch = Math.max(
        -50,
        Math.min(45, this.stabilizedPitch + deltaPitchDeg)
      );

      // Slow drift correction back toward true magnetic North & gravity pitch
      if (this.hasCompass) {
        let diff = ((this.smoothHeading - this.stabilizedHeading + 540) % 360) - 180;
        // Pull faster if compass and visual diverge wildly (>35°), gentle otherwise (0.045)
        const pull = Math.abs(diff) > 35 ? 0.16 : 0.045;
        this.stabilizedHeading =
          ((this.stabilizedHeading + diff * pull) % 360 + 360) % 360;
      }
      this.stabilizedPitch += (this.pitchDeg - this.stabilizedPitch) * 0.06;
    } else {
      this.opticalFlowActive = false;
      if (this.hasCompass) {
        let diff = ((this.smoothHeading - this.stabilizedHeading + 540) % 360) - 180;
        this.stabilizedHeading =
          ((this.stabilizedHeading + diff * 0.18) % 360 + 360) % 360;
      }
      this.stabilizedPitch += (this.pitchDeg - this.stabilizedPitch) * 0.18;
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
    } else {
      // In live mode without a working compass (e.g. desktop browser), allow manual heading nudge
      if (!this.hasCompass) {
        this.smoothHeading = ((this.smoothHeading + deltaDegX) % 360 + 360) % 360;
        this.stabilizedHeading = this.smoothHeading;
        this.pitchDeg = Math.max(-45, Math.min(35, this.pitchDeg + deltaDegY));
        this.stabilizedPitch = this.pitchDeg;
      } else {
        this.compassOffset = ((this.compassOffset + deltaDegX) % 360 + 360) % 360;
      }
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

  _emit() {
    if (this.onUpdate) this.onUpdate(this);
  }
}
