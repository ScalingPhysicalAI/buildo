import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { MachineSpec } from "./machines";
import type { WorkerSpec } from "./workers";

// Render-only visuals for environments built from NVIDIA SimReady assets
// (packages/buildo-mujoco/scripts/simready.py). MuJoCo only gets each asset's
// colliders; the textured .glb is loaded here and each MuJoCo body's group
// carries the glb meshes that belong to it, so doors/drawers/wheels follow
// the physics. Mesh-to-body transform: a body's group in three.js space is
// the glb body node's rigid frame F placed in the world, so a mesh under it
// gets F^-1 * (mesh world matrix), both read from the glb at rest.

const SCENE_BASE_URL = "/mujoco/scene";

export interface SurfaceSpec {
  /** Meters of floor/wall one texture repeat covers. */
  tile: number;
  /** Paths relative to /mujoco/scene/: color (sRGB), normal (OpenGL), arm (AO/roughness/metalness). */
  maps: { color: string; normal: string; arm: string };
  envIntensity?: number;
}

/** Render-only restyle of an existing environment's geoms (build_environment.py's restyle layouts). */
export interface MaterialSpec {
  /** Regex against the geom (mesh) name; the first matching spec wins. */
  match: string;
  maps?: { color: string; normal: string; arm: string };
  /** Meters per texture repeat (world-space box projection). */
  tile?: number;
  /** false: keep the geom's own color, use the texture only for relief and roughness. */
  color_map?: boolean;
  color?: [number, number, number];
  roughness?: number;
  metalness?: number;
  opacity?: number;
  emissive?: [number, number, number];
  envIntensity?: number;
  castShadow?: boolean;
}

export interface EnvironmentVisuals {
  assets: { asset: string; glb: string; bodies: { body: string; node: number }[]; root: string }[];
  surfaces: { floor?: SurfaceSpec; walls?: SurfaceSpec };
  materials?: MaterialSpec[];
  machines?: MachineSpec[];
  workers?: WorkerSpec[];
}

export interface VisualStats {
  meshes: number;
  triangles: number;
}

export async function loadEnvironmentVisuals(path: string): Promise<EnvironmentVisuals> {
  const res = await fetch(`${SCENE_BASE_URL}/${path}`);
  if (!res.ok) throw new Error(`Failed to fetch ${path}: ${res.status}`);
  return (await res.json()) as EnvironmentVisuals;
}

let loader: GLTFLoader | null = null;
const gltfCache = new Map<string, Promise<GLTF>>();

function loadGltf(path: string): Promise<GLTF> {
  if (!loader) {
    loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  let pending = gltfCache.get(path);
  if (!pending) {
    pending = loader.loadAsync(`${SCENE_BASE_URL}/${path}`);
    gltfCache.set(path, pending);
    pending.catch(() => gltfCache.delete(path));
  }
  return pending;
}

/** glb node index -> object in `clone` (a structural copy of gltf.scene). */
function nodeObjects(gltf: GLTF, clone: THREE.Object3D): Map<number, THREE.Object3D> {
  const nodeOf = new Map<THREE.Object3D, number>();
  for (const [obj, assoc] of gltf.parser.associations) {
    if (obj instanceof THREE.Object3D && assoc.nodes !== undefined) nodeOf.set(obj, assoc.nodes);
  }
  const originals: THREE.Object3D[] = [];
  const copies: THREE.Object3D[] = [];
  gltf.scene.traverse((o) => originals.push(o));
  clone.traverse((o) => copies.push(o));
  const out = new Map<number, THREE.Object3D>();
  originals.forEach((o, i) => {
    const n = nodeOf.get(o);
    if (n !== undefined) out.set(n, copies[i]);
  });
  return out;
}

const envMaps = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();

/** Image-based lighting for the PBR (glb + surface) materials only -- the robot's own
 * flat materials deliberately stay off it (see buildSceneFromModel's material comment). */
export function environmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  let tex = envMaps.get(renderer);
  if (!tex) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    envMaps.set(renderer, tex);
  }
  return tex;
}

const litMaterials = new WeakSet<THREE.Material>();

function applyEnvMap(material: THREE.Material | THREE.Material[], envMap: THREE.Texture, intensity: number) {
  for (const m of Array.isArray(material) ? material : [material]) {
    if (litMaterials.has(m) || !(m instanceof THREE.MeshStandardMaterial)) continue;
    m.envMap = envMap;
    m.envMapIntensity = intensity;
    m.needsUpdate = true;
    litMaterials.add(m);
  }
}

