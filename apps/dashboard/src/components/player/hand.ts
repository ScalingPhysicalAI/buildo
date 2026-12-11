// Hand-pose renderer for recorded glove data, drawn on a 2D canvas. A port of
// apps/mobile/src/components/GloveHandView.tsx (itself a port of the hardware
// team's dashboard.html): same hand model, quaternion math, calibration
// formula, camera, lighting and painter's-algorithm depth sort.
//
// Calibration for recordings: episodes recorded by an app version that saves
// its hand calibration into the upload use exactly that calibration (rest
// pose + each sensor's heading), so the hand moves exactly as it did in the
// app. Older episodes (or a glove that rebooted since calibrating) fall back
// to the first present sample of every IMU slot as the rest pose (or a frame
// the reviewer picks with "Set rest pose") with headings assumed aligned
// (yaw = 0): finger curl, grasp and pressure read correctly, absolute
// headings are approximate.

import { heatColor } from "./glove-data";
import { GLOVE_STRIDE, type GloveTrack } from "./loader";

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: (a: Vec3): Vec3 => {
    const n = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / n, a[1] / n, a[2] / n];
  },
};
const ID: Quat = [1, 0, 0, 0];
const Q = {
  mul: (a: Quat, b: Quat): Quat => [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ],
  conj: (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]],
  norm: (q: Quat): Quat => {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  },
  rot: (q: Quat, v: Vec3): Vec3 => {
    const p = Q.mul(Q.mul(q, [0, v[0], v[1], v[2]]), Q.conj(q));
    return [p[1], p[2], p[3]];
  },
  slerp: (a: Quat, b: Quat, t: number): Quat => {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let bb = b;
    if (d < 0) {
      bb = [-b[0], -b[1], -b[2], -b[3]];
      d = -d;
    }
    if (d > 0.9995) return Q.norm([a[0] + t * (bb[0] - a[0]), a[1] + t * (bb[1] - a[1]), a[2] + t * (bb[2] - a[2]), a[3] + t * (bb[3] - a[3])]);
    const th = Math.acos(d);
    const s = Math.sin(th);
    const k0 = Math.sin((1 - t) * th) / s;
    const k1 = Math.sin(t * th) / s;
    return [k0 * a[0] + k1 * bb[0], k0 * a[1] + k1 * bb[1], k0 * a[2] + k1 * bb[2], k0 * a[3] + k1 * bb[3]];
  },
};

export const FINGER_NAMES = ["Thumb", "Index", "Middle", "Ring", "Pinky"];
const PALM_SLOT = 10;
const WRIST_SLOT = 11;

/** Sensor world (z up) -> view (y up): (x, y, z) -> (x, z, -y). */
const toView = (w: number, x: number, y: number, z: number): Quat => Q.norm([w, x, z, -y]);

function sampleQuat(track: GloveTrack, i: number, slot: number): Quat | null {
  const o = i * GLOVE_STRIDE + 1 + slot * 4;
  const d = track.data;
  if (Number.isNaN(d[o])) return null;
  return toView(d[o], d[o + 1], d[o + 2], d[o + 3]);
}

function sampleFsr(track: GloveTrack, i: number, finger: number): number[] | null {
  const o = i * GLOVE_STRIDE + 49 + finger * 6;
  const d = track.data;
  if (Number.isNaN(d[o])) return null;
  return [d[o], d[o + 1], d[o + 2], d[o + 3], d[o + 4], d[o + 5]];
}

export interface Calibration {
  rest: (Quat | null)[];
  /** Per-sensor heading (radians); all 0 when not from the app. */
  yaw: (number | null)[];
  /** True when this is the app's own calibration from recording time. */
  fromApp: boolean;
  fsrBaseline: number[][];
  /** Per-finger max pressure delta over the whole recording (auto-range). */
  fsrMax: number[];
}

const fsrDelta = (ch: number[], base: number[]) => Math.max(0, ...ch.map((v, c) => v - (base[c] ?? 0)));

