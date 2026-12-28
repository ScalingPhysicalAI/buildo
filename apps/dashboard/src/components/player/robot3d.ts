"use client";

// WebGL robot for the teleoperation panel, either of two robots posed from
// the same solved motion (robot-motion.ts):
//   - Starforge O1: the Humanoid CAD model (public/models/robot.bin, built by
//     scripts/build-robot-model.py). The base and lift column stay fixed,
//     facing the viewer; the upper body turns and leans on the waist (about
//     the column's centre line); each arm is three rigid links (upper arm,
//     forearm, hand) turning about the motor centres the CAD model has at the
//     shoulder, elbow and wrist, and each finger and thumb three phalanges
//     turning at their knuckles.
//   - Unitree G1 with Inspire five-finger hands (public/models/g1.bin, built
//     by scripts/build-g1-model.py from Unitree's URDF): built joint by joint
//     from Unitree's own joint data, its joints set by robot-g1.ts. It stands
//     on its feet facing the viewer; only the waist, arms and hands move.
//
// robot.bin: "RBT1" | u32 jsonBytes | JSON | binary. JSON = { units: "cm",
// joints: { waist, "<side>.<shoulder|elbow|wrist>", "<side>.<finger>.<1|2|3>": [x, y, z] },
// links: [{ name: "torso" | "column" | "<side>.<upper|fore|hand>" | "<side>.<finger>.<1|2|3>",
// mat: the real robot's finish (see build-robot-model.py), pos: [offset, vertexCount],
// idx: [offset, count, 16|32] }] }. Model space: y up, the robot faces +z,
// its own left arm on +x.

import type * as T from "three";

import { withBase } from "@/lib/base-path";

import { G1Retarget, type G1File, parseG1, rpyMat } from "./robot-g1";
import { type ArmSide, FINGER_NAMES, fingerAngles, fingerJoints, G1_REACH, matToQuat, O1_REACH, type ReachBody } from "./robot-ik";
import type { Moment } from "./robot-motion";

type Three = typeof import("three");
export type RobotView = "front" | "angled" | "side";
export type RobotModel = "o1" | "g1";

type Finish = "silver" | "black" | "gloss" | "acrylic";

interface RobotFile {
  units: "cm";
  joints: Record<string, [number, number, number]>;
  /** A link may come as one mesh per finish. */
  links: { name: string; mat: Finish; pos: [number, number]; idx: [number, number, 16 | 32] }[];
}

const SIDES: ArmSide[] = ["left", "right"];
/** Camera positions and target (metres), around each robot's upper body and reach. */
const CAMERA: Record<RobotModel, { target: [number, number, number] } & Record<RobotView, [number, number, number]>> = {
  // Upper body to raised hands (~0.6 to 1.9 m).
  o1: { target: [0, 1.22, 0], front: [0, 1.4, 2.4], angled: [1.25, 1.5, 2.0], side: [2.4, 1.4, 0] },
  // The G1 is 1.32 m tall (shoulders at ~1.08 m): the whole robot, feet to raised hands.
  g1: { target: [0, 0.8, 0], front: [0, 0.95, 2.6], angled: [1.35, 1.1, 2.15], side: [2.6, 0.95, 0] },
};

const files = new Map<RobotModel, Promise<ArrayBuffer>>();
function loadFile(model: RobotModel) {
  let f = files.get(model);
  if (!f) {
    f = fetch(withBase(model === "g1" ? "/models/g1.bin" : "/models/robot.bin")).then((r) => {
      if (!r.ok) throw new Error(`robot model: ${r.status}`);
      return r.arrayBuffer();
    });
    f.catch(() => files.delete(model));
    files.set(model, f);
  }
  return f;
}

function parseO1(buf: ArrayBuffer): { meta: RobotFile; base: number } {
  if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== "RBT1") throw new Error("robot model: bad file");
  const n = new DataView(buf).getUint32(4, true);
  return { meta: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))) as RobotFile, base: 8 + n };
}

interface Arm {
  shoulder: T.Group;
  elbow: T.Group;
  wrist: T.Group;
  /** Per finger (FINGER_NAMES order), its three knuckles, base first. */
  knuckles: T.Group[][];
}