/** Parents every asset's glb meshes to the MuJoCo body groups named in `visuals`. */
export async function attachEnvironmentVisuals(
  visuals: EnvironmentVisuals,
  groups: ReadonlyMap<string, THREE.Object3D>,
  envMap: THREE.Texture,
  isCancelled: () => boolean = () => false
): Promise<VisualStats> {
  const stats: VisualStats = { meshes: 0, triangles: 0 };
  const loaded = await Promise.all(visuals.assets.map((a) => loadGltf(a.glb)));
  if (isCancelled()) return stats;
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  visuals.assets.forEach((record, i) => {
    const gltf = loaded[i];
    const clone = gltf.scene.clone(true);
    clone.updateMatrixWorld(true);
    const nodes = nodeObjects(gltf, clone);
    const bodyOfObject = new Map<THREE.Object3D, string>();
    for (const { body, node } of record.bodies) {
      const obj = nodes.get(node);
      if (obj) bodyOfObject.set(obj, body);
    }
    const inverseFrame = new Map<string, THREE.Matrix4>();
    for (const [obj, body] of bodyOfObject) {
      obj.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
      inverseFrame.set(body, new THREE.Matrix4().compose(tmpPos, tmpQuat, new THREE.Vector3(1, 1, 1)).invert());
    }
    // Light fixtures hang between the key light and the floor; their frames
    // would print outlines onto everything below.
    const castsShadow = !record.asset.startsWith("lighting_") && !record.asset.startsWith("lamp_");
    const moves: { mesh: THREE.Mesh; body: string; local: THREE.Matrix4 }[] = [];
    clone.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      let owner: string | undefined;
      for (let p: THREE.Object3D | null = o; p && owner === undefined; p = p.parent) owner = bodyOfObject.get(p);
      const body = owner ?? record.root;
      const frame = inverseFrame.get(body) ?? new THREE.Matrix4();
      moves.push({ mesh: o as THREE.Mesh, body, local: frame.clone().multiply(o.matrixWorld) });
    });
    for (const { mesh, body, local } of moves) {
      const group = groups.get(body);
      if (!group) continue;
      mesh.removeFromParent();
      local.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.castShadow = castsShadow;
      mesh.receiveShadow = true;
      applyEnvMap(mesh.material, envMap, 1.0);
      group.add(mesh);
      stats.meshes++;
      const geom = mesh.geometry;
      stats.triangles += (geom.index ? geom.index.count : geom.attributes.position.count) / 3;
    }
  });
  return stats;
}

const textureLoader = new THREE.TextureLoader();
const surfaceMaterials = new Map<string, Promise<THREE.MeshStandardMaterial>>();
const textureSets = new Map<string, Promise<[THREE.Texture, THREE.Texture, THREE.Texture]>>();

function loadMaps(maps: { color: string; normal: string; arm: string }): Promise<[THREE.Texture, THREE.Texture, THREE.Texture]> {
  let pending = textureSets.get(maps.color);
  if (!pending) {
    const load = (path: string, srgb: boolean) =>
      textureLoader.loadAsync(`${SCENE_BASE_URL}/${path}`).then((t) => {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = 8;
        if (srgb) t.colorSpace = THREE.SRGBColorSpace;
        return t;
      });
    pending = Promise.all([load(maps.color, true), load(maps.normal, false), load(maps.arm, false)]);
    textureSets.set(maps.color, pending);
    pending.catch(() => textureSets.delete(maps.color));
  }
  return pending;
}

function surfaceMaterial(spec: SurfaceSpec, envMap: THREE.Texture): Promise<THREE.MeshStandardMaterial> {
  const key = `${spec.maps.color}|${spec.envIntensity ?? 0.6}`;
  let pending = surfaceMaterials.get(key);
  if (!pending) {
    pending = loadMaps(spec.maps).then(
      ([color, normal, arm]) =>
        new THREE.MeshStandardMaterial({
          map: color,
          normalMap: normal,
          aoMap: arm,
          roughnessMap: arm,
          metalnessMap: arm,
          roughness: 1,
          metalness: 1,
          envMap,
          envMapIntensity: spec.envIntensity ?? 0.6,
        })
    );
    surfaceMaterials.set(key, pending);
    pending.catch(() => surfaceMaterials.delete(key));
  }
  return pending;
}

