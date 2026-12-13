// Sculta WASM 3D Asset Compiler for TrailAR Go
// Compiles watertight, beveled PBR GLB meshes on-device in the browser using Sculta-Pipe.

import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadAgent3D } from '../sculta/edge.mjs';

// Sculta CAD is Z-up (+Y back, -Y front); GLB export converts to Three.js Y-up (+Z front, -Z back).
const RECIPES = {
  buddyTorso: {
    scene: true,
    code: `
      coat = box(0.46, 0.34, 0.54)
        | bevel(all, 0.085, segs=2)
        | mat("blaze", color=(1.0, 0.30, 0.10), metallic=0.1, roughness=0.45, emissive=(0.35, 0.08, 0.02), emissive_strength=0.35)
      scarf = torus(0.21, 0.06, segs=20, rings=10, at=(0, 0, 0.25))
        | mat("gold", color=(0.96, 0.71, 0.0), metallic=0.25, roughness=0.35, emissive=(0.45, 0.3, 0.0), emissive_strength=0.3)
      pack = box(0.34, 0.20, 0.36, at=(0, 0.22, 0.02))
        | bevel(all, 0.045, segs=2)
        | mat("goldPack", color=(0.96, 0.71, 0.0), metallic=0.2, roughness=0.4, emissive=(0.35, 0.22, 0.0), emissive_strength=0.25)
      badge = cyl(0.08, 0.04, segs=14, axis=y, at=(0, -0.17, 0.05))
        | mat("paperBadge", color=(0.96, 0.93, 0.89), metallic=0.15, roughness=0.35)
    `,
  },

  buddyHead: {
    scene: true,
    code: `
      skull = box(0.44, 0.42, 0.42)
        | bevel(all, 0.14, segs=2)
        | mat("paper", color=(0.96, 0.93, 0.89), metallic=0.05, roughness=0.48, emissive=(0.2, 0.18, 0.14), emissive_strength=0.2)
      cap = box(0.47, 0.46, 0.18, at=(0, 0.01, 0.15))
        | bevel(top_rim, 0.07, segs=2)
        | mat("capBlaze", color=(1.0, 0.30, 0.10), metallic=0.1, roughness=0.42, emissive=(0.32, 0.08, 0.02), emissive_strength=0.3)
      visor = box(0.34, 0.20, 0.045, at=(0, -0.21, 0.09))
        | bevel(all, 0.014, segs=1)
        | mat("inkVisor", color=(0.08, 0.10, 0.08), metallic=0.15, roughness=0.55)
      eyeL = sphere(0.045, segs=10, rings=8, at=(-0.10, -0.20, 0.01))
        | mat("inkEyeL", color=(0.08, 0.10, 0.08), metallic=0.2, roughness=0.25)
      eyeR = sphere(0.045, segs=10, rings=8, at=(0.10, -0.20, 0.01))
        | mat("inkEyeR", color=(0.08, 0.10, 0.08), metallic=0.2, roughness=0.25)
      earL = cone(0.075, 0.018, 0.19, segs=8, at=(-0.17, 0.02, 0.29))
        | mat("earBlazeL", color=(1.0, 0.30, 0.10), metallic=0.1, roughness=0.42)
      earR = cone(0.075, 0.018, 0.19, segs=8, at=(0.17, 0.02, 0.29))
        | mat("earBlazeR", color=(1.0, 0.30, 0.10), metallic=0.1, roughness=0.42)
    `,
  },

  buddyArm: {
    scene: true,
    code: `
      sleeve = box(0.13, 0.13, 0.34, at=(0, 0, -0.17))
        | bevel(all, 0.042, segs=2)
        | mat("paperSleeve", color=(0.96, 0.93, 0.89), metallic=0.05, roughness=0.5)
      glove = sphere(0.078, segs=12, rings=10, at=(0, 0, -0.35))
        | mat("inkGlove", color=(0.08, 0.10, 0.08), metallic=0.1, roughness=0.5)
    `,
  },

  buddyLeg: {
    scene: true,
    code: `
      shin = box(0.15, 0.15, 0.36, at=(0, 0, -0.18))
        | bevel(all, 0.045, segs=2)
        | mat("inkShin", color=(0.08, 0.10, 0.08), metallic=0.1, roughness=0.55)
      boot = box(0.18, 0.26, 0.12, at=(0, -0.045, -0.39))
        | bevel(all, 0.032, segs=2)
        | mat("blazeBoot", color=(1.0, 0.30, 0.10), metallic=0.1, roughness=0.42)
    `,
  },

  orb: {
    scene: false,
    code: `
      p = box(0.76, 0.76, 0.76)
        | bevel(all, 0.20, segs=2)
        | cut(cyl(0.20, 0.90, segs=16, axis=y))
        | mat("orb", color=(1.0, 0.30, 0.10), metallic=0.35, roughness=0.22, emissive=(0.85, 0.24, 0.06), emissive_strength=0.65)
    `,
  },

  crown: {
    scene: true,
    code: `
      halo = gear(12, module=0.13, h=0.22, bore=0.44)
        | mat("crownGold", color=(0.96, 0.71, 0.0), metallic=0.78, roughness=0.22, emissive=(0.8, 0.52, 0.0), emissive_strength=0.5)
      gem = box(0.76, 0.76, 0.76, at=(0, 0, 0.62))
        | bevel(all, 0.20, segs=2)
        | mat("crownBlaze", color=(1.0, 0.30, 0.10), metallic=0.3, roughness=0.22, emissive=(0.85, 0.24, 0.06), emissive_strength=0.45)
    `,
  },

  arrow: {
    scene: false,
    code: `
      p = cone(0.24, 0.04, 0.54, segs=8)
        | rot(-90, 0, 0)
        | add(box(0.15, 0.42, 0.11, at=(0, -0.30, 0)))
        | mat("arrow", color=(1.0, 0.30, 0.10), metallic=0.28, roughness=0.25, emissive=(0.85, 0.22, 0.05), emissive_strength=0.55)
    `,
  },

  obstacle: {
    scene: false,
    code: `
      p = cone(0.42, 0.14, 1.05, segs=16, z0=0)
        | add(box(0.86, 0.86, 0.12, z0=0))
        | bevel(top_rim, 0.03, segs=1)
        | mat("hazard", color=(0.85, 0.15, 0.22), metallic=0.25, roughness=0.35, emissive=(0.75, 0.1, 0.15), emissive_strength=0.5)
    `,
  },
};

