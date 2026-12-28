// The teleoperation panel's arm motion, robot-independent: one preparation
// pass per set of gloves (body heading, waist turn and lean, twist
// continuity), then per moment the solved arms (robot-ik.ts) and the glove's
// finger readings. Both robots (Starforge O1, Unitree G1) are posed from this.

import type { GloveSides } from "../viewer/gloves";
import { rotations } from "./hand";
import { GLOVE_STRIDE, type GloveTrack } from "./loader";
import {
  type ArmFrames,
  type ArmSide,
  type ArmTargets,
  BODY_WINDOWS,
  bodyYaw,
  fk,
  forearmHeading,
  headingSums,
  LEAN_WINDOW_MS,
  leanFromScores,
  leanScore,
  armClear,
  handsGap,
  mmul,
  rotationAbout,
  shoulderAt,
  matToQuat,
  O1_REACH,
  type ReachBody,
  wristGoals,
  wristOf,
  pointing,
  quatToMat,
  type Mat3,
  type Quat,
  relativeToBody,
  type Vec3,
  relativeToUpper,
  REST,
  smoothNeed,
  solveReach,
  targetsFromGlove,
  TwistUnwrap,
  WAIST_WINDOWS,
  waistYaw,
  windowAverage,
} from "./robot-ik";

const SIDES: ArmSide[] = ["left", "right"];
/** IMU smoothing (Gaussian sigma, ms): removes sensor jitter without lag (the whole recording is known). */
export const SMOOTH_MS = 45;
const SLICE = 4000; // samples per slice of the one-off preparation passes

/**
 * The track with every IMU quaternion smoothed over time (zero-phase Gaussian,
 * neighbours flipped onto the same hemisphere, absent readings skipped). The
 * calibration (hand.ts rotations) is linear in the quaternion, so smoothing
 * the raw readings is the same as smoothing the calibrated ones.
 */
export function smoothTrack(track: GloveTrack, sigmaMs = SMOOTH_MS): GloveTrack {
  const { data, count } = track;
  const out = new Float32Array(data);
  const reach = 3 * sigmaMs;
  const k2 = -1 / (2 * sigmaMs * sigmaMs);
  for (let slot = 0; slot < 12; slot++) {
    const c = 1 + slot * 4;
    let lo = 0;
    for (let i = 0; i < count; i++) {
      const ti = data[i * GLOVE_STRIDE];
      const w0 = data[i * GLOVE_STRIDE + c];
      if (Number.isNaN(w0)) continue;
      const x0 = data[i * GLOVE_STRIDE + c + 1];
      const y0 = data[i * GLOVE_STRIDE + c + 2];
      const z0 = data[i * GLOVE_STRIDE + c + 3];
      while (data[lo * GLOVE_STRIDE] < ti - reach) lo++;
      let sw = 0, sx = 0, sy = 0, sz = 0;
      for (let j = lo; j < count; j++) {
        const o = j * GLOVE_STRIDE;
        const dt = data[o] - ti;
        if (dt > reach) break;
        const w = data[o + c];
        if (Number.isNaN(w)) continue;
        const x = data[o + c + 1], y = data[o + c + 2], z = data[o + c + 3];
        const k = Math.exp(dt * dt * k2) * (w * w0 + x * x0 + y * y0 + z * z0 < 0 ? -1 : 1);
        sw += k * w; sx += k * x; sy += k * y; sz += k * z;
      }
      const n = Math.hypot(sw, sx, sy, sz) || 1;
      const o = i * GLOVE_STRIDE + c;
      out[o] = sw / n; out[o + 1] = sx / n; out[o + 2] = sy / n; out[o + 3] = sz / n;
    }
  }
  return { count, data: out };
}

/** Per-glove data the arms need, prepared once per set of gloves. */
export interface Prepared {
  /** Each glove's track with its IMUs smoothed (smoothTrack); what the arms and fingers are read from. */
  tracks: Record<ArmSide, GloveTrack | null>;
  targetsAt: Record<ArmSide, ((i: number) => ArmTargets) | null>;
  turns: Record<ArmSide, Int8Array | null>;
  waist: Record<ArmSide, Float32Array | null>;
  lean: Record<ArmSide, Float32Array | null>;
  /** The solved arms over the whole recording, smoothed (see solveTrajectory). */
  path: Trajectory;
}

