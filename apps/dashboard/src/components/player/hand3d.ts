"use client";

// WebGL glove for recorded glove data: our own glove's 3D design
// (public/models/glove.bin, built from the CAD model) posed by its 12 IMUs.
// The glove shell is skinned to a hand skeleton derived from the design
// itself; its IMU housings, IMU chips and FSR pads are rigid parts riding on
// the finger segment they sit on. FSR pads are coloured by pressure, IMU
// chips are cyan while that IMU is sending, grey when absent.
//
// Pose maths is the same as the 2D hand (hand.ts rotations()): each IMU gives
// a rotation from its calibrated rest pose, in view space (y up, palm down,
// fingers towards -z). A bone's world orientation = that rotation x its own
// rest orientation; bones are set root to tip so children follow parents.
//
// glove.bin: "GLV1" | u32 jsonBytes | JSON | binary. JSON = { units: "cm",
// side: "left" (the CAD model is a left glove), bones: [{ name, parent, pos }], meshes: [{ kind: "shell" |
// "hardware" | "pad" | "chip", bone?, slot?, finger?, channel?, pos: [offset,
// count], idx: [offset, count, 16|32], skin?: [offset] }] }. The other hand is
// the same glove mirrored.

import type * as T from "three";

import { withBase } from "@/lib/base-path";

import { heatColor } from "./glove-data";

type Three = typeof import("three");
export type Quat = [number, number, number, number]; // w, x, y, z
export type Facing = "back" | "palm" | "side";

const PALM_SLOT = 10;
const WRIST_SLOT = 11;
const FINGERS = ["thumb", "index-finger", "middle-finger", "ring-finger", "pinky-finger"] as const;
/** The three segments of each finger, base to tip (thumb: metacarpal, proximal, distal). */
const SEGMENTS: string[][] = FINGERS.map((f) =>
  f === "thumb" ? ["thumb-metacarpal", "thumb-phalanx-proximal", "thumb-phalanx-distal"] : [`${f}-phalanx-proximal`, `${f}-phalanx-intermediate`, `${f}-phalanx-distal`]
);

const IMU_ON = 0x4cc38a; // --ok
const IMU_OFF = 0x5a6068; // matches the legend swatch
const SHELL = 0x7d8691;
const HARDWARE = 0x2c3036;
const PAD_IDLE = 0x50555c;

/**
 * Where each of a fingertip's 6 FSR inputs sits, as traced from the glove PCB
 * (glasses/tools/dashboard.html, "Force-sensor map"): seen from the palm with
 * the finger pointing up, [along the finger, across (+ = right)] in cm from the
 * centre of the fingertip pads. ch0 middle, ch1 lower left,
 * ch2 upper left, ch3 top, ch4 lower right, ch5 upper right. The thumb board's
 * two sides are swapped (ch1 <-> ch4, ch2 <-> ch5).
 */
const FSR_STAR: [number, number][] = [
  [-0.22, 0],
  [-0.46, -0.75],
  [0.27, -0.8],
  [0.6, 0],
  [-0.46, 0.75],
  [0.27, 0.8],
];
const THUMB_SWAP = [0, 4, 5, 3, 1, 2];

/** Centre of a part (bounding sphere), in the model's rest space. */
function centreOf(g: T.BufferGeometry): T.Vector3 | null {
  g.computeBoundingSphere();
  return g.boundingSphere ? g.boundingSphere.center.clone() : null;
}

const CAMERA: Record<Facing, [number, number, number]> = {
  back: [0.2, 0.3, 0.3],
  palm: [0.1, -0.3, 0.14],
  side: [0.42, 0.06, 0.02],
};

interface GloveFile {
  units: "cm";
  side: "left" | "right";
  bones: { name: string; parent: string | null; pos: [number, number, number] }[];
  meshes: {
    kind: "shell" | "hardware" | "pad" | "chip";
    bone?: string;
    slot?: number;
    finger?: number;
    channel?: number;
    pos: [number, number];
    idx: [number, number, 16 | 32];
    skin?: [number];
  }[];
}

/** Model files are fetched once per page and shared by both hands. */
let gloveFile: Promise<{ meta: GloveFile; blob: ArrayBuffer; base: number }> | null = null;
function loadGloveFile() {
  gloveFile ??= fetch(withBase("/models/glove.bin"))
    .then((r) => {
      if (!r.ok) throw new Error(`glove model: ${r.status}`);
      return r.arrayBuffer();
    })
    .then((buf) => {
      const dv = new DataView(buf);
      if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== "GLV1") throw new Error("glove model: bad file");
      const n = dv.getUint32(4, true);
      const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))) as GloveFile;
      return { meta, blob: buf, base: 8 + n };
    })
    .catch((e) => {
      gloveFile = null;
      throw e;
    });
  return gloveFile;
}

