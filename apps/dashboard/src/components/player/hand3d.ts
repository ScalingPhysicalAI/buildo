"use client";

// WebGL hand for recorded glove data: a rigged, skinned hand mesh (the
// MIT-licensed WebXR "generic hand", public/models/hands) drawn as a grey
// surface with its wireframe on top, posed by the glove's 12 IMUs, with the
// 30 FSR taxels on the palm side of the fingers (coloured by pressure) and a
// marker on every IMU (cyan = sending, grey = absent).
//
// Pose maths is the same as the 2D hand (hand.ts rotations()): each IMU gives
// a rotation from its calibrated rest pose, in view space (y up, palm down,
// fingers towards -z). A bone's world orientation = that rotation x its own
// rest orientation; bones are set root to tip so children follow parents.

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
const TIP = (k: number) => (k === 0 ? "thumb-tip" : `${FINGERS[k]}-tip`);
/** Taxel channel -> segment (two per phalanx, base to tip) and side. Same convention as hand.ts. */
const TAXEL_SEG = [0, 0, 1, 1, 2, 2];
const TAXEL_SIDE = [-1, 1, -1, 1, -1, 1];

const IMU_ON = 0x22d3ee;
const IMU_OFF = 0x4b5057;
const SKIN = 0x8e949c;

const CAMERA: Record<Facing, [number, number, number]> = {
  back: [0.2, 0.3, 0.3],
  palm: [0.1, -0.3, 0.14],
  side: [0.42, 0.06, 0.02],
};

