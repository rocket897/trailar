// TrailAR Go — Main Application Controller
// Connects Sensors, OSRM Pedestrian Routing, Obstacle Detouring, YOLOv8n Vision,
// Three.js 3D AR Overlay, and HUD / Simulator Mode (AR-only view).

import {
  angleDeltaDeg,
  bearingDeg,
  buildDemoTrail,
  decodeTrailFromHash,
  densifyRoute,
  distanceToPolyline,
  encodeTrailToHash,
  fetchDetourRoute,
  fetchWalkingRoute,
  formatDistance,
  getTurnCue,
  haversineDistance,
  latLngToLocalENU,
  offsetLatLng,
  searchPlace,
} from './geo.js';
import { SensorController } from './sensors.js';
import { ARRenderer } from './ar-renderer.js';
import { YoloObstacleDetector } from './yolo-detector.js';
import {
  playBreadcrumbChime,
  playRerouteChime,
  playVictoryFanfare,
  unlockAudio,
} from './sound.js';

const COLLECT_RADIUS_METERS = 11; // Geofence radius to collect an orb/waypoint
const OFF_ROUTE_THRESHOLD_METERS = 28; // Auto-reroute distance in walking-route mode
const AUTO_REROUTE_COOLDOWN_MS = 12000;

class TrailApp {
  constructor() {
    this.dom = this._grabDOM();

    this.sensors = new SensorController(this.dom.video, () => this._onSensorUpdate());
    this.ar = new ARRenderer(this.dom.canvas);
    this.yolo = new YoloObstacleDetector(this.dom.yoloCanvas);
    this.yoloGuidance = { status: 'clear', nudgeDeg: 0, message: '' };

    // Trail & navigation state
    this.plannerMode = 'route'; // 'route' (auto walking route) | 'custom' (multi-checkpoint trail)
    this.rawCheckpoints = []; // User-selected destination or custom checkpoints
    this.waypoints = []; // Densified AR breadcrumbs
    this.activeIndex = 0; // Next uncollected waypoint index
    this.obstacles = []; // User-flagged blocked spots
    this.routeProvider = 'READY';
    this.isRouting = false;
    this.lastAutoRerouteAt = 0;
    this.victoryShown = false;

    this._lastFrameTime = performance.now();
    this._toastTimer = null;

    this._bindEvents();
    this._checkSharedTrailHash();
    this._startLoop();
  }

  _grabDOM() {
    const $ = (id) => document.getElementById(id);
    return {
      stage: $('ar-stage'),
      video: $('camera-video'),
      canvas: $('ar-canvas'),
      yoloCanvas: $('yolo-canvas'),
      yoloAlert: $('yolo-alert'),
      btnYolo: $('btn-yolo'),
      yoloLabel: $('yolo-label'),
      splash: $('splash-screen'),
      topHud: $('top-hud'),
      bottomDock: $('bottom-dock'),
      destModal: $('dest-modal'),
      cueIcon: $('cue-icon'),
      cueTitle: $('cue-title'),
      cueSub: $('cue-sub'),
      nextDist: $('next-dist'),
      totalDist: $('total-dist'),
      progressFill: $('progress-fill'),
      progressText: $('progress-text'),
      gpsBadge: $('gps-badge'),
      compassHeading: $('compass-heading'),
      compassTargetDot: $('compass-target-dot'),
      routeProviderBadge: $('route-provider-badge'),
      offscreenCue: $('offscreen-cue'),
      offscreenCueText: $('offscreen-cue-text'),
      toast: $('toast'),
      simControls: $('sim-controls'),
      btnSimBack: $('btn-sim-back'),
      btnSimWalk: $('btn-sim-walk'),
      btnSimAuto: $('btn-sim-auto'),
      calibBar: $('calib-bar'),
      btnCalibLeft: $('btn-calib-left'),
      btnCalibReset: $('btn-calib-reset'),
      btnCalibRight: $('btn-calib-right'),
      btnLaunchLive: $('btn-launch-live'),
      btnLaunchDemo: $('btn-launch-demo'),
      btnOpenRoute: $('btn-open-route'),
      btnCloseDest: $('btn-close-dest'),
      searchForm: $('search-form'),
      searchInput: $('search-input'),
      searchResults: $('search-results'),
      btnDemoTrail: $('btn-demo-trail'),
      btnClearTrail: $('btn-clear-trail'),
      btnShareTrail: $('btn-share-trail'),
      btnObstacle: $('btn-obstacle'),
      btnToggleMode: $('btn-toggle-mode'),
      modeIcon: $('mode-icon'),
      modeLabel: $('mode-label'),
      btnRecenter: $('btn-recenter'),
      victoryModal: $('victory-modal'),
      victorySummary: $('victory-summary'),
      btnVictoryNew: $('btn-victory-new'),
      btnVictoryClose: $('btn-victory-close'),
    };
  }

