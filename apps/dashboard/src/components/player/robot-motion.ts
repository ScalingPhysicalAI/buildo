// The teleoperation panel's arm motion, robot-independent: one preparation
// pass per set of gloves (body heading, waist turn and lean, twist
// continuity), then per moment the solved arms (robot-ik.ts) and the glove's
// finger readings. Both robots (Starforge O1, Unitree G1) are posed from this.

import type { GloveSides } from "../viewer/gloves";
import { rotations } from "./hand";
import { GLOVE_STRIDE } from "./loader";
import {
  type ArmFrames,
  type ArmSide,
  type ArmTargets,
  BODY_WINDOWS,
  bodyYaw,
  coupleHands,
  fk,
  forearmHeading,
  headingSums,
  LEAN_WINDOW_MS,
  leanFromScores,
  leanScore,
  palmOf,
  pointing,
  type Quat,
  relativeToBody,
  relativeToUpper,
  REST,
  smoothNeed,
  solveArm,
  targetsFromGlove,
  TwistUnwrap,
  WAIST_WINDOWS,
  waistYaw,
  windowAverage,
} from "./robot-ik";

const SIDES: ArmSide[] = ["left", "right"];
const SLICE = 4000; // samples per slice of the one-off preparation passes

/** Per-glove data the arms need, prepared once per set of gloves. */
export interface Prepared {
  targetsAt: Record<ArmSide, ((i: number) => ArmTargets) | null>;
  turns: Record<ArmSide, Int8Array | null>;
  waist: Record<ArmSide, Float32Array | null>;
  lean: Record<ArmSide, Float32Array | null>;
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

export async function prepare(gloves: GloveSides, cancelled: () => boolean): Promise<Prepared | null> {
  const raw: Partial<Record<ArmSide, (i: number) => ArmTargets>> = {};
  const body: Partial<Record<ArmSide, Float32Array>> = {};
  const short: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g) continue;
    const at = (i: number) => targetsFromGlove(side, rotations(g.track, i, g.cal));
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

  const out: Prepared = { targetsAt: { left: null, right: null }, turns: { left: null, right: null }, waist: { left: null, right: null }, lean: { left: null, right: null } };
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
  return out;
}

/** What the label above each arm says: is it being driven, and by what. */
export type ArmStatus = "live" | "no-glove" | "no-sample" | "no-imu" | "no-forearm" | "no-hand";

export interface Moment {
  waist: number;
  lean: number;
  arms: Record<ArmSide, ArmFrames>;
  /** Each glove's IMU rotations at this moment (for the fingers); null = no sample. */
  rotations: Record<ArmSide, (Quat | null)[] | null>;
  status: Record<ArmSide, ArmStatus>;
}

const REST_FRAMES = { left: fk("left", REST), right: fk("right", REST) };

/** The body and both arms at glove sample indices `idx` (-1 = no sample). */
export function momentAt(prepared: Prepared, gloves: GloveSides, idx: Record<ArmSide, number>): Moment {
  const arms = {} as Record<ArmSide, ArmFrames>;
  const rots: Moment["rotations"] = { left: null, right: null };
  const status = {} as Record<ArmSide, ArmStatus>;
  // Waist and lean from whichever glove has a sample now (both gloves agree: they share one body).
  let waist = 0;
  let lean = 0;
  for (const side of SIDES) {
    if (idx[side] < 0 || !prepared.waist[side]) continue;
    waist = prepared.waist[side]![idx[side]];
    lean = prepared.lean[side]![idx[side]];
  }
  const live: Partial<Record<ArmSide, { t: ArmTargets; i: number }>> = {};
  for (const side of SIDES) {
    const at = prepared.targetsAt[side];
    const g = gloves[side];
    const i = idx[side];
    if (!at || !g || i < 0) {
      arms[side] = REST_FRAMES[side];
      status[side] = g ? "no-sample" : "no-glove";
      continue;
    }
    const t = at(i);
    live[side] = { t, i };
    arms[side] = solveArm(side, t, prepared.turns[side]![i], prepared.waist[side]![i], prepared.lean[side]![i]).frames;
    rots[side] = rotations(g.track, i, g.cal);
    status[side] = t.fore && t.hand ? "live" : t.fore ? "no-hand" : t.hand ? "no-forearm" : "no-imu";
  }
  // Two hands working together: draw the palms towards each other (only the arms move; the hands keep their IMUs).
  const l = live.left;
  const r = live.right;
  const goals = l && r ? coupleHands(palmOf("left", arms.left), palmOf("right", arms.right)) : null;
  if (l && r && goals) {
    arms.left = solveArm("left", l.t, prepared.turns.left![l.i], prepared.waist.left![l.i], prepared.lean.left![l.i], goals[0]).frames;
    arms.right = solveArm("right", r.t, prepared.turns.right![r.i], prepared.waist.right![r.i], prepared.lean.right![r.i], goals[1]).frames;
  }
  return { waist, lean, arms, rotations: rots, status };
}