/** Trajectory sampling (ms, 20 Hz) and smoothing (Gaussian sigma, ms) of the solved arms. */
const PATH_DT = 1000 / 20;
const PATH_SIGMA_MS = 60;
const LINKS = 3; // upper arm, forearm, hand

/**
 * Both arms solved on a fixed 20 Hz grid of video time, each link's
 * orientation as a quaternion (n x 3 links x 4), smoothed over time; NaN
 * where that glove has no sample. Shown by interpolating between grid points,
 * so the robot moves smoothly at any frame rate, and the solver's discrete
 * choices (elbow clearing the body, the hand's place) blend instead of
 * stepping.
 */
export interface Trajectory {
  t0: number;
  n: number;
  arms: Record<ArmSide, Float32Array | null>;
  /** The robot's own arm joint angles along the grid (n x 7), smoothed; only for bodies that solve their own (ReachBody.joints). */
  joints: Record<ArmSide, Float32Array | null>;
  waist: Float32Array;
  lean: Float32Array;
}

const idle = () => new Promise<void>((r) => setTimeout(r, 0));
const otherOf = (side: ArmSide): ArmSide => (side === "left" ? "right" : "left");

/** Per sample of each glove, `own(i) + other glove's at the same video time` (both gloves = one body). */
function combine<T>(gloves: GloveSides, per: Partial<Record<ArmSide, T>>, f: (side: ArmSide, i: number, other: { v: T; j: number } | null) => number): Partial<Record<ArmSide, Float32Array>> {
  const out: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g || !per[side]) continue;
    const o = gloves[otherOf(side)];
    const ov = per[otherOf(side)];
    const arr = new Float32Array(g.track.count);
    for (let i = 0; i < g.track.count; i++) {
      const j = o && ov !== undefined ? o.indexAt(g.toVideo(g.track.data[i * GLOVE_STRIDE])) : -1;
      arr[i] = f(side, i, j >= 0 ? { v: ov!, j } : null);
    }
    out[side] = arr;
  }
  return out;
}

export async function prepare(gloves: GloveSides, cancelled: () => boolean, arms: ReachBody = O1_REACH): Promise<Prepared | null> {
  const raw: Partial<Record<ArmSide, (i: number) => ArmTargets>> = {};
  const tracks: Prepared["tracks"] = { left: null, right: null };
  const body: Partial<Record<ArmSide, Float32Array>> = {};
  const short: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g) continue;
    const track = smoothTrack(g.track);
    tracks[side] = track;
    const at = (i: number) => targetsFromGlove(side, rotations(track, i, g.cal));
    const time = (i: number) => g.track.data[i * GLOVE_STRIDE];
    raw[side] = at;
    body[side] = headingSums(g.track.count, time, (i) => pointing(at(i)), BODY_WINDOWS);
    short[side] = headingSums(g.track.count, time, (i) => pointing(at(i)), WAIST_WINDOWS);
    await idle();
    if (cancelled()) return null;
  }
  // Both gloves' sums together, at each sample's video time.
  const sum3 = (a: Float32Array, i: number, o: { v: Float32Array; j: number } | null, k: number) => a[i * 3 + k] + (o ? o.v[o.j * 3 + k] : 0);
  const bx = combine(gloves, body, (s, i, o) => sum3(body[s]!, i, o, 0));
  const bz = combine(gloves, body, (s, i, o) => sum3(body[s]!, i, o, 1));
  const yaw: Partial<Record<ArmSide, Float32Array>> = {};
  const waist: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    if (!bx[side]) continue;
    const y = new Float32Array(bx[side]!.length);
    for (let i = 0; i < y.length; i++) y[i] = bodyYaw(bx[side]![i], bz[side]![i]);
    yaw[side] = y;
  }
  const sx = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 0));
  const sz = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 1));
  const sn = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 2));
  for (const side of SIDES) {
    if (!sx[side]) continue;
    const w = new Float32Array(sx[side]!.length);
    for (let i = 0; i < w.length; i++) w[i] = waistYaw([bx[side]![i], bz[side]![i]], [sx[side]![i], sz[side]![i], sn[side]![i]]);
    waist[side] = w;
  }
  await idle();
  if (cancelled()) return null;
  // Catch the heading up where a forearm would point far behind the body (the stronger glove's need).
  const need: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const at = raw[side];
    if (!g || !at) continue;
    need[side] = smoothNeed(g.track.count, (i) => g.track.data[i * GLOVE_STRIDE], (i) => forearmHeading(relativeToBody(at(i), yaw[side]![i] + waist[side]![i])));
  }
  const needBoth = combine(gloves, need, (s, i, o) => {
    const a = need[s]![i];
    const b = o ? o.v[o.j] : 0;
    return Math.abs(b) > Math.abs(a) ? b : a;
  });
  await idle();
  if (cancelled()) return null;

  // Forward lean: each forearm's low forward reach, averaged over +-0.6 s.
  const score: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const at = raw[side];
    if (!g || !at) continue;
    const yw = yaw[side]!;
    const ws = waist[side]!;
    const nb = needBoth[side]!;
    score[side] = windowAverage(g.track.count, (i) => g.track.data[i * GLOVE_STRIDE], (i) => leanScore(relativeToBody(at(i), yw[i] + ws[i] + nb[i])), LEAN_WINDOW_MS);
  }
  // Only when both hands reach low together (one forearm alone can't tell that from walking).
  const lean = combine(gloves, score, (s, i, o) => (o ? leanFromScores(score[s]![i], o.v[o.j]) : 0));
  await idle();
  if (cancelled()) return null;

  const out: Prepared = { path: EMPTY_PATH, tracks, targetsAt: { left: null, right: null }, turns: { left: null, right: null }, waist: { left: null, right: null }, lean: { left: null, right: null } };
  for (const side of SIDES) {
    const at = raw[side];
    const g = gloves[side];
    if (!at || !g) continue;
    const y = yaw[side]!;
    const w = waist[side]!;
    const n = needBoth[side]!;
    const l = lean[side]!;
    // Targets in the upper body's frame: body heading plus the waist's turn plus any catch-up, then the lean.
    const targetsAt = (i: number) => relativeToUpper(at(i), y[i] + w[i] + n[i], l[i]);
    const unwrap = new TwistUnwrap(side, g.track.count, targetsAt);
    while (!unwrap.step(SLICE)) {
      await idle();
      if (cancelled()) return null;
    }
    out.targetsAt[side] = targetsAt;
    out.turns[side] = unwrap.turns;
    out.waist[side] = w;
    out.lean[side] = l;
  }
  const path = await solveTrajectory(out, gloves, cancelled, arms);
  if (!path) return null;
  out.path = path;
  return out;
}