  _bindEvents() {
    // Launch Live AR vs Indoor Demo
    this.dom.btnLaunchLive.addEventListener('click', async () => {
      unlockAudio();
      this.dom.btnLaunchLive.textContent = 'Starting sensors…';
      const res = await this.sensors.startLiveSensors();
      this.sensors.setMode('live');
      this._enterApp();

      if (res.camera) {
        this.dom.video.classList.add('active');
      } else {
        this.showToast('Camera unavailable — running with 3D radar grid');
      }

      if (this.rawCheckpoints.length === 0) {
        this.showToast('Tap 🔍 Route to search a destination or start a Demo Trail');
      }
    });

    this.dom.btnLaunchDemo.addEventListener('click', () => {
      unlockAudio();
      this.sensors.setMode('sim');
      this._enterApp();
      if (this.rawCheckpoints.length === 0) {
        this.spawnDemoTrail();
      }
      this.showToast('Demo Mode: drag to look around, hold Walk or tap Auto-Walk!');
    });

    // Destination sheet open / close
    this.dom.btnOpenRoute.addEventListener('click', () => this.setDestModalOpen(true));
    this.dom.btnCloseDest.addEventListener('click', () => this.setDestModalOpen(false));
    this.dom.destModal.addEventListener('click', (e) => {
      if (e.target === this.dom.destModal) this.setDestModalOpen(false);
    });

    // Place search
    this.dom.searchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = this.dom.searchInput.value.trim();
      if (!q) return;
      this.dom.searchResults.innerHTML = '<div class="search-result-item">Searching…</div>';
      this.dom.searchResults.classList.remove('hidden');
      try {
        const results = await searchPlace(q, this.sensors.position);
        if (results.length === 0) {
          this.dom.searchResults.innerHTML = '<div class="search-result-item">No places found.</div>';
          return;
        }
        this.dom.searchResults.innerHTML = '';
        results.forEach((item) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'search-result-item';
          btn.textContent = item.name;
          btn.addEventListener('click', () => {
            this.dom.searchResults.classList.add('hidden');
            this.dom.searchInput.value = item.shortName;
            this.setDestModalOpen(false);
            this._setDestination({ lat: item.lat, lng: item.lng, label: item.shortName });
          });
          this.dom.searchResults.appendChild(btn);
        });
      } catch {
        this.dom.searchResults.innerHTML = '<div class="search-result-item">Search failed (offline?)</div>';
      }
    });

    // Destination sheet action buttons
    this.dom.btnDemoTrail.addEventListener('click', () => {
      this.spawnDemoTrail();
      this.setDestModalOpen(false);
    });

    this.dom.btnClearTrail.addEventListener('click', () => {
      this.clearTrail();
      this.setDestModalOpen(false);
    });

    this.dom.btnShareTrail.addEventListener('click', async () => {
      if (this.rawCheckpoints.length === 0) {
        this.showToast('Create a trail first to share it!');
        return;
      }
      const hash = encodeTrailToHash(this.plannerMode, this.rawCheckpoints);
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(null, '', hash);
      try {
        await navigator.clipboard.writeText(url);
        this.showToast('Trail link copied to clipboard!');
      } catch {
        this.showToast('Trail link saved to URL bar — copy & share!');
      }
    });

    // Bottom dock buttons
    this.dom.btnYolo.addEventListener('click', () => this.toggleYoloVision());
    this.dom.btnObstacle.addEventListener('click', () => this.markPathBlockedAndReroute());

    this.dom.btnToggleMode.addEventListener('click', async () => {
      unlockAudio();
      if (this.sensors.mode === 'sim') {
        this.sensors.autoWalk = false;
        this.dom.btnSimAuto.classList.remove('active');
        this.sensors.setMode('live');
        const res = await this.sensors.startLiveSensors();
        if (res.camera) this.dom.video.classList.add('active');
        this.showToast('Switched to Live AR Sensors');
      } else {
        this.sensors.setMode('sim');
        if (!this.yolo.enabled) {
          this.sensors.stopCamera();
          this.dom.video.classList.remove('active');
        }
        this.showToast('Switched to Indoor Demo Mode');
      }
      this._syncModeUI();
    });

    this.dom.btnRecenter.addEventListener('click', () => {
      const pos = this.sensors.position;
      if (this.waypoints[this.activeIndex] && this.sensors.mode === 'sim') {
        this.sensors.simHeading = bearingDeg(pos, this.waypoints[this.activeIndex]);
        this.showToast('Aimed toward next AR waypoint');
      } else {
        this.sensors.compassOffset = 0;
        this.showToast('Compass & view recentered');
      }
    });

    // Compass manual calibration buttons
    this.dom.btnCalibLeft.addEventListener('click', () => {
      this.sensors.nudgeCompassOffset(-5);
      this.showToast(`Compass offset: ${Math.round(this.sensors.compassOffset)}°`);
    });
    this.dom.btnCalibRight.addEventListener('click', () => {
      this.sensors.nudgeCompassOffset(5);
      this.showToast(`Compass offset: ${Math.round(this.sensors.compassOffset)}°`);
    });
    this.dom.btnCalibReset.addEventListener('click', () => {
      this.sensors.compassOffset = 0;
      this.showToast('Compass offset reset to 0°');
    });

    // Victory modal buttons
    this.dom.btnVictoryNew.addEventListener('click', () => {
      this.dom.victoryModal.classList.add('hidden');
      this.clearTrail();
      this.setDestModalOpen(true);
    });
    this.dom.btnVictoryClose.addEventListener('click', () => {
      this.dom.victoryModal.classList.add('hidden');
    });

    // Simulator Walk / Back / Auto-Walk controls
    const bindHold = (btn, speed) => {
      const start = (e) => {
        e.preventDefault();
        this.sensors.autoWalk = false;
        this.dom.btnSimAuto.classList.remove('active');
        this.sensors.simSpeed = speed;
      };
      const stop = () => {
        if (this.sensors.simSpeed === speed) this.sensors.simSpeed = 0;
      };
      btn.addEventListener('pointerdown', start);
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointerleave', stop);
      btn.addEventListener('pointercancel', stop);
    };
    bindHold(this.dom.btnSimWalk, 5.2);
    bindHold(this.dom.btnSimBack, -3.5);

    this.dom.btnSimAuto.addEventListener('click', () => {
      this.sensors.autoWalk = !this.sensors.autoWalk;
      this.dom.btnSimAuto.classList.toggle('active', this.sensors.autoWalk);
      if (this.sensors.autoWalk && this.waypoints.length === 0) {
        this.spawnDemoTrail();
      }
    });

    // Touch/mouse drag on AR stage to rotate view in Demo mode (or calibrate heading)
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    this.dom.stage.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.sensors.adjustHeadingByDrag(-dx * 0.35, dy * 0.2);
    });
    window.addEventListener('pointerup', () => {
      dragging = false;
    });
  }

  _enterApp() {
    this.dom.splash.classList.add('hidden');
    this.dom.topHud.classList.remove('hidden');
    this.dom.bottomDock.classList.remove('hidden');
    this._syncModeUI();
  }

  _syncModeUI() {
    const isSim = this.sensors.mode === 'sim';
    this.dom.simControls.classList.toggle('hidden', !isSim);
    this.dom.calibBar.classList.toggle('hidden', isSim);
    this.dom.modeIcon.textContent = isSim ? '📡' : '🎮';
    this.dom.modeLabel.textContent = isSim ? 'Go Live' : 'Demo';
    this.dom.gpsBadge.textContent = isSim ? 'DEMO SIM' : this.sensors.gpsStatus;
  }

  async toggleYoloVision() {
    unlockAudio();
    if (this.yolo.loading) return;

    if (this.yolo.enabled) {
      this.yolo.setEnabled(false);
      this.dom.btnYolo.classList.remove('active');
      this.dom.yoloLabel.textContent = 'AI YOLO';
      this.dom.yoloAlert.classList.add('hidden');
      if (this.sensors.mode === 'sim') {
        this.sensors.stopCamera();
        this.dom.video.classList.remove('active');
      }
      this.showToast('YOLOv8n obstacle detection paused');
      return;
    }

    // Ensure rear camera is streaming so YOLO has live video frames (works even in Demo mode!)
    if (!this.sensors.cameraActive) {
      const ok = await this.sensors.startCamera();
      if (!ok) {
        this.showToast('Camera permission is needed for YOLOv8n obstacle vision');
        return;
      }
      this.dom.video.classList.add('active');
    }

    if (!this.yolo.isReady) {
      this.dom.yoloLabel.textContent = 'Loading…';
      try {
        await this.yolo.load((msg) => {
          this.dom.yoloAlert.textContent = `🧠 ${msg}`;
          this.dom.yoloAlert.classList.remove('hidden', 'danger');
        });
      } catch (err) {
        this.dom.yoloLabel.textContent = 'AI YOLO';
        this.dom.yoloAlert.classList.add('hidden');
        this.showToast(`YOLOv8n load failed: ${err.message || 'check internet'}`);
        return;
      }
    }

    this.yolo.setEnabled(true);
    this.dom.btnYolo.classList.add('active');
    this.dom.yoloLabel.textContent = 'YOLO ON';
    this.dom.yoloAlert.classList.add('hidden');
    this.showToast('🧠 YOLOv8n active — point camera ahead to steer around obstacles!');
  }

  setDestModalOpen(open) {
    this.dom.destModal.classList.toggle('hidden', !open);
    if (!open) {
      this.dom.searchResults.classList.add('hidden');
    } else {
      setTimeout(() => this.dom.searchInput.focus(), 60);
    }
  }

  async _setDestination(point) {
    this.plannerMode = 'route';
    this.rawCheckpoints = [{ ...point, label: point.label || 'Destination', isMilestone: true }];
    this.obstacles = [];
    await this._rebuildTrail();
  }

  async _rebuildTrail() {
    if (this.rawCheckpoints.length === 0) {
      this.waypoints = [];
      this.activeIndex = 0;
      return;
    }

    const pos = this.sensors.position;
    this.isRouting = true;
    this.victoryShown = false;
    this.dom.routeProviderBadge.textContent = 'ROUTING…';

    try {
      if (this.plannerMode === 'route') {
        const via = [pos, ...this.rawCheckpoints];
        const result = await fetchWalkingRoute(via);
        this.routeProvider =
          result.provider === 'osrm-foot' ? 'WALKWAY ROUTE' : 'DIRECT TRAIL';

        // Densify walking route into ~18m AR breadcrumbs
        const dense = densifyRoute(result.coordinates, 18);
        // Drop the very first breadcrumb if it's right on top of the player
        if (dense.length > 1 && haversineDistance(pos, dense[0]) < 8) {
          dense.shift();
        }
        // Tag final point with destination label
        if (dense.length > 0) {
          const lastRaw = this.rawCheckpoints[this.rawCheckpoints.length - 1];
          dense[dense.length - 1].label = lastRaw.label || 'Destination';
          dense[dense.length - 1].isMilestone = true;
        }
        this.waypoints = dense;
      } else {
        this.routeProvider = 'CUSTOM TRAIL';
        this.waypoints = densifyRoute(this.rawCheckpoints, 22);
      }

      this.activeIndex = 0;
      this.dom.routeProviderBadge.textContent = this.routeProvider;

      // In simulator mode, aim camera toward the first breadcrumb so it's immediately visible
      if (this.sensors.mode === 'sim' && this.waypoints[0]) {
        this.sensors.simHeading = bearingDeg(pos, this.waypoints[0]);
      }

      this.showToast(
        `${this.waypoints.length} AR waypoints ready (${this.routeProvider})`
      );
    } finally {
      this.isRouting = false;
    }
  }

  spawnDemoTrail() {
    this.plannerMode = 'custom';
    this.obstacles = [];
    this.rawCheckpoints = buildDemoTrail(this.sensors.position);
    this.waypoints = densifyRoute(this.rawCheckpoints, 16);
    this.activeIndex = 0;
    this.victoryShown = false;
    this.routeProvider = 'DEMO TRAIL';
    this.dom.routeProviderBadge.textContent = 'DEMO TRAIL';

    if (this.sensors.mode === 'sim' && this.waypoints[0]) {
      this.sensors.simHeading = bearingDeg(this.sensors.position, this.waypoints[0]);
    }

    this.showToast('Spawned 6-stop Demo AR Trail around you!');
  }

  clearTrail() {
    this.rawCheckpoints = [];
    this.waypoints = [];
    this.obstacles = [];
    this.activeIndex = 0;
    this.victoryShown = false;
    this.sensors.autoWalk = false;
    this.dom.btnSimAuto.classList.remove('active');
    this.routeProvider = 'READY';
    this.dom.routeProviderBadge.textContent = 'READY';
    this.showToast('Trail cleared');
  }

  /**
   * User tapped "Blocked" — places an AR obstacle marker ~14m ahead and computes a detour!
   */
  async markPathBlockedAndReroute() {
    if (this.waypoints.length === 0 || this.activeIndex >= this.waypoints.length) {
      this.showToast('Start a trail first to reroute around obstacles');
      return;
    }
    if (this.isRouting) return;

    const pos = this.sensors.position;
    const nextWp = this.waypoints[this.activeIndex];
    const brg = bearingDeg(pos, nextWp);
    const rad = (brg * Math.PI) / 180;
    const distAhead = Math.min(16, Math.max(8, haversineDistance(pos, nextWp) * 0.6));
    const obstaclePos = offsetLatLng(pos, Math.sin(rad) * distAhead, Math.cos(rad) * distAhead);

    this.obstacles.push(obstaclePos);
    playRerouteChime();
    this.showToast('🚧 Obstacle marked — calculating detour…');
    this.isRouting = true;

    try {
      const dest = this.waypoints[this.waypoints.length - 1];
      const detour = await fetchDetourRoute(pos, dest, obstaclePos, this.obstacles.slice(0, -1));
      const dense = densifyRoute(detour.coordinates, 18);
      if (dense.length > 1 && haversineDistance(pos, dense[0]) < 8) {
        dense.shift();
      }
      if (dense.length > 0) {
        dense[dense.length - 1].label = dest.label || 'Destination';
        dense[dense.length - 1].isMilestone = true;
      }
      this.waypoints = dense;
      this.activeIndex = 0;
      this.routeProvider = 'DETOUR ACTIVE';
      this.dom.routeProviderBadge.textContent = 'DETOUR';
      this.showToast('✅ Rerouted around obstacle!');
    } finally {
      this.isRouting = false;
    }
  }

  async _checkAutoReroute(pos) {
    if (
      this.plannerMode !== 'route' ||
      this.isRouting ||
      this.waypoints.length < 2 ||
      this.activeIndex >= this.waypoints.length
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastAutoRerouteAt < AUTO_REROUTE_COOLDOWN_MS) return;

    const remaining = this.waypoints.slice(this.activeIndex);
    const offDist = distanceToPolyline(pos, remaining);
    if (offDist > OFF_ROUTE_THRESHOLD_METERS) {
      this.lastAutoRerouteAt = now;
      playRerouteChime();
      this.showToast('Off-trail detected — recalculating walking route…');
      await this._rebuildTrail();
    }
  }

  _checkSharedTrailHash() {
    const shared = decodeTrailFromHash(window.location.hash);
    if (!shared) return;
    this.plannerMode = shared.mode;
    this.rawCheckpoints = shared.checkpoints;
    // Start simulator near first shared checkpoint if user chooses Demo
    if (shared.checkpoints[0]) {
      const startNearby = offsetLatLng(shared.checkpoints[0], -15, -18);
      this.sensors.setSimPosition(startNearby.lat, startNearby.lng);
    }
    this._rebuildTrail();
  }

  _onSensorUpdate() {
    this.dom.gpsBadge.textContent =
      this.sensors.mode === 'sim' ? 'DEMO SIM' : this.sensors.gpsStatus;
  }

  _updateGameplayAndHUD() {
    const pos = this.sensors.position;
    const heading = this.sensors.heading;

    // Compass readout
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const cardinal = dirs[Math.round(heading / 45) % 8];
    this.dom.compassHeading.textContent = `${Math.round(heading)}° ${cardinal}`;

    if (this.waypoints.length === 0) {
      this.dom.cueIcon.textContent = '🧭';
      this.dom.cueTitle.textContent = 'No Active Trail';
      this.dom.cueSub.textContent = 'Tap Route to search a destination or start a Demo Trail';
      this.dom.nextDist.textContent = '—';
      this.dom.totalDist.textContent = 'Total —';
      this.dom.progressFill.style.width = '0%';
      this.dom.progressText.textContent = '0 / 0 Orbs';
      this.dom.compassTargetDot.classList.add('hidden');
      this.dom.offscreenCue.classList.add('hidden');
      return;
    }

    if (this.activeIndex >= this.waypoints.length) {
      this.dom.cueIcon.textContent = '🏆';
      this.dom.cueTitle.textContent = 'Trail Complete!';
      this.dom.cueSub.textContent = 'All waypoints collected';
      this.dom.nextDist.textContent = '0 m';
      this.dom.totalDist.textContent = 'Arrived';
      this.dom.progressFill.style.width = '100%';
      this.dom.progressText.textContent = `${this.waypoints.length} / ${this.waypoints.length} Orbs`;
      this.dom.compassTargetDot.classList.add('hidden');
      this.dom.offscreenCue.classList.add('hidden');
      return;
    }

    const nextWp = this.waypoints[this.activeIndex];
    const distToNext = haversineDistance(pos, nextWp);

    // Check geofence collection!
    if (distToNext <= COLLECT_RADIUS_METERS) {
      const enu = latLngToLocalENU(pos, nextWp);
      const isFinal = this.activeIndex === this.waypoints.length - 1;
      this.ar.spawnCollectionBurst(enu.east, enu.north, isFinal ? 0xffbe0b : 0x00f5d4);

      this.activeIndex++;

      if (isFinal) {
        playVictoryFanfare();
        this.sensors.autoWalk = false;
        this.dom.btnSimAuto.classList.remove('active');
        if (!this.victoryShown) {
          this.victoryShown = true;
          this.dom.victorySummary.textContent = `You reached ${nextWp.label || 'your destination'} and collected all ${this.waypoints.length} AR waypoints!`;
          this.dom.victoryModal.classList.remove('hidden');
        }
        return;
      } else {
        playBreadcrumbChime();
        const label = nextWp.label ? `Reached ${nextWp.label}!` : `Orb #${this.activeIndex} collected!`;
        this.showToast(`✨ ${label}`);
      }
    }

    // Check off-route auto-rerouting in live walking-route mode
    this._checkAutoReroute(pos);

    const activeWp = this.waypoints[this.activeIndex];
    if (!activeWp) return;

    const dNext = haversineDistance(pos, activeWp);
    let dTotal = dNext;
    for (let i = this.activeIndex; i < this.waypoints.length - 1; i++) {
      dTotal += haversineDistance(this.waypoints[i], this.waypoints[i + 1]);
    }

    const targetBearing = bearingDeg(pos, activeWp);
    const relAngle = angleDeltaDeg(heading, targetBearing);
    const cue = getTurnCue(relAngle);

    this.dom.cueIcon.textContent = cue.icon;
    this.dom.cueTitle.textContent = cue.label;
    this.dom.cueSub.textContent = activeWp.label
      ? `Next: ${activeWp.label}`
      : `Waypoint ${this.activeIndex + 1} of ${this.waypoints.length}`;
    this.dom.nextDist.textContent = formatDistance(dNext);
    this.dom.totalDist.textContent = `Total ${formatDistance(dTotal)}`;

    const pct = Math.round((this.activeIndex / this.waypoints.length) * 100);
    this.dom.progressFill.style.width = `${pct}%`;
    this.dom.progressText.textContent = `${this.activeIndex} / ${this.waypoints.length} Orbs`;

    // Update target dot on compass strip (-90°..+90° maps to 5%..95%)
    this.dom.compassTargetDot.classList.remove('hidden');
    const clamped = Math.max(-90, Math.min(90, relAngle));
    const leftPct = 50 + (clamped / 90) * 45;
    this.dom.compassTargetDot.style.left = `${leftPct}%`;

    // Show edge-of-screen off-axis turn banner if target is outside camera FOV (~34° half-FOV)
    if (Math.abs(relAngle) > 36) {
      this.dom.offscreenCue.classList.remove('hidden', 'left', 'right');
      if (Math.abs(relAngle) > 135) {
        this.dom.offscreenCueText.textContent = '🔄 TURN AROUND';
      } else if (relAngle < 0) {
        this.dom.offscreenCue.classList.add('left');
        this.dom.offscreenCueText.textContent = '◀ TURN LEFT';
      } else {
        this.dom.offscreenCue.classList.add('right');
        this.dom.offscreenCueText.textContent = 'TURN RIGHT ▶';
      }
    } else {
      this.dom.offscreenCue.classList.add('hidden');
    }
  }

  showToast(message) {
    this.dom.toast.textContent = message;
    this.dom.toast.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.dom.toast.classList.add('hidden');
    }, 3200);
  }

  _startLoop() {
    const tick = (now) => {
      const dt = Math.min((now - this._lastFrameTime) / 1000, 0.1);
      this._lastFrameTime = now;

      // Advance simulator if active
      let autoTargetBearing = null;
      if (this.sensors.autoWalk && this.waypoints[this.activeIndex]) {
        autoTargetBearing = bearingDeg(
          this.sensors.position,
          this.waypoints[this.activeIndex]
        );
      }
      this.sensors.tickSimulator(dt, autoTargetBearing);

      this._updateGameplayAndHUD();

      // Run throttled YOLOv8n obstacle detection (~3.5 FPS) & update alert banner
      this.yoloGuidance = this.yolo.tick(this.dom.video);
      if (this.yolo.enabled && !this.yolo.loading) {
        if (this.yoloGuidance.message) {
          this.dom.yoloAlert.textContent = this.yoloGuidance.message;
          this.dom.yoloAlert.classList.remove('hidden');
          this.dom.yoloAlert.classList.toggle('danger', this.yoloGuidance.status === 'stop');
        } else {
          this.dom.yoloAlert.classList.add('hidden');
        }
      }

      this.ar.render({
        playerPos: this.sensors.position,
        headingDeg: this.sensors.heading,
        pitchDeg: this.sensors.pitch,
        waypoints: this.waypoints,
        activeIndex: this.activeIndex,
        obstacles: this.obstacles,
        cameraFeedActive: this.sensors.cameraActive,
        obstacleNudgeDeg: this.yolo.enabled ? this.yoloGuidance.nudgeDeg : 0,
        obstacleStatus: this.yolo.enabled ? this.yoloGuidance.status : 'clear',
      });

      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    window.__trailApp = new TrailApp();
  } catch (err) {
    console.error('[TrailAR] Startup error:', err);
    const toast = document.getElementById('toast');
    if (toast) {
      toast.textContent = `Startup error: ${err.message || err}`;
      toast.classList.remove('hidden');
    }
  }
});