/** A G1 joint in the scene: the group it turns, its axis, and the joints that follow it. */
interface G1SceneJoint {
  group: T.Group;
  axis: T.Vector3;
  followers: { j: G1SceneJoint; mul: number; off: number }[];
}

export class Robot3D {
  private disposed = false;
  private arms = {} as Record<ArmSide, Arm>;
  private waist!: T.Group;
  private grid!: T.GridHelper;
  private g1: { retarget: G1Retarget; joints: Map<string, G1SceneJoint> } | null = null;
  private readonly qa: T.Quaternion;
  private readonly qb: T.Quaternion;

  private constructor(
    readonly model: RobotModel,
    private readonly THREE: Three,
    private readonly renderer: T.WebGLRenderer,
    private readonly scene: T.Scene,
    private readonly camera: T.PerspectiveCamera,
    private readonly controls: { update: () => boolean; dispose: () => void; target: T.Vector3; addEventListener: (t: "change", f: () => void) => void }
  ) {
    this.qa = new THREE.Quaternion();
    this.qb = new THREE.Quaternion();
  }

  static async create(canvas: HTMLCanvasElement, colors: { stage: string; grid: string }, model: RobotModel): Promise<Robot3D> {
    const [THREE, { OrbitControls }, buf] = await Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js"), loadFile(model)]);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.minDistance = 0.6;
    controls.maxDistance = 6;
    const r = new Robot3D(model, THREE, renderer, scene, camera, controls);
    r.lights();
    if (model === "g1") r.buildG1(buf);
    else r.buildO1(buf);
    r.grid = new THREE.GridHelper(3, 30, colors.grid, colors.grid);
    scene.add(r.grid);
    r.setColors(colors);
    controls.addEventListener("change", () => r.render());
    return r;
  }

  /** How the arm motion places this robot's wrists (its proportions; for the G1, its own body). */
  reachBody(): ReachBody {
    const g1 = this.g1;
    if (!g1) return O1_REACH;
    return {
      ...G1_REACH,
      clear: (side, frames, waist, lean) => g1.retarget.clearOf(side, frames, waist, lean),
      joints: (side, frames, waist, lean, prev) => g1.retarget.arm(side, frames, waist, lean, prev),
    };
  }

  private lights() {
    const THREE = this.THREE;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(1.2, 2.5, 2);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(-1.5, 0.5, -1);
    this.scene.add(fill);
    // Rim light from behind: outlines the black parts against the dark stage.
    const rim = new THREE.DirectionalLight(0xdfe6ff, 1.4);
    rim.position.set(-0.8, 1.6, -2.2);
    this.scene.add(rim);
  }