export class Hand3D {
  private disposed = false;
  private bones = new Map<string, T.Bone>();
  private rest = new Map<string, T.Quaternion>();
  private pads: { finger: number; channels: number[]; mat: T.MeshStandardMaterial; bone: string; centre: T.Vector3 | null }[] = [];
  private imus: T.MeshStandardMaterial[] = []; // [slot]
  private readonly tmpQ: T.Quaternion;
  private grid!: T.GridHelper;

  private constructor(
    private readonly THREE: Three,
    private readonly renderer: T.WebGLRenderer,
    private readonly scene: T.Scene,
    private readonly camera: T.PerspectiveCamera,
    private readonly controls: { update: () => boolean; dispose: () => void; target: T.Vector3; addEventListener: (t: "change", f: () => void) => void },
    readonly side: "left" | "right"
  ) {
    this.tmpQ = new THREE.Quaternion();
  }

  static async create(canvas: HTMLCanvasElement, side: "left" | "right", colors: { stage: string; grid: string }): Promise<Hand3D> {
    const [THREE, { OrbitControls }, file] = await Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js"), loadGloveFile()]);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 10);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.minDistance = 0.12;
    controls.maxDistance = 1.2;
    const h = new Hand3D(THREE, renderer, scene, camera, controls, side);
    h.build(file, colors);
    controls.addEventListener("change", () => h.render());
    return h;
  }