/** Rest pose from `fromIndex` onward (first present sample per slot), FSR baseline from the first ~1.2 s. */
export function calibrate(track: GloveTrack, fromIndex = 0): Calibration {
  const rest: (Quat | null)[] = new Array(12).fill(null);
  for (let i = fromIndex; i < track.count && rest.some((r) => !r); i++) {
    for (let s = 0; s < 12; s++) if (!rest[s]) rest[s] = sampleQuat(track, i, s);
  }
  const t0 = track.data[fromIndex * GLOVE_STRIDE];
  const fsrBaseline = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0, 0]);
  for (let i = fromIndex; i < track.count && track.data[i * GLOVE_STRIDE] - t0 < 1200; i++) {
    for (let f = 0; f < 5; f++) {
      const ch = sampleFsr(track, i, f);
      if (ch) fsrBaseline[f] = fsrBaseline[f].map((v, c) => Math.max(v, ch[c]));
    }
  }
  return { rest, yaw: new Array(12).fill(0), fromApp: false, fsrBaseline, fsrMax: fsrRange(track, fsrBaseline) };
}

function fsrRange(track: GloveTrack, fsrBaseline: number[][]): number[] {
  const fsrMax = [1, 1, 1, 1, 1];
  for (let i = 0; i < track.count; i++) {
    for (let f = 0; f < 5; f++) {
      const ch = sampleFsr(track, i, f);
      if (ch) fsrMax[f] = Math.max(fsrMax[f], fsrDelta(ch, fsrBaseline[f]));
    }
  }
  return fsrMax;
}

export interface AppCalibration {
  boot: number;
  rest: ([number, number, number, number] | null)[];
  yaw: (number | null)[];
  fsrBaseline: number[][];
}

/**
 * The app's calibration, if it was saved with the episode and still applies
 * (same glove boot: a reboot resets the IMUs, exactly the app's own rule).
 */
export function appCalibration(track: GloveTrack, saved: AppCalibration | null | undefined, bootId: number | null | undefined): Calibration | null {
  if (!saved || bootId == null || saved.boot !== bootId) return null;
  const fsrBaseline = Array.from({ length: 5 }, (_, f) => (saved.fsrBaseline[f]?.length === 6 ? saved.fsrBaseline[f] : [0, 0, 0, 0, 0, 0]));
  return {
    rest: saved.rest.map((r) => (r ? Q.norm(r as Quat) : null)),
    yaw: saved.yaw,
    fromApp: true,
    fsrBaseline,
    fsrMax: fsrRange(track, fsrBaseline),
  };
}

/** 0..1 pressure per finger (null = sensor absent) at sample i. */
export function pressures(track: GloveTrack, i: number, cal: Calibration): (number | null)[] {
  return [0, 1, 2, 3, 4].map((f) => {
    const ch = sampleFsr(track, i, f);
    if (!ch) return null;
    return Math.min(1, fsrDelta(ch, cal.fsrBaseline[f]) / Math.max(cal.fsrMax[f], 1));
  });
}

export function presentCounts(track: GloveTrack, i: number) {
  let imu = 0;
  let fsr = 0;
  for (let s = 0; s < 12; s++) if (sampleQuat(track, i, s)) imu++;
  for (let f = 0; f < 5; f++) if (sampleFsr(track, i, f)) fsr++;
  return { imu, fsr };
}

export function rotations(track: GloveTrack, i: number, cal: Calibration): (Quat | null)[] {
  // bone = A * (q * rest^-1) * A^-1, A = the sensor's heading about view-up:
  // the app's own formula (GloveHandView rotations()).
  return cal.rest.map((r, s) => {
    const q = sampleQuat(track, i, s);
    const y = cal.yaw[s];
    if (!q || !r || y === null || y === undefined) return null;
    const rel = Q.mul(q, Q.conj(r));
    if (!y) return rel;
    const A: Quat = [Math.cos(y / 2), 0, Math.sin(y / 2), 0];
    return Q.mul(Q.mul(A, rel), Q.conj(A));
  });
}

