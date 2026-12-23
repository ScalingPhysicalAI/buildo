// Unitree G1 (29 DoF, Inspire DFQ five-finger hands) for the teleoperation
// panel: the model file (public/models/g1.bin, built by
// scripts/build-g1-model.py from Unitree's URDF) and the retargeting from
// robot-ik.ts's solved arm onto the G1's own joints.
//
// robot-ik.ts solves each arm once from the gloves: the orientation of the
// upper arm, forearm and hand relative to "arm hanging, palm towards the
// body", plus the waist's turn and lean. The G1 has that same pose (elbow at
// 90 degrees from its zero, wrist at zero), so each link's rotation is
// carried over and turned into the G1's joints exactly, joint by joint down
// the chain:
//   - shoulder pitch / roll / yaw from the upper arm,
//   - elbow from the forearm (as reached by the shoulder),
//   - wrist roll / pitch / yaw from the hand (as reached by the forearm),
// each within Unitree's joint limits. The G1's body is solid: when an arm
// would go into its chest, head, pelvis or thighs, the shoulder rolls out by
// the least that clears it (forearm and hand keep their directions).
// The Inspire hand has one motor per finger (both phalanges move together)
// and two for the thumb (swing across the palm, bend), so each gets the
// matching overall motion of the glove's finger.
//
// Frames: URDF (metres, x forward, y left, z up). Our robot frame (y up,
// facing +z, its left on +x) maps onto it as x_urdf = z, y_urdf = x, z_urdf = y.

import { type ArmFrames, type ArmSide, type Mat3, mmul, mT, mvec, rx, ry, rz, type Vec3 } from "./robot-ik";

export interface G1Joint {
  name: string;
  type: "revolute" | "fixed";
  parent: string;
  child: string;
  xyz: Vec3;
  rpy: Vec3;
  axis?: Vec3;
  limit?: [number, number];
  /** [joint, multiplier, offset]: follows that joint. */
  mimic?: [string, number, number];
}

export interface G1File {
  units: "m";
  root: string;
  joints: G1Joint[];
  links: { name: string; mat: "white" | "dark"; pos: [number, number]; idx: [number, number, 16 | 32] }[];
}

export function parseG1(buf: ArrayBuffer): { meta: G1File; base: number } {
  if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== "URD1") throw new Error("G1 model: bad file");
  const n = new DataView(buf).getUint32(4, true);
  return { meta: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))) as G1File, base: 8 + n };
}

/** URDF rpy (fixed axes x, then y, then z). */
export const rpyMat = ([r, p, y]: Vec3): Mat3 => mmul(mmul(rz(y), ry(p)), rx(r));

/** Robot frame (robot-ik) -> URDF frame, as a rotation: P^T R P. */
const P: Mat3 = [0, 1, 0, 0, 0, 1, 1, 0, 0]; // urdf -> robot frame
const toUrdf = (m: Mat3) => mmul(mmul(mT(P), m), P);

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const clampTo = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const D = Math.PI / 180;

const ARM = ["shoulder_pitch", "shoulder_roll", "shoulder_yaw", "elbow", "wrist_roll", "wrist_pitch", "wrist_yaw"] as const;
const FINGERS = ["index", "middle", "ring", "pinky"] as const;
/** G1 arm at rest (hanging, palm towards the body): elbow at 90 degrees from its zero. */
const REST_Q = [0, 0, 0, Math.PI / 2, 0, 0, 0];

type Box = [Vec3, Vec3];
// Solids (metres), measured from Unitree's meshes. Upper: torso frame (turns with the waist).
const UPPER_SOLIDS: Box[] = [
  [[-0.067, -0.104, -0.01], [0.084, 0.104, 0.32]], // chest and stomach
  [[-0.062, -0.078, 0.28], [0.078, 0.078, 0.49]], // head
];
// Lower: the torso frame at zero waist (fixed to the pelvis): pelvis and thighs.
const LOWER_SOLIDS: Box[] = [
  [[-0.055, -0.07, -0.2], [0.065, 0.07, -0.04]],
  [[-0.045, 0.064, -0.8], [0.102, 0.165, -0.11]],
  [[-0.045, -0.165, -0.8], [0.102, -0.064, -0.11]],
];
const R_UPPER = 0.034;
const R_FORE = 0.032;
const R_HAND = 0.036;
/** Inspire hand: base to fingertips (fingers along the hand base's -y). */
const HAND_LEN = 0.2;

function boxDistance(p: Vec3, [lo, hi]: Box): number {
  const dx = Math.max(lo[0] - p[0], 0, p[0] - hi[0]);
  const dy = Math.max(lo[1] - p[1], 0, p[1] - hi[1]);
  const dz = Math.max(lo[2] - p[2], 0, p[2] - hi[2]);
  const out = Math.hypot(dx, dy, dz);
  if (out > 0) return out;
  return -Math.min(p[0] - lo[0], hi[0] - p[0], p[1] - lo[1], hi[1] - p[1], p[2] - lo[2], hi[2] - p[2]);
}

