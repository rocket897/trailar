// Three.js 3D AR Overlay Renderer
// Renders glowing trail chevrons, floating collectible waypoint orbs,
// a destination light-pillar beacon, a HUD-anchored 3D directional arrow,
// obstacle hazard rings, and pickup particle bursts in ENU world coordinates.

import * as THREE from 'three';
import { haversineDistance, latLngToLocalENU, offsetLatLng } from './geo.js?v=23';
import { buildScultaAssets, cloneScultaTemplate, tintObject3D } from './sculta-assets.js?v=15';
import { loadBiboSpriteSets } from './bibo-sprites.js?v=23';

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
    const hemi = new THREE.HemisphereLight(0xfff4d6, 0x1d2b22, 1.45);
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

    // Animated 3D Trail Buddy character that walks ahead on the path & waits for you
    this.buddy = this._createTrailBuddy(0xff4d1a, 0xf4b400);
    this.buddy.visible = false;
    this.worldGroup.add(this.buddy);
    this.buddyState = {
      pos: null,
      wpIdx: 0,
      mode: 'walk', // 'walk' | 'wait' | 'celebrate'
      yaw: 0,
      walkCycle: 0,
      hopTimer: 0,
      trailSig: '',
    };

    // Duo Partner's 3D Chubby Buddy (vivid cobalt jacket so you can tell them apart!)
    this.partnerBuddy = this._createTrailBuddy(0x2155cd, 0x2155cd);
    this.partnerBuddy.visible = false;
    this.partnerBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.4, 34, 14, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x2155cd,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.partnerBeam.position.y = 17;
    this.partnerBeam.visible = false;
    this.partnerBuddy.add(this.partnerBeam);
    this.worldGroup.add(this.partnerBuddy);
    this.partnerState = {
      pos: null,
      yaw: 0,
      walkCycle: 0,
      lastSteps: 0,
      strideEnergy: 0,
      waveTimer: 0,
    };

    // Subtle ground-lock scan reticle (shown briefly in WebXR when locking onto sidewalk)
    this.xrReticle = this._createXRReticle();
    this.xrReticle.visible = false;
    this.scene.add(this.xrReticle);

    this.clock = new THREE.Clock();
    this.showBackdrop = true;
    this.sculta = {};
    this.scultaReady = false;
    this.spriteSets = null;

    window.addEventListener('resize', () => this.resize());
    this._bootSculta();
    this._bootSprites();
  }

  /**
   * Load Paper-Mario style 2D Nano Banana illustrated sprite sheets for Bibo & Partner Bibo.
   */
  async _bootSprites() {
    try {
      const sets = await loadBiboSpriteSets();
      this.spriteSets = sets;
      const attach = (buddyObj, set) => {
        const ud = buddyObj && buddyObj.userData;
        if (!ud || !ud.spriteMesh || !set) return;
        ud.spriteFrames = set;
        ud.spriteMesh.material.map = set.walkA;
        ud.spriteMesh.material.needsUpdate = true;
        ud.spritePivot.visible = true;
        ud.rig.visible = false;
      };
      attach(this.buddy, sets.bibo);
      attach(this.partnerBuddy, sets.partner);
    } catch (err) {
      console.warn('[BiboSprites] Falling back to 3D buddy:', err);
    }
  }

  /**
   * Asynchronously compile Sculta WASM PBR GLB meshes and hot-swap them into the live 3D scene.
   */
  async _bootSculta() {
    try {
      const { templates, builtCount, totalCount, elapsedMs } = await buildScultaAssets();
      this.sculta = templates;
      this.scultaReady = builtCount > 0;
      if (builtCount > 0) {
        this._applyScultaMeshes(templates);
        console.log(`[Sculta] Built ${builtCount}/${totalCount} PBR GLB meshes in ${elapsedMs}ms`);
      }
    } catch (err) {
      console.warn('[Sculta] Falling back to procedural meshes:', err);
    }
  }

  _replaceChildren(parent, newObj) {
    while (parent.children.length > 0) {
      parent.remove(parent.children[0]);
    }
    parent.add(newObj);
  }

  _recolorBlazeToCobalt(obj) {
    obj.traverse((child) => {
      if (!child.isMesh || !child.material || !child.material.color) return;
      const c = child.material.color;
      // Recolor vermilion-orange parts (high R, low B) into vivid cobalt blue for partner buddy
      if (c.r > 0.75 && c.g < 0.5 && c.b < 0.25) {
        c.setHex(0x2155cd);
        if (child.material.emissive) {
          child.material.emissive.setHex(0x102d73);
        }
      }
    });
    return obj;
  }

  _applyScultaMeshes(t) {
    // 1. Upgrade articulated Trail Buddy limbs, torso, and head while keeping all animation pivots!
    const applyBuddyParts = (buddyObj, isPartner) => {
      const bd = buddyObj && buddyObj.userData;
      if (!bd) return;
      const make = (tpl) => {
        const clone = cloneScultaTemplate(tpl);
        return isPartner ? this._recolorBlazeToCobalt(clone) : clone;
      };
      if (t.buddyTorso) this._replaceChildren(bd.torso, make(t.buddyTorso));
      if (t.buddyHead) this._replaceChildren(bd.head, make(t.buddyHead));
      if (t.buddyArm) {
        this._replaceChildren(bd.leftArm, make(t.buddyArm));
        this._replaceChildren(bd.rightArm, make(t.buddyArm));
      }
      if (t.buddyLeg) {
        this._replaceChildren(bd.leftLeg, make(t.buddyLeg));
        this._replaceChildren(bd.rightLeg, make(t.buddyLeg));
      }
    };
    applyBuddyParts(this.buddy, false);
    applyBuddyParts(this.partnerBuddy, true);

    // 2. Upgrade floating 3D guide arrow
    if (t.arrow) {
      this._replaceChildren(this.arrowMesh, cloneScultaTemplate(t.arrow));
    }

    // 3. Upgrade final destination summit crown
    if (t.crown && this.destinationBeacon.userData.crown) {
      const oldCrown = this.destinationBeacon.userData.crown;
      const scultaCrown = cloneScultaTemplate(t.crown);
      scultaCrown.position.copy(oldCrown.position);
      this.destinationBeacon.remove(oldCrown);
      this.destinationBeacon.add(scultaCrown);
      this.destinationBeacon.userData.crown = scultaCrown;
    }

    // 4. Upgrade any already-instantiated collectible orbs
    if (t.orb) {
      for (const holder of this.waypointMeshes) {
        const oldOrb = holder.userData.orb;
        const scultaOrb = cloneScultaTemplate(t.orb);
        scultaOrb.position.copy(oldOrb.position);
        holder.remove(oldOrb);
        holder.add(scultaOrb);
        holder.userData.orb = scultaOrb;
      }
    }

    // 5. Upgrade existing obstacle bollards
    if (t.obstacle) {
      for (const group of this.obstacleMeshes) {
        const ring = group.userData.ring;
        while (group.children.length > 0) {
          group.remove(group.children[0]);
        }
        group.add(cloneScultaTemplate(t.obstacle));
        if (ring) group.add(ring);
      }
    }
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
      color: 0xff4d1a,
      transparent: true,
      opacity: 0.8,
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
    const grid = new THREE.GridHelper(160, 40, 0xff4d1a, 0x2e3b31);
    grid.position.y = 0.01;
    grid.material.opacity = 0.4;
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
      color: 0xff4d1a,
      emissive: 0xd9380b,
      emissiveIntensity: 0.55,
      roughness: 0.25,
      metalness: 0.2,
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
   * Stylized low-poly 3D Trail Buddy (Scout Fox/Explorer) in sunlit outdoor colors.
   * Built facing +Z so Math.atan2(dx, dz) aims its face directly at any target.
   */
  _createTrailBuddy(accentHex = 0xff4d1a, ringHex = 0xf4b400) {
    const root = new THREE.Group();

    const matBlaze = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.22,
      roughness: 0.45,
      metalness: 0.08,
    });
    const matPaper = new THREE.MeshStandardMaterial({
      color: 0xf4eee2,
      emissive: 0x3b352a,
      emissiveIntensity: 0.18,
      roughness: 0.5,
    });
    const matInk = new THREE.MeshStandardMaterial({
      color: 0x141914,
      roughness: 0.6,
    });
    const matGold = new THREE.MeshStandardMaterial({
      color: 0xf4b400,
      emissive: 0x996d00,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.25,
    });

    // Ground contact ring so buddy feels firmly planted on pavement
    const groundRing = new THREE.Mesh(
      new THREE.RingGeometry(0.46, 0.62, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: ringHex,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    groundRing.position.y = 0.04;
    root.add(groundRing);

    // Articulated rig (waddles, squishes & hops cleanly above groundRing)
    const rig = new THREE.Group();
    root.add(rig);

    const matBlush = new THREE.MeshStandardMaterial({
      color: 0xff857a,
      emissive: 0xe6534b,
      emissiveIntensity: 0.3,
      roughness: 0.55,
    });

    // Stubby chubby legs (wider stance, pivoted at y = 0.32)
    const makeLeg = (x) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.32, 0);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.22, 12), matInk);
      leg.position.y = -0.11;
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.28), matBlaze);
      boot.position.set(0, -0.25, 0.05);
      pivot.add(leg, boot);
      return pivot;
    };
    const leftLeg = makeLeg(-0.2);
    const rightLeg = makeLeg(0.2);
    rig.add(leftLeg, rightLeg);

    // Plump round chubby belly + cream tummy patch + gold scarf + chunky pack
    const torso = new THREE.Group();
    torso.position.y = 0.68;
    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.42, 18, 14), matBlaze);
    torso.add(belly);

    const tummy = new THREE.Mesh(new THREE.SphereGeometry(0.31, 16, 12), matPaper);
    tummy.position.set(0, -0.05, 0.19);
    torso.add(tummy);

    const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.075, 8, 18), matGold);
    scarf.rotation.x = Math.PI / 2;
    scarf.position.y = 0.34;
    torso.add(scarf);

    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.36, 0.24), matGold);
    pack.position.set(0, 0.04, -0.36);
    torso.add(pack);
    rig.add(torso);

    // Stubby cute arms sticking out from the round belly (pivoted at x = ±0.43, y = 0.8)
    const makeArm = (x) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.8, 0);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.088, 0.26, 10), matPaper);
      arm.position.y = -0.12;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 10), matInk);
      hand.position.y = -0.26;
      pivot.add(arm, hand);
      return pivot;
    };
    const leftArm = makeArm(-0.43);
    const rightArm = makeArm(0.43);
    rig.add(leftArm, rightArm);

    // Big cute plush head + rosy cheeks + sparkle eyes + round ears
    const head = new THREE.Group();
    head.position.y = 1.24;

    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.32, 18, 14), matPaper);
    head.add(skull);

    const eyeGeo = new THREE.SphereGeometry(0.056, 10, 10);
    const leftEye = new THREE.Mesh(eyeGeo, matInk);
    leftEye.position.set(-0.125, 0.02, 0.275);
    const rightEye = new THREE.Mesh(eyeGeo, matInk);
    rightEye.position.set(0.125, 0.02, 0.275);
    head.add(leftEye, rightEye);

    const cheekGeo = new THREE.SphereGeometry(0.058, 10, 8);
    const leftCheek = new THREE.Mesh(cheekGeo, matBlush);
    leftCheek.position.set(-0.21, -0.055, 0.23);
    const rightCheek = new THREE.Mesh(cheekGeo, matBlush);
    rightCheek.position.set(0.21, -0.055, 0.23);
    head.add(leftCheek, rightCheek);

    const earGeo = new THREE.SphereGeometry(0.11, 12, 10);
    const leftEar = new THREE.Mesh(earGeo, matBlaze);
    leftEar.position.set(-0.24, 0.24, -0.02);
    const rightEar = new THREE.Mesh(earGeo, matBlaze);
    rightEar.position.set(0.24, 0.24, -0.02);
    head.add(leftEar, rightEar);

    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.13, 16), matBlaze);
    cap.position.set(0, 0.28, -0.02);
    head.add(cap);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.042, 0.16), matInk);
    visor.position.set(0, 0.23, 0.19);
    head.add(visor);

    rig.add(head);

    // Paper-Mario style 2D illustrated sprite billboard (shown once Nano Banana sheets load!)
    const spritePivot = new THREE.Group();
    spritePivot.visible = false;
    const spriteMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      alphaTest: 0.08,
      side: THREE.DoubleSide,
    });
    const spriteMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 1.75), spriteMat);
    spriteMesh.position.y = 0.875; // Bottom of boots cleanly rests at y = 0
    spritePivot.add(spriteMesh);
    root.add(spritePivot);

    // Floating sun-gold diamond indicator above head
    const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), matGold);
    marker.position.y = 1.98;
    root.add(marker);

    root.userData = {
      rig,
      spritePivot,
      spriteMesh,
      spriteFrames: null,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      head,
      torso,
      marker,
      groundRing,
    };
    return root;
  }

  /**
   * Reset Trail Buddy position (called when a new trail starts or is cleared).
   */
  resetTrailBuddy() {
    this.buddyState.pos = null;
    this.buddyState.wpIdx = 0;
    this.buddyState.mode = 'walk';
    this.buddyState.hopTimer = 0;
    this.buddyState.trailSig = '';
    this.buddy.visible = false;
  }

  /**
   * Trigger a celebratory jump/spin when the player collects an orb!
   */
  triggerBuddyCelebrate() {
    this.buddyState.hopTimer = 0.65;
  }

  /**
   * Trigger a friendly wave & hop on your Duo partner's 3D buddy!
   */
  triggerPartnerWave() {
    this.partnerState.waveTimer = 2.4;
  }

  _updatePartnerBuddy(playerPos, renderOriginPos, partner, duoMode, dt, elapsed) {
    if (!partner || !playerPos || !renderOriginPos) {
      this.partnerBuddy.visible = false;
      this.partnerBeam.visible = false;
      this.partnerState.pos = null;
      return;
    }

    const ps = this.partnerState;

    // Detect live steps taken by partner to drive their chubby waddle animation!
    if (typeof partner.steps === 'number' && partner.steps > ps.lastSteps) {
      ps.strideEnergy = Math.min(2.2, ps.strideEnergy + (partner.steps - ps.lastSteps) * 0.75);
      ps.lastSteps = partner.steps;
    } else if (typeof partner.steps === 'number' && partner.steps < ps.lastSteps) {
      ps.lastSteps = partner.steps;
    }
    ps.strideEnergy = Math.max(0, ps.strideEnergy - dt * 0.85);
    if (ps.waveTimer > 0) ps.waveTimer = Math.max(0, ps.waveTimer - dt);

    let bx = 0;
    let bz = 0;
    let desiredYaw = ps.yaw;
    let distFromPlayer = 6;
    let isMoving = ps.strideEnergy > 0.15;

    if (duoMode === 'rendezvous' && partner.hasGps && typeof partner.lat === 'number') {
      // Real-world GPS position in Rendezvous mode!
      if (!ps.pos) {
        ps.pos = { lat: partner.lat, lng: partner.lng };
      } else {
        const dMoved = haversineDistance(ps.pos, partner);
        if (dMoved > 0.35) isMoving = true;
        const prevEnu = latLngToLocalENU(ps.pos, partner);
        if (dMoved > 0.5) {
          desiredYaw = Math.atan2(prevEnu.east, -prevEnu.north);
        }
        const blend = Math.min(1, dt * 3.5);
        ps.pos.lat += (partner.lat - ps.pos.lat) * blend;
        ps.pos.lng += (partner.lng - ps.pos.lng) * blend;
      }

      const enu = latLngToLocalENU(renderOriginPos, ps.pos);
      distFromPlayer = Math.hypot(enu.east, enu.north);
      // Clamp visual distance to 180m so partner stays visible on horizon
      const scaleClamp = distFromPlayer > 180 ? 180 / distFromPlayer : 1;
      bx = enu.east * scaleClamp;
      bz = -enu.north * scaleClamp;
      this.partnerBeam.visible = distFromPlayer > 18;
    } else {
      // Co-op mode: partner's chubby buddy walks right beside YOUR buddy (~2.1m to the right!)
      this.partnerBeam.visible = false;
      const myVis = this.buddy.visible;
      const baseX = myVis ? this.buddy.position.x : 0;
      const baseZ = myVis ? this.buddy.position.z : -4.5;
      const baseYaw = myVis ? this.buddyState.yaw : 0;
      const sideX = Math.cos(baseYaw) * 2.05;
      const sideZ = -Math.sin(baseYaw) * 2.05;
      bx = baseX + sideX;
      bz = baseZ + sideZ;
      desiredYaw = baseYaw;
      distFromPlayer = Math.hypot(bx, bz);
      if (this.buddyState.mode === 'walk') isMoving = true;
    }

    if (ps.waveTimer > 0) {
      // Turn toward player to wave!
      desiredYaw = Math.atan2(-bx, -bz);
    }

    const yawDiff = Math.atan2(
      Math.sin(desiredYaw - ps.yaw),
      Math.cos(desiredYaw - ps.yaw)
    );
    ps.yaw += yawDiff * Math.min(1, dt * 8);

    this.partnerBuddy.visible = true;
    this.partnerBuddy.position.set(bx, 0, bz);

    const distScale = Math.min(2.1, Math.max(0.95, 0.95 + distFromPlayer / 40));
    this.partnerBuddy.scale.setScalar(distScale);

    const {
      rig,
      spritePivot,
      spriteMesh,
      spriteFrames,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      head,
      marker,
      groundRing,
    } = this.partnerBuddy.userData;

    if (spriteFrames && spritePivot.visible) {
      // Paper-Mario 2D Cobalt Partner Bibo sprite!
      const playerLocal = latLngToLocalENU(renderOriginPos, playerPos);
      const facePlayerYaw = Math.atan2(playerLocal.east - bx, -playerLocal.north - bz);
      this.partnerBuddy.rotation.y = facePlayerYaw;

      let tex = spriteFrames.wait;
      if (ps.waveTimer > 0) {
        tex = Math.floor(elapsed * 3.5) % 2 === 0 ? spriteFrames.cheer : spriteFrames.wait;
        const bounce = Math.abs(Math.sin(elapsed * 6.5));
        spritePivot.position.y = bounce * 0.28;
        spritePivot.rotation.z = Math.sin(elapsed * 6.5) * 0.1;
        spritePivot.scale.set(1 + (1 - bounce) * 0.08, 1 - (1 - bounce) * 0.06, 1);
        marker.scale.setScalar(1.35);
        groundRing.scale.setScalar(1.2);
      } else if (isMoving) {
        ps.walkCycle += dt * (ps.strideEnergy > 0.15 ? 11.5 : 9.8);
        tex = Math.floor(elapsed * 1.9 + 0.5) % 2 === 0 ? spriteFrames.walkA : spriteFrames.walkB;
        const relMoveYaw = Math.atan2(
          Math.sin(ps.yaw - facePlayerYaw),
          Math.cos(ps.yaw - facePlayerYaw)
        );
        const flipX = relMoveYaw < 0 ? -1 : 1;
        const bounce = Math.abs(Math.sin(ps.walkCycle));
        const squish = (1 - bounce) * 0.07;
        spritePivot.position.y = bounce * 0.13;
        spritePivot.rotation.z = Math.sin(ps.walkCycle) * 0.11;
        spritePivot.scale.set(flipX * (1 + squish), 1 - squish, 1);
        marker.scale.setScalar(0.95);
        groundRing.scale.setScalar(1);
      } else {
        tex = spriteFrames.wait;
        const squish = Math.sin(elapsed * 3.8 + 1.2) * 0.045;
        spritePivot.position.y = Math.abs(Math.sin(elapsed * 3.2)) * 0.06;
        spritePivot.rotation.z = Math.sin(elapsed * 3.8 + 1.2) * 0.06;
        spritePivot.scale.set(1 + squish, 1 - squish, 1);
        marker.scale.setScalar(0.9);
        groundRing.scale.setScalar(1);
      }

      if (spriteMesh.material.map !== tex) {
        spriteMesh.material.map = tex;
        spriteMesh.material.needsUpdate = true;
      }

      marker.position.y = 2.02 + Math.sin(elapsed * 3.8 + 1) * 0.1;
      marker.rotation.y = -elapsed * 2.6;
      return;
    }

    this.partnerBuddy.rotation.y = ps.yaw;

    if (ps.waveTimer > 0) {
      const bounce = Math.abs(Math.sin(elapsed * 6.5));
      leftLeg.rotation.x *= 0.8;
      rightLeg.rotation.x *= 0.8;
      leftArm.rotation.z = -2.4 - Math.sin(elapsed * 10) * 0.3;
      rightArm.rotation.z = 2.4 + Math.sin(elapsed * 10) * 0.3;
      rig.position.y = bounce * 0.28;
      rig.rotation.z = Math.sin(elapsed * 6.5) * 0.1;
      rig.scale.set(1 + (1 - bounce) * 0.08, 1 - (1 - bounce) * 0.06, 1 + (1 - bounce) * 0.08);
      marker.scale.setScalar(1.35);
      groundRing.scale.setScalar(1.2);
    } else if (isMoving) {
      ps.walkCycle += dt * (ps.strideEnergy > 0.15 ? 12.5 : 10.2);
      const swing = Math.sin(ps.walkCycle) * 0.62;
      const bounce = Math.abs(Math.sin(ps.walkCycle));
      leftLeg.rotation.x = swing;
      rightLeg.rotation.x = -swing;
      leftArm.rotation.x = -swing * 0.7;
      rightArm.rotation.x = swing * 0.7;
      leftArm.rotation.z = -0.36;
      rightArm.rotation.z = 0.36;
      rig.position.y = bounce * 0.1;
      rig.rotation.z = Math.sin(ps.walkCycle) * 0.14;
      rig.scale.set(1 + (1 - bounce) * 0.06, 1 - (1 - bounce) * 0.05, 1 + (1 - bounce) * 0.06);
      head.rotation.y = Math.sin(ps.walkCycle * 0.5) * 0.1;
      marker.scale.setScalar(0.95);
      groundRing.scale.setScalar(1);
    } else {
      const squish = Math.sin(elapsed * 3.8 + 1.2) * 0.04;
      leftLeg.rotation.x *= 0.85;
      rightLeg.rotation.x *= 0.85;
      leftArm.rotation.x *= 0.85;
      rightArm.rotation.x *= 0.85;
      leftArm.rotation.z = -0.34;
      rightArm.rotation.z = 0.34;
      rig.position.y = Math.abs(Math.sin(elapsed * 3.2)) * 0.05;
      rig.rotation.z = 0;
      rig.scale.set(1 + squish, 1 - squish, 1 + squish);
      marker.scale.setScalar(0.9);
      groundRing.scale.setScalar(1);
    }

    marker.position.y = 2.02 + Math.sin(elapsed * 3.8 + 1) * 0.1;
    marker.rotation.y = -elapsed * 2.6;
  }

  _updateTrailBuddy(playerPos, renderOriginPos, waypoints, activeIndex, dt, elapsed) {
    const hasTrail =
      playerPos && renderOriginPos && waypoints && waypoints.length > 0;
    if (!hasTrail) {
      this.buddy.visible = false;
      this.buddyState.pos = null;
      return;
    }

    const st = this.buddyState;
    const lastIdx = waypoints.length - 1;
    const trailSig = `${waypoints.length}:${waypoints[lastIdx].lat.toFixed(5)},${waypoints[lastIdx].lng.toFixed(5)}`;
    const trailFinished = activeIndex >= waypoints.length;

    // Spawn buddy ~4.5m ahead of player along the path on a new trail (or if very far away)
    if (
      !st.pos ||
      st.trailSig !== trailSig ||
      haversineDistance(playerPos, st.pos) > 45
    ) {
      st.trailSig = trailSig;
      st.wpIdx = Math.min(activeIndex, lastIdx);
      const firstTarget = waypoints[st.wpIdx];
      const enu = latLngToLocalENU(playerPos, firstTarget);
      const dist = Math.hypot(enu.east, enu.north);
      const lead = Math.min(4.5, Math.max(2.0, dist * 0.45));
      if (dist > 0.5) {
        st.pos = offsetLatLng(
          playerPos,
          (enu.east / dist) * lead,
          (enu.north / dist) * lead
        );
        st.yaw = Math.atan2(enu.east, -enu.north);
      } else {
        st.pos = offsetLatLng(playerPos, 0, 3.5);
        st.yaw = Math.PI;
      }
      st.mode = 'walk';
    }

    if (st.wpIdx < activeIndex && activeIndex <= lastIdx) {
      st.wpIdx = activeIndex;
    }

    const distToPlayer = haversineDistance(playerPos, st.pos);
    const targetWp = waypoints[Math.min(st.wpIdx, lastIdx)];
    const distToTarget = haversineDistance(st.pos, targetWp);

    // Advance buddy to subsequent waypoint as it walks along the path
    if (!trailFinished && distToTarget < 1.8 && st.wpIdx < lastIdx) {
      st.wpIdx++;
    }

    const currentTarget = waypoints[Math.min(st.wpIdx, lastIdx)];
    const atFinalGoal = st.wpIdx >= lastIdx && haversineDistance(st.pos, currentTarget) < 2.2;

    // State transitions with clean hysteresis (walk ahead -> wait for player -> catch up -> resume!)
    if (trailFinished) {
      st.mode = 'celebrate';
    } else if (atFinalGoal) {
      st.mode = 'wait';
    } else if (st.mode === 'walk' && distToPlayer > 11.0) {
      st.mode = 'wait';
    } else if (st.mode === 'wait' && distToPlayer < 7.2) {
      st.mode = 'walk';
      st.hopTimer = 0.42; // Happy hop when you catch up!
    }

    let desiredYaw = st.yaw;
    let isMoving = false;

    if (st.mode === 'walk') {
      const toWp = latLngToLocalENU(st.pos, currentTarget);
      const segDist = Math.hypot(toWp.east, toWp.north);
      if (segDist > 0.3) {
        // Pace comfortably ahead: brisk jog when player is close, relaxed stroll when further ahead
        const speed = distToPlayer < 5.5 ? 2.4 : 1.55;
        const step = Math.min(segDist, speed * dt);
        st.pos = offsetLatLng(
          st.pos,
          (toWp.east / segDist) * step,
          (toWp.north / segDist) * step
        );
        desiredYaw = Math.atan2(toWp.east, -toWp.north);
        isMoving = true;
      }
    } else {
      // Turn around to face the player while waiting or celebrating!
      const toPlayer = latLngToLocalENU(st.pos, playerPos);
      if (Math.hypot(toPlayer.east, toPlayer.north) > 0.2) {
        desiredYaw = Math.atan2(toPlayer.east, -toPlayer.north);
      }
    }

    // Smooth yaw turn
    let yawDiff = Math.atan2(
      Math.sin(desiredYaw - st.yaw),
      Math.cos(desiredYaw - st.yaw)
    );
    st.yaw += yawDiff * Math.min(1, dt * 8.5);

    // Position buddy in worldGroup (pinned to ground y = 0 -> real sidewalk in WebXR!)
    const buddyEnu = latLngToLocalENU(renderOriginPos, st.pos);
    const bx = buddyEnu.east;
    const bz = -buddyEnu.north;
    this.buddy.visible = true;
    this.buddy.position.set(bx, 0, bz);

    // Gentle distance scaling so buddy stays easy to see from 5–25m away
    const distScale = Math.min(1.65, Math.max(0.95, 0.95 + distToPlayer / 35));
    this.buddy.scale.setScalar(distScale);

    const {
      rig,
      spritePivot,
      spriteMesh,
      spriteFrames,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      head,
      torso,
      marker,
      groundRing,
    } = this.buddy.userData;

    if (st.hopTimer > 0) {
      st.hopTimer = Math.max(0, st.hopTimer - dt);
    }
    const hopLift = st.hopTimer > 0 ? Math.sin((st.hopTimer / 0.65) * Math.PI) * 0.42 : 0;

    if (spriteFrames && spritePivot.visible) {
      // Paper-Mario 2D Illustrated Sprite Mode: always face player horizontally on Y!
      const playerLocal = latLngToLocalENU(renderOriginPos, playerPos);
      const facePlayerYaw = Math.atan2(playerLocal.east - bx, -playerLocal.north - bz);
      this.buddy.rotation.y = facePlayerYaw;

      let tex = spriteFrames.wait;
      let flipX = 1;

      if (st.mode === 'celebrate' || st.hopTimer > 0.12) {
        tex = spriteFrames.cheer;
        const bounce = Math.abs(Math.sin(elapsed * 5.8));
        spritePivot.position.y = bounce * 0.28 + hopLift;
        spritePivot.rotation.z = Math.sin(elapsed * 6.5) * 0.1;
        spritePivot.scale.set(1 + (1 - bounce) * 0.08, 1 - (1 - bounce) * 0.06, 1);
        marker.scale.setScalar(1.3);
        groundRing.scale.setScalar(1.15 + Math.sin(elapsed * 6) * 0.15);
      } else if (isMoving) {
        // Alternate looking-ahead & glancing-back-smiling frames while waddling!
        st.walkCycle += dt * 10.5;
        tex = Math.floor(elapsed * 1.9) % 2 === 0 ? spriteFrames.walkA : spriteFrames.walkB;
        // Flip horizontally based on whether buddy is walking left or right across player's view
        const relMoveYaw = Math.atan2(
          Math.sin(st.yaw - facePlayerYaw),
          Math.cos(st.yaw - facePlayerYaw)
        );
        flipX = relMoveYaw < 0 ? -1 : 1;
        const bounce = Math.abs(Math.sin(st.walkCycle));
        const squish = (1 - bounce) * 0.07;
        spritePivot.position.y = bounce * 0.13 + hopLift;
        spritePivot.rotation.z = Math.sin(st.walkCycle) * 0.11;
        spritePivot.scale.set(flipX * (1 + squish), 1 - squish, 1);
        marker.scale.setScalar(0.85);
        groundRing.scale.setScalar(1);
      } else {
        // Waiting for player: front-facing waving Bibo with playful squishy rock!
        tex = spriteFrames.wait;
        const squish = Math.sin(elapsed * 4.2) * 0.05;
        spritePivot.position.y = Math.abs(Math.sin(elapsed * 3.8)) * 0.07 + hopLift;
        spritePivot.rotation.z = Math.sin(elapsed * 4.2) * 0.08;
        spritePivot.scale.set(1 + squish, 1 - squish, 1);
        marker.scale.setScalar(1.05 + Math.sin(elapsed * 5.5) * 0.25);
        groundRing.scale.setScalar(1 + Math.sin(elapsed * 4.5) * 0.16);
      }

      if (spriteMesh.material.map !== tex) {
        spriteMesh.material.map = tex;
        spriteMesh.material.needsUpdate = true;
      }

      marker.position.y = 2.02 + Math.sin(elapsed * 3.8) * 0.1 + hopLift;
      marker.rotation.y = elapsed * 2.6;
      return;
    }

    // Fallback 3D articulated animation before sprite sheets finish loading
    this.buddy.rotation.y = st.yaw;

    if (isMoving) {
      // Cute chubby penguin-style waddle + bouncy squish!
      st.walkCycle += dt * 11.2;
      const swing = Math.sin(st.walkCycle) * 0.62;
      const bounce = Math.abs(Math.sin(st.walkCycle));
      leftLeg.rotation.x = swing;
      rightLeg.rotation.x = -swing;
      leftArm.rotation.x = -swing * 0.7;
      rightArm.rotation.x = swing * 0.7;
      leftArm.rotation.z = -0.36;
      rightArm.rotation.z = 0.36;
      rig.position.y = bounce * 0.1 + hopLift;
      rig.rotation.z = Math.sin(st.walkCycle) * 0.14;
      rig.scale.set(1 + (1 - bounce) * 0.06, 1 - (1 - bounce) * 0.05, 1 + (1 - bounce) * 0.06);
      torso.rotation.z = Math.sin(st.walkCycle) * 0.05;
      head.rotation.y = Math.sin(st.walkCycle * 0.5) * 0.1;
      head.rotation.x = -0.04;
      marker.scale.setScalar(0.85);
      groundRing.scale.setScalar(1);
    } else if (st.mode === 'wait') {
      // Plump squishy idle bounce + enthusiastic stubby arm wave!
      const squish = Math.sin(elapsed * 4.2) * 0.045;
      leftLeg.rotation.x *= 0.82;
      rightLeg.rotation.x *= 0.82;
      leftArm.rotation.x *= 0.82;
      leftArm.rotation.z = -0.34;
      rightArm.rotation.x = -0.22;
      rightArm.rotation.z = 2.3 + Math.sin(elapsed * 8.5) * 0.45;
      rig.position.y = Math.abs(Math.sin(elapsed * 3.8)) * 0.08 + hopLift;
      rig.rotation.z = Math.sin(elapsed * 3.8) * 0.06;
      rig.scale.set(1 + squish, 1 - squish, 1 + squish);
      torso.rotation.z = 0;
      head.rotation.y = Math.sin(elapsed * 2.4) * 0.16;
      head.rotation.x = 0.06;
      const pulse = 1.05 + Math.sin(elapsed * 5.5) * 0.25;
      marker.scale.setScalar(pulse);
      groundRing.scale.setScalar(1 + Math.sin(elapsed * 4.5) * 0.16);
    } else {
      // Celebrate mode: joyful chubby jump & double-arm wave!
      const bounce = Math.abs(Math.sin(elapsed * 5.5));
      leftLeg.rotation.x = 0;
      rightLeg.rotation.x = 0;
      leftArm.rotation.x = 0;
      rightArm.rotation.x = 0;
      leftArm.rotation.z = -2.45 - Math.sin(elapsed * 9.5) * 0.28;
      rightArm.rotation.z = 2.45 + Math.sin(elapsed * 9.5) * 0.28;
      rig.position.y = bounce * 0.3 + hopLift;
      rig.rotation.z = Math.sin(elapsed * 5.5) * 0.08;
      rig.scale.set(1 + (1 - bounce) * 0.08, 1 - (1 - bounce) * 0.06, 1 + (1 - bounce) * 0.08);
      torso.rotation.z = 0;
      head.rotation.y = Math.sin(elapsed * 3.5) * 0.2;
      marker.scale.setScalar(1.3);
      groundRing.scale.setScalar(1.15 + Math.sin(elapsed * 6) * 0.15);
    }

    marker.position.y = 2.02 + Math.sin(elapsed * 3.8) * 0.1 + hopLift;
    marker.rotation.y = elapsed * 2.6;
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
    duoPartner = null,
    duoMode = null,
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

    // Update active breadcrumbs, trail chevrons, animated Trail Buddy, guide arrow, obstacles, and bursts
    this._updateWaypoints(renderOriginPos, waypoints, activeIndex, elapsed);
    this._updateTrailChevrons(renderOriginPos, waypoints, activeIndex, elapsed);
    this._updateTrailBuddy(
      this.xrLastEffectivePos || playerPos,
      renderOriginPos,
      waypoints,
      activeIndex,
      dt,
      elapsed
    );
    this._updatePartnerBuddy(
      this.xrLastEffectivePos || playerPos,
      renderOriginPos,
      duoPartner,
      duoMode,
      dt,
      elapsed
    );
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

      const color = isNext ? 0xff4d1a : isMilestone ? 0xf4b400 : 0x2155cd;
      tintObject3D(orb, color, isNext ? 0.65 : 0.35);
      ring.material.color.setHex(color);
      ring.material.opacity = isNext ? 0.9 : 0.45;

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
    let orb;
    if (this.sculta && this.sculta.orb) {
      orb = cloneScultaTemplate(this.sculta.orb);
    } else {
      const orbMat = new THREE.MeshStandardMaterial({
        color: 0xff4d1a,
        emissive: 0xff4d1a,
        emissiveIntensity: 0.65,
        roughness: 0.2,
        metalness: 0.35,
      });
      orb = new THREE.Mesh(this.orbGeo, orbMat);
    }
    orb.position.y = 1.45;
    group.add(orb);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xff4d1a,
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
        mesh.material.color.setHex(s === 0 ? 0xff4d1a : 0xf4b400);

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

    if (obstacleStatus === 'stop') {
      tintObject3D(this.arrowMesh, 0xd92638, 0.75);
    } else if (obstacleStatus === 'steer-left' || obstacleStatus === 'steer-right') {
      tintObject3D(this.arrowMesh, 0xf4b400, 0.7);
    } else {
      tintObject3D(this.arrowMesh, 0xff4d1a, 0.55);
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
        let body;
        if (this.sculta && this.sculta.obstacle) {
          body = cloneScultaTemplate(this.sculta.obstacle);
        } else {
          body = new THREE.Mesh(
            new THREE.ConeGeometry(0.45, 1.1, 16),
            new THREE.MeshStandardMaterial({
              color: 0xd92638,
              emissive: 0x8f121e,
              emissiveIntensity: 0.7,
            })
          );
          body.position.y = 0.55;
        }
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.9, 1.35, 24).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({
            color: 0xd92638,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
          })
        );
        ring.position.y = 0.06;
        group.add(body, ring);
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