/** Box-projects a box geom's UVs in meters / `tile`, so one material tiles evenly on any size of floor or wall. */
function worldScaleUVs(geometry: THREE.BufferGeometry, tile: number) {
  const pos = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(normal.getX(i));
    const ny = Math.abs(normal.getY(i));
    const [u, v] = ny > 0.5 ? [pos.getX(i), pos.getZ(i)] : nx > 0.5 ? [pos.getZ(i), pos.getY(i)] : [pos.getX(i), pos.getY(i)];
    uv[i * 2] = u / tile;
    uv[i * 2 + 1] = v / tile;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** Gives the room's floor and wall geoms (named "<env>_floor_visual" / "<env>_wall_<side>") their PBR looks. */
export async function applySurfaces(
  surfaces: EnvironmentVisuals["surfaces"],
  root: THREE.Object3D,
  envMap: THREE.Texture
): Promise<void> {
  const targets: { mesh: THREE.Mesh; spec: SurfaceSpec }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (surfaces.floor && /_floor_visual$/.test(mesh.name)) targets.push({ mesh, spec: surfaces.floor });
    else if (surfaces.walls && /_wall_(south|north|east|west)$/.test(mesh.name)) targets.push({ mesh, spec: surfaces.walls });
  });
  await Promise.all(
    targets.map(async ({ mesh, spec }) => {
      const material = await surfaceMaterial(spec, envMap);
      worldScaleUVs(mesh.geometry, spec.tile);
      (mesh.material as THREE.Material).dispose();
      mesh.material = material;
      mesh.receiveShadow = true;
    })
  );
}

// Faces meeting at more than this keep a hard edge; below it they shade smooth.
// MuJoCo welds coincident vertices, so the loader's plain vertex normals round
// every cabinet edge into a dark smear.
const CREASE_ANGLE = THREE.MathUtils.degToRad(35);

/** Per-triangle box projection in world meters (non-indexed geometry), so seams follow real faces. */
function worldBoxUVs(geometry: THREE.BufferGeometry, matrixWorld: THREE.Matrix4, tile: number) {
  const pos = geometry.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    for (let k = 0; k < 3; k++) p[k].fromBufferAttribute(pos, i + k).applyMatrix4(matrixWorld);
    const n = e1.subVectors(p[1], p[0]).cross(e2.subVectors(p[2], p[0]));
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    for (let k = 0; k < 3; k++) {
      const [u, v] = ay >= ax && ay >= az ? [p[k].x, p[k].z] : ax >= az ? [p[k].z, p[k].y] : [p[k].x, p[k].y];
      uv[(i + k) * 2] = u / tile;
      uv[(i + k) * 2 + 1] = v / tile;
    }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** Replaces the flat materials of an environment's own geoms with `specs`' PBR looks (first regex match wins). */
export async function applyMaterials(specs: readonly MaterialSpec[], root: THREE.Object3D, envMap: THREE.Texture): Promise<void> {
  const patterns = specs.map((s) => new RegExp(s.match));
  const targets: { mesh: THREE.Mesh; spec: MaterialSpec; index: number }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.name) return;
    const index = patterns.findIndex((re) => re.test(mesh.name));
    if (index >= 0) targets.push({ mesh, spec: specs[index], index });
  });
  const maps = await Promise.all(specs.map((s) => (s.maps ? loadMaps(s.maps) : null)));
  root.updateWorldMatrix(true, true);
  const shared = new Map<string, THREE.MeshStandardMaterial>();
  for (const { mesh, spec, index } of targets) {
    const old = mesh.material as THREE.MeshStandardMaterial;
    const textures = maps[index];
    const ownColor = old.color?.clone() ?? new THREE.Color(1, 1, 1);
    const color = spec.color
      ? new THREE.Color(...spec.color)
      : textures && spec.color_map !== false
        ? new THREE.Color(1, 1, 1)
        : ownColor;
    const key = `${index}|${color.getHexString()}`;
    let material = shared.get(key);
    if (!material) {
      const opacity = spec.opacity ?? 1;
      material = new THREE.MeshStandardMaterial({
        color,
        map: textures && spec.color_map !== false ? textures[0] : null,
        normalMap: textures ? textures[1] : null,
        aoMap: textures ? textures[2] : null,
        roughnessMap: textures ? textures[2] : null,
        metalnessMap: textures ? textures[2] : null,
        roughness: spec.roughness ?? (textures ? 1 : 0.6),
        metalness: spec.metalness ?? (textures ? 1 : 0),
        transparent: opacity < 1,
        opacity,
        depthWrite: opacity >= 1,
        emissive: spec.emissive ? new THREE.Color(...spec.emissive) : new THREE.Color(0, 0, 0),
        envMap,
        envMapIntensity: spec.envIntensity ?? 0.8,
      });
      litMaterials.add(material);
      shared.set(key, material);
    }
    const creased = toCreasedNormals(mesh.geometry, CREASE_ANGLE);
    if (textures) worldBoxUVs(creased, mesh.matrixWorld, spec.tile ?? 1);
    // Creasing un-indexes the mesh (3 vertices per triangle); weld it back.
    mesh.geometry = mergeVertices(creased);
    creased.dispose();
    old.dispose();
    mesh.material = material;
    if (spec.castShadow !== undefined) mesh.castShadow = spec.castShadow;
    mesh.receiveShadow = true;
  }
}