  /** Bones + skinned shell + rigid parts, in metres, mirrored for the left hand. */
  private buildModel({ meta, blob, base }: { meta: GloveFile; blob: ArrayBuffer; base: number }): { root: T.Object3D; shell: T.SkinnedMesh } {
    const THREE = this.THREE;
    const k = 0.01; // cm -> m
    const mx = this.side === meta.side ? 1 : -1; // mirror for the other hand
    const world = new Map<string, T.Vector3>();
    const order: T.Bone[] = [];
    for (const b of meta.bones) {
      const bone = new THREE.Bone();
      bone.name = b.name;
      const p = new THREE.Vector3(b.pos[0] * k * mx, b.pos[1] * k, b.pos[2] * k);
      world.set(b.name, p);
      if (b.parent) {
        bone.position.copy(p).sub(world.get(b.parent)!);
        this.bones.get(b.parent)!.add(bone);
      } else bone.position.copy(p);
      this.bones.set(b.name, bone);
      order.push(bone);
    }
    const root = order[0];

    const geometry = (m: GloveFile["meshes"][number]) => {
      const src = new Float32Array(blob, base + m.pos[0], m.pos[1] * 3);
      const pos = new Float32Array(src.length);
      for (let i = 0; i < src.length; i += 3) {
        pos[i] = src[i] * k * mx;
        pos[i + 1] = src[i + 1] * k;
        pos[i + 2] = src[i + 2] * k;
      }
      const raw = m.idx[2] === 16 ? new Uint16Array(blob, base + m.idx[0], m.idx[1]) : new Uint32Array(blob, base + m.idx[0], m.idx[1]);
      const idx = m.idx[2] === 16 ? new Uint16Array(raw) : new Uint32Array(raw);
      if (mx < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; // mirrored: keep faces outward
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      return g;
    };

    // Skinned shell.
    const sm = meta.meshes.find((m) => m.kind === "shell")!;
    const g = geometry(sm);
    const skin = new Uint8Array(blob, base + sm.skin![0], sm.pos[1] * 8);
    const si = new Uint16Array(sm.pos[1] * 4);
    const sw = new Float32Array(sm.pos[1] * 4);
    for (let i = 0; i < sm.pos[1]; i++)
      for (let j = 0; j < 4; j++) {
        si[i * 4 + j] = skin[i * 8 + j];
        sw[i * 4 + j] = skin[i * 8 + 4 + j] / 255;
      }
    g.setAttribute("skinIndex", new THREE.BufferAttribute(si, 4));
    g.setAttribute("skinWeight", new THREE.BufferAttribute(sw, 4));
    g.computeVertexNormals();
    const shell = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial({ color: SHELL, roughness: 0.85, metalness: 0.02 }));
    shell.add(root);
    shell.updateMatrixWorld(true);
    shell.bind(new THREE.Skeleton(order));

    // Rigid parts ride on their bone (bones aren't rotated at rest, so the
    // part's offset is just minus the bone's position).
    const hardware = new THREE.MeshStandardMaterial({ color: HARDWARE, roughness: 0.55, metalness: 0.25, flatShading: true });
    for (const m of meta.meshes) {
      if (m.kind === "shell" || !m.bone) continue;
      const geo = geometry(m);
      geo.computeVertexNormals();
      let mat: T.MeshStandardMaterial = hardware;
      if (m.kind === "pad") {
        mat = new THREE.MeshStandardMaterial({ color: PAD_IDLE, roughness: 0.6 });
        // Lit by the fingertip FSRs it stands for (see mapFsrPads); the rest stay grey.
        this.pads.push({ finger: m.finger!, channels: [], mat, bone: m.bone, centre: centreOf(geo) });
      } else if (m.kind === "chip") {
        // One material per IMU slot, shared by its board and top plate.
        mat = this.imus[m.slot!] ??= new THREE.MeshStandardMaterial({ color: IMU_OFF, roughness: 0.4, emissive: 0x000000 });
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(world.get(m.bone)!).negate();
      this.bones.get(m.bone)!.add(mesh);
    }
    this.mapFsrPads(world);
    return { root: shell, shell };
  }

  /**
   * Links each fingertip FSR channel to the model's own pad where the glove PCB
   * puts that sensor (FSR_STAR): the fingertip pads are placed in a frame
   * measured from the model (along = distal joint -> tip, n = towards the pads,
   * right = screen-right looking at the palm), then channels and pads are
   * matched one to one by the closest overall fit. A finger with fewer than 6
   * pads lights its nearest pad for the spare channel too.
   */
  private mapFsrPads(world: Map<string, T.Vector3>) {
    FINGERS.forEach((f, fi) => {
      const D = world.get(SEGMENTS[fi][2]);
      const E = world.get(`${f}-tip`);
      const tip = this.pads.filter((p) => p.finger === fi && p.bone === SEGMENTS[fi][2] && p.centre);
      if (!D || !E || !tip.length) return;
      const a = E.clone().sub(D).normalize();
      const C = tip.reduce((acc, p) => acc.add(p.centre!), E.clone().multiplyScalar(0)).divideScalar(tip.length);
      const rel = C.clone().sub(D);
      const nrm = rel.clone().sub(a.clone().multiplyScalar(rel.dot(a))).normalize();
      const right = nrm.clone().negate().cross(a).normalize();
      // Pads on the palm side, in cm in that frame.
      const pads = tip
        .filter((p) => p.centre!.clone().sub(D).dot(nrm) > 0.002)
        .map((p) => {
          const v = p.centre!.clone().sub(C);
          return { p, x: v.dot(a) * 100, y: v.dot(right) * 100 };
        });
      const target = (ch: number) => FSR_STAR[fi === 0 ? THUMB_SWAP[ch] : ch];
      const cost = (ch: number, k: number) => (target(ch)[0] - pads[k].x) ** 2 + (target(ch)[1] - pads[k].y) ** 2;
      // Best one-to-one match (at most 7 pads x 6 channels: brute force is instant).
      let best: number[] = [];
      let bestCost = Infinity;
      const pick: number[] = [];
      const used = new Set<number>();
      const go = (ch: number, sum: number) => {
        if (sum >= bestCost) return;
        if (ch === 6) {
          [best, bestCost] = [[...pick], sum];
          return;
        }
        let any = false;
        for (let k = 0; k < pads.length; k++) {
          if (used.has(k)) continue;
          any = true;
          used.add(k);
          pick.push(k);
          go(ch + 1, sum + cost(ch, k));
          pick.pop();
          used.delete(k);
        }
        if (!any || pads.length < 6) {
          pick.push(-1); // this channel gets no pad of its own
          go(ch + 1, sum + (any ? 4 : 0));
          pick.pop();
        }
      };
      go(0, 0);
      best.forEach((k, ch) => {
        if (k < 0) k = pads.reduce((b, _, j) => (cost(ch, j) < cost(ch, b) ? j : b), 0);
        if (pads[k]) pads[k].p.channels.push(ch);
      });
    });
  }


  private build(file: { meta: GloveFile; blob: ArrayBuffer; base: number }, colors: { stage: string; grid: string }) {
    const THREE = this.THREE;
    const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.7));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(0.3, 1, 0.6);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(-0.4, -0.6, -0.3);
    this.scene.add(fill);

    const { root: model, shell } = this.buildModel(file);

