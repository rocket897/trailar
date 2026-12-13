// Three.js 3D AR Overlay Renderer
// Renders glowing trail chevrons, floating collectible waypoint orbs,
// a destination light-pillar beacon, a HUD-anchored 3D directional arrow,
// obstacle hazard rings, and pickup particle bursts in ENU world coordinates.

import * as THREE from 'three';
import { latLngToLocalENU, offsetLatLng } from './geo.js';

const DEG2RAD = Math.PI / 180;
const EYE_HEIGHT = 1.65; // meters

export class ARRenderer {
  constructor(canvas) {
    this.canvas = canvas;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      64,
      window.innerWidth / window.innerHeight,
      0.1,
      650
    );
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(0, EYE_HEIGHT, 0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.xr.enabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    // WebXR ground-locking & 6DoF state (Android Chrome progressive upgrade)
    this.xrSession = null;
    this.xrRefSpace = null;
    this.xrViewerSpace = null;
    this.xrHitTestSource = null;
    this.xrGroundLocked = false;
    this.xrGroundY = -EYE_HEIGHT;
    this.xrNorthOffsetRad = null;
    this.xrAnchorPos = null;
    this.xrAnchorGps = null;
    this.xrLastEffectiveHeading = null;
    this.xrLastEffectivePos = null;
    this._xrTmpPos = new THREE.Vector3();
    this._xrTmpQuat = new THREE.Quaternion();
    this._xrTmpScale = new THREE.Vector3();
    this._xrTmpFwd = new THREE.Vector3();
    this._xrTmpHitMat = new THREE.Matrix4();
    this._xrTmpHitPos = new THREE.Vector3();
    this._xrTmpHitUp = new THREE.Vector3();
    this._xrGroundLockTimer = 0;

    // Lighting for 3D crystals & arrows
    const hemi = new THREE.HemisphereLight(0x88f7ff, 0x162447, 1.35);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.1);
    dir.position.set(8, 22, 10);
    this.scene.add(dir);

    // World groups
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    this.simBackdrop = this._createSimBackdrop();
    this.scene.add(this.simBackdrop);

    // Reusable geometries & materials
    this.orbGeo = new THREE.OctahedronGeometry(0.55, 0);
    this.milestoneGeo = new THREE.OctahedronGeometry(0.85, 0);
    this.ringGeo = new THREE.RingGeometry(0.7, 1.05, 32);
    this.ringGeo.rotateX(-Math.PI / 2);

    this.chevronGeo = this._createChevronGeometry();
    this.arrowMesh = this._createGuideArrow();
    this.scene.add(this.arrowMesh);
    this.smoothNudgeDeg = 0;

    // Dynamic object pools / containers
    this.waypointGroup = new THREE.Group();
    this.chevronGroup = new THREE.Group();
    this.obstacleGroup = new THREE.Group();
    this.particleGroup = new THREE.Group();
    this.worldGroup.add(this.waypointGroup, this.chevronGroup, this.obstacleGroup, this.particleGroup);

    this.waypointMeshes = [];
    this.chevronMeshes = [];
    this.obstacleMeshes = [];
    this.particles = [];
    this.destinationBeacon = this._createDestinationBeacon();
    this.destinationBeacon.visible = false;
    this.worldGroup.add(this.destinationBeacon);

    // Subtle ground-lock scan reticle (shown briefly in WebXR when locking onto sidewalk)
    this.xrReticle = this._createXRReticle();
    this.xrReticle.visible = false;
    this.scene.add(this.xrReticle);

    this.clock = new THREE.Clock();
    this.showBackdrop = true;