/** The arms at grid time `ms`: palm goals from the person's arm, then each arm solved to reach them. */
/** Clearance kept between the two hands' surfaces (cm), so they come close or touch rather than overlap. */
const HAND_CLEARANCE = 1;
/** Rounds of the closed-form push (another pair of the hands' parts can become the nearest). */
const HAND_ROUNDS = 4;

interface Memory {
  upper: Partial<Record<ArmSide, Vec3>>;
  /** Which way the left hand was from the right one last time they were close (keeps them on their sides). */
  apart: Vec3 | null;
}

/**
 * Two hands that would be in each other: both wrist goals move apart, along
 * the line between the hands' nearest points, by the shortfall (each half),
 * with the hands as the IMUs have them (the arms then reach the goals with
 * those hands). Closed form, so it changes smoothly with the data. Deep in
 * each other, or when that line would swap the hands' sides, the previous
 * direction is kept.
 */
function separateHands(body: ReachBody, goals: Record<ArmSide, Vec3 | null>, hl: Mat3, hr: Mat3, mem: Memory) {
  if (!goals.left || !goals.right) return;
  let l = goals.left;
  let r = goals.right;
  for (let round = 0; round < HAND_ROUNDS; round++) {
    const g = handsGap(body, l, hl, r, hr);
    if (g.gap >= HAND_CLEARANCE) {
      if (round === 0 && g.gap > 4 * body.hand.radius) mem.apart = null;
      break;
    }
    let dir = g.dir;
    if (mem.apart && (g.gap < -body.hand.radius || dot3(dir, mem.apart) < 0)) dir = mem.apart;
    mem.apart = dir;
    const push = (HAND_CLEARANCE - g.gap) / 2;
    l = [l[0] + dir[0] * push, l[1] + dir[1] * push, l[2] + dir[2] * push];
    r = [r[0] - dir[0] * push, r[1] - dir[1] * push, r[2] - dir[2] * push];
  }
  goals.left = l;
  goals.right = r;
}

