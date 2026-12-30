import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { getPosition, getQuaternion } from "./loadHumanoidScene";

// Big environments repeat the same glb dozens of times (18 conveyor segments
// of 61 meshes each), and every copy is its own draw call -- twice, with the
// shadow pass. Meshes on bodies that can never move are merged into one
// InstancedMesh per (geometry, material) instead, placed in world space, and
// the room's own boxes are merged into one mesh per look.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MjModel = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MjData = any;

/** Bodies welded to the world: no joints on them or any ancestor, and not mocap. */
function staticBodies(model: MjModel): boolean[] {
  const out: boolean[] = [true];
  for (let b = 1; b < model.nbody; b++) {
    out[b] = model.body_jntnum[b] === 0 && model.body_mocapid[b] < 0 && out[model.body_parentid[b]];
  }
  return out;
}

export interface StaticInstances {
  /** Draw calls saved. */
  saved: number;
  /** Each carries `userData.instanceBodies`: the body id behind every instance index. */
  meshes: THREE.InstancedMesh[];
  /** Hands a body's meshes back to its group (the scene editor is about to move or hide it). */
  release(body: number): void;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

function materialKey(m: THREE.MeshStandardMaterial): string {
  return [
    m.type, m.color?.getHexString(), m.emissive?.getHexString(), m.roughness, m.metalness, m.opacity,
    m.map?.uuid, m.normalMap?.uuid, m.aoMap?.uuid, m.roughnessMap?.uuid, m.envMap?.uuid, m.envMapIntensity,
  ].join("|");
}

/** The world body's own geoms (room, decals, layout blocks) never move and can't be edited, so
 * every group with the same look is merged into one mesh in world space. Returns the meshes
 * replaced and their replacements. */
export function mergeWorldMeshes(world: THREE.Object3D): { replaced: Set<THREE.Object3D>; merged: THREE.Mesh[] } {
  world.updateMatrixWorld(true);
  const groups = new Map<string, THREE.Mesh[]>();
  for (const child of world.children) {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || Array.isArray(mesh.material)) continue;
    if (mesh.material.transparent || mesh.children.length || !mesh.geometry.index) continue;
    const attrs = Object.keys(mesh.geometry.attributes).sort().join(",");
    const key = `${materialKey(mesh.material as THREE.MeshStandardMaterial)}|${attrs}|${mesh.castShadow}|${mesh.receiveShadow}`;
    const list = groups.get(key);
    if (list) list.push(mesh);
    else groups.set(key, [mesh]);
  }
  const replaced = new Set<THREE.Object3D>();
  const merged: THREE.Mesh[] = [];
  for (const meshes of groups.values()) {
    if (meshes.length < 2) continue;
    const geometry = mergeGeometries(meshes.map((m) => m.geometry.clone().applyMatrix4(m.matrixWorld)));
    if (!geometry) continue;
    const first = meshes[0];
    const mesh = new THREE.Mesh(geometry, first.material);
    mesh.name = `merged:${first.name}`;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    for (const m of meshes) {
      m.removeFromParent();
      replaced.add(m);
    }
    world.add(mesh);
    merged.push(mesh);
  }
  return { replaced, merged };
}

/** Call after mj_forward and before the first render. */
export function instanceStaticMeshes(
  model: MjModel,
  data: MjData,
  bodies: Record<number, THREE.Object3D>,
  parent: THREE.Object3D,
  minCount = 2
): StaticInstances {
  const isStatic = staticBodies(model);
  const groups = new Map<string, THREE.Mesh[]>();
  const owner = new Map<THREE.Mesh, number>();
  for (let b = 1; b < model.nbody; b++) {
    const body = bodies[b];
    if (!isStatic[b] || !body?.visible) continue;
    getPosition(data.xpos, b, body.position);
    getQuaternion(data.xquat, b, body.quaternion);
    body.updateMatrixWorld(true);
    for (const child of body.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || Array.isArray(mesh.material)) continue;
      if (mesh.material.transparent || mesh.children.length) continue;
      const key = `${mesh.geometry.uuid}|${mesh.material.uuid}|${mesh.castShadow}`;
      const list = groups.get(key);
      if (list) list.push(mesh);
      else groups.set(key, [mesh]);
      owner.set(mesh, b);
    }
  }
  let saved = 0;
  const created: THREE.InstancedMesh[] = [];
  const slots = new Map<number, { mesh: THREE.Mesh; instanced: THREE.InstancedMesh; index: number }[]>();
  for (const meshes of groups.values()) {
    if (meshes.length < minCount) continue;
    const first = meshes[0];
    const instanced = new THREE.InstancedMesh(first.geometry, first.material, meshes.length);
    instanced.name = `instanced:${first.name}`;
    instanced.castShadow = first.castShadow;
    instanced.receiveShadow = first.receiveShadow;
    instanced.userData.instanceBodies = meshes.map((mesh) => owner.get(mesh)!);
    created.push(instanced);
    meshes.forEach((mesh, index) => {
      instanced.setMatrixAt(index, mesh.matrixWorld);
      mesh.removeFromParent();
      const b = owner.get(mesh)!;
      slots.set(b, [...(slots.get(b) ?? []), { mesh, instanced, index }]);
    });
    instanced.computeBoundingSphere();
    parent.add(instanced);
    saved += meshes.length - 1;
  }
  return {
    saved,
    meshes: created,
    release(b) {
      for (const { mesh, instanced, index } of slots.get(b) ?? []) {
        instanced.setMatrixAt(index, HIDDEN);
        instanced.instanceMatrix.needsUpdate = true;
        bodies[b].add(mesh);
      }
      slots.delete(b);
    },
  };
}