    window.addEventListener('resize', () => this.resize());
  }

  get isXRActive() {
    return Boolean(this.xrSession);
  }

  startLoop(onFrame) {
    this.renderer.setAnimationLoop((time, xrFrame) => {
      onFrame(time || performance.now(), xrFrame || null);
    });
  }

  async isWebXRSupported() {
    if (!navigator.xr || typeof navigator.xr.isSessionSupported !== 'function') {
      return false;
    }
    try {
      return await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  async startWebXR(overlayRoot, onEnd) {
    if (this.xrSession) return true;
    const supported = await this.isWebXRSupported();
    if (!supported) return false;

    const sessionInit = {
      optionalFeatures: ['hit-test', 'local-floor', 'dom-overlay'],
    };
    if (overlayRoot) {
      sessionInit.domOverlay = { root: overlayRoot };
    }

    try {
      const session = await navigator.xr.requestSession('immersive-ar', sessionInit);
      this.xrSession = session;
      this.xrGroundLocked = false;
      this.xrGroundY = -EYE_HEIGHT;
      this.xrNorthOffsetRad = null;
      this.xrAnchorPos = null;
      this.xrAnchorGps = null;
      this.xrLastEffectiveHeading = null;
      this.xrLastEffectivePos = null;
      this._xrGroundLockTimer = 0;

      session.addEventListener('end', () => {
        this._cleanupWebXRState();
        if (onEnd) onEnd();
      });

      this.renderer.xr.setReferenceSpaceType('local');
      await this.renderer.xr.setSession(session);

      this.xrRefSpace = this.renderer.xr.getReferenceSpace();
      try {
        this.xrViewerSpace = await session.requestReferenceSpace('viewer');
        if (typeof session.requestHitTestSource === 'function') {
          this.xrHitTestSource = await session.requestHitTestSource({
            space: this.xrViewerSpace,
          });
        }
      } catch {
        this.xrHitTestSource = null;
      }

      return true;
    } catch {
      this._cleanupWebXRState();
      return false;
    }
  }

  async stopWebXR() {
    if (!this.xrSession) return;
    try {
      await this.xrSession.end();
    } catch {
      this._cleanupWebXRState();
    }
  }

  _cleanupWebXRState() {
    if (this.xrHitTestSource) {
      try {
        this.xrHitTestSource.cancel();
      } catch {
        // ignore
      }
    }
    this.xrSession = null;
    this.xrRefSpace = null;
    this.xrViewerSpace = null;
    this.xrHitTestSource = null;
    this.xrGroundLocked = false;
    this.xrNorthOffsetRad = null;
    this.xrAnchorPos = null;
    this.xrAnchorGps = null;
    this.xrLastEffectiveHeading = null;
    this.xrLastEffectivePos = null;
    this.xrReticle.visible = false;
    this.worldGroup.position.set(0, 0, 0);
    this.worldGroup.rotation.set(0, 0, 0);
    this.camera.position.set(0, EYE_HEIGHT, 0);
    this.resize();
  }

  _createXRReticle() {
    const geo = new THREE.RingGeometry(0.18, 0.26, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x00f5d4,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    return new THREE.Mesh(geo, mat);
  }

  resize() {
    if (this.xrSession) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  /**
   * Subtle ground grid visible only when camera feed is off (Simulator / fallback mode).
   */
  _createSimBackdrop() {
    const group = new THREE.Group();
    const grid = new THREE.GridHelper(160, 40, 0x00f5d4, 0x1d3557);
    grid.position.y = 0.01;
    grid.material.opacity = 0.35;
    grid.material.transparent = true;
    group.add(grid);
    return group;
  }

  /**
   * Flat glowing chevron arrow pointing along -Z (forward).
   */
  _createChevronGeometry() {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.72);
    shape.lineTo(0.75, -0.35);
    shape.lineTo(0.36, -0.35);
    shape.lineTo(0, 0.18);
    shape.lineTo(-0.36, -0.35);
    shape.lineTo(-0.75, -0.35);
    shape.closePath();

    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    return geo;
  }

  /**
   * Floating 3D guide arrow positioned ~3.2m in front of the player,
   * smoothly rotating toward the next active waypoint.
   */
  _createGuideArrow() {
    const group = new THREE.Group();

    const shaftMat = new THREE.MeshStandardMaterial({
      color: 0x00f5d4,
      emissive: 0x00a896,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.3,
    });

    const headGeo = new THREE.ConeGeometry(0.24, 0.52, 4);
    headGeo.rotateX(-Math.PI / 2); // Point along -Z
    const head = new THREE.Mesh(headGeo, shaftMat);
    head.position.z = -0.34;
    group.add(head);

    const bodyGeo = new THREE.BoxGeometry(0.14, 0.1, 0.42);
    const body = new THREE.Mesh(bodyGeo, shaftMat);
    body.position.z = 0.08;
    group.add(body);

    group.userData.material = shaftMat;
    group.visible = false;
    return group;
  }

  /**
   * Tall Pokémon GO–style glowing beacon beam + rotating diamond for the final destination.
   */
  _createDestinationBeacon() {
    const group = new THREE.Group();

    // Vertical light beam
    const beamGeo = new THREE.CylinderGeometry(0.45, 0.9, 55, 20, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffbe0b,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = 27.5;
    group.add(beam);

    // Ground pulse ring
    const ringGeo = new THREE.RingGeometry(1.1, 1.85, 36);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffbe0b,
      transparent: true,
      opacity: 0.8,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.06;
    group.add(ring);
    group.userData.ring = ring;

    // Floating crown crystal
    const crownGeo = new THREE.OctahedronGeometry(1.35, 0);
    const crownMat = new THREE.MeshStandardMaterial({
      color: 0xffd166,
      emissive: 0xff9f1c,
      emissiveIntensity: 0.75,
      roughness: 0.15,
      metalness: 0.45,
    });
    const crown = new THREE.Mesh(crownGeo, crownMat);
    crown.position.y = 3.2;
    group.add(crown);
    group.userData.crown = crown;

    return group;
  }

  /**
   * Spawn a celebratory particle burst when the player collects a waypoint!
   */
  spawnCollectionBurst(east, north, colorHex = 0x00f5d4) {
    const count = 26;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 1,
      });
      const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), mat);
      mesh.position.set(east, 1.3, -north);
      const angle = Math.random() * Math.PI * 2;
      const speed = 1.8 + Math.random() * 4.2;
      this.particleGroup.add(mesh);
      this.particles.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: 2.2 + Math.random() * 4.0,
        vz: Math.sin(angle) * speed,
        life: 0,
        maxLife: 0.9 + Math.random() * 0.45,
      });
    }
  }

  /**
   * Render one frame synced to player position, heading, pitch, trail breadcrumbs, and obstacles.
   * Supports both standard camera+optical-flow mode and WebXR 6DoF ground-locked mode.
   */
  render({
    playerPos,
    headingDeg,
    pitchDeg,
    waypoints,
    activeIndex,
    obstacles,
    cameraFeedActive,
    obstacleNudgeDeg = 0,
    obstacleStatus = 'clear',
    xrFrame = null,
  }) {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;

    // Smoothly interpolate YOLO obstacle steering angle so the 3D arrow glides
    this.smoothNudgeDeg += (obstacleNudgeDeg - this.smoothNudgeDeg) * Math.min(1, dt * 8);

    const isXR = Boolean(this.xrSession && xrFrame);
    let renderOriginPos = playerPos;
    let effectiveHeadingDeg = headingDeg;
    let xrCamPos = null;
    let xrFwd = null;

    if (isXR) {
      const xrCam = this.renderer.xr.getCamera(this.camera);
      xrCam.matrixWorld.decompose(this._xrTmpPos, this._xrTmpQuat, this._xrTmpScale);
      xrCamPos = this._xrTmpPos;

      // Horizontal forward direction in XR world space
      xrFwd = this._xrTmpFwd.set(0, 0, -1).applyQuaternion(this._xrTmpQuat);
      xrFwd.y = 0;
      if (xrFwd.lengthSq() > 1e-5) {
        xrFwd.normalize();
      } else {
        xrFwd.set(0, 0, -1);
      }
      const xrYawRad = Math.atan2(xrFwd.x, -xrFwd.z);

      // Align ENU North to XR world once, then gently correct magnetic drift
      const targetNorthOffset = headingDeg * DEG2RAD - xrYawRad;
      if (this.xrNorthOffsetRad === null) {
        this.xrNorthOffsetRad = targetNorthOffset;
      } else {
        const diff = Math.atan2(
          Math.sin(targetNorthOffset - this.xrNorthOffsetRad),
          Math.cos(targetNorthOffset - this.xrNorthOffsetRad)
        );
        this.xrNorthOffsetRad += diff * 0.008;
      }

      effectiveHeadingDeg = (((xrYawRad + this.xrNorthOffsetRad) / DEG2RAD) % 360 + 360) % 360;
      this.xrLastEffectiveHeading = effectiveHeadingDeg;

      // Ground-plane hit-testing: pin trail & orbs onto real sidewalk height
      this._updateXRGroundLock(xrFrame, xrCamPos, dt);

      // Anchor worldGroup in ARCore 6DoF space between GPS updates so orbs never slide as you walk!
      if (!this.xrAnchorPos || !this.xrAnchorGps) {
        this.xrAnchorPos = new THREE.Vector3(xrCamPos.x, 0, xrCamPos.z);
        this.xrAnchorGps = playerPos ? { lat: playerPos.lat, lng: playerPos.lng } : null;
      } else if (playerPos) {
        const gpsChanged =
          Math.abs(playerPos.lat - this.xrAnchorGps.lat) > 1e-7 ||
          Math.abs(playerPos.lng - this.xrAnchorGps.lng) > 1e-7;
        if (gpsChanged) {
          this.xrAnchorGps = { lat: playerPos.lat, lng: playerPos.lng };
          this.xrAnchorPos.x += (xrCamPos.x - this.xrAnchorPos.x) * 0.45;
          this.xrAnchorPos.z += (xrCamPos.z - this.xrAnchorPos.z) * 0.45;
        }

        // Convert local 6DoF XR walking displacement into ENU to refine player position between GPS ticks
        const dx = xrCamPos.x - this.xrAnchorPos.x;
        const dz = xrCamPos.z - this.xrAnchorPos.z;
        const cosN = Math.cos(this.xrNorthOffsetRad);
        const sinN = Math.sin(this.xrNorthOffsetRad);
        const localEast = dx * cosN - dz * sinN;
        const localNorth = -(dx * sinN + dz * cosN);
        this.xrLastEffectivePos = offsetLatLng(this.xrAnchorGps, localEast, localNorth);
      }

      this.worldGroup.position.set(
        this.xrAnchorPos ? this.xrAnchorPos.x : xrCamPos.x,
        this.xrGroundY,
        this.xrAnchorPos ? this.xrAnchorPos.z : xrCamPos.z
      );
      this.worldGroup.rotation.set(0, this.xrNorthOffsetRad, 0);
      renderOriginPos = this.xrAnchorGps || playerPos;
      this.simBackdrop.visible = false;
    } else {
      // Standard Camera + Optical-Flow Stabilized AR mode
      this.worldGroup.position.set(0, 0, 0);
      this.worldGroup.rotation.set(0, 0, 0);
      this.camera.position.set(0, EYE_HEIGHT, 0);
      this.camera.rotation.y = -headingDeg * DEG2RAD;
      this.camera.rotation.x = pitchDeg * DEG2RAD;
      this.camera.rotation.z = 0;
      this.xrReticle.visible = false;

      // Show subtle 3D grid only when live camera video is not running
      this.simBackdrop.visible = !cameraFeedActive;
      if (this.simBackdrop.visible && playerPos) {
        const ref = { lat: Math.floor(playerPos.lat * 100) / 100, lng: Math.floor(playerPos.lng * 100) / 100 };
        const enu = latLngToLocalENU(ref, playerPos);
        this.simBackdrop.position.set(
          -(enu.east % 4),
          0,
          enu.north % 4
        );
      }
    }

    // Update active breadcrumbs, trail chevrons, guide arrow, obstacles, and bursts
    this._updateWaypoints(renderOriginPos, waypoints, activeIndex, elapsed);
    this._updateTrailChevrons(renderOriginPos, waypoints, activeIndex, elapsed);
    this._updateGuideArrow(
      this.xrLastEffectivePos || playerPos,
      effectiveHeadingDeg,
      waypoints,
      activeIndex,
      elapsed,
      obstacleStatus,
      isXR ? { xrCamPos, xrFwd } : null
    );
    this._updateObstacles(renderOriginPos, obstacles, elapsed);
    this._updateParticles(dt);

    this.renderer.render(this.scene, this.camera);
  }

  _updateXRGroundLock(xrFrame, xrCamPos, dt) {
    if (!this.xrHitTestSource || !this.xrRefSpace) {
      this.xrReticle.visible = false;
      return;
    }

    const hits = xrFrame.getHitTestResults(this.xrHitTestSource);
    let foundGround = false;

    for (let i = 0; i < hits.length; i++) {
      const pose = hits[i].getPose(this.xrRefSpace);
      if (!pose) continue;

      this._xrTmpHitMat.fromArray(pose.transform.matrix);
      this._xrTmpHitPos.setFromMatrixPosition(this._xrTmpHitMat);
      // Extract surface normal (Y-axis column of hit transform)
      this._xrTmpHitUp.setFromMatrixColumn(this._xrTmpHitMat, 1).normalize();

      // Accept horizontal ground-like planes below eye level
      if (this._xrTmpHitUp.y > 0.78 && this._xrTmpHitPos.y < xrCamPos.y - 0.5) {
        const smooth = this.xrGroundLocked ? 0.1 : 0.45;
        this.xrGroundY += (this._xrTmpHitPos.y - this.xrGroundY) * smooth;
        this.xrGroundLocked = true;
        this._xrGroundLockTimer = Math.min(3, this._xrGroundLockTimer + dt);
        foundGround = true;

        // Briefly pulse ground-lock ring when first locking, then fade out to keep game view clean
        if (this._xrGroundLockTimer < 1.8) {
          this.xrReticle.visible = true;
          this.xrReticle.position.copy(this._xrTmpHitPos);
          this.xrReticle.position.y += 0.015;
          this.xrReticle.material.opacity = Math.max(0, 0.75 * (1 - this._xrGroundLockTimer / 1.8));
        } else {
          this.xrReticle.visible = false;
        }
        break;
      }
    }

    if (!foundGround && !this.xrGroundLocked) {
      // Gently track default eye-height estimate until a real plane is found
      this.xrGroundY += (xrCamPos.y - EYE_HEIGHT - this.xrGroundY) * 0.1;
      this.xrReticle.visible = false;
    }
  }

  _updateWaypoints(playerPos, waypoints, activeIndex, elapsed) {
    const hasTrail = playerPos && waypoints && waypoints.length > 0 && activeIndex < waypoints.length;
    if (!hasTrail) {
      this.waypointMeshes.forEach((m) => (m.visible = false));
      this.destinationBeacon.visible = false;
      return;
    }

    // Render up to 7 upcoming waypoints (excluding final destination which gets the big beacon)
    const lastIdx = waypoints.length - 1;
    const maxVisible = Math.min(lastIdx, activeIndex + 7);
    let poolIdx = 0;

    for (let i = activeIndex; i < maxVisible; i++) {
      const wp = waypoints[i];
      const enu = latLngToLocalENU(playerPos, wp);
      const dist = Math.hypot(enu.east, enu.north);
      if (dist > 350) continue;

      let holder = this.waypointMeshes[poolIdx];
      if (!holder) {
        holder = this._createWaypointObject();
        this.waypointGroup.add(holder);
        this.waypointMeshes.push(holder);
      }

      const isNext = i === activeIndex;
      const isMilestone = Boolean(wp.isMilestone);
      holder.visible = true;
      holder.position.set(enu.east, 0, -enu.north);

      // Gently scale slightly larger at distance (and emphasize custom milestones)
      const distScale = Math.min(2.6, 1 + dist / 95) * (isMilestone ? 1.28 : 1);
      holder.scale.setScalar(distScale);

      const orb = holder.userData.orb;
      const ring = holder.userData.ring;

      orb.position.y = 1.45 + Math.sin(elapsed * 3.0 + i * 0.9) * 0.22;
      orb.rotation.y = elapsed * (isNext ? 2.2 : 1.1) + i;

      const color = isNext ? 0x00f5d4 : isMilestone ? 0x9b5de5 : 0x38bdf8;
      orb.material.color.setHex(color);
      orb.material.emissive.setHex(color);
      orb.material.emissiveIntensity = isNext ? 0.85 : 0.45;
      ring.material.color.setHex(color);
      ring.material.opacity = isNext ? 0.85 : 0.4;

      const pulse = isNext ? 1 + Math.sin(elapsed * 4.5) * 0.16 : 1;
      ring.scale.setScalar(pulse);

      poolIdx++;
    }

    for (let k = poolIdx; k < this.waypointMeshes.length; k++) {
      this.waypointMeshes[k].visible = false;
    }

    // Place the Destination Beacon at the final waypoint (clamped at 220m max render distance so it's always visible on horizon!)
    const dest = waypoints[lastIdx];
    const destEnu = latLngToLocalENU(playerPos, dest);
    const destDist = Math.hypot(destEnu.east, destEnu.north);
    const renderScale = destDist > 220 ? 220 / destDist : 1;

    this.destinationBeacon.visible = true;
    this.destinationBeacon.position.set(
      destEnu.east * renderScale,
      0,
      -destEnu.north * renderScale
    );
    const beaconScale = Math.min(2.4, 1 + Math.min(destDist, 220) / 110);
    this.destinationBeacon.scale.set(beaconScale, 1, beaconScale);
    this.destinationBeacon.userData.crown.rotation.y = elapsed * 1.6;
    this.destinationBeacon.userData.crown.position.y = 3.1 + Math.sin(elapsed * 2.5) * 0.35;
    const rPulse = 1 + Math.sin(elapsed * 3.8) * 0.18;
    this.destinationBeacon.userData.ring.scale.setScalar(rPulse);
  }

  _createWaypointObject() {
    const group = new THREE.Group();
    const orbMat = new THREE.MeshStandardMaterial({
      color: 0x00f5d4,
      emissive: 0x00f5d4,
      emissiveIntensity: 0.7,
      roughness: 0.2,
      metalness: 0.35,
    });
    const orb = new THREE.Mesh(this.orbGeo, orbMat);
    orb.position.y = 1.45;
    group.add(orb);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x00f5d4,
      transparent: true,
      opacity: 0.7,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.y = 0.05;
    group.add(ring);

    group.userData = { orb, ring };
    return group;
  }

  /**
   * Place animated glowing chevrons along the ground from the player -> next 3 waypoints.
   */
  _updateTrailChevrons(playerPos, waypoints, activeIndex, elapsed) {
    const hasTrail = playerPos && waypoints && waypoints.length > 0 && activeIndex < waypoints.length;
    if (!hasTrail) {
      this.chevronMeshes.forEach((m) => (m.visible = false));
      return;
    }

    // Build path segments starting at player (0, 0) through next 3 waypoints
    const pts = [{ x: 0, z: 0 }];
    const endIdx = Math.min(waypoints.length - 1, activeIndex + 3);
    for (let i = activeIndex; i <= endIdx; i++) {
      const enu = latLngToLocalENU(playerPos, waypoints[i]);
      pts.push({ x: enu.east, z: -enu.north });
    }

    let poolIdx = 0;
    const spacing = 3.2; // meters between ground chevrons
    const maxChevrons = 36;
    const flowPhase = (elapsed * 2.8) % 1; // Animated ripple traveling forward!

    for (let s = 0; s < pts.length - 1 && poolIdx < maxChevrons; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1.5) continue;

      const yaw = Math.atan2(-dx, -dz); // Align -Z chevron tip toward (dx, dz)
      const startDist = s === 0 ? 2.4 : 0.8;

      for (let d = startDist + flowPhase * spacing; d < segLen - 0.8 && poolIdx < maxChevrons; d += spacing) {
        const t = d / segLen;
        const x = a.x + dx * t;
        const z = a.z + dz * t;
        const distFromPlayer = Math.hypot(x, z);
        if (distFromPlayer > 95) break;

        let mesh = this.chevronMeshes[poolIdx];
        if (!mesh) {
          const mat = new THREE.MeshBasicMaterial({
            color: 0x00f5d4,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          mesh = new THREE.Mesh(this.chevronGeo, mat);
          this.chevronGroup.add(mesh);
          this.chevronMeshes.push(mesh);
        }

        mesh.visible = true;
        mesh.position.set(x, 0.08, z);
        mesh.rotation.y = yaw;

        // Wave brightness traveling outward along trail
        const wave = 0.55 + 0.45 * Math.sin(elapsed * 5.0 - poolIdx * 0.65);
        const fade = Math.max(0.12, 1 - distFromPlayer / 95);
        mesh.material.opacity = wave * fade * 0.85;
        mesh.material.color.setHex(s === 0 ? 0x00f5d4 : 0x38bdf8);

        poolIdx++;
      }
    }

    for (let k = poolIdx; k < this.chevronMeshes.length; k++) {
      this.chevronMeshes[k].visible = false;
    }
  }

  /**
   * Floating 3D guide arrow hovering slightly below eye level ahead of the camera,
   * always pointing directly toward the active waypoint.
   */
  _updateGuideArrow(playerPos, headingDeg, waypoints, activeIndex, elapsed, obstacleStatus = 'clear', xrCtx = null) {
    if (!playerPos || !waypoints || activeIndex >= waypoints.length) {
      this.arrowMesh.visible = false;
      return;
    }

    const target = waypoints[activeIndex];
    const enu = latLngToLocalENU(playerPos, target);
    const bob = Math.sin(elapsed * 3.2) * 0.06;

    this.arrowMesh.visible = true;
    const targetYaw = Math.atan2(-enu.east, enu.north) - this.smoothNudgeDeg * DEG2RAD;

    if (xrCtx && xrCtx.xrCamPos && xrCtx.xrFwd) {
      this.arrowMesh.position.set(
        xrCtx.xrCamPos.x + xrCtx.xrFwd.x * 2.8,
        xrCtx.xrCamPos.y - 0.45 + bob,
        xrCtx.xrCamPos.z + xrCtx.xrFwd.z * 2.8
      );
      this.arrowMesh.rotation.set(0, targetYaw + (this.xrNorthOffsetRad || 0), 0);
    } else {
      const hRad = headingDeg * DEG2RAD;
      const fwdX = Math.sin(hRad);
      const fwdZ = -Math.cos(hRad);
      this.arrowMesh.position.set(
        fwdX * 3.1,
        EYE_HEIGHT - 0.52 + bob,
        fwdZ * 3.1
      );
      this.arrowMesh.rotation.set(0, targetYaw, 0);
    }

    const mat = this.arrowMesh.userData.material;
    if (mat) {
      if (obstacleStatus === 'stop') {
        mat.color.setHex(0xff4d6d);
        mat.emissive.setHex(0xc9184a);
      } else if (obstacleStatus === 'steer-left' || obstacleStatus === 'steer-right') {
        mat.color.setHex(0xffbe0b);
        mat.emissive.setHex(0xfb8500);
      } else {
        mat.color.setHex(0x00f5d4);
        mat.emissive.setHex(0x00a896);
      }
    }
  }

  /**
   * Render red hazard rings & cones where the player marked "Path Blocked".
   */
  _updateObstacles(playerPos, obstacles, elapsed) {
    if (!playerPos || !obstacles || obstacles.length === 0) {
      this.obstacleMeshes.forEach((m) => (m.visible = false));
      return;
    }

    obstacles.forEach((obs, i) => {
      const enu = latLngToLocalENU(playerPos, obs);
      let group = this.obstacleMeshes[i];
      if (!group) {
        group = new THREE.Group();
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(0.45, 1.1, 16),
          new THREE.MeshStandardMaterial({
            color: 0xff4d6d,
            emissive: 0xc9184a,
            emissiveIntensity: 0.7,
          })
        );
        cone.position.y = 0.55;
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.9, 1.35, 24).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({
            color: 0xff4d6d,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
          })
        );
        ring.position.y = 0.06;
        group.add(cone, ring);
        group.userData.ring = ring;
        this.obstacleGroup.add(group);
        this.obstacleMeshes.push(group);
      }

      group.visible = true;
      group.position.set(enu.east, 0, -enu.north);
      const pulse = 1 + Math.sin(elapsed * 6 + i) * 0.2;
      group.userData.ring.scale.setScalar(pulse);
    });

    for (let k = obstacles.length; k < this.obstacleMeshes.length; k++) {
      this.obstacleMeshes[k].visible = false;
    }
  }

  _updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particleGroup.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 7.5 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y = Math.max(0.05, p.mesh.position.y + p.vy * dt);
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += 5 * dt;
      p.mesh.rotation.y += 6 * dt;
      p.mesh.material.opacity = 1 - p.life / p.maxLife;
    }
  }
}