// ---- hand model (cm): right hand, wrist at origin, palm down, fingers towards -z
const GEO = [
  { base: [-2.3, -0.9, -1.6], dir: [-0.55, -0.2, -0.81], len: [4.0, 3.1, 2.5], r: 0.95 },
  { base: [-2.6, 0, -9.1], dir: [-0.05, 0, -1], len: [4.4, 2.6, 2.1], r: 0.82 },
  { base: [-0.8, 0, -9.5], dir: [0, 0, -1], len: [4.8, 3.0, 2.3], r: 0.85 },
  { base: [1.0, 0, -9.2], dir: [0.06, 0, -1], len: [4.5, 2.8, 2.2], r: 0.8 },
  { base: [2.7, 0, -8.3], dir: [0.13, 0, -1], len: [3.6, 2.1, 1.9], r: 0.7 },
] as { base: Vec3; dir: Vec3; len: [number, number, number]; r: number }[];
const PALM: Vec3[] = [
  [-3.1, 0, 0.4],
  [3.0, 0, 0.4],
  [3.3, 0, -8.0],
  [1.4, 0, -9.0],
  [-0.8, 0, -9.4],
  [-2.9, 0, -9.0],
  [-3.4, 0, -3.5],
];

type Prim =
  | { kind: "cap"; a: Vec3; b: Vec3; r: number; tone: 0 | 1 }
  | { kind: "poly"; pts: Vec3[]; n: Vec3; t: number }
  | { kind: "ball"; c: Vec3; r: number; finger: number }
  | { kind: "taxel"; c: Vec3; r: number; heat: number | null };

// Each finger's FSR board has 6 channels, all on the fingertip (distal
// phalanx). Drawn on its palm side as 3 rows of 2, channel 0-1 nearest the
// joint, 4-5 at the tip.
// The 6 fingertip FSRs in the glove PCB's layout (glasses/tools/dashboard.html):
// seen from the palm, finger up: ch0 middle, ch1 lower left, ch2 upper left,
// ch3 top, ch4 lower right, ch5 upper right. [fraction along the distal
// segment, side (-1 left, +1 right)]. The thumb's sides are swapped.
const TAXEL_STAR: [number, number][] = [
  [0.5, 0],
  [0.28, -1],
  [0.68, -1],
  [0.9, 0],
  [0.28, 1],
  [0.68, 1],
];
const THUMB_SWAP = [0, 4, 5, 3, 1, 2];

function buildHand(R: (Quat | null)[], handedness: "left" | "right", taxels: (number[] | null)[] | null = null): Prim[] {
  const mx = handedness === "left" ? -1 : 1;
  const M = (p: Vec3): Vec3 => [p[0] * mx, p[1], p[2]];
  const at = (i: number) => R[i] ?? null;
  const palm = at(PALM_SLOT) ?? at(WRIST_SLOT) ?? ID;
  const fore = at(WRIST_SLOT) ?? palm;
  const prims: Prim[] = [
    { kind: "cap", a: [0, 0, 0], b: Q.rot(fore, [0, 0, 13]), r: 2.0, tone: 1 },
    { kind: "poly", pts: PALM.map((p) => Q.rot(palm, M(p))), n: Q.rot(palm, [0, 1, 0]), t: 1.1 },
  ];
  GEO.forEach((f, k) => {
    const mid = at(2 * k) ?? palm;
    const tip = at(2 * k + 1) ?? mid;
    let p = Q.rot(palm, M(f.base));
    const dir = V.norm(M(f.dir));
    [Q.slerp(palm, mid, 0.5), mid, tip].forEach((q, j) => {
      const e = V.add(p, V.mul(Q.rot(q, dir), f.len[j]));
      const r = f.r * (1 - 0.1 * j);
      prims.push({ kind: "cap", a: p, b: e, r, tone: j ? 0 : 1 });
      if (taxels && j === 2) {
        const palmar = Q.rot(q, [0, -1, 0]);
        // Screen-right when looking at the palm with the finger up (both hands).
        const right = Q.rot(q, [-1, 0, 0]);
        for (let c = 0; c < 6; c++) {
          const [t, side] = TAXEL_STAR[k === 0 ? THUMB_SWAP[c] : c];
          const heat = taxels[k] ? taxels[k]![c] : null;
          const m = V.add(p, V.mul(V.sub(e, p), t));
          prims.push({ kind: "taxel", c: V.add(V.add(m, V.mul(palmar, r * 0.92)), V.mul(right, side * r * 0.42)), r: r * 0.28, heat });
        }
      }
      p = e;
    });
    prims.push({ kind: "ball", c: p, r: f.r * 0.86, finger: k });
  });
  return prims;
}