function parseGlbBytes(loader, u8) {
  return new Promise((resolve, reject) => {
    const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    loader.parse(ab, '', (gltf) => resolve(gltf.scene), reject);
  });
}

export function cloneScultaTemplate(tpl) {
  const clone = tpl.clone(true);
  clone.traverse((child) => {
    if (child.isMesh && child.material) {
      child.material = child.material.clone();
    }
  });
  return clone;
}

export function tintObject3D(obj, hexColor, emissiveIntensity = 0.5) {
  obj.traverse((child) => {
    if (child.isMesh && child.material) {
      if (child.material.color) child.material.color.setHex(hexColor);
      if (child.material.emissive) {
        child.material.emissive.setHex(hexColor);
        child.material.emissiveIntensity = emissiveIntensity;
      }
    }
  });
}

/**
 * Load Sculta WASM and compile all TrailAR Go 3D meshes into Three.js Object3D templates.
 */
export async function buildScultaAssets() {
  const t0 = performance.now();
  const wasmUrl = new URL('../sculta/agent3d.wasm', import.meta.url);
  const engine = await loadAgent3D(fetch(wasmUrl));
  const gltfLoader = new GLTFLoader();
  const templates = {};
  let builtCount = 0;

  const session = engine.createSession();
  try {
    for (const [key, spec] of Object.entries(RECIPES)) {
      try {
        session.tx('reset');
        session.eval(spec.code, { strict: true });
        const glb = spec.scene
          ? session.exportSceneBytes('glb')
          : session.exportBytes('glb');
        templates[key] = await parseGlbBytes(gltfLoader, glb);
        builtCount++;
      } catch (err) {
        console.warn(`[Sculta ${key}]`, err);
      }
    }
  } finally {
    session.free();
  }

  return {
    templates,
    builtCount,
    totalCount: Object.keys(RECIPES).length,
    elapsedMs: Math.round(performance.now() - t0),
  };
}
