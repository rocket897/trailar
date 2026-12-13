// Sculta WASM 3D Asset Compiler for TrailAR Go
// Compiles watertight, beveled PBR GLB meshes on-device in the browser using Sculta-Pipe.

import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadAgent3D } from '../sculta/edge.mjs';

// Sculta CAD is Z-up (+Y back, -Y front); GLB export converts to Three.js Y-up (+Z front, -Z back).
const RECIPES = {
  buddyTorso: {
    scene: true,
    code: `
      belly = sphere(0.42, segs=22, rings=14)
        | mat("blaze", color=(1.0, 0.30, 0.10), metallic=0.06, roughness=0.48, emissive=(0.32, 0.07, 0.02), emissive_strength=0.3)
      tummy = sphere(0.31, segs=18, rings=12, at=(0, -0.19, -0.05))
        | mat("paperTummy", color=(0.96, 0.93, 0.89), metallic=0.04, roughness=0.52, emissive=(0.18, 0.16, 0.12), emissive_strength=0.18)
      scarf = torus(0.28, 0.078, segs=22, rings=10, at=(0, 0, 0.34))
        | mat("gold", color=(0.96, 0.71, 0.0), metallic=0.2, roughness=0.38, emissive=(0.4, 0.26, 0.0), emissive_strength=0.28)
      pack = box(0.38, 0.24, 0.36, at=(0, 0.36, 0.04))
        | bevel(all, 0.08, segs=2)
        | mat("goldPack", color=(0.96, 0.71, 0.0), metallic=0.18, roughness=0.4, emissive=(0.32, 0.2, 0.0), emissive_strength=0.22)
    `,
  },

  buddyHead: {
    scene: true,
    code: `
      skull = sphere(0.32, segs=22, rings=14)
        | mat("paper", color=(0.96, 0.93, 0.89), metallic=0.04, roughness=0.5, emissive=(0.2, 0.18, 0.14), emissive_strength=0.2)
      cap = cyl(0.23, 0.13, segs=18, at=(0, 0.02, 0.28))
        | bevel(top_rim, 0.045, segs=2)
        | mat("capBlaze", color=(1.0, 0.30, 0.10), metallic=0.08, roughness=0.45, emissive=(0.3, 0.07, 0.02), emissive_strength=0.25)
      visor = box(0.26, 0.16, 0.042, at=(0, -0.19, 0.23))
        | bevel(all, 0.014, segs=1)
        | mat("inkVisor", color=(0.08, 0.10, 0.08), metallic=0.12, roughness=0.5)
      earL = sphere(0.11, segs=14, rings=10, at=(-0.24, 0.02, 0.24))
        | mat("earBlazeL", color=(1.0, 0.30, 0.10), metallic=0.08, roughness=0.45)
      earR = sphere(0.11, segs=14, rings=10, at=(0.24, 0.02, 0.24))
        | mat("earBlazeR", color=(1.0, 0.30, 0.10), metallic=0.08, roughness=0.45)
      eyeL = sphere(0.056, segs=12, rings=10, at=(-0.125, -0.275, 0.02))
        | mat("inkEyeL", color=(0.08, 0.10, 0.08), metallic=0.25, roughness=0.18)
      eyeR = sphere(0.056, segs=12, rings=10, at=(0.125, -0.275, 0.02))
        | mat("inkEyeR", color=(0.08, 0.10, 0.08), metallic=0.25, roughness=0.18)
      shineL = sphere(0.02, segs=8, rings=6, at=(-0.108, -0.32, 0.044))
        | mat("shineL", color=(1.0, 1.0, 1.0), metallic=0.0, roughness=0.1, emissive=(1.0, 1.0, 1.0), emissive_strength=0.9)
      shineR = sphere(0.02, segs=8, rings=6, at=(0.142, -0.32, 0.044))
        | mat("shineR", color=(1.0, 1.0, 1.0), metallic=0.0, roughness=0.1, emissive=(1.0, 1.0, 1.0), emissive_strength=0.9)
      nose = sphere(0.032, segs=10, rings=8, at=(0, -0.315, -0.025))
        | mat("inkNose", color=(0.08, 0.10, 0.08), metallic=0.15, roughness=0.35)
      cheekL = sphere(0.058, segs=12, rings=8, at=(-0.21, -0.23, -0.055))
        | mat("blushL", color=(1.0, 0.52, 0.48), metallic=0.0, roughness=0.55, emissive=(0.95, 0.35, 0.32), emissive_strength=0.35)
      cheekR = sphere(0.058, segs=12, rings=8, at=(0.21, -0.23, -0.055))
        | mat("blushR", color=(1.0, 0.52, 0.48), metallic=0.0, roughness=0.55, emissive=(0.95, 0.35, 0.32), emissive_strength=0.35)
    `,
  },

  buddyArm: {
    scene: true,
    code: `
      sleeve = box(0.18, 0.18, 0.28, at=(0, 0, -0.12))
        | bevel(all, 0.075, segs=2)
        | mat("paperSleeve", color=(0.96, 0.93, 0.89), metallic=0.04, roughness=0.5)
      glove = sphere(0.10, segs=12, rings=10, at=(0, 0, -0.26))
        | mat("inkGlove", color=(0.08, 0.10, 0.08), metallic=0.08, roughness=0.5)
    `,
  },

  buddyLeg: {
    scene: true,
    code: `
      shin = box(0.19, 0.19, 0.24, at=(0, 0, -0.11))
        | bevel(all, 0.075, segs=2)
        | mat("inkShin", color=(0.08, 0.10, 0.08), metallic=0.08, roughness=0.55)
      boot = box(0.22, 0.28, 0.14, at=(0, -0.05, -0.25))
        | bevel(all, 0.052, segs=2)
        | mat("blazeBoot", color=(1.0, 0.30, 0.10), metallic=0.08, roughness=0.45)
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