/**
 * The arms at grid time `ms`: wrist goals from the person's arms, moved apart
 * where the two hands would be in each other (separateHands), and each arm
 * solved to reach its goal. Hands that are close in the person's video come
 * close (or touch) on the robot, without one going through the other.
 */
function solveAt(p: Prepared, gloves: GloveSides, ms: number, mem: Memory, body: ReachBody) {
  const arms: Partial<Record<ArmSide, ArmFrames>> = {};
  let waist = 0;
  let lean = 0;
  const now: Partial<Record<ArmSide, { t: ArmTargets; i: number }>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const at = p.targetsAt[side];
    const i = g ? g.indexAt(ms) : -1;
    if (!g || !at || i < 0) continue;
    now[side] = { t: at(i), i };
    waist = p.waist[side]![i];
    lean = p.lean[side]![i];
  }
  const goals = wristGoals(now.left?.t ?? null, now.right?.t ?? null, body);
  const hl = now.left?.t.hand;
  const hr = now.right?.t.hand;
  if (hl && hr) separateHands(body, goals, hl, hr, mem);
  const prevUpper = { ...mem.upper };
  const solve = () => {
    for (const side of SIDES) {
      const c = now[side];
      if (!c) continue;
      const sol = solveReach(side, c.t, p.turns[side]![c.i], waist, lean, goals[side], prevUpper[side] ?? null, body);
      mem.upper[side] = sol.upperDir;
      arms[side] = sol.frames;
    }
  };
  solve();
  // Where an arm can't hold its hand exactly as the IMU has it (the wrist at a limit), the hands it
  // reaches can still meet: move the goals apart by what is left, measured on the solved hands.
  for (let round = 0; round < SOLVED_ROUNDS && arms.left && arms.right && goals.left && goals.right; round++) {
    const g = handsGap(body, wristOf(body, "left", arms.left), arms.left.hand, wristOf(body, "right", arms.right), arms.right.hand);
    if (g.gap >= 0) break;
    let dir = g.dir;
    if (mem.apart && (g.gap < -body.hand.radius || dot3(dir, mem.apart) < 0)) dir = mem.apart;
    mem.apart = dir;
    const push = (HAND_CLEARANCE - g.gap) / 2;
    goals.left = [goals.left[0] + dir[0] * push, goals.left[1] + dir[1] * push, goals.left[2] + dir[2] * push];
    goals.right = [goals.right[0] - dir[0] * push, goals.right[1] - dir[1] * push, goals.right[2] - dir[2] * push];
    solve();
  }
  return { arms, waist, lean };
}

/** Rounds of moving the goals apart by the solved hands' remaining overlap. */
const SOLVED_ROUNDS = 3;

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalized = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

async function solveTrajectory(p: Prepared, gloves: GloveSides, cancelled: () => boolean, body: ReachBody): Promise<Trajectory | null> {
  let start = Infinity;
  let end = -Infinity;
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g || !g.track.count) continue;
    start = Math.min(start, g.toVideo(g.track.data[0]));
    end = Math.max(end, g.toVideo(g.track.data[(g.track.count - 1) * GLOVE_STRIDE]));
  }
  if (!(end >= start)) return EMPTY_PATH;
  const n = Math.floor((end - start) / PATH_DT) + 2;
  const raw: Record<ArmSide, Float32Array | null> = { left: null, right: null };
  for (const side of SIDES) if (gloves[side] && p.targetsAt[side]) raw[side] = new Float32Array(n * LINKS * 4).fill(NaN);
  const waist = new Float32Array(n);
  const lean = new Float32Array(n);
  const mem: Memory = { upper: {}, apart: null };
  const store = (k: number, r: ReturnType<typeof solveAt>) => {
    waist[k] = r.waist;
    lean[k] = r.lean;
    for (const side of SIDES) {
      const f = r.arms[side];
      const arr = raw[side];
      if (!f || !arr) continue;
      [f.upper, f.fore, f.hand].forEach((m, l) => {
        const q = matToQuat(m);
        const o = (k * LINKS + l) * 4;
        // Same hemisphere as the grid point before (q and -q are the same rotation).
        const po = o - LINKS * 4;
        const flip = k > 0 && !Number.isNaN(arr[po]) && q[0] * arr[po] + q[1] * arr[po + 1] + q[2] * arr[po + 2] + q[3] * arr[po + 3] < 0 ? -1 : 1;
        for (let c = 0; c < 4; c++) arr[o + c] = q[c] * flip;
      });
    }
  };
  for (let k = 0; k < n; k++) {
    store(k, solveAt(p, gloves, start + k * PATH_DT, mem, body));
    if (k % 400 === 399) {
      await idle();
      if (cancelled()) return null;
    }
  }
  const arms: Trajectory["arms"] = { left: null, right: null };
  for (const side of SIDES) if (raw[side]) arms[side] = smoothPath(raw[side]!, n);
  const path: Trajectory = { t0: start, n, arms, joints: { left: null, right: null }, waist, lean };
  if (arms.left && arms.right) handsApartAfterSmoothing(path, body);
  // The robot's own joint angles from the smoothed arms, each moment's nearest the one before, then smoothed too.
  if (body.joints) {
    for (const side of SIDES) {
      if (!arms[side]) continue;
      const q = new Float32Array(n * ARM_JOINTS).fill(NaN);
      let prev: number[] | null = null;
      for (let k = 0; k < n; k++) {
        const f = framesAt(path, side, start + k * PATH_DT);
        if (!f) {
          prev = null;
          continue;
        }
        const v = body.joints(side, f, waist[k], lean[k], prev);
        q.set(v, k * ARM_JOINTS);
        prev = v;
        if (k % 400 === 399) {
          await idle();
          if (cancelled()) return null;
        }
      }
      path.joints[side] = smoothJoints(q, n);
    }
  }
  return path;
}

