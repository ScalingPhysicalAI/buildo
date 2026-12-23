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
  matToQuat,
  O1_REACH,
  type ReachBody,
  wristGoals,
  pointing,
  quatToMat,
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
function solveAt(p: Prepared, gloves: GloveSides, ms: number, prev: Partial<Record<ArmSide, Vec3>>, body: ReachBody) {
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
  for (const side of SIDES) {
    const c = now[side];
    if (!c) continue;
    const sol = solveReach(side, c.t, p.turns[side]![c.i], waist, lean, goals[side], prev[side] ?? null, body);
    prev[side] = sol.upperDir;
    arms[side] = sol.frames;
  }
  return { arms, waist, lean };
}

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
  const prev: Partial<Record<ArmSide, Vec3>> = {};
  for (let k = 0; k < n; k++) {
    const r = solveAt(p, gloves, start + k * PATH_DT, prev, body);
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
    if (k % 400 === 399) {
      await idle();
      if (cancelled()) return null;
    }
  }
  const arms: Trajectory["arms"] = { left: null, right: null };
  for (const side of SIDES) if (raw[side]) arms[side] = smoothPath(raw[side]!, n);
  const path: Trajectory = { t0: start, n, arms, joints: { left: null, right: null }, waist, lean };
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
    rots[side] = rotations(prepared.tracks[side] ?? g.track, i, g.cal);
    status[side] = t.fore && t.hand ? "live" : t.fore ? "no-hand" : t.hand ? "no-forearm" : "no-imu";
  }
  return { waist: pathValue(path, path.waist, ms), lean: pathValue(path, path.lean, ms), arms, joints, rotations: rots, status };
}