/**
 * Of several joint sets giving the same rotation, each angle wrapped into
 * range, the one least outside the limits; among those equally inside, the
 * one nearest `prev` (the previous moment's angles), so the arm never flips
 * between two equivalent solutions.
 */
function pick(cands: number[][], lims: [number, number][], prev: number[] | null = null): number[] {
  const over = (x: number, [lo, hi]: [number, number]) => Math.max(lo - x, 0, x - hi);
  let best = cands[0];
  let bestKey = [Infinity, Infinity];
  for (const cand of cands) {
    const s = cand.map((v, i) => {
      let w = v;
      for (const k of [-2, -1, 1, 2]) {
        const x = v + k * 2 * Math.PI;
        const o = over(x, lims[i]);
        const ow = over(w, lims[i]);
        if (o < ow - 1e-9 || (o <= ow + 1e-9 && prev && Math.abs(x - prev[i]) < Math.abs(w - prev[i]))) w = x;
      }
      return w;
    });
    const o = s.reduce((acc, v, i) => acc + over(v, lims[i]), 0);
    const dist = prev ? s.reduce((acc, v, i) => acc + (v - prev[i]) ** 2, 0) : 0;
    if (o < bestKey[0] - 1e-9 || (o <= bestKey[0] + 1e-9 && dist < bestKey[1])) {
      bestKey = [o, dist];
      best = s;
    }
  }
  return best;
}

/** Joint values by name (radians); mimic joints are filled in by the renderer. */
export type G1Pose = Record<string, number>;

interface ArmChain {
  joints: G1Joint[]; // the 7 arm joints, torso to wrist
  base: G1Joint; // fixed wrist -> hand base
  rest: { upper: Mat3; fore: Mat3; hand: Mat3 };
  /** Outward shoulder roll: +1 left, -1 right. */
  out: number;
}

export class G1Retarget {
  private readonly arms: Record<ArmSide, ArmChain>;
  private readonly byName: Map<string, G1Joint>;

  constructor(meta: G1File) {
    this.byName = new Map(meta.joints.map((j) => [j.name, j]));
    const need = (n: string) => {
      const j = this.byName.get(n);
      if (!j) throw new Error(`G1 model: missing ${n}`);
      return j;
    };
    const chain = (side: ArmSide): ArmChain => {
      const joints = ARM.map((n) => need(`${side}_${n}_joint`));
      // The decomposition below relies on Unitree's layout: pitch(y), roll(x), yaw(z), elbow(y), wrist roll(x), pitch(y), yaw(z),
      // with only the shoulder pitch / roll origins rotated (the roll one about x alone).
      const axes = ["y", "x", "z", "y", "x", "y", "z"];
      joints.forEach((j, i) => {
        const a = j.axis ?? [0, 0, 0];
        const want = axes[i] === "x" ? [1, 0, 0] : axes[i] === "y" ? [0, 1, 0] : [0, 0, 1];
        if (a.some((v, k) => Math.abs(v - want[k]) > 1e-6)) throw new Error(`G1 model: unexpected axis on ${j.name}`);
        if (i >= 2 && j.rpy.some((v) => Math.abs(v) > 1e-6)) throw new Error(`G1 model: unexpected origin rotation on ${j.name}`);
      });
      if (Math.abs(joints[1].rpy[1]) > 1e-6 || Math.abs(joints[1].rpy[2]) > 1e-6) throw new Error("G1 model: unexpected shoulder roll origin");
      const f = this.frames(joints, REST_Q);
      return { joints, base: need(`${side === "left" ? "L" : "R"}_base_link_joint`), rest: { upper: f.upper, fore: f.fore, hand: f.hand }, out: side === "left" ? 1 : -1 };
    };
    this.arms = { left: chain("left"), right: chain("right") };
  }

  /** Link orientations (torso frame) for arm joint values q. */
  private frames(j: G1Joint[], q: number[]) {
    const upper = mmul(mmul(mmul(mmul(rpyMat(j[0].rpy), ry(q[0])), rpyMat(j[1].rpy)), rx(q[1])), rz(q[2]));
    const fore = mmul(upper, ry(q[3]));
    const hand = mmul(mmul(mmul(fore, rx(q[4])), ry(q[5])), rz(q[6]));
    return { upper, fore, hand };
  }