const ARM_JOINTS = 7;
const EMPTY_PATH: Trajectory = { t0: 0, n: 0, arms: { left: null, right: null }, joints: { left: null, right: null }, waist: new Float32Array(0), lean: new Float32Array(0) };

/** Zero-phase Gaussian smoothing of joint angles along the grid (NaN = gap). */
function smoothJoints(raw: Float32Array, n: number): Float32Array {
  const out = new Float32Array(raw);
  const sig = PATH_SIGMA_MS / PATH_DT;
  const reach = Math.ceil(3 * sig);
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < ARM_JOINTS; j++) {
      if (Number.isNaN(raw[k * ARM_JOINTS + j])) continue;
      let sw = 0;
      let sv = 0;
      for (let d = -reach; d <= reach; d++) {
        const kk = k + d;
        if (kk < 0 || kk >= n) continue;
        const v = raw[kk * ARM_JOINTS + j];
        if (Number.isNaN(v)) continue;
        const w = Math.exp(-(d * d) / (2 * sig * sig));
        sw += w;
        sv += w * v;
      }
      out[k * ARM_JOINTS + j] = sv / sw;
    }
  }
  return out;
}

/** One side's own joint angles at video time `ms` (interpolated); null = none. */
function jointsAt(path: Trajectory, side: ArmSide, ms: number): number[] | null {
  const q = path.joints[side];
  if (!q || !path.n) return null;
  const x = Math.min(path.n - 1, Math.max(0, (ms - path.t0) / PATH_DT));
  const k0 = Math.floor(x);
  const k1 = Math.min(path.n - 1, k0 + 1);
  const u = x - k0;
  if (Number.isNaN(q[k0 * ARM_JOINTS])) return null;
  const b = Number.isNaN(q[k1 * ARM_JOINTS]) ? k0 : k1;
  return Array.from({ length: ARM_JOINTS }, (_, j) => q[k0 * ARM_JOINTS + j] * (1 - u) + q[b * ARM_JOINTS + j] * u);
}

/**
 * Smoothing blends neighbouring poses, and two hands apart in each can still
 * meet in the blend. Wherever they do (at a grid point, or halfway to the
 * next), each arm swings about its shoulder by the small angle that moves its
 * hand half the overlap away (the arm keeps its shape), if that stays clear of
 * the body; both neighbouring grid points are moved, so the path stays
 * continuous.
 */