export class Hand3D {
  private disposed = false;
  private bones = new Map<string, T.Bone>();
  private rest = new Map<string, T.Quaternion>();
  private taxels: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>[][] = []; // [finger][channel]
  private imus: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>[] = []; // [slot]
  private forearm!: T.Object3D;
  private forearmRest!: T.Quaternion;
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
    const [THREE, { GLTFLoader }, { OrbitControls }] = await Promise.all([
      import("three"),
      import("three/examples/jsm/loaders/GLTFLoader.js"),
      import("three/examples/jsm/controls/OrbitControls.js"),
    ]);
    const gltf = await new GLTFLoader().loadAsync(withBase(`/models/hands/${side}.glb`));
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 10);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.minDistance = 0.12;
    controls.maxDistance = 1.2;
    const h = new Hand3D(THREE, renderer, scene, camera, controls, side);
    h.build(gltf.scene, colors);
    controls.addEventListener("change", () => h.render());
    return h;
  }

  private build(model: T.Object3D, colors: { stage: string; grid: string }) {
    const THREE = this.THREE;
    const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.3, 1, 0.6);
    this.scene.add(sun);

    let mesh: T.SkinnedMesh | null = null;
    model.traverse((o) => {
      if ((o as T.Bone).isBone) this.bones.set(o.name, o as T.Bone);
      if ((o as T.SkinnedMesh).isSkinnedMesh) mesh = o as T.SkinnedMesh;
    });
    if (!mesh) throw new Error("hand model has no skinned mesh");
    const skin = mesh as T.SkinnedMesh;
    skin.material = new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.75, metalness: 0.05, flatShading: true });
    // Wireframe on top of the surface (shares the skeleton, so it deforms with it).
    const wire = new THREE.SkinnedMesh(skin.geometry, new THREE.MeshBasicMaterial({ color: 0xd7dce2, wireframe: true, transparent: true, opacity: 0.22 }));
    skin.parent!.add(wire);
    wire.position.copy(skin.position);
    wire.quaternion.copy(skin.quaternion);
    wire.scale.copy(skin.scale);
    wire.bind(skin.skeleton, skin.bindMatrix);

    // Turn the model into view space: fingers -z, index -> pinky +x (right) / -x (left), back of hand +y.
    const holder = new THREE.Group();
    holder.add(model);
    this.scene.add(holder);
    holder.updateMatrixWorld(true);
    const P = (n: string) => this.bones.get(n)!.getWorldPosition(V());
    const f = P("middle-finger-tip").sub(P("wrist")).normalize();
    const a = P("pinky-finger-metacarpal").sub(P("index-finger-metacarpal"));
    a.addScaledVector(f, -a.dot(f)).normalize();
    const b = this.side === "right" ? V().crossVectors(a, f) : V().crossVectors(f, a);
    const from = new THREE.Matrix4().makeBasis(f, a, b);
    const to = new THREE.Matrix4().makeBasis(V(0, 0, -1), V(this.side === "right" ? 1 : -1, 0, 0), V(0, 1, 0));
    holder.quaternion.setFromRotationMatrix(to.multiply(from.invert()));
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(skin);
    const center = box.getCenter(V());
    holder.position.sub(center);
    holder.updateMatrixWorld(true);

    this.grid = new THREE.GridHelper(0.7, 14, colors.grid, colors.grid);
    this.grid.position.y = box.min.y - center.y - 0.05;
    this.scene.add(this.grid);
    this.setColors(colors);

    // The WebXR hand's joints are all siblings (an XR runtime poses each one
    // directly). Chain them wrist -> metacarpal -> phalanges -> tip, so a joint
    // rotation carries everything beyond it, like a real finger. attach()
    // keeps each world transform, so the skin's bind pose is unchanged.
    const chain = (names: string[]) => names.slice(1).forEach((n, i) => this.bones.get(names[i])?.attach(this.bones.get(n)!));
    FINGERS.forEach((f, k) => chain(["wrist", ...(k === 0 ? [] : [`${f}-metacarpal`]), ...SEGMENTS[k], TIP(k)]));
    holder.updateMatrixWorld(true);

    // Rest orientation (world) of every bone we drive.
    for (const [name, bone] of this.bones) this.rest.set(name, bone.getWorldQuaternion(new THREE.Quaternion()));

    // Forearm (the glove's wrist IMU): a tapered cylinder back from the wrist.
    const wristPos = P("wrist");
    this.forearm = new THREE.Object3D();
    this.forearm.position.copy(wristPos);
    const armGeo = new THREE.CylinderGeometry(0.024, 0.02, 0.13, 14, 1, true);
    armGeo.rotateX(Math.PI / 2);
    armGeo.translate(0, 0, 0.07);
    const arm = new THREE.Mesh(armGeo, skin.material);
    arm.add(new THREE.Mesh(armGeo, new THREE.MeshBasicMaterial({ color: 0xd7dce2, wireframe: true, transparent: true, opacity: 0.18 })));
    this.forearm.add(arm);
    this.scene.add(this.forearm);
    this.forearmRest = this.forearm.quaternion.clone();

    // Skinned vertex positions (world) by dominant bone, for placing sensors on the surface.
    const byBone = new Map<string, T.Vector3[]>();
    const si = skin.geometry.getAttribute("skinIndex");
    const sw = skin.geometry.getAttribute("skinWeight");
    for (let i = 0; i < skin.geometry.getAttribute("position").count; i++) {
      let best = 0;
      for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
      const bone = skin.skeleton.bones[si.getComponent(i, best)];
      if (!bone) continue;
      const v = skin.getVertexPosition(i, V());
      skin.localToWorld(v);
      (byBone.get(bone.name) ?? byBone.set(bone.name, []).get(bone.name)!).push(v);
    }
    const palmCenter = P("middle-finger-metacarpal");
    const UP = V(0, 1, 0);

    /** Point on a segment's surface in direction n (from its vertices), plus its half-width across `lat`. */
    const surface = (name: string, child: string, n: T.Vector3) => {
      const verts = byBone.get(name) ?? [];
      const p0 = P(name);
      const axis = P(child).sub(p0).normalize();
      const nn = n.clone().addScaledVector(axis, -n.dot(axis)).normalize();
      const lat = V().crossVectors(axis, nn).normalize();
      // Only this segment's own surface: vertices between its two joints and
      // close to its axis (the skin weights also pull in palm / web vertices).
      const len = P(child).sub(p0).length();
      const along: number[] = [];
      const across: number[] = [];
      for (const v of verts) {
        const d = v.clone().sub(p0);
        const t = d.dot(axis);
        if (t < 0 || t > len) continue;
        const radial = d.clone().addScaledVector(axis, -t);
        if (radial.length() > 0.02) continue;
        along.push(radial.dot(nn));
        across.push(Math.abs(radial.dot(lat)));
      }
      const pct = (xs: number[], q: number, fb: number) => (xs.length ? xs.sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))] : fb);
      const mid = p0.clone().addScaledVector(axis, len / 2);
      return { c: mid, n: nn, lat, ext: Math.max(0.004, pct(along, 0.9, 0.007)), half: Math.max(0.004, pct(across, 0.85, 0.007)) };
    };

    const sphere = new THREE.SphereGeometry(1, 12, 8);
    const cube = new THREE.BoxGeometry(1, 1, 1);
    FINGERS.forEach((_, k) => {
      const segs = SEGMENTS[k];
      const row: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>[] = [];
      const palmar = (seg: string, child: string) => {
        if (k !== 0) return UP.clone().negate();
        // The thumb's pad faces the palm, not the floor.
        const mid = P(seg).add(P(child)).multiplyScalar(0.5);
        return palmCenter.clone().sub(mid).normalize().add(UP.clone().negate()).normalize();
      };
      for (let ch = 0; ch < 6; ch++) {
        const j = TAXEL_SEG[ch];
        const child = segs[j + 1] ?? TIP(k);
        const s = surface(segs[j], child, palmar(segs[j], child));
        const r = Math.min(0.0045, Math.max(0.0028, s.ext * 0.3));
        const m = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: 0x555a60 }));
        m.scale.setScalar(r);
        m.position.copy(s.c).addScaledVector(s.n, s.ext + r * 0.4).addScaledVector(s.lat, TAXEL_SIDE[ch] * s.half * 0.42);
        this.bones.get(segs[j])!.attach(m);
        row.push(m);
      }
      this.taxels.push(row);
      // IMUs: one on the middle segment, one on the tip segment (back of the finger).
      [1, 2].forEach((j) => {
        const child = segs[j + 1] ?? TIP(k);
        const s = surface(segs[j], child, palmar(segs[j], child).negate());
        const m = new THREE.Mesh(cube, new THREE.MeshBasicMaterial({ color: IMU_OFF }));
        m.scale.setScalar(Math.max(0.005, s.ext * 0.55));
        m.position.copy(s.c).addScaledVector(s.n, s.ext + 0.002);
        this.bones.get(segs[j])!.attach(m);
        this.imus[2 * k + (j - 1)] = m;
      });
    });
    // Palm IMU on the back of the hand; wrist IMU on the forearm.
    const back = surface("middle-finger-metacarpal", "middle-finger-phalanx-proximal", UP);
    const palmImu = new THREE.Mesh(cube, new THREE.MeshBasicMaterial({ color: IMU_OFF }));
    palmImu.scale.set(0.016, 0.006, 0.02);
    palmImu.position.copy(back.c).addScaledVector(back.n, back.ext + 0.003);
    this.bones.get("middle-finger-metacarpal")!.attach(palmImu);
    this.imus[PALM_SLOT] = palmImu;
    const wristImu = new THREE.Mesh(cube, new THREE.MeshBasicMaterial({ color: IMU_OFF }));
    wristImu.scale.set(0.014, 0.006, 0.016);
    wristImu.position.set(0, 0.025, 0.05);
    this.forearm.add(wristImu);
    this.imus[WRIST_SLOT] = wristImu;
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
    set("wrist", palm);
    FINGERS.forEach((f, k) => {
      const mid = q(R[2 * k]) ?? palm;
      const tip = q(R[2 * k + 1]) ?? mid;
      if (k > 0) set(`${f}-metacarpal`, palm);
      set(SEGMENTS[k][0], palm.clone().slerp(mid, 0.5));
      set(SEGMENTS[k][1], mid);
      set(SEGMENTS[k][2], tip);
    });
    this.forearm.quaternion.copy(fore).multiply(this.forearmRest);

    this.taxels.forEach((row, f) => {
      const lv = levels?.[f];
      row.forEach((m, ch) => {
        m.visible = levels !== null;
        if (!lv) m.material.color.set(0x555a60);
        else m.material.color.setStyle(heatColor(0.08 + 0.92 * lv[ch]).replace(/hsla\((.*),\s*[\d.]+\)$/, "hsl($1)"));
      });
    });
    this.imus.forEach((m, s) => m?.material.color.set(present[s] ? IMU_ON : IMU_OFF));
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
  }
}