  /** Joint positions along the arm (torso frame): shoulder, elbow, wrist, hand base, fingertips. */
  private points(a: ArmChain, q: number[]): Vec3[] {
    const j = a.joints;
    let R = mmul(rpyMat(j[0].rpy), ry(q[0]));
    const S0 = j[0].xyz;
    const S1 = add(S0, mvec(R, j[1].xyz));
    R = mmul(mmul(R, rpyMat(j[1].rpy)), rx(q[1]));
    const S2 = add(S1, mvec(R, j[2].xyz));
    R = mmul(R, rz(q[2]));
    const E = add(S2, mvec(R, j[3].xyz));
    R = mmul(R, ry(q[3]));
    const W = add(E, mvec(R, j[4].xyz));
    R = mmul(R, rx(q[4]));
    const W1 = add(W, mvec(R, j[5].xyz));
    R = mmul(R, ry(q[5]));
    const W2 = add(W1, mvec(R, j[6].xyz));
    R = mmul(R, rz(q[6]));
    const B = add(W2, mvec(R, a.base.xyz));
    const Rb = mmul(R, rpyMat(a.base.rpy));
    const T = add(B, mvec(Rb, [0, -HAND_LEN, 0]));
    return [S1, E, W, B, T];
  }

  /** How deep (m) the arm goes into the body; <= 0 = clear. */
  penetration(side: ArmSide, q: number[], waist: number, lean: number): number {
    const [S, E, W, B, T] = this.points(this.arms[side], q);
    // Torso frame -> the pelvis-fixed frame: the waist turns (z) and leans (y) about its joint.
    const toLower = mmul(rz(waist), ry(lean));
    const lower = (p: Vec3): Vec3 => mvec(toLower, p);
    let worst = -Infinity;
    const seg = (a: Vec3, b: Vec3, r: number, from: number) => {
      for (let k = 0; k <= 6; k++) {
        const t = from + ((1 - from) * k) / 6;
        const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        for (const box of UPPER_SOLIDS) worst = Math.max(worst, r - boxDistance(p, box));
        const pl = lower(p);
        for (const box of LOWER_SOLIDS) worst = Math.max(worst, r - boxDistance(pl, box));
      }
    };
    // The upper arm's top third sits in the shoulder joint, beside the chest by design.
    seg(S, E, R_UPPER, 0.35);
    seg(E, W, R_FORE, 0);
    seg(W, B, R_HAND, 0);
    seg(B, T, R_HAND, 0);
    return worst;
  }

  /** The G1 arm joints that reach the given link orientations (robot-ik frames), shoulder rolled out by `outward`. */
  private solve(a: ArmChain, f: ArmFrames, outward: number, prev: number[] | null = null): number[] {
    const j = a.joints;
    const lim = (i: number) => j[i].limit ?? [-Math.PI, Math.PI];
    const U = mmul(toUrdf(f.upper), a.rest.upper);
    const F = mmul(toUrdf(f.fore), a.rest.fore);
    const H = mmul(toUrdf(f.hand), a.rest.hand);

    // Shoulder: O1^T U = Ry(q1) Rx(b + q2) Rz(q3), with O2 = Rx(b).
    const m = mmul(mT(rpyMat(j[0].rpy)), U);
    const b = j[1].rpy[0];
    const c = Math.atan2(-m[5], Math.hypot(m[3], m[4]));
    const y1 = Math.atan2(m[2], m[8]);
    const y3 = Math.atan2(m[3], m[4]);
    // Both Euler solutions of the same rotation: the one Unitree's limits allow.
    const shoulder = pick([[y1, c - b, y3], [y1 + Math.PI, Math.PI - c - b, y3 + Math.PI]], [lim(0), lim(1), lim(2)], prev && prev.slice(0, 3));
    const q = [...shoulder.map((v, i) => clampTo(v, lim(i))), 0, 0, 0, 0];
    if (outward) {
      // Rolled out to clear the body: the upper arm moves, so the shoulder's yaw (which turns the elbow's
      // plane) and the elbow are solved again to keep the forearm pointing the same way.
      q[1] = clampTo(q[1] + a.out * outward, lim(1));
      const R = mmul(mmul(mmul(rpyMat(j[0].rpy), ry(q[0])), rpyMat(j[1].rpy)), rx(q[1]));
      // The forearm runs along the elbow link's x axis.
      const d = mvec(mT(R), [F[0], F[3], F[6]]);
      const h = Math.hypot(d[0], d[1]);
      const yaw = h < 1e-3 ? q[2] : Math.atan2(d[1], d[0]);
      const el = Math.atan2(-d[2], h);
      // Two ways to reach it (yaw half a turn round, elbow mirrored): within the limits, nearest the unrolled yaw.
      const cands = [[yaw, el], [yaw + Math.PI, Math.PI - el]].sort((x, y) => Math.abs(angDiff(x[0], q[2])) - Math.abs(angDiff(y[0], q[2])));
      const [q3, q4] = pick(cands, [lim(2), lim(3)], prev && prev.slice(2, 4));
      q[2] = clampTo(q3, lim(2));
      q[3] = clampTo(q4, lim(3));
    }
    const Ua = this.frames(j, q).upper;
    if (!outward) {
      // Elbow: best rotation about y taking the reached upper arm to the forearm.
      const e = mmul(mT(Ua), F);
      q[3] = clampTo(Math.atan2(e[2] - e[6], e[0] + e[8]), lim(3));
    }

    // Wrist: X-Y-Z from the reached forearm to the hand.
    const Fa = mmul(Ua, ry(q[3]));
    const w = mmul(mT(Fa), H);
    const r = Math.atan2(-w[5], w[8]);
    const p = Math.atan2(w[2], Math.hypot(w[0], w[1]));
    const yw = Math.atan2(-w[1], w[0]);
    // Both Euler solutions of the same rotation: the one Unitree's limits allow.
    const wrist = pick([[r, p, yw], [r + Math.PI, Math.PI - p, yw + Math.PI]], [lim(4), lim(5), lim(6)], prev && prev.slice(4, 7));
    wrist.forEach((v, i) => (q[4 + i] = clampTo(v, lim(4 + i))));
    return q;
  }