function handsApartAfterSmoothing(path: Trajectory, body: ReachBody) {
  const L = path.arms.left!;
  const R = path.arms.right!;
  const get = (arr: Float32Array, k: number): ArmFrames | null => {
    const o = k * LINKS * 4;
    if (Number.isNaN(arr[o])) return null;
    const m = (l: number) => quatToMat([arr[o + l * 4], arr[o + l * 4 + 1], arr[o + l * 4 + 2], arr[o + l * 4 + 3]]);
    return { upper: m(0), fore: m(1), hand: m(2) };
  };
  const put = (arr: Float32Array, k: number, f: ArmFrames) => {
    [f.upper, f.fore, f.hand].forEach((m, l) => {
      const q = matToQuat(m);
      const o = (k * LINKS + l) * 4;
      const sg = q[0] * arr[o] + q[1] * arr[o + 1] + q[2] * arr[o + 2] + q[3] * arr[o + 3] < 0 ? -1 : 1;
      for (let c = 0; c < 4; c++) arr[o + c] = q[c] * sg;
    });
  };
  const gapAt = (ms: number) => {
    const l = framesAt(path, "left", ms);
    const r = framesAt(path, "right", ms);
    return l && r ? handsGap(body, wristOf(body, "left", l), l.hand, wristOf(body, "right", r), r.hand) : null;
  };
  // The rotation (axis x angle) that swings an arm about its shoulder so its wrist moves by `move` (cm, along dir).
  const swingVec = (side: ArmSide, f: ArmFrames, dir: Vec3, move: number): Vec3 => {
    const S = shoulderAt(body, side);
    const W = wristOf(body, side, f);
    const r: Vec3 = [W[0] - S[0], W[1] - S[1], W[2] - S[2]];
    const len = Math.hypot(r[0], r[1], r[2]);
    const ax: Vec3 = [r[1] * dir[2] - r[2] * dir[1], r[2] * dir[0] - r[0] * dir[2], r[0] * dir[1] - r[1] * dir[0]];
    const an = Math.hypot(ax[0], ax[1], ax[2]);
    if (an < 1e-6 || len < 1e-6) return [0, 0, 0];
    const k = move / len / an;
    return [ax[0] * k, ax[1] * k, ax[2] * k];
  };
  const turn = (f: ArmFrames, v: Vec3): ArmFrames => {
    const a = Math.hypot(v[0], v[1], v[2]);
    if (a < 1e-9) return f;
    const Rm = rotationAbout([v[0] / a, v[1] / a, v[2] / a], a);
    return { upper: mmul(Rm, f.upper), fore: mmul(Rm, f.fore), hand: mmul(Rm, f.hand) };
  };
  const n = path.n;
  /** Per grid point: hands changing sides there part front to back (+1 left in front, -1 right in front); 0 = no. */
  const crossing = new Int8Array(n);
  for (let pass = 0; pass < 12; pass++) {
    // What each grid point needs (the larger of its own and the halfway point's after it).
    const need = { left: new Float32Array(n * 3), right: new Float32Array(n * 3) };
    const mag = (v: Float32Array, k: number) => Math.hypot(v[k * 3], v[k * 3 + 1], v[k * 3 + 2]);
    // Where the hands meet (grid points and halfway points), with the direction that parts them.
    const hits: { k: number; ks: number[]; gap: number; dir: Vec3; normal: Vec3 }[] = [];
    for (let k = 0; k < n; k++) {
      const ms = path.t0 + k * PATH_DT;
      for (const [at, ks] of [[ms, [k]], [ms + PATH_DT / 2, [k, k + 1]]] as [number, number[]][]) {
        if (ks.some((kk) => kk >= n)) continue;
        const g = gapAt(at);
        if (g && g.gap < 0) hits.push({ k, ks, gap: g.gap, dir: g.dir, normal: g.dir });
      }
    }
    if (!hits.length) return;
    // Hands changing sides within one meeting (the parting direction reverses) pass one in front of the
    // other, as a person's do: that whole meeting parts them front to back, the one further forward in front.
    for (let i = 0; i < hits.length; ) {
      let j = i;
      while (j + 1 < hits.length && hits[j + 1].k - hits[j].k <= 3) j++;
      const ep = hits.slice(i, j + 1);
      if (ep.some((h) => crossing[h.k] !== 0 || dot3(h.dir, ep[0].dir) < 0)) {
        let dz = 0;
        for (const h of ep) {
          const l = get(L, h.k);
          const r = get(R, h.k);
          if (l && r) dz += wristOf(body, "left", l)[2] - wristOf(body, "right", r)[2];
        }
        // Decided once per meeting (later passes, with the hands partly apart, would see no reversal).
        let sign = 0;
        for (const h of ep) if (crossing[h.k]) sign = crossing[h.k];
        if (!sign) sign = dz >= 0 ? 1 : -1;
        for (const h of ep) {
          h.dir = [0, 0, sign];
          for (let kk = Math.max(0, h.k - 3); kk <= Math.min(n - 1, h.k + 3); kk++) crossing[kk] = sign;
        }
      }
      i = j + 1;
    }
    for (const { ks, gap, dir, normal } of hits) {
      const g = { gap, dir };
      // Parting along another direction than the hands' nearest points' takes more (up to 3x).
      const move = (-g.gap + HAND_CLEARANCE) / 2 / Math.max(1 / 3, Math.abs(dot3(dir, normal)));
      {
        for (const kk of ks) {
          const l = get(L, kk);
          const r = get(R, kk);
          if (!l || !r) continue;
          // Both hands part equally; failing that (an arm would hit the body) one takes the whole move;
          // failing that, the same angled forward, away from the chest.
          let pick: [Vec3, Vec3] | null = null;
          for (const tilt of [0, 0.7, 1.5]) {
            const d = normalized([g.dir[0], g.dir[1], g.dir[2] + tilt]);
            const dr = normalized([-g.dir[0], -g.dir[1], -g.dir[2] + tilt]);
            for (const [ml, mr] of [[move, move], [2 * move, 0], [0, 2 * move]]) {
              const vl = ml ? swingVec("left", l, d, ml) : ([0, 0, 0] as Vec3);
              const vr = mr ? swingVec("right", r, dr, mr) : ([0, 0, 0] as Vec3);
              if (armClear(body, "left", turn(l, vl), path.waist[kk], path.lean[kk], l) && armClear(body, "right", turn(r, vr), path.waist[kk], path.lean[kk], r)) {
                pick = [vl, vr];
                break;
              }
            }
            if (pick) break;
          }
          if (!pick) continue;
          if (Math.hypot(...pick[0]) > mag(need.left, kk)) need.left.set(pick[0], kk * 3);
          if (Math.hypot(...pick[1]) > mag(need.right, kk)) need.right.set(pick[1], kk * 3);
        }
      }
    }
    // Held over +-3 grid points (the largest nearby), then smoothed: the arms ease out and back.
    for (const side of SIDES) {
      const v = need[side];
      const held = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        let best = -1;
        let bm = 0;
        for (let j = Math.max(0, k - 3); j <= Math.min(n - 1, k + 3); j++) if (mag(v, j) > bm) [bm, best] = [mag(v, j), j];
        if (best >= 0) held.set(v.subarray(best * 3, best * 3 + 3), k * 3);
      }
      const arr = side === "left" ? L : R;
      for (let k = 0; k < n; k++) {
        const acc: Vec3 = [0, 0, 0];
        let sw = 0;
        for (let j = -4; j <= 4; j++) {
          const kk = k + j;
          if (kk < 0 || kk >= n) continue;
          const w = Math.exp(-(j * j) / (2 * 1.6 * 1.6));
          sw += w;
          for (let c = 0; c < 3; c++) acc[c] += w * held[kk * 3 + c];
        }
        const vv: Vec3 = [acc[0] / sw, acc[1] / sw, acc[2] / sw];
        if (Math.hypot(...vv) < 1e-6) continue;
        const f = get(arr, k);
        if (!f) continue;
        const moved = turn(f, vv);
        // Kept only if the arm goes no deeper into the body than it was.
        if (armClear(body, side, moved, path.waist[k], path.lean[k], f)) put(arr, k, moved);
      }
    }
  }
}

