// Camera, GPS, Compass/Orientation fusion with circular smoothing + Simulator Mode.

import { offsetLatLng } from './geo.js';

const DEG2RAD = Math.PI / 180;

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
    this.gpsAccuracy = null;
    this.gpsStatus = 'Waiting for GPS…';

    this.rawHeading = 0;
    this.smoothHeading = 0;
    this.headingInitialized = false;
    this.hasCompass = false;
    this.compassOffset = 0; // Manual calibration offset in degrees

    this.pitchDeg = -8; // Slight downward default angle to see ground trail well

    // Simulator state
    this.simPos = { ...FALLBACK_POS };
    this.simHeading = 15;
    this.simPitch = -12;
    this.simSpeed = 0; // m/s forward velocity when holding walk button
    this.autoWalk = false;

    this._boundOrientation = this._onOrientation.bind(this);
    this._orientationAttached = false;
  }

  get position() {
    if (this.mode === 'sim') return this.simPos;
    return this.livePos || this.simPos;
  }

  get hasRealGps() {
    return this.livePos !== null;
  }

  get heading() {
    const base = this.mode === 'sim' ? this.simHeading : this.smoothHeading;
    return ((base + this.compassOffset) % 360 + 360) % 360;
  }

  get pitch() {
    return this.mode === 'sim' ? this.simPitch : this.pitchDeg;
  }

  /**
   * Request camera, GPS, and device orientation permissions inside a user gesture.
   */
  async startLiveSensors() {
    const results = { camera: false, compass: false, gps: false };

    // 1. iOS 13+ DeviceOrientation permission (must be requested directly in user gesture)
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
    ) {
      try {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm === 'granted') {
          this._attachOrientationListeners();
          results.compass = true;
        }
      } catch {
        // User denied or non-HTTPS
      }
    } else {
      this._attachOrientationListeners();
      results.compass = true;
    }

    // 2. Rear camera stream
    results.camera = await this.startCamera();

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
        this.gpsAccuracy = Math.round(accuracy || 0);

        // Reject extreme outlier jumps (>150m accuracy) if we already have a lock
        if (this.livePos && accuracy > 120) {
          this.gpsStatus = `Weak GPS (±${this.gpsAccuracy}m)`;
          this._emit();
          return;
        }

        if (!this.livePos) {
          this.livePos = { lat: latitude, lng: longitude, accuracy };
          // Seed simulator near user's actual location so Demo mode feels local!
          this.simPos = { lat: latitude, lng: longitude, accuracy: 4 };
        } else {
          // Mild exponential smoothing to reduce GPS jitter while staying responsive
          const alpha = accuracy < 12 ? 0.55 : 0.35;
          this.livePos = {
            lat: this.livePos.lat + (latitude - this.livePos.lat) * alpha,
            lng: this.livePos.lng + (longitude - this.livePos.lng) * alpha,
            accuracy,
          };
        }

        this.gpsStatus = `GPS ±${this.gpsAccuracy}m`;
        this._emit();
      },
      (err) => {
        this.gpsStatus =
          err.code === 1 ? 'GPS permission denied' : 'GPS unavailable';
        this._emit();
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
        this.headingInitialized = true;
      } else {
        // Circular low-pass filter to smoothly wrap across 359° <-> 0°
        let diff = ((this.rawHeading - this.smoothHeading + 540) % 360) - 180;
        this.smoothHeading = ((this.smoothHeading + diff * 0.18) % 360 + 360) % 360;
      }
    }

    // Extract pitch from beta (portrait upright = 90° -> 0° pitch)
    if (typeof e.beta === 'number' && e.beta !== null) {
      const rawPitch = Math.max(-50, Math.min(45, e.beta - 90));
      this.pitchDeg = this.pitchDeg + (rawPitch - this.pitchDeg) * 0.2;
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
        this.pitchDeg = Math.max(-45, Math.min(35, this.pitchDeg + deltaDegY));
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