  /** G1 arm joint values for robot-ik's solved arm, kept out of the body. */
  /** Whether the arm posed after these link frames (without rolling the shoulder out) keeps clear of the G1's body. */
  clearOf(side: ArmSide, f: ArmFrames, waist: number, lean: number): boolean {
    return this.penetration(side, this.solve(this.arms[side], f, 0), waist, lean) <= 0;
  }

  /** One arm's 7 joint angles for these link frames, clear of the body; `prev` = the previous moment's (continuity). */
  arm(side: ArmSide, f: ArmFrames, waist: number, lean: number, prev: number[] | null = null): number[] {
    const a = this.arms[side];
    const q = this.solve(a, f, 0, prev);
    const pen0 = this.penetration(side, q, waist, lean);
    if (pen0 <= 0) return q;
    // Roll the shoulder out by the least that clears the body (search, then refine).
    let lo = 0;
    let hi = -1;
    let best = { q, pen: pen0 };
    for (let d = 5 * D; d <= 60 * D + 1e-9; d += 5 * D) {
      const qd = this.solve(a, f, d, prev);
      const pen = this.penetration(side, qd, waist, lean);
      if (pen <= 0) {
        hi = d;
        break;
      }
      lo = d;
      if (pen < best.pen) best = { q: qd, pen };
    }
    if (hi < 0) return best.q;
    for (let k = 0; k < 6; k++) {
      const mid = (lo + hi) / 2;
      if (this.penetration(side, this.solve(a, f, mid, prev), waist, lean) <= 0) hi = mid;
      else lo = mid;
    }
    return this.solve(a, f, hi, prev);
  }

  /**
   * The whole pose: waist, both arms, both Inspire hands. `joints` = the
   * arms' joint angles already solved along the recording (robot-motion's
   * path), else they are solved from `arms`. `fingers` is robot-ik's
   * fingerAngles per side (null = straight).
   */
  pose(p: { waist: number; lean: number; arms: Record<ArmSide, ArmFrames>; joints?: Record<ArmSide, number[] | null>; fingers: Record<ArmSide, (number[] | null)[]> }): G1Pose {
    const out: G1Pose = {};
    const lim = (n: string, v: number) => clampTo(v, this.byName.get(n)?.limit ?? [-Math.PI, Math.PI]);
    out.waist_yaw_joint = lim("waist_yaw_joint", p.waist);
    out.waist_pitch_joint = lim("waist_pitch_joint", p.lean);
    for (const side of ["left", "right"] as ArmSide[]) {
      const q = p.joints?.[side] ?? this.arm(side, p.arms[side], out.waist_yaw_joint, out.waist_pitch_joint);
      ARM.forEach((n, i) => (out[`${side}_${n}_joint`] = q[i]));
      const H = side === "left" ? "L" : "R";
      const f = p.fingers[side] ?? [];
      // Fingers: one motor each, both phalanges together; the finger's average bend at its base and middle knuckles.
      FINGERS.forEach((name, k) => {
        const a = f[k + 1];
        out[`${H}_${name}_proximal_joint`] = lim(`${H}_${name}_proximal_joint`, a ? (a[0] + a[1]) / 2 : 0);
      });
      // Thumb: swing across the palm from its base joint; bend from the two joints above it.
      const t = f[0];
      out[`${H}_thumb_proximal_yaw_joint`] = lim(`${H}_thumb_proximal_yaw_joint`, t ? (t[0] / (70 * D)) * 1.3 : 0);
      out[`${H}_thumb_proximal_pitch_joint`] = lim(`${H}_thumb_proximal_pitch_joint`, t ? (t[1] + t[2]) / 4 : 0);
    }
    return out;
  }
}
