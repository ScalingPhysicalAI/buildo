// Inverse kinematics for the teleoperation panel: turns one glove's IMU
// rotations into the 7 joint angles of the robot arm on that side.
//
// What the data gives (per glove, from hand.ts rotations(), i.e. relative to
// the calibration pose "hand flat, palm down", arm pointing forward):
//   - the forearm IMU (slot 11): which way the forearm points
//   - the back-of-hand IMU (slot 10): the hand's full orientation
// Neither the upper arm nor any position is measured, so the arm is solved
// with the task setup of dora-openarm-kinematics (frame orientation targets
// plus a posture prior), in closed form rather than by iterating: exact,
// deterministic (the same data always gives the same arm, playing or
// scrubbing) and free of local minima. The data tasks are met exactly:
//   - forearm direction: the elbow bends by the angle between the upper arm
//     and the measured forearm, in their common plane;
//   - hand orientation: the rest of the rotation is split over forearm
//     rotation, wrist flexion and wrist deviation, within their limits.
// The one thing the data can't fix, where the elbow is, comes from a reach
// prior (upperArmPrior): the higher the forearm points, the more the upper
// arm is raised, in the forearm's own heading.
//
// Robot frame: metres or cm alike (only directions are used), y up, the
// robot faces +z (towards the viewer), its own left arm is on +x.

export type Quat = [number, number, number, number]; // w, x, y, z
type Vec3 = [number, number, number];
type Mat3 = number[]; // row-major 3x3

export type ArmSide = "left" | "right";
export const JOINT_NAMES = [
  "Shoulder flexion",
  "Shoulder abduction",
  "Upper-arm rotation",
  "Elbow flexion",
  "Forearm rotation",
  "Wrist flexion",
  "Wrist deviation",
] as const;
const D = Math.PI / 180;
/** Joint limits in radians, anatomical sign (flexion / abduction positive). */
export const LIMITS: [number, number][] = [
  [-50 * D, 180 * D],
  [-30 * D, 170 * D],
  [-90 * D, 90 * D],
  [0, 145 * D],
  [-100 * D, 100 * D],
  [-75 * D, 80 * D],
  [-30 * D, 30 * D],
];
/** Arm hanging at the side: the CAD model's own pose. */
export const REST: number[] = [0, 0, 0, 0, 0, 0, 0];

// ---------------------------------------------------------------- rotations
const mmul = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
};
const mvec = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const mT = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const rx = (a: number): Mat3 => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const ry = (a: number): Mat3 => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rz = (a: number): Mat3 => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