  /** Indexed mesh geometry from a model file's float32 positions and 16/32-bit indices (scaled by k). */
  private geometry(blob: ArrayBuffer, base: number, pos: [number, number], idx: [number, number, 16 | 32], k: number) {
    const THREE = this.THREE;
    const g = new THREE.BufferGeometry();
    const src = new Float32Array(blob, base + pos[0], pos[1] * 3);
    const p = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) p[i] = src[i] * k;
    g.setAttribute("position", new THREE.BufferAttribute(p, 3));
    const ix = idx[2] === 16 ? new Uint16Array(blob, base + idx[0], idx[1]) : new Uint32Array(blob, base + idx[0], idx[1]);
    g.setIndex(new THREE.BufferAttribute(idx[2] === 16 ? new Uint16Array(ix) : new Uint32Array(ix), 1));
    g.computeVertexNormals();
    return g;
  }

  private buildO1(blob: ArrayBuffer) {
    const THREE = this.THREE;
    const { meta, base } = parseO1(blob);
    const k = 0.01; // cm -> m
    // The real robot's finishes.
    const finishes: Record<Finish, T.Material> = {
      silver: new THREE.MeshStandardMaterial({ color: 0xc4c9d0, roughness: 0.32, metalness: 0.35, flatShading: true }),
      black: new THREE.MeshStandardMaterial({ color: 0x1d1e21, roughness: 0.78, metalness: 0.05, flatShading: true }),
      acrylic: new THREE.MeshStandardMaterial({ color: 0x18191c, roughness: 0.3, metalness: 0.1, flatShading: true }),
      gloss: new THREE.MeshPhysicalMaterial({ color: 0x0c0d0f, roughness: 0.18, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.06, flatShading: true }),
    };
    /** A link's meshes, one per finish, positioned so `origin` (model space) sits at its group's origin. */
    const meshes = (name: string, origin: T.Vector3 | null = null) =>
      meta.links
        .filter((l) => l.name === name)
        .map((l) => {
          const m = new THREE.Mesh(this.geometry(blob, base, l.pos, l.idx, k), finishes[l.mat] ?? finishes.black);
          if (origin) m.position.copy(origin).negate();
          return m;
        });
    const J = (name: string) => new THREE.Vector3(...meta.joints[name]).multiplyScalar(k);

    // Centre the robot on the origin, standing on the floor (y = 0).
    const column = meshes("column");
    const torso = meshes("torso");
    if (!column.length || !torso.length || !meta.joints.waist) throw new Error("robot model: missing body parts");
    const box = new THREE.Box3();
    for (const m of column) box.expandByObject(m);
    const root = new THREE.Group();
    root.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
    root.add(...column);
    this.scene.add(root);

    // Upper body: turns about the waist (a vertical axis through the column).
    const Wst = J("waist");
    this.waist = new THREE.Group();
    this.waist.position.copy(Wst);
    root.add(this.waist);
    const upperBody = new THREE.Group();
    upperBody.position.copy(Wst).negate(); // children below are in model space
    this.waist.add(upperBody);
    upperBody.add(...torso);

    for (const side of SIDES) {
      const S = J(`${side}.shoulder`);
      const E = J(`${side}.elbow`);
      const W = J(`${side}.wrist`);
      const shoulder = new THREE.Group();
      shoulder.position.copy(S);
      const elbow = new THREE.Group();
      elbow.position.copy(E).sub(S);
      const wrist = new THREE.Group();
      wrist.position.copy(W).sub(E);
      shoulder.add(elbow);
      elbow.add(wrist);
      const part = (name: string, parent: T.Group, origin: T.Vector3) => {
        const ms = meshes(`${side}.${name}`, origin);
        if (ms.length) parent.add(...ms);
      };
      part("upper", shoulder, S);
      part("fore", elbow, E);
      part("hand", wrist, W);
      // Fingers: a chain of three knuckles each, from the wrist.
      const knuckles = FINGER_NAMES.map((finger) => {
        let parent = wrist;
        let origin = W;
        return [1, 2, 3].map((k) => {
          const P = J(`${side}.${finger}.${k}`);
          const g = new THREE.Group();
          g.position.copy(P).sub(origin);
          parent.add(g);
          part(`${finger}.${k}`, g, P);
          parent = g;
          origin = P;
          return g;
        });
      });
      upperBody.add(shoulder);
      this.arms[side] = { shoulder, elbow, wrist, knuckles };
    }
  }

  /** The G1: one group per URDF joint (its fixed origin, then its rotation), meshes in each link's frame. */
  private buildG1(blob: ArrayBuffer) {
    const THREE = this.THREE;
    const { meta, base } = parseG1(blob);
    const retarget = new G1Retarget(meta);
    // Unitree's two finishes: white shell, dark grey joints and hands (smooth: the G1's shell is curved).
    const finishes: Record<G1File["links"][number]["mat"], T.Material> = {
      white: new THREE.MeshStandardMaterial({ color: 0xc4c8ce, roughness: 0.5, metalness: 0.05 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.6, metalness: 0.15 }),
    };
    const linkGroups = new Map<string, T.Group>();
    const root = new THREE.Group();
    linkGroups.set(meta.root, root);
    const joints = new Map<string, G1SceneJoint>();
    // URDF order lists parents before children.
    for (const j of meta.joints) {
      const parent = linkGroups.get(j.parent);
      if (!parent) throw new Error(`G1 model: ${j.name} before its parent`);
      const origin = new THREE.Group();
      origin.position.set(...j.xyz);
      const R = rpyMat(j.rpy);
      origin.quaternion.setFromRotationMatrix(new THREE.Matrix4().set(R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, 0, 0, 1));
      const turn = new THREE.Group();
      origin.add(turn);
      parent.add(origin);
      linkGroups.set(j.child, turn);
      if (j.type === "revolute") joints.set(j.name, { group: turn, axis: new THREE.Vector3(...j.axis!).normalize(), followers: [] });
    }
    for (const j of meta.joints) {
      if (!j.mimic) continue;
      const lead = joints.get(j.mimic[0]);
      const me = joints.get(j.name);
      if (lead && me) lead.followers.push({ j: me, mul: j.mimic[1], off: j.mimic[2] });
    }
    for (const l of meta.links) linkGroups.get(l.name)?.add(new THREE.Mesh(this.geometry(blob, base, l.pos, l.idx, 1), finishes[l.mat]));

    // URDF (x forward, y left, z up) -> scene (y up, facing +z towards the viewer, its left on +x); feet on the floor.
    const scene = new THREE.Group();
    scene.quaternion.setFromRotationMatrix(new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1));
    scene.add(root);
    this.scene.add(scene);
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    scene.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
    this.g1 = { retarget, joints };
  }

  setColors(c: { stage: string; grid: string }) {
    this.renderer.setClearColor(new this.THREE.Color(c.stage || "#171512"));
    (this.grid.material as T.LineBasicMaterial).color = new this.THREE.Color(c.grid || "#26231d");
    this.render();
  }

  setView(v: RobotView) {
    const c = CAMERA[this.model];
    this.camera.position.set(...c[v]);
    this.controls.target.set(...c.target);
    this.camera.lookAt(...c.target);
    this.controls.update();
    this.render();
  }

  resize(w: number, h: number) {
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** Pose the robot for one moment of the solved motion. */
  pose(m: Moment) {
    if (this.g1) this.poseG1(m);
    else this.poseO1(m);
    this.render();
  }

  private poseG1(m: Moment) {
    const { retarget, joints } = this.g1!;
    const fingers = { left: [], right: [] } as Record<ArmSide, (number[] | null)[]>;
    for (const side of SIDES) fingers[side] = m.rotations[side] ? fingerAngles(side, m.rotations[side]!) : [];
    const q = retarget.pose({ waist: m.waist, lean: m.lean, arms: m.arms, joints: m.joints, fingers });
    const set = (j: G1SceneJoint, v: number) => {
      j.group.quaternion.setFromAxisAngle(j.axis, v);
      for (const f of j.followers) set(f.j, v * f.mul + f.off);
    };
    for (const [name, v] of Object.entries(q)) {
      const j = joints.get(name);
      if (j) set(j, v);
    }
  }

  /** Link orientations relative to the model's rest pose, arms in the upper body's frame. */
  private poseO1(p: Moment) {
    this.waist.rotation.set(p.lean, p.waist, 0, "YXZ");
    const set = (g: T.Group, parent: T.Quaternion | null, world: number[], out: T.Quaternion) => {
      const [w, x, y, z] = matToQuat(world);
      out.set(x, y, z, w).normalize();
      // Local = parent's rotation^-1 * this link's rotation (both in the upper body's frame).
      g.quaternion.copy(parent ? parent.clone().invert().multiply(out) : out);
    };
    for (const side of SIDES) {
      const a = this.arms[side];
      const f = p.arms[side];
      if (!a || !f) continue;
      set(a.shoulder, null, f.upper, this.qa);
      set(a.elbow, this.qa, f.fore, this.qb);
      set(a.wrist, this.qb, f.hand, this.qa);
      const fingers = p.rotations[side] ? fingerJoints(side, p.rotations[side]!) : [];
      a.knuckles.forEach((chain, k) => {
        const j = fingers[k];
        chain.forEach((g, i) => {
          if (!j) g.quaternion.identity();
          else {
            const [w, x, y, z] = matToQuat(j[i]);
            g.quaternion.set(x, y, z, w).normalize();
          }
        });
      });
    }
  }

  render() {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    this.controls.dispose();
    this.scene.traverse((o) => {
      const m = o as T.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as T.Material | T.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
