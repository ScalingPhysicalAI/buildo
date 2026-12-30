import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

// Render quality tiers for the PBR environments (the ones with
// environmentVisuals). "high" is for desktops/dedicated GPUs: native pixel
// ratio, ambient-occlusion contact shading, a sharper shadow map. "standard"
// is a plain forward render at pixel ratio 1 for laptops/integrated GPUs.
// "auto" starts high and drops to standard once if frames stay slow.
//
// GTAOPass compiles its shaders on its first render, so warmUp() renders one
// frame up front along with compiling the scene's materials and uploading
// their textures; otherwise that work lands in the first frames on screen.

export type RenderQuality = "high" | "standard";
export type QualitySetting = "auto" | RenderQuality;

export const QUALITY_STORAGE_KEY = "buildo.sim.quality";

export function readQualitySetting(): QualitySetting {
  if (typeof window === "undefined") return "auto";
  const v = window.localStorage.getItem(QUALITY_STORAGE_KEY);
  return v === "high" || v === "standard" ? v : "auto";
}

export interface QualityController {
  readonly active: RenderQuality;
  configure(setting: QualitySetting): void;
  setSize(width: number, height: number): void;
  render(): void;
  /** Feeds one frame's duration; under "auto", may drop to "standard" (reported via onDowngrade). */
  sample(frameMs: number): void;
  /** Compiles shaders and uploads textures before the first frame on screen. */
  warmUp(): Promise<void>;
  dispose(): void;
}

// The first seconds after a load still carry one-off work (driver shader
// compiles, texture decode/upload, JIT, GC of the previous scene); and with
// vsync, a frame barely over budget reads as a full 33ms. So "auto" waits out
// the warm-up and only drops after several slow windows in a row.
const WARMUP_MS = 5000;
const SAMPLE_FRAMES = 120;
const SLOW_FRAME_MS = 25;
const SLOW_WINDOWS = 3;

export function createQualityController(opts: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  keyLight: THREE.DirectionalLight;
  setting: QualitySetting;
  onDowngrade?: () => void;
}): QualityController {
  const { renderer, scene, camera, keyLight } = opts;
  let active: RenderQuality = opts.setting === "standard" ? "standard" : "high";
  let auto = opts.setting === "auto";
  let width = 1;
  let height = 1;
  let composer: EffectComposer | null = null;
  let aoPass: GTAOPass | null = null;
  let elapsedMs = 0;
  let slowWindows = 0;
  const samples: number[] = [];

  const buildComposer = () => {
    const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, target);
    composer.addPass(new RenderPass(scene, camera));
    aoPass = new GTAOPass(scene, camera, width, height);
    aoPass.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.5, thickness: 1.5, scale: 1.0, samples: 12 });
    aoPass.updatePdMaterial({ radius: 6, rings: 2, samples: 12 });
    aoPass.blendIntensity = 0.9;
    composer.addPass(aoPass);
    composer.addPass(new OutputPass());
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(width, height);
  };

  const disposeComposer = () => {
    aoPass?.dispose();
    composer?.renderTarget1.dispose();
    composer?.renderTarget2.dispose();
    composer?.dispose();
    composer = null;
    aoPass = null;
  };

  const apply = () => {
    const high = active === "high";
    renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio || 1, 2) : 1);
    renderer.setSize(width, height);
    const mapSize = high ? 4096 : 2048;
    if (keyLight.shadow.mapSize.x !== mapSize) {
      keyLight.shadow.mapSize.set(mapSize, mapSize);
      keyLight.shadow.map?.dispose();
      keyLight.shadow.map = null;
    }
    disposeComposer();
    if (high) buildComposer();
  };

  apply();

  return {
    get active() {
      return active;
    },
    configure(setting) {
      auto = setting === "auto";
      elapsedMs = 0;
      slowWindows = 0;
      samples.length = 0;
      const next = setting === "auto" ? "high" : setting;
      if (next === active) return;
      active = next;
      apply();
    },
    setSize(w, h) {
      width = w;
      height = h;
      renderer.setSize(w, h);
      composer?.setPixelRatio(renderer.getPixelRatio());
      composer?.setSize(w, h);
    },
    render() {
      if (composer) composer.render();
      else renderer.render(scene, camera);
    },
    sample(frameMs) {
      if (!auto || active !== "high") return;
      // Hidden tabs and hitches aren't representative.
      if (frameMs > 250 || document.visibilityState !== "visible") return;
      elapsedMs += frameMs;
      if (elapsedMs <= WARMUP_MS) return;
      samples.push(frameMs);
      if (samples.length < SAMPLE_FRAMES) return;
      const median = [...samples].sort((a, b) => a - b)[samples.length >> 1];
      samples.length = 0;
      slowWindows = median > SLOW_FRAME_MS ? slowWindows + 1 : 0;
      if (slowWindows >= SLOW_WINDOWS) {
        auto = false;
        active = "standard";
        apply();
        opts.onDowngrade?.();
      }
    },
    async warmUp() {
      const textures = new Set<THREE.Texture>();
      scene.traverse((o) => {
        const material = (o as THREE.Mesh).material;
        if (!material) return;
        for (const m of Array.isArray(material) ? material : [material]) {
          for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value);
        }
      });
      for (const t of textures) renderer.initTexture(t);
      await renderer.compileAsync(scene, camera);
      if (composer) composer.render();
      else renderer.render(scene, camera);
    },
    dispose: disposeComposer,
  };
}