export function quatToMat([w, x, y, z]: Quat): Mat3 {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

export function matToQuat(m: Mat3): Quat {
  const t = m[0] + m[4] + m[8];
  let q: Quat;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [0.25 * s, (m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s];
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    q = [(m[7] - m[5]) / s, 0.25 * s, (m[1] + m[3]) / s, (m[2] + m[6]) / s];
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    q = [(m[2] - m[6]) / s, (m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s];
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    q = [(m[3] - m[1]) / s, (m[2] + m[6]) / s, (m[5] + m[7]) / s, 0.25 * s];
  }
  return q;
}

/** Rotation vector (axis * angle) of m. */
function logMat(m: Mat3): Vec3 {
  const c = Math.min(1, Math.max(-1, (m[0] + m[4] + m[8] - 1) / 2));
  const a = Math.acos(c);
  const v: Vec3 = [m[7] - m[5], m[2] - m[6], m[3] - m[1]];
  const s = Math.sin(a);
  if (s < 1e-6) {
    if (a < 1e-6) return [v[0] / 2, v[1] / 2, v[2] / 2];
    // ~180 degrees: axis from the diagonal.
    const ax = norm([Math.sqrt(Math.max(0, (m[0] + 1) / 2)), Math.sign(m[1] || 1) * Math.sqrt(Math.max(0, (m[4] + 1) / 2)), Math.sign(m[2] || 1) * Math.sqrt(Math.max(0, (m[8] + 1) / 2))]);
    return [ax[0] * a, ax[1] * a, ax[2] * a];
  }
  const k = a / (2 * s);
  return [v[0] * k, v[1] * k, v[2] * k];
}

// ---------------------------------------------------------------- kinematics
export interface ArmFrames {
  /** Orientation of each link relative to its rest (hanging) pose. */
  upper: Mat3;
  fore: Mat3;
  hand: Mat3;
}

/** Forward kinematics (orientations only; link lengths come from the model). */
export function fk(side: ArmSide, q: number[]): ArmFrames {
  const s = side === "left" ? 1 : -1;
  const upper = mmul(mmul(rx(-q[0]), rz(s * q[1])), ry(s * q[2]));
  const fore = mmul(mmul(upper, rx(-q[3])), ry(s * q[4]));
  const hand = mmul(mmul(fore, rz(-s * q[5])), rx(-q[6]));
  return { upper, fore, hand };
}

const DOWN: Vec3 = [0, -1, 0];

/**
 * The hand link's orientation (relative to the model's rest) in the glove
 * calibration pose: forearm forward, hand flat, palm down, thumb towards the
 * body. In the model the hand hangs with the palm towards the body, thumb
 * forward.
 */
function calibrationHand(side: ArmSide): Mat3 {
  return mmul(rz(side === "left" ? 90 * D : -90 * D), rx(-90 * D));
}

/** Glove view space (y up, calibration arm along -z) -> robot (faces +z): 180 degrees about y. */
const VIEW_TO_ROBOT: Mat3 = [-1, 0, 0, 0, 1, 0, 0, 0, -1];

export interface ArmTargets {
  /** Unit direction the forearm points (elbow -> wrist), robot frame; null = forearm IMU absent. */
  fore: Vec3 | null;
  /** Hand orientation relative to the model's rest pose; null = hand IMU absent. */
  hand: Mat3 | null;
}

/** IK targets from the glove's calibrated rotations (hand.ts rotations(): [slot] -> quat or null). */
export function targetsFromGlove(side: ArmSide, rotations: (Quat | null)[]): ArmTargets {
  const toRobot = (q: Quat) => mmul(mmul(VIEW_TO_ROBOT, quatToMat(q)), VIEW_TO_ROBOT);
  const fq = rotations[11];
  const hq = rotations[10];
  return {
    fore: fq ? norm(mvec(toRobot(fq), [0, 0, 1])) : null,
    hand: hq ? mmul(toRobot(hq), calibrationHand(side)) : null,
  };
}

// ---------------------------------------------------------------- body heading
/**
 * The IMUs' heading is relative to the direction the collector faced when
 * calibrating, and drifts; people also turn around while working. With no
 * sensor on the body, the body's heading is taken as where the forearms point
 * on average over a few seconds either side (people face their work), from
 * both gloves together so both arms share one body. Elevation (up / down,
 * from gravity) is untouched; only the heading is re-centred.
 */
export const HEADING_WINDOW_MS = 8000;
/** A longer window underneath, for stretches where the forearms hang (little heading to go on). */
const HEADING_FALLBACK_MS = 30000;
const FALLBACK_WEIGHT = 0.5;

/** Unit horizontal-ish direction a glove sample's forearm (or hand) points, or null. */
export function pointing(t: ArmTargets): Vec3 | null {
  return t.fore ?? (t.hand ? norm(mvec(t.hand, DOWN)) : null);
}

/**
 * Per sample, the sum of the forearm's horizontal direction over
 * +-HEADING_WINDOW_MS, plus half the sum over +-30 s (x, z interleaved).
 * Summed, not averaged, so a second glove's sums can simply be added;
 * near-vertical forearms count little.
 */
export function headingSums(count: number, timeMs: (i: number) => number, dirAt: (i: number) => Vec3 | null): Float32Array {
  const px = new Float64Array(count + 1);
  const pz = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    const d = dirAt(i);
    px[i + 1] = px[i] + (d ? d[0] : 0);
    pz[i + 1] = pz[i] + (d ? d[2] : 0);
  }
  const out = new Float32Array(count * 2);
  for (const [win, w] of [[HEADING_WINDOW_MS, 1], [HEADING_FALLBACK_MS, FALLBACK_WEIGHT]]) {
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < count; i++) {
      const t = timeMs(i);
      while (timeMs(lo) < t - win) lo++;
      while (hi < count && timeMs(hi) <= t + win) hi++;
      out[i * 2] += w * (px[hi] - px[lo]);
      out[i * 2 + 1] += w * (pz[hi] - pz[lo]);
    }
  }
  return out;
}

/** Body heading (radians about +y, 0 = robot forward) from summed directions; 0 when there is no heading. */
export function bodyYaw(sx: number, sz: number): number {
  return Math.hypot(sx, sz) > 1e-6 ? Math.atan2(sx, sz) : 0;
}

