"use client";

// WebGL robot for the teleoperation panel: the Humanoid CAD model
// (public/models/robot.bin, built by scripts/build-robot-model.py) with its
// arms posed by robot-ik.ts. The base and lift column stay fixed, facing the
// viewer; the upper body turns and leans on the waist (about the column's
// centre line); each arm is three rigid links (upper arm, forearm, hand)
// turning about the motor centres the CAD model has at the shoulder, elbow and
// wrist, and each finger and thumb three phalanges turning at their knuckles.
//
// robot.bin: "RBT1" | u32 jsonBytes | JSON | binary. JSON = { units: "cm",
// joints: { waist, "<side>.<shoulder|elbow|wrist>", "<side>.<finger>.<1|2|3>": [x, y, z] },
// links: [{ name: "torso" | "column" | "<side>.<upper|fore|hand>" | "<side>.<finger>.<1|2|3>",
// mat: the real robot's finish (see build-robot-model.py), pos: [offset, vertexCount],
// idx: [offset, count, 16|32] }] }. Model space: y up, the robot faces +z,
// its own left arm on +x.

import type * as T from "three";

import { withBase } from "@/lib/base-path";

import { type ArmFrames, type ArmSide, FINGER_NAMES, matToQuat } from "./robot-ik";

type Three = typeof import("three");
export type RobotView = "front" | "angled" | "side";

type Finish = "silver" | "black" | "gloss" | "acrylic";

interface RobotFile {
  units: "cm";
  joints: Record<string, [number, number, number]>;
  /** A link may come as one mesh per finish. */
  links: { name: string; mat: Finish; pos: [number, number]; idx: [number, number, 16 | 32] }[];
}

const SIDES: ArmSide[] = ["left", "right"];
/** Camera positions (metres, around the upper body). */
const CAMERA: Record<RobotView, [number, number, number]> = {
  front: [0, 1.4, 2.4],
  angled: [1.25, 1.5, 2.0],
  side: [2.4, 1.4, 0],
};
// Upper body to raised hands (~0.6 to 1.9 m).
const TARGET: [number, number, number] = [0, 1.22, 0];

let robotFile: Promise<{ meta: RobotFile; blob: ArrayBuffer; base: number }> | null = null;
function loadRobotFile() {
  robotFile ??= fetch(withBase("/models/robot.bin"))
    .then((r) => {
      if (!r.ok) throw new Error(`robot model: ${r.status}`);
      return r.arrayBuffer();
    })
    .then((buf) => {
      if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== "RBT1") throw new Error("robot model: bad file");
      const n = new DataView(buf).getUint32(4, true);
      const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))) as RobotFile;
      return { meta, blob: buf, base: 8 + n };
    })
    .catch((e) => {
      robotFile = null;
      throw e;
    });
  return robotFile;
}

interface Arm {
  shoulder: T.Group;
  elbow: T.Group;
  wrist: T.Group;
  /** Per finger (FINGER_NAMES order), its three knuckles, base first. */
  knuckles: T.Group[][];
}

/** Pose of the robot at one moment (robot-ik): waist turn and lean, arm links, finger knuckles. */
export interface RobotPose {
  waist: number;
  lean: number;
  arms: Record<ArmSide, ArmFrames>;
  /** Per side, per finger, the three knuckle rotations (row-major 3x3); null = straight. */
  fingers: Record<ArmSide, (number[][] | null)[]>;
}

export class Robot3D {
  private disposed = false;
  private arms = {} as Record<ArmSide, Arm>;
  private waist!: T.Group;
  private grid!: T.GridHelper;
  private readonly qa: T.Quaternion;
  private readonly qb: T.Quaternion;

  private constructor(
    private readonly THREE: Three,
    private readonly renderer: T.WebGLRenderer,
    private readonly scene: T.Scene,
    private readonly camera: T.PerspectiveCamera,
    private readonly controls: { update: () => boolean; dispose: () => void; target: T.Vector3; addEventListener: (t: "change", f: () => void) => void }
  ) {
    this.qa = new THREE.Quaternion();
    this.qb = new THREE.Quaternion();
  }

  static async create(canvas: HTMLCanvasElement, colors: { stage: string; grid: string }): Promise<Robot3D> {
    const [THREE, { OrbitControls }, file] = await Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js"), loadRobotFile()]);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.minDistance = 0.6;
    controls.maxDistance = 6;
    const r = new Robot3D(THREE, renderer, scene, camera, controls);
    r.build(file, colors);
    controls.addEventListener("change", () => r.render());
    return r;
  }

  private build({ meta, blob, base }: { meta: RobotFile; blob: ArrayBuffer; base: number }, colors: { stage: string; grid: string }) {
    const THREE = this.THREE;
    const k = 0.01; // cm -> m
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

    // The real robot's finishes.
    const finishes: Record<Finish, T.Material> = {
      silver: new THREE.MeshStandardMaterial({ color: 0xc4c9d0, roughness: 0.32, metalness: 0.35, flatShading: true }),
      black: new THREE.MeshStandardMaterial({ color: 0x1d1e21, roughness: 0.78, metalness: 0.05, flatShading: true }),
      acrylic: new THREE.MeshStandardMaterial({ color: 0x18191c, roughness: 0.3, metalness: 0.1, flatShading: true }),
      gloss: new THREE.MeshPhysicalMaterial({ color: 0x0c0d0f, roughness: 0.18, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.06, flatShading: true }),
    };
    const geometry = (l: RobotFile["links"][number]) => {
      const g = new THREE.BufferGeometry();
      const src = new Float32Array(blob, base + l.pos[0], l.pos[1] * 3);
      const pos = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) pos[i] = src[i] * k;
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const idx = l.idx[2] === 16 ? new Uint16Array(blob, base + l.idx[0], l.idx[1]) : new Uint32Array(blob, base + l.idx[0], l.idx[1]);
      g.setIndex(new THREE.BufferAttribute(l.idx[2] === 16 ? new Uint16Array(idx) : new Uint32Array(idx), 1));
      g.computeVertexNormals();
      return g;
    };
    /** A link's meshes, one per finish, positioned so `origin` (model space) sits at its group's origin. */
    const meshes = (name: string, origin: T.Vector3 | null = null) =>
      meta.links
        .filter((l) => l.name === name)
        .map((l) => {
          const m = new THREE.Mesh(geometry(l), finishes[l.mat] ?? finishes.black);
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

    this.grid = new THREE.GridHelper(3, 30, colors.grid, colors.grid);
    this.scene.add(this.grid);
    this.setColors(colors);
  }

  setColors(c: { stage: string; grid: string }) {
    this.renderer.setClearColor(new this.THREE.Color(c.stage || "#171512"));
    (this.grid.material as T.LineBasicMaterial).color = new this.THREE.Color(c.grid || "#26231d");
    this.render();
  }

  setView(v: RobotView) {
    this.camera.position.set(...CAMERA[v]);
    this.controls.target.set(...TARGET);
    this.camera.lookAt(...TARGET);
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

  /** Pose the robot (link orientations relative to the model's rest pose, arms in the upper body's frame). */
  pose(p: RobotPose) {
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
      a.knuckles.forEach((chain, k) => {
        const j = p.fingers[side]?.[k];
        chain.forEach((g, i) => {
          if (!j) g.quaternion.identity();
          else {
            const [w, x, y, z] = matToQuat(j[i]);
            g.quaternion.set(x, y, z, w).normalize();
          }
        });
      });
    }
    this.render();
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
  }
}