/** Zero-phase Gaussian smoothing of each link's quaternion along the grid (gaps, NaN, are left as they are). */
function smoothPath(raw: Float32Array, n: number): Float32Array {
  const out = new Float32Array(raw);
  const sig = PATH_SIGMA_MS / PATH_DT;
  const reach = Math.ceil(3 * sig);
  const w = Array.from({ length: reach + 1 }, (_, j) => Math.exp(-(j * j) / (2 * sig * sig)));
  for (let k = 0; k < n; k++) {
    for (let l = 0; l < LINKS; l++) {
      const o = (k * LINKS + l) * 4;
      if (Number.isNaN(raw[o])) continue;
      const acc = [0, 0, 0, 0];
      for (let j = -reach; j <= reach; j++) {
        const kk = k + j;
        if (kk < 0 || kk >= n) continue;
        const oo = (kk * LINKS + l) * 4;
        if (Number.isNaN(raw[oo])) continue;
        const sg = raw[oo] * raw[o] + raw[oo + 1] * raw[o + 1] + raw[oo + 2] * raw[o + 2] + raw[oo + 3] * raw[o + 3] < 0 ? -1 : 1;
        for (let c = 0; c < 4; c++) acc[c] += w[Math.abs(j)] * sg * raw[oo + c];
      }
      const len = Math.hypot(acc[0], acc[1], acc[2], acc[3]) || 1;
      for (let c = 0; c < 4; c++) out[o + c] = acc[c] / len;
    }
  }
  return out;
}