    // Turn the model into view space: fingers -z, index -> pinky +x (right) / -x (left), back of hand +y.
    const holder = new THREE.Group();
    holder.add(model);
    this.scene.add(holder);
    holder.updateMatrixWorld(true);
    const P = (n: string) => this.bones.get(n)!.getWorldPosition(V());
    const f = P("middle-finger-tip").sub(P("wrist")).normalize();
    const a = P("pinky-finger-phalanx-proximal").sub(P("index-finger-phalanx-proximal"));
    a.addScaledVector(f, -a.dot(f)).normalize();
    const b = this.side === "right" ? V().crossVectors(a, f) : V().crossVectors(f, a);
    const from = new THREE.Matrix4().makeBasis(f, a, b);
    const to = new THREE.Matrix4().makeBasis(V(0, 0, -1), V(this.side === "right" ? 1 : -1, 0, 0), V(0, 1, 0));
    holder.quaternion.setFromRotationMatrix(to.multiply(from.invert()));
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(shell);
    const center = box.getCenter(V());
    holder.position.sub(center);
    holder.updateMatrixWorld(true);

    this.grid = new THREE.GridHelper(0.7, 14, colors.grid, colors.grid);
    this.grid.position.y = box.min.y - center.y - 0.05;
    this.scene.add(this.grid);
    this.setColors(colors);

    // Rest orientation (world) of every bone we drive.
    for (const [name, bone] of this.bones) this.rest.set(name, bone.getWorldQuaternion(new THREE.Quaternion()));
  }

  setColors(c: { stage: string; grid: string }) {
    this.renderer.setClearColor(new this.THREE.Color(c.stage || "#171512"));
    const g = new this.THREE.Color(c.grid || "#26231d");
    (this.grid.material as T.LineBasicMaterial).color = g;
  }

  setFacing(f: Facing) {
    this.camera.position.set(...CAMERA[f]);
    this.controls.target.set(0, 0, 0);
    this.camera.lookAt(0, 0, 0);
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

  /**
   * Pose the hand. `R` = per-IMU rotation from rest in view space (null =
   * absent), `levels` = 0..1 pressure per finger x channel (null = no taxels
   * / finger absent), `present` = which IMUs are sending at this sample.
   */
  pose(R: (Quat | null)[], levels: (number[] | null)[] | null, present: boolean[]) {
    const THREE = this.THREE;
    const q = (r: Quat | null | undefined) => (r ? new THREE.Quaternion(r[1], r[2], r[3], r[0]) : null);
    const palm = q(R[PALM_SLOT]) ?? q(R[WRIST_SLOT]) ?? new THREE.Quaternion();
    const fore = q(R[WRIST_SLOT]) ?? palm;
    const set = (name: string, rot: T.Quaternion) => {
      const bone = this.bones.get(name);
      const rest = this.rest.get(name);
      if (!bone || !rest) return;
      const target = rot.clone().multiply(rest);
      const parentW = bone.parent ? bone.parent.getWorldQuaternion(this.tmpQ) : new THREE.Quaternion();
      bone.quaternion.copy(parentW.invert().multiply(target));
      bone.updateMatrixWorld(true);
    };
    set("forearm", fore);
    set("wrist", palm);
    FINGERS.forEach((f, k) => {
      const mid = q(R[2 * k]) ?? palm;
      const tip = q(R[2 * k + 1]) ?? mid;
      if (k > 0) set(`${f}-metacarpal`, palm);
      set(SEGMENTS[k][0], palm.clone().slerp(mid, 0.5));
      set(SEGMENTS[k][1], mid);
      set(SEGMENTS[k][2], tip);
    });

    // FSR pads: pressure colour (grey when off / that finger's board absent).
    for (const p of this.pads) {
      const lv = levels?.[p.finger];
      if (!lv || !p.channels.length) {
        p.mat.color.set(PAD_IDLE);
        p.mat.emissive.set(0x000000);
        continue;
      }
      p.mat.color.setStyle(heatColor(0.08 + 0.92 * Math.max(...p.channels.map((c) => lv[c] ?? 0))));
      p.mat.emissive.copy(p.mat.color).multiplyScalar(0.55); // glow: readable from any angle
    }
    // IMU chips: cyan while sending.
    this.imus.forEach((m, s) => {
      if (!m) return;
      m.color.set(present[s] ? IMU_ON : IMU_OFF);
      m.emissive.set(present[s] ? 0x0b4f5a : 0x000000);
    });
    this.render();
  }

  render() {
    if (this.disposed) return;
    // The floor only from above: seen from below it would cover the palm.
    this.grid.visible = this.camera.position.y > this.grid.position.y;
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