export interface View {
  yaw: number;
  pitch: number;
  dist: number;
}
export const VIEW0: View = { yaw: 1.95, pitch: 0.5, dist: 46 };
/** Looking up at the palm (where the pressure taxels are). */
export const VIEW_PALM: View = { yaw: 2.6, pitch: -1.2, dist: 44 };
const TARGET: Vec3 = [0, 1.5, -8];
const LIGHT = V.norm([0.35, 0.85, -0.4]);

type Screen = [number, number, number, number];

function camera(view: View, w: number, h: number) {
  const cp = Math.cos(view.pitch);
  const back: Vec3 = [Math.sin(view.yaw) * cp, Math.sin(view.pitch), Math.cos(view.yaw) * cp];
  const pos = V.add(TARGET, V.mul(back, view.dist));
  const fwd = V.mul(back, -1);
  const right = V.norm(V.cross(fwd, [0, 1, 0]));
  const up = V.cross(right, fwd);
  const f = Math.min(w, h) * 1.5;
  return (p: Vec3): Screen => {
    const d = V.sub(p, pos);
    const z = V.dot(d, fwd);
    return [w / 2 + (f * V.dot(d, right)) / z, h / 2 - (f * V.dot(d, up)) / z, z, f / z];
  };
}

type RGB = [number, number, number];
const TONES: RGB[] = [
  [0xd2, 0xbe, 0xa6],
  [0xbb, 0xa5, 0x8a],
];
const PRESSURE: RGB = [0xeb, 0x68, 0x34];
const paint = (c: RGB, k = 1, a = 1) => `rgba(${c.map((v) => Math.round(Math.min(255, Math.max(0, v * k)))).join(",")},${a})`;
const blend = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function drawHand(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: {
    track: GloveTrack | null;
    index: number;
    cal: Calibration | null;
    handedness: "left" | "right";
    view: View;
    stage: string;
    grid: string;
    /** 0..1 per finger x channel: draws the 30 FSR taxels (null = finger absent). */
    taxels?: (number[] | null)[] | null;
  }
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = opts.stage;
  ctx.fillRect(0, 0, w, h);
  const P = camera(opts.view, w, h);

  ctx.strokeStyle = opts.grid;
  ctx.lineWidth = 1;
  const seg = (a: Vec3, b: Vec3) => {
    const sa = P(a);
    const sb = P(b);
    if (sa[2] > 1 && sb[2] > 1) {
      ctx.beginPath();
      ctx.moveTo(sa[0], sa[1]);
      ctx.lineTo(sb[0], sb[1]);
      ctx.stroke();
    }
  };
  for (let x = -20; x <= 20; x += 5) seg([x, -9, -30], [x, -9, 22]);
  for (let z = -30; z <= 22; z += 4) seg([-20, -9, z], [20, -9, z]);

  const { track, index, cal } = opts;
  const R = track && cal && index >= 0 ? rotations(track, index, cal) : new Array(12).fill(null);
  const press = track && cal && index >= 0 ? pressures(track, index, cal) : [null, null, null, null, null];
  const prims = buildHand(R, opts.handedness, opts.taxels ?? null);

  const projected = prims.map((p) => {
    if (p.kind === "cap") {
      const sa = P(p.a);
      const sb = P(p.b);
      const dir = V.norm(V.sub(p.b, p.a));
      const k = 0.7 + 0.38 * Math.sqrt(Math.max(0, 1 - V.dot(dir, LIGHT) ** 2));
      return { p, depth: (sa[2] + sb[2]) / 2, front: sa[2], draw: () => drawCap(ctx, sa, sb, p.r, TONES[p.tone], k) };
    }
    if (p.kind === "poly") {
      const sp = p.pts.map(P);
      const k = 0.68 + 0.36 * Math.abs(V.dot(p.n, LIGHT));
      return { p, depth: sp.reduce((s, q) => s + q[2], 0) / sp.length + 0.5, front: sp[0][2], draw: () => drawPoly(ctx, sp, p.t, k) };
    }
    const sc = P(p.c);
    if (p.kind === "taxel") return { p, depth: sc[2] - 0.15, front: sc[2], draw: () => drawTaxel(ctx, sc, p.r, p.heat) };
    return { p, depth: sc[2] - 0.6, front: sc[2], draw: () => drawBall(ctx, sc, p.r, opts.taxels ? 0 : (press[p.finger] ?? 0)) };
  });
  if (projected.some((x) => x.front < 1)) return; // camera inside the hand
  projected.sort((a, b) => b.depth - a.depth).forEach((x) => x.draw());
}