/** One side's link frames at video time `ms`, interpolated between grid points; null = no data there. */
function framesAt(path: Trajectory, side: ArmSide, ms: number): ArmFrames | null {
  const arr = path.arms[side];
  if (!arr || !path.n) return null;
  const x = Math.min(path.n - 1, Math.max(0, (ms - path.t0) / PATH_DT));
  const k0 = Math.floor(x);
  const k1 = Math.min(path.n - 1, k0 + 1);
  const u = x - k0;
  const link = (l: number) => {
    const a = (k0 * LINKS + l) * 4;
    const b = (k1 * LINKS + l) * 4;
    if (Number.isNaN(arr[a])) return null;
    if (Number.isNaN(arr[b]) || u === 0) return quatToMat([arr[a], arr[a + 1], arr[a + 2], arr[a + 3]]);
    const sg = arr[a] * arr[b] + arr[a + 1] * arr[b + 1] + arr[a + 2] * arr[b + 2] + arr[a + 3] * arr[b + 3] < 0 ? -1 : 1;
    const q = [0, 1, 2, 3].map((c) => arr[a + c] * (1 - u) + sg * arr[b + c] * u);
    const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return quatToMat([q[0] / len, q[1] / len, q[2] / len, q[3] / len]);
  };
  const upper = link(0);
  const fore = link(1);
  const hand = link(2);
  return upper && fore && hand ? { upper, fore, hand } : null;
}

function pathValue(path: Trajectory, v: Float32Array, ms: number): number {
  if (!path.n) return 0;
  const x = Math.min(path.n - 1, Math.max(0, (ms - path.t0) / PATH_DT));
  const k0 = Math.floor(x);
  const k1 = Math.min(path.n - 1, k0 + 1);
  return v[k0] + (v[k1] - v[k0]) * (x - k0);
}

/** What the label above each arm says: is it being driven, and by what. */
export type ArmStatus = "live" | "no-glove" | "no-sample" | "no-imu" | "no-forearm" | "no-hand";

export interface Moment {
  waist: number;
  lean: number;
  arms: Record<ArmSide, ArmFrames>;
  /** The robot's own arm joint angles, when its path has them (Trajectory.joints); null = solve from `arms`. */
  joints: Record<ArmSide, number[] | null>;
  /** Each glove's IMU rotations at this moment (for the fingers); null = no sample. */
  rotations: Record<ArmSide, (Quat | null)[] | null>;
  status: Record<ArmSide, ArmStatus>;
}

const REST_FRAMES = { left: fk("left", REST), right: fk("right", REST) };

/** The body and both arms at video time `ms`; `idx` = each glove's sample showing then (-1 = none). */
export function momentAt(prepared: Prepared, gloves: GloveSides, idx: Record<ArmSide, number>, ms: number): Moment {
  const path = prepared.path;
  const arms = {} as Record<ArmSide, ArmFrames>;
  const rots: Moment["rotations"] = { left: null, right: null };
  const joints: Moment["joints"] = { left: null, right: null };
  const status = {} as Record<ArmSide, ArmStatus>;
  for (const side of SIDES) {
    const at = prepared.targetsAt[side];
    const g = gloves[side];
    const i = idx[side];
    const f = at && g && i >= 0 ? framesAt(path, side, ms) : null;
    if (!at || !g || i < 0 || !f) {
      arms[side] = REST_FRAMES[side];
      status[side] = g ? "no-sample" : "no-glove";
      continue;
    }
    const t = at(i);
    arms[side] = f;
    joints[side] = jointsAt(path, side, ms);
    // Fingers from the same samples as the 3D glove hand, so both hands curl identically frame by frame.
    rots[side] = rotations(g.track, i, g.cal);
    status[side] = t.fore && t.hand ? "live" : t.fore ? "no-hand" : t.hand ? "no-forearm" : "no-imu";
  }
  return { waist: pathValue(path, path.waist, ms), lean: pathValue(path, path.lean, ms), arms, joints, rotations: rots, status };
}
