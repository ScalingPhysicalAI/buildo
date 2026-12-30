import * as THREE from "three";

// Worker Buildos (packages/buildo-mujoco/scripts/workers.py): posed copies of
// the robot that aren't in the environment's physics. A second, robot-only
// MjModel -- humanoid_lod.xml, the robot with every mesh decimated to ~10% --
// does their forward kinematics, and each of its geoms is drawn as one
// InstancedMesh with an instance per worker, so a dozen workers cost the
// draw calls of one robot.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mujoco = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MjModel = any;

const SCENE_BASE_URL = "/mujoco/scene";
const LOD_FILE = "humanoid_lod.xml";
const WORKING_DIR = "/working";

export interface WorkerSpec {
  id: string;
  /** Mocap body carrying the worker's collider. */
  collider: string;
  /** Joint name -> qpos value; joints not listed stay at the robot's rest pose. */
  qpos: Record<string, number>;
}

export interface WorkerCrowd {
  object: THREE.Group;
  /** Re-runs kinematics and rewrites every instance matrix (after changing a worker's qpos). */
  update(): void;
  setPose(index: number, qpos: Record<string, number>): void;
  dispose(): void;
}

async function fetchBytes(path: string): Promise<Uint8Array> {
  const res = await fetch(`${SCENE_BASE_URL}/${path}`);
  if (!res.ok) throw new Error(`Failed to fetch ${path}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Writes humanoid_lod.xml and its meshes into MEMFS (beside the robot loadHumanoidModel wrote) and compiles it. */
async function loadLodModel(mujoco: Mujoco): Promise<MjModel> {
  const xml = new TextDecoder().decode(await fetchBytes(LOD_FILE));
  const meshes = Array.from(new Set([...xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"/g)].map((m) => m[1])));
  const dirs = new Set(meshes.map((p) => p.slice(0, p.lastIndexOf("/"))));
  for (const dir of dirs) if (!mujoco.FS.analyzePath(`${WORKING_DIR}/${dir}`).exists) mujoco.FS.mkdir(`${WORKING_DIR}/${dir}`);
  const files = await Promise.all(meshes.map((p) => fetchBytes(p)));
  meshes.forEach((p, i) => mujoco.FS.writeFile(`${WORKING_DIR}/${p}`, files[i]));
  mujoco.FS.writeFile(`${WORKING_DIR}/${LOD_FILE}`, xml);
  return mujoco.MjModel.mj_loadXML(`${WORKING_DIR}/${LOD_FILE}`);
}

/** One geometry per LOD mesh, swizzled into three.js's Y-up frame like buildSceneFromModel's. */
function meshGeometry(model: MjModel, meshID: number): THREE.BufferGeometry {
  const vadr = model.mesh_vertadr[meshID];
  const verts = model.mesh_vert.slice(vadr * 3, (vadr + model.mesh_vertnum[meshID]) * 3);
  for (let v = 0; v < verts.length; v += 3) {
    const y = verts[v + 1];
    verts[v + 1] = verts[v + 2];
    verts[v + 2] = -y;
  }
  const fadr = model.mesh_faceadr[meshID];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  geometry.setIndex(Array.from(model.mesh_face.subarray(fadr * 3, (fadr + model.mesh_facenum[meshID]) * 3) as Int32Array));
  geometry.computeVertexNormals();
  return geometry;
}

/** `sceneRoot` holds the main model's meshes, which carry `geomID` and `bodyID`
 * (loadHumanoidScene.ts); each worker geom borrows the material of the main robot's
 * matching geom. Geom ids differ between the models -- the environment's world-body
 * geoms come first in the main one -- so geoms are matched by body name and their
 * place within that body. */
export async function createWorkerCrowd(
  mujoco: Mujoco,
  mainModel: MjModel,
  specs: WorkerSpec[],
  sceneRoot: THREE.Object3D
): Promise<WorkerCrowd> {
  const model: MjModel = await loadLodModel(mujoco);
  const data = new mujoco.MjData(model);
  const OBJ_BODY = mujoco.mjtObj.mjOBJ_BODY.value;
  const qposAdr = (name: string) => {
    const j = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT.value, name);
    if (j < 0) throw new Error(`worker pose names unknown joint ${name}`);
    return model.jnt_qposadr[j];
  };
  const poses = specs.map((s) => Object.entries(s.qpos).map(([name, v]) => [qposAdr(name), v] as const));

  // LOD geom -> the main robot mesh it stands in for. The base plate is split into two
  // meshes there (black top, silver rest); the bigger one's material covers the whole part.
  const workerBodyOf = new Map<number, number>();
  const sourceOf = new Map<number, THREE.Mesh>();
  sceneRoot.traverse((o) => {
    const { geomID, bodyID } = o as { geomID?: number; bodyID?: number };
    if (!(o as THREE.Mesh).isMesh || geomID === undefined || bodyID === undefined || bodyID === 0) return;
    if (!workerBodyOf.has(bodyID)) {
      workerBodyOf.set(bodyID, mujoco.mj_name2id(model, OBJ_BODY, mujoco.mj_id2name(mainModel, OBJ_BODY, bodyID) ?? ""));
    }
    const wb = workerBodyOf.get(bodyID)!;
    if (wb <= 0) return;
    const g = model.body_geomadr[wb] + geomID - mainModel.body_geomadr[bodyID];
    const mesh = o as THREE.Mesh;
    const prev = sourceOf.get(g);
    if (!prev || (mesh.geometry.index?.count ?? 0) > (prev.geometry.index?.count ?? 0)) sourceOf.set(g, mesh);
  });

  const geometries = new Map<number, THREE.BufferGeometry>();
  const object = new THREE.Group();
  object.name = "Worker Buildos";
  const parts: { geom: number; mesh: THREE.InstancedMesh }[] = [];
  for (const [g, src] of sourceOf) {
    const meshID = model.geom_dataid[g];
    if (model.geom_type[g] !== mujoco.mjtGeom.mjGEOM_MESH.value || meshID < 0) continue;
    if (!geometries.has(meshID)) geometries.set(meshID, meshGeometry(model, meshID));
    const mesh = new THREE.InstancedMesh(geometries.get(meshID)!, src.material, specs.length);
    mesh.name = `worker:${src.name}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    object.add(mesh);
    parts.push({ geom: g, mesh });
  }

  const m = new THREE.Matrix4();
  const update = () => {
    for (let w = 0; w < specs.length; w++) {
      data.qpos.set(model.qpos0);
      for (const [adr, v] of poses[w]) data.qpos[adr] = v;
      mujoco.mj_kinematics(model, data);
      const p = data.geom_xpos;
      const r = data.geom_xmat;
      for (const { geom: g, mesh } of parts) {
        const k = g * 9;
        // three = S * mj with S = [[1,0,0],[0,0,1],[0,-1,0]]; rotation S R S^T.
        m.set(
          r[k], r[k + 2], -r[k + 1], p[g * 3],
          r[k + 6], r[k + 8], -r[k + 7], p[g * 3 + 2],
          -r[k + 3], -r[k + 5], r[k + 4], -p[g * 3 + 1],
          0, 0, 0, 1
        );
        mesh.setMatrixAt(w, m);
      }
    }
    for (const { mesh } of parts) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  };
  update();

  return {
    object,
    update,
    setPose(index, qpos) {
      poses[index] = Object.entries(qpos).map(([name, v]) => [qposAdr(name), v] as const);
    },
    dispose() {
      object.removeFromParent();
      for (const { mesh } of parts) mesh.dispose();
      for (const geometry of geometries.values()) geometry.dispose();
      data.delete?.();
      model.delete?.();
    },
  };
}