function drawCap(ctx: CanvasRenderingContext2D, sa: Screen, sb: Screen, r: number, c: RGB, k: number) {
  const w = r * (sa[3] + sb[3]);
  let nx = -(sb[1] - sa[1]);
  let ny = sb[0] - sa[0];
  const nl = Math.hypot(nx, ny) || 1;
  nx /= nl;
  ny /= nl;
  if (nx + ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  ctx.lineCap = "round";
  const line = (ox: number, oy: number, stroke: string, width: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(sa[0] + ox, sa[1] + oy);
    ctx.lineTo(sb[0] + ox, sb[1] + oy);
    ctx.stroke();
  };
  line(0, 0, paint(c, 0.55, 0.6), w + 1.5);
  line(0, 0, paint(c, k), w);
  line(nx * w * 0.2, ny * w * 0.2, paint(c, k * 1.16, 0.55), w * 0.32);
}

function drawPoly(ctx: CanvasRenderingContext2D, sp: Screen[], t: number, k: number) {
  const c = TONES[0];
  const sc = sp.reduce((s, q) => s + q[3], 0) / sp.length;
  ctx.lineJoin = "round";
  ctx.beginPath();
  sp.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
  ctx.closePath();
  ctx.strokeStyle = paint(c, 0.55, 0.6);
  ctx.lineWidth = 2 * t * sc + 1.5;
  ctx.stroke();
  ctx.fillStyle = paint(c, k);
  ctx.fill();
  ctx.strokeStyle = paint(c, k * 0.9);
  ctx.lineWidth = 2 * t * sc;
  ctx.stroke();
}

function drawBall(ctx: CanvasRenderingContext2D, sc: Screen, r0: number, pressure: number) {
  const base = blend(TONES[0], PRESSURE, pressure);
  const r = r0 * sc[3];
  const g = ctx.createRadialGradient(sc[0] - r * 0.35, sc[1] - r * 0.35, 0, sc[0], sc[1], r);
  g.addColorStop(0, paint(base, 1.15));
  g.addColorStop(1, paint(base, 0.78));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(sc[0], sc[1], r, 0, Math.PI * 2);
  ctx.fill();
}

function drawTaxel(ctx: CanvasRenderingContext2D, sc: Screen, r0: number, heat: number | null) {
  const r = Math.max(1.5, r0 * sc[3]);
  ctx.beginPath();
  ctx.arc(sc[0], sc[1], r, 0, Math.PI * 2);
  if (heat === null) {
    ctx.fillStyle = "rgba(120,120,120,.35)";
    ctx.fill();
    return;
  }
  ctx.fillStyle = heatColor(0.08 + 0.92 * heat);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(0,0,0,.45)";
  ctx.stroke();
  if (heat > 0.25) {
    ctx.beginPath();
    ctx.arc(sc[0], sc[1], r * (1.4 + heat), 0, Math.PI * 2);
    ctx.fillStyle = heatColor(heat, 0.18 * heat);
    ctx.fill();
  }
}

export const PRESSURE_COLOR = paint(PRESSURE);