/** Targets turned by -yaw about the vertical, i.e. relative to a body facing `yaw`. */
export function relativeToBody(t: ArmTargets, yaw: number): ArmTargets {
  if (!yaw) return t;
  const r = ry(-yaw);
  return { fore: t.fore ? mvec(r, t.fore) : null, hand: t.hand ? mmul(r, t.hand) : null };
}

/**
 * Reach prior: the elbow angle by the forearm's elevation (degrees above
 * level). Forearm down -> arm hanging, elbow a little bent; level (table
 * work) -> elbow ~70 degrees, upper arm mostly down; pointing up (shelf) ->
 * elbow opening again, so the upper arm is raised in front.
 */
const PRIOR_ELEV = [-90, -60, -20, 10, 45, 90];
const PRIOR_ELBOW = [10, 25, 60, 75, 40, 30];
function interp(x: number, xs: number[], ys: number[]) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
}
const rotate = (v: Vec3, axis: Vec3, ang: number): Vec3 => {
  // Rodrigues, axis unit and perpendicular to v.
  const c = Math.cos(ang);
  const sn = Math.sin(ang);
  const k = cross(axis, v);
  return [v[0] * c + k[0] * sn, v[1] * c + k[1] * sn, v[2] * c + k[2] * sn];
};

/**
 * Upper-arm direction for a forearm direction `fore` (unit, robot frame): the
 * forearm turned back by the prior's elbow angle, in the plane that puts the
 * elbow below / behind the hand (left arm; the right arm is its mirror image).
 * The turning axis, (+x off the forearm) + (forearm x down), is defined for
 * every forearm direction except pointing straight backwards.
 */
export function upperArmPrior(side: ArmSide, fore: Vec3): Vec3 {
  const m = side === "left" ? 1 : -1;
  const f: Vec3 = [fore[0] * m, fore[1], fore[2]];
  const elbow = interp(Math.asin(Math.max(-1, Math.min(1, f[1]))) / D, PRIOR_ELEV, PRIOR_ELBOW) * D;
  let axis: Vec3 = [1 - f[0] * f[0] + f[2], -f[0] * f[1], -f[0] * f[2] - f[0]];
  if (Math.hypot(axis[0], axis[1], axis[2]) < 1e-6) axis = [0, 1, 0]; // straight backwards
  const u = rotate(f, norm(axis), elbow);
  return norm([u[0] * m, u[1], u[2]]);
}

// ---------------------------------------------------------------- solver
const ELBOW_MAX = LIMITS[3][1];
/** How far the elbow may swing out around the forearm to absorb twist. */
const SWING: [number, number] = [-100 * D, 100 * D];
/** Largest hand twist the arm can show: forearm rotation range plus the elbow swing. */
const MAX_TWIST = LIMITS[4][1] + SWING[1];
/** Rotation matrix about a unit axis. */
function rotationAbout([x, y, z]: Vec3, a: number): Mat3 {
  const c = Math.cos(a);
  const sn = Math.sin(a);
  const t = 1 - c;
  return [t * x * x + c, t * x * y - sn * z, t * x * z + sn * y, t * x * y + sn * z, t * y * y + c, t * y * z - sn * x, t * x * z - sn * y, t * y * z + sn * x, t * z * z + c];
}
const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
const angleOf = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

export interface Solution {
  /** Joint angles (radians), JOINT_NAMES order. */
  q: number[];
  frames: ArmFrames;
  /** Remaining angle error (degrees) of each data task; null = that IMU absent. */
  foreErrDeg: number | null;
  handErrDeg: number | null;
}

/** The arm up to the wrist (forearm exact, elbow from the prior); null = no IMU data. */
function armBase(side: ArmSide, t: ArmTargets) {
  if (!t.fore && !t.hand) return null;
  // Without the forearm IMU, the hand's pointing direction stands in for it.
  const f = t.fore ?? norm(mvec(t.hand!, DOWN));
  // Upper arm from the reach prior (always at least 10 degrees off the
  // forearm, so the elbow's bending plane is always defined).
  const u = upperArmPrior(side, f);
  const elbow = Math.min(ELBOW_MAX, angleOf(u, f));
  // Upper-arm frame: -y along the arm, +z the way the elbow bends (towards the forearm).
  const z = norm([f[0] - u[0] * dot(f, u), f[1] - u[1] * dot(f, u), f[2] - u[2] * dot(f, u)]);
  const y: Vec3 = [-u[0], -u[1], -u[2]];
  const x = cross(y, z);
  const upper: Mat3 = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  return { f, elbow, upper, fore4: mmul(upper, rx(-elbow)) };
}

/** fore4^T * hand = Ry(a) Rz(b) Rx(c); a in (-pi, pi]. */
function wristEuler(fore4: Mat3, hand: Mat3) {
  const r = mmul(mT(fore4), hand);
  return { a: Math.atan2(-r[6], r[0]), b: Math.asin(Math.max(-1, Math.min(1, r[3]))), c: Math.atan2(-r[5], r[4]) };
}

/**
 * Keeps the hand's twist about the forearm continuous over a recording. The
 * twist is only known modulo a full turn, so on its own it would flip from
 * +180 to -180 degrees (and the elbow with it); one pass over the track picks
 * the branch nearest the previous sample's, like a real wrist turning.
 * turns[i] = whole turns to add at sample i. Runs in slices (step()) so long
 * recordings don't block the page.
 */
export class TwistUnwrap {
  readonly turns: Int8Array;
  done = 0;
  private last: number | null = null;
  constructor(
    private readonly side: ArmSide,
    count: number,
    private readonly targetsAt: (i: number) => ArmTargets
  ) {
    this.turns = new Int8Array(count);
  }
  /** Process up to `n` more samples; true once the whole track is done. */
  step(n: number): boolean {
    const end = Math.min(this.turns.length, this.done + n);
    for (let i = this.done; i < end; i++) {
      const t = this.targetsAt(i);
      const base = t.hand ? armBase(this.side, t) : null;
      if (!base) {
        this.turns[i] = 0;
        this.last = null;
        continue;
      }
      const a = wristEuler(base.fore4, t.hand!).a;
      let k = this.last === null ? 0 : Math.round((this.last - a) / (2 * Math.PI));
      // Stay continuous a little past what forearm rotation plus elbow swing can
      // show (the hand's twist is then briefly short, better than the elbow
      // flipping over); well past it, start again from the plain value.
      if (Math.abs(a + 2 * Math.PI * k) > MAX_TWIST + 60 * D) k = 0;
      this.turns[i] = k;
      this.last = a + 2 * Math.PI * k;
    }
    this.done = end;
    return end >= this.turns.length;
  }
}

/**
 * Solve one arm from its targets. `turns` (from TwistUnwrap) picks the hand
 * twist's branch; 0 = the plain value. No IMU at all: the arm hangs at rest.
 */
export function solveArm(side: ArmSide, t: ArmTargets, turns = 0): Solution {
  const s = side === "left" ? 1 : -1;
  const base = armBase(side, t);
  if (!base) return { q: REST.slice(), frames: fk(side, REST), foreErrDeg: null, handErrDeg: null };
  const { f, elbow } = base;
  let { upper, fore4 } = base;

  // Wrist: fore4^T * hand = Ry(s q5) Rz(-s q6) Rx(-q7). Twist beyond the
  // forearm's rotation range swings the elbow out around the forearm axis
  // instead (as people do), which keeps the forearm exact and the hand reachable.
  let q5 = 0;
  let q6 = 0;
  let q7 = 0;
  if (t.hand) {
    let w = wristEuler(fore4, t.hand);
    const a = w.a + 2 * Math.PI * turns;
    const excess = s * a - clamp(s * a, LIMITS[4]);
    if (excess) {
      const swing = rotationAbout([-f[0], -f[1], -f[2]], clamp(s * excess, SWING));
      upper = mmul(swing, upper);
      fore4 = mmul(swing, fore4);
      w = wristEuler(fore4, t.hand);
    }
    q5 = clamp(s * w.a, LIMITS[4]);
    q6 = clamp(-s * w.b, LIMITS[5]);
    q7 = clamp(-w.c, LIMITS[6]);
  }
  const fore = mmul(fore4, ry(s * q5));
  const hand = mmul(mmul(fore, rz(-s * q6)), rx(-q7));

  // Shoulder joint angles (display / limits only): upper = Rx(-q1) Rz(s q2) Ry(s q3).
  const q1 = -Math.atan2(upper[7], upper[4]);
  const q2 = s * Math.asin(Math.max(-1, Math.min(1, -upper[1])));
  const q3 = s * Math.atan2(upper[2], upper[0]);
  const q = [q1, q2, q3, elbow, q5, q6, q7];

  const foreNow = mvec(fore, DOWN);
  return {
    q,
    frames: { upper, fore, hand },
    foreErrDeg: t.fore ? angleOf(foreNow, t.fore) / D : null,
    handErrDeg: t.hand ? Math.hypot(...logMat(mmul(t.hand, mT(hand)))) / D : null,
  };
}
