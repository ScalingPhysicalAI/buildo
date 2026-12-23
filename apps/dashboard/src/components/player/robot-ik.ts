// Inverse kinematics for the teleoperation panel: turns the gloves' IMU
// rotations into the robot arms' poses.
//
// What the data gives (per glove, from hand.ts rotations(), i.e. relative to
// the calibration pose "hand flat, palm down", arm pointing forward):
//   - the forearm IMU (slot 11): which way the forearm points
//   - the back-of-hand IMU (slot 10): the hand's full orientation
// Neither the upper arm nor any position is measured. The person's elbow
// comes from a posture prior (upperArmPrior): the upper arm hangs a little
// forward, as in table and hand work, and lifts as the forearm points up.
// With adult arm lengths that gives where the person's wrists are.
//
// The robot's wrists go to the same places, scaled to its reach about its
// own shoulders, and the hands keep the IMU's orientation (wristGoals,
// solveReach); when the two hands work together the robot's palms keep the
// person's distance apart. Its elbow then follows from the arm's lengths
// (law of cosines) plus one free swivel, chosen so the hand's orientation
// stays within the wrist's limits, the arm stays out of the body, and the
// arm stays near the person's forearm and the moment before. This is the
// end-effector retargeting of dora-openarm-kinematics (pose targets plus a
// posture regulariser), solved in closed form plus a one-dimensional search:
// deterministic and fast.
//
// The older solver (solveArm: forearm direction exact, elbow from the prior,
// swung around the forearm to clear the body) remains the fallback.
//
// Robot frame: cm (model space), y up, the robot faces +z (towards the
// viewer), its own left arm is on +x.

export type Quat = [number, number, number, number]; // w, x, y, z
export type Vec3 = [number, number, number];
export type Mat3 = number[]; // row-major 3x3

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
export const mmul = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
};
export const mvec = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
export const mT = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
export const rx = (a: number): Mat3 => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
export const ry = (a: number): Mat3 => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
export const rz = (a: number): Mat3 => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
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
const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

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
/** Body heading: forearms over +-8 s, plus half of +-30 s for stretches where they hang. */
export const BODY_WINDOWS: [number, number][] = [
  [8000, 1],
  [30000, 0.5],
];
/** Waist: where the forearms point over +-1.5 s. */
export const WAIST_WINDOWS: [number, number][] = [[1500, 1]];

/** Unit horizontal-ish direction a glove sample's forearm (or hand) points, or null. */
export function pointing(t: ArmTargets): Vec3 | null {
  return t.fore ?? (t.hand ? norm(mvec(t.hand, DOWN)) : null);
}

/**
 * Per sample, the weighted sums over time windows either side of the
 * forearm's direction (x, z) and of the sample count (stride 3). Summed, not
 * averaged, so a second glove's sums can simply be added; near-vertical
 * forearms count little.
 */
export function headingSums(count: number, timeMs: (i: number) => number, dirAt: (i: number) => Vec3 | null, windows: [number, number][]): Float32Array {
  const px = new Float64Array(count + 1);
  const pz = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    const d = dirAt(i);
    px[i + 1] = px[i] + (d ? d[0] : 0);
    pz[i + 1] = pz[i] + (d ? d[2] : 0);
  }
  const out = new Float32Array(count * 3);
  for (const [win, w] of windows) {
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < count; i++) {
      const t = timeMs(i);
      while (timeMs(lo) < t - win) lo++;
      while (hi < count && timeMs(hi) <= t + win) hi++;
      out[i * 3] += w * (px[hi] - px[lo]);
      out[i * 3 + 1] += w * (pz[hi] - pz[lo]);
      out[i * 3 + 2] += w * (hi - lo);
    }
  }
  return out;
}

/** Waist range and how much of the hands' short-term turn the trunk takes (radians at 90 degrees off). */
export const WAIST_LIMIT = 35 * D;
const WAIST_GAIN = 0.55;
const wrapPi = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/**
 * Waist yaw (radians, + = towards the robot's left) from the long (body) and
 * short (waist) window sums at one moment: the trunk turns part of the way
 * towards where the hands are working right now, relative to the body's
 * heading, within the waist's range (at most ~31 degrees, with the work 90
 * degrees to the side). Fades out when the forearms hang (no clear direction
 * to turn to).
 */
export function waistYaw(body: [number, number], short: [number, number, number]): number {
  const [sx, sz, n] = short;
  const len = Math.hypot(sx, sz);
  if (len < 1e-6 || n <= 0) return 0;
  const clarity = Math.min(1, len / n / 0.5);
  // sin, not the angle itself: continuous all the way round (no flip from +35 to -35
  // degrees when the hands work behind the body's heading), ~half the angle when small.
  const off = bodyYaw(sx, sz) - bodyYaw(body[0], body[1]);
  return clamp(WAIST_GAIN * clarity * Math.sin(off), [-WAIST_LIMIT, WAIST_LIMIT]);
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
 * Targets relative to the upper body: the body heading `yaw` (with the waist's
 * turn) and the waist's forward lean `lean` (radians, + = bending forward).
 */
export function relativeToUpper(t: ArmTargets, yaw: number, lean: number): ArmTargets {
  if (!lean) return relativeToBody(t, yaw);
  const r = mT(mmul(ry(yaw), rx(lean)));
  return { fore: t.fore ? mvec(r, t.fore) : null, hand: t.hand ? mmul(r, t.hand) : null };
}

/** Most the trunk leans forward. */
export const LEAN_MAX = 20 * D;
const smoothstep = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/**
 * How much a forearm (relative to the body) reaches low in front, 0..1: it
 * points well below level (from 45 degrees down, fully by 60) and forward.
 * One forearm alone can't tell a low reach from walking with the elbow bent,
 * so the trunk only leans when both hands reach low in front together (see
 * leanFromScores): lifting something from the floor or a low box.
 */
export function leanScore(t: ArmTargets): number | null {
  const d = pointing(t);
  if (!d) return null;
  const down = Math.asin(Math.max(-1, Math.min(1, -d[1]))) / D;
  return smoothstep(down, 45, 60) * smoothstep(d[2], 0.3, 0.45);
}
/** Forward lean (radians) from both gloves' smoothed lean scores; none with only one glove. */
export function leanFromScores(left: number | null, right: number | null): number {
  if (left === null || right === null) return 0;
  return LEAN_MAX * Math.min(1, Math.max(0, Math.min(left, right)));
}

/** Lean is averaged over +-0.6 s so the trunk moves smoothly. */
export const LEAN_WINDOW_MS = 600;

/** Average of valueAt over +-ms around each sample (null values skipped; 0 where there are none). */
export function windowAverage(count: number, timeMs: (i: number) => number, valueAt: (i: number) => number | null, ms: number): Float32Array {
  const sum = new Float64Array(count + 1);
  const num = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    const v = valueAt(i);
    sum[i + 1] = sum[i] + (v ?? 0);
    num[i + 1] = num[i] + (v === null ? 0 : 1);
  }
  const out = new Float32Array(count);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < count; i++) {
    const t = timeMs(i);
    while (timeMs(lo) < t - ms) lo++;
    while (hi < count && timeMs(hi) <= t + ms) hi++;
    const k = num[hi] - num[lo];
    out[i] = k ? (sum[hi] - sum[lo]) / k : 0;
  }
  return out;
}

/** How far behind the body a forearm may point before the body's heading follows it. */
export const BEHIND_LIMIT = 100 * D;
/** The strongest need is held for +-1 s, then averaged over +-0.5 s: fully in place before it's needed, no jumps. */
const NEED_PEAK_MS = 1000;
const NEED_AVERAGE_MS = 500;

/** Heading (radians, 0 = the body's forward, + = its left) of a forearm, or null when it's near vertical. */
export function forearmHeading(t: ArmTargets): number | null {
  const d = pointing(t);
  if (!d || Math.hypot(d[0], d[2]) < 0.3) return null; // near-vertical forearm: no heading to go by
  return Math.atan2(d[0], d[2]);
}

/**
 * How far (radians) the body's heading must turn, per sample, so the forearm
 * doesn't point further behind the body than BEHIND_LIMIT (0 = no need). The
 * heading estimate lags a collector who turns quickly towards their work; this
 * catches it up instead of the arm wrapping round behind the robot. The
 * forearm's heading is followed continuously over time (unwrapped), so a
 * forearm swinging through "straight behind" keeps turning the body the same
 * way rather than flipping it to the other side. Smoothed by NEED_PEAK_MS and
 * NEED_AVERAGE_MS.
 */
export function smoothNeed(count: number, timeMs: (i: number) => number, headingAt: (i: number) => number | null): Float32Array {
  const raw = new Float32Array(count);
  let last: number | null = null;
  for (let i = 0; i < count; i++) {
    const h = headingAt(i);
    if (h === null) {
      last = null;
      continue;
    }
    const u: number = last === null ? h : h + 2 * Math.PI * Math.round((last - h) / (2 * Math.PI));
    last = u;
    raw[i] = u - clamp(u, [-BEHIND_LIMIT, BEHIND_LIMIT]);
  }
  const window = (ms: number, f: (lo: number, hi: number) => number) => {
    const out = new Float32Array(count);
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < count; i++) {
      const t = timeMs(i);
      while (timeMs(lo) < t - ms) lo++;
      while (hi < count && timeMs(hi) <= t + ms) hi++;
      out[i] = f(lo, hi);
    }
    return out;
  };
  const peak = window(NEED_PEAK_MS, (lo, hi) => {
    let v = 0;
    for (let k = lo; k < hi; k++) if (Math.abs(raw[k]) > Math.abs(v)) v = raw[k];
    return v;
  });
  return window(NEED_AVERAGE_MS, (lo, hi) => {
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += peak[k];
    return hi > lo ? sum / (hi - lo) : 0;
  });
}

/**
 * Reach prior: the elbow angle by the forearm's elevation (degrees above
 * level). Forearm down -> arm hanging, elbow a little bent; level (table
 * work) -> elbow ~70 degrees, upper arm mostly down; pointing up (shelf) ->
 * elbow opening again, so the upper arm is raised in front.
 */
const PRIOR_ELEV = [-90, -60, -20, 10, 45, 90];
const PRIOR_ELBOW = [10, 25, 55, 80, 105, 130];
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
const ELBOW_MIN = 10 * D;
/** How far the elbow may swing out around the forearm to absorb twist. */
const SWING: [number, number] = [-100 * D, 100 * D];
/** Largest hand twist the arm can show: forearm rotation range plus the elbow swing. */
const MAX_TWIST = LIMITS[4][1] + SWING[1];
/** Rotation matrix about a unit axis. */
export function rotationAbout([x, y, z]: Vec3, a: number): Mat3 {
  const c = Math.cos(a);
  const sn = Math.sin(a);
  const t = 1 - c;
  return [t * x * x + c, t * x * y - sn * z, t * x * z + sn * y, t * x * y + sn * z, t * y * y + c, t * y * z - sn * x, t * x * z - sn * y, t * y * z + sn * x, t * z * z + c];
}
const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
const angleOf = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

// ---------------------------------------------------------------- body geometry
// From the CAD model (cm, model space; matches scripts/build-robot-model.py).
// Joint centres of the robot's left arm; the right arm mirrors about x = 23.1.
const MID_X = 23.1;
const LEFT_JOINTS = { shoulder: [40.1, 128.2, 17.7] as Vec3, elbow: [40.6, 106.2, 17.7] as Vec3, wrist: [40.8, 92.1, 17.7] as Vec3 };
/** Waist: the upper body turns about the lift column's centre line and leans forward about this point. */
const WAIST_PIVOT: Vec3 = [MID_X, 93.5, 17.7];
type Box = [Vec3, Vec3];
/**
 * Solid parts that turn with the waist: chest / stomach block, head, and the
 * space behind the back (an arm doesn't wrap round behind the body).
 */
const UPPER_SOLIDS: Box[] = [
  [[12.1, 93.5, 11.4], [34.1, 138, 24.0]],
  [[12.3, 141, 13.4], [33.9, 158, 21.9]],
  [[12.1, 40, -200], [34.1, 160, 11.4]],
];
/** Solid parts that don't: the lift column. */
const LOWER_SOLIDS: Box[] = [
  [[17.9, 62, 13.5], [28.3, 93.5, 21.9]],
  [[17.2, 10, 9.6], [29.0, 62, 25.8]],
];
/** Arm segments as capsules: radius (cm), and the hand's length from the wrist. */
const R_UPPER = 4.2;
const R_FORE = 4.0;
const R_HAND = 3.8;
const HAND_LEN = 26;

// ---------------------------------------------------------------- arm geometry
/** The robot's arm (cm, from the model): shoulder to elbow, elbow to wrist pivot, wrist pivot to palm centre. */
const ROBOT = { upper: 22, fore: 14.1, palm: 17 };

function boxDistance(p: Vec3, [lo, hi]: Box): number {
  const dx = Math.max(lo[0] - p[0], 0, p[0] - hi[0]);
  const dy = Math.max(lo[1] - p[1], 0, p[1] - hi[1]);
  const dz = Math.max(lo[2] - p[2], 0, p[2] - hi[2]);
  const out = Math.hypot(dx, dy, dz);
  if (out > 0) return out;
  // Inside: minus the distance to the nearest face.
  return -Math.min(p[0] - lo[0], hi[0] - p[0], p[1] - lo[1], hi[1] - p[1], p[2] - lo[2], hi[2] - p[2]);
}

/**
 * How deep (cm) the arm's links go into the body; <= 0 = clear. `waist` turns
 * the upper body (and the arm with it) relative to the column.
 */
export function penetration(side: ArmSide, upper: Mat3, fore: Mat3, hand: Mat3, waist = 0, stopAbove = Infinity, lean = 0): number {
  const m = side === "left" ? 1 : -1;
  const J = (v: Vec3): Vec3 => [MID_X + (v[0] - MID_X) * m, v[1], v[2]];
  const S = J(LEFT_JOINTS.shoulder);
  const E0 = J(LEFT_JOINTS.elbow);
  const W0 = J(LEFT_JOINTS.wrist);
  const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const E = add(S, mvec(upper, sub(E0, S)));
  const W = add(E, mvec(fore, sub(W0, E0)));
  const T = add(W, mvec(hand, [0, -HAND_LEN, 0]));
  // Upper body -> column frame: the waist turns (yaw) and leans (pitch) about WAIST_PIVOT.
  const toLowerM = mmul(ry(waist), rx(lean));
  const toLower = (p: Vec3): Vec3 => {
    const v = mvec(toLowerM, [p[0] - WAIST_PIVOT[0], p[1] - WAIST_PIVOT[1], p[2] - WAIST_PIVOT[2]]);
    return [v[0] + WAIST_PIVOT[0], v[1] + WAIST_PIVOT[1], v[2] + WAIST_PIVOT[2]];
  };
  let worst = -Infinity;
  const seg = (a: Vec3, b: Vec3, r: number, from: number) => {
    for (let k = 0; k <= 6 && worst <= stopAbove; k++) {
      const t = from + ((1 - from) * k) / 6;
      const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      for (const box of UPPER_SOLIDS) worst = Math.max(worst, r - boxDistance(p, box));
      const q = waist || lean ? toLower(p) : p;
      for (const box of LOWER_SOLIDS) worst = Math.max(worst, r - boxDistance(q, box));
    }
  };
  // The upper arm's top third sits in the shoulder joint, beside the chest by design.
  seg(S, E, R_UPPER, 0.35);
  seg(E, W, R_FORE, 0);
  seg(W, T, R_HAND, 0);
  return worst;
}

export interface Solution {
  /** Joint angles (radians), JOINT_NAMES order. */
  q: number[];
  frames: ArmFrames;
  /** Remaining angle error (degrees) of each data task; null = that IMU absent. */
  foreErrDeg: number | null;
  handErrDeg: number | null;
  /** True when the body was in the way of the data's own forearm direction. */
  blocked: boolean;
}

/** Upper-arm frame for forearm f and upper-arm direction u: -y along the arm, +z the way the elbow bends. */
function upperFrame(f: Vec3, u: Vec3): Mat3 {
  const z = norm([f[0] - u[0] * dot(f, u), f[1] - u[1] * dot(f, u), f[2] - u[2] * dot(f, u)]);
  const y: Vec3 = [-u[0], -u[1], -u[2]];
  const x = cross(y, z);
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

/** Turning axis of the reach prior (perpendicular to f), as in upperArmPrior. */
function priorAxis(side: ArmSide, f: Vec3): Vec3 {
  const u = upperArmPrior(side, f);
  const ax = cross(f, u);
  // f x u is along the turning axis (u = f turned about it); never zero, u is >= 10 degrees off f.
  return norm(ax);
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
  const upper = upperFrame(f, u);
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

/** Shoulder flexion / abduction of an upper-arm frame (upper = Rx(-q1) Rz(s q2) Ry(s q3)). */
function shoulderAngles(side: ArmSide, upper: Mat3) {
  const s = side === "left" ? 1 : -1;
  return {
    q1: -Math.atan2(upper[7], upper[4]),
    q2: s * Math.asin(Math.max(-1, Math.min(1, -upper[1]))),
    q3: s * Math.atan2(upper[2], upper[0]),
  };
}

const SWIVEL_STEP = 10 * D;
const ELBOW_STEPS = [0, 10, -10, 20, -20, 30, -30, 45, -45].map((v) => v * D);
const FOREARM_TURNS = [15, 30, 45, 60, 90].map((v) => v * D);
/** How strongly an elbow behind the shoulder is avoided (people bring it forward, not back). */
const ELBOW_BACK_COST = 3;
/** Candidates refined to the free region's edge. */
const REFINE = 4;

interface Wrist {
  /** Where the hand's twist should end up (unwrapped), and the arm it was measured on. */
  target: Mat3 | null;
  twist: number;
  ref: Mat3;
}

/** Forearm and hand frames for a forearm frame fore4, the wrist within its limits. */
function finishWrist(side: ArmSide, fore4: Mat3, w: Wrist, limited = true) {
  const s = side === "left" ? 1 : -1;
  if (!w.target) return { fore: fore4, hand: fore4, q5: 0, q6: 0, q7: 0 };
  const e = wristEuler(fore4, w.target);
  // The twist branch nearest the unwrapped one (it moves with the elbow's swivel).
  const expected = w.twist + wrapPi(e.a - wristEuler(w.ref, w.target).a);
  const a = e.a + 2 * Math.PI * Math.round((expected - e.a) / (2 * Math.PI));
  const lim = (v: number, r: [number, number]) => (limited ? clamp(v, r) : v);
  const q5 = lim(s * a, LIMITS[4]);
  const q6 = lim(-s * e.b, LIMITS[5]);
  const q7 = lim(-e.c, LIMITS[6]);
  const fore = mmul(fore4, ry(s * q5));
  return { fore, hand: mmul(mmul(fore, rz(-s * q6)), rx(-q7)), q5, q6, q7 };
}

interface Pose {
  upper: Mat3;
  fore4: Mat3;
  elbow: number;
}

/**
 * The elbow placement nearest the prior (swivel `pref` around the forearm,
 * elbow angle `elbow0`) that keeps the arm, with the hand it can actually
 * reach, out of the body and not swung far behind it; null when none does.
 */
function placeElbow(side: ArmSide, f: Vec3, elbow0: number, pref: number, wrist: Wrist, waist: number, lean: number): Pose | null {
  const axis = priorAxis(side, f);
  const minusF: Vec3 = [-f[0], -f[1], -f[2]];
  const pose = (elbow: number, swivel: number): Pose => {
    const u = mvec(rotationAbout(minusF, swivel), rotate(f, axis, elbow));
    const upper = upperFrame(f, u);
    return { upper, fore4: mmul(upper, rx(-elbow)), elbow };
  };
  const ok = (p: Pose) => {
    // The shoulder can't swing far behind the body. (Reaching across the chest is limited
    // by the chest itself, through the collision check, not by an abduction angle.)
    if (shoulderAngles(side, p.upper).q1 < LIMITS[0][0]) return false;
    const { fore, hand } = finishWrist(side, p.fore4, wrist);
    return penetration(side, p.upper, fore, hand, waist, 0, lean) <= 0;
  };
  const first = pose(elbow0, pref);
  if (ok(first)) return first;
  const cost = (de: number, ds: number, p: Pose) => {
    // Upper arm pointing backwards (elbow behind the shoulder): the arm runs along -y, so its z is -upper[7].
    const back = Math.max(0, p.upper[7]);
    return ds ** 2 / (40 * D) ** 2 + de ** 2 / (20 * D) ** 2 + ELBOW_BACK_COST * back * back;
  };
  const all: { de: number; ds: number; cost: number; p: Pose }[] = [];
  for (const de of ELBOW_STEPS) {
    const elbow = elbow0 + de;
    if (elbow < ELBOW_MIN || elbow > ELBOW_MAX) continue;
    for (let j = -18; j <= 18; j++) {
      // Mirrored order for the right arm, so equal choices break the same way on both sides.
      const ds = (side === "left" ? j : -j) * SWIVEL_STEP;
      const p = pose(elbow, pref + ds);
      all.push({ de, ds, cost: cost(de, ds, p), p });
    }
  }
  // Rounded: mirror-image candidates cost the same up to float noise, and must keep their (mirrored) order.
  all.sort((x, y) => Math.round(x.cost * 1e9) - Math.round(y.cost * 1e9));
  const free: typeof all = [];
  for (const c of all) {
    if (ok(c.p)) free.push(c);
    if (free.length >= REFINE) break;
  }
  if (!free.length) return null;
  // The few cheapest free poses, each slid back towards the prior to the edge of the free
  // region; the cheapest edge point wins. The elbow then follows the body's surface
  // smoothly as the data moves, instead of stepping between grid points.
  let best: { p: Pose; cost: number } | null = null;
  for (const c of free) {
    let lo = 0; // the prior (blocked)
    let hi = 1; // this pose (free)
    let p = pose(elbow0 + c.de, pref + c.ds);
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      const m = pose(elbow0 + c.de * mid, pref + c.ds * mid);
      if (ok(m)) {
        hi = mid;
        p = m;
      } else lo = mid;
    }
    const k = cost(c.de * hi, c.ds * hi, p);
    if (!best || k < best.cost) best = { p, cost: k };
  }
  return best!.p;
}

/**
 * Solve one arm from its targets (relative to the upper body) with the elbow
 * from the prior: the fallback for solveReach (no wrist goal, or none that
 * clears the body). `turns` (from TwistUnwrap) picks the hand twist's
 * branch; 0 = the plain value. `waist` / `lean` = the upper body's turn and
 * forward lean on the column (for the column's collisions). No IMU at all:
 * the arm hangs at rest.
 */
export function solveArm(side: ArmSide, t: ArmTargets, turns = 0, waist = 0, lean = 0): Solution {
  const s = side === "left" ? 1 : -1;
  const base = armBase(side, t);
  if (!base) return { q: REST.slice(), frames: fk(side, REST), foreErrDeg: null, handErrDeg: null, blocked: false };

  // Twist the forearm can't take (beyond its rotation range) swings the elbow
  // around the forearm instead, as people do: that swivel is the preferred one.
  const a0 = t.hand ? wristEuler(base.fore4, t.hand).a : 0;
  const a0u = a0 + 2 * Math.PI * turns;
  const excess = s * a0u - clamp(s * a0u, LIMITS[4]);
  const pref = clamp(s * excess, SWING);

  // Elbow placement that clears the body; failing that, the forearm turned away from it.
  const wristFor = (target: Mat3 | null, ref: Mat3): Wrist => ({ target, twist: a0u, ref });
  let f = base.f;
  let wrist = wristFor(t.hand, base.fore4);
  let blocked = false;
  let p = placeElbow(side, f, base.elbow, pref, wrist, waist, lean);
  if (!p) {
    blocked = true;
    const m = side === "left" ? 1 : -1;
    const away = norm([m * 0.7, 0, 0.7]); // outward and forward
    for (const turn of FOREARM_TURNS) {
      const ax = cross(base.f, away);
      if (Math.hypot(ax[0], ax[1], ax[2]) < 1e-6) break;
      const R = rotationAbout(norm(ax), Math.min(turn, angleOf(base.f, away)));
      const f2 = norm(mvec(R, base.f));
      const h2 = t.hand ? mmul(R, t.hand) : null;
      const b2 = armBase(side, { fore: f2, hand: h2 });
      if (!b2) break;
      const w2 = wristFor(h2, b2.fore4);
      p = placeElbow(side, f2, b2.elbow, pref, w2, waist, lean);
      if (p) {
        f = f2;
        wrist = w2;
        break;
      }
    }
  }
  // Nothing clears it (rare: the data points straight into the body): keep the prior pose.
  p ??= { upper: base.upper, fore4: base.fore4, elbow: base.elbow };
  const { upper, fore4, elbow } = p;
  const { fore, hand, q5, q6, q7 } = finishWrist(side, fore4, wrist);
  const { q1, q2, q3 } = shoulderAngles(side, upper);
  const q = [q1, q2, q3, elbow, q5, q6, q7];

  return {
    q,
    frames: { upper, fore, hand },
    foreErrDeg: t.fore ? angleOf(mvec(fore, DOWN), t.fore) / D : null,
    handErrDeg: t.hand ? Math.hypot(...logMat(mmul(t.hand, mT(hand)))) / D : null,
    blocked,
  };
}

// ---------------------------------------------------------------- fingers
/**
 * Finger and thumb joints from the glove's finger IMUs, the same reading as
 * the hand-tracking panel (hand3d.ts): each finger's "proximal" IMU sits on
 * the middle phalanx, its "distal" IMU on the fingertip, and the base
 * phalanx is taken halfway between the palm and the middle phalanx. Every
 * reading is taken relative to the palm IMU, so it shows the finger's own
 * movement whatever the hand does. Fingers: the base knuckle bends and
 * spreads, the middle and end knuckles bend, each within a human finger's
 * range; a finger's twist about its own length (sensor noise, not a joint)
 * is dropped. The thumb's joints swing freely, up to 70 / 90 degrees.
 */
export const FINGER_NAMES = ["thumb", "index", "middle", "ring", "pinky"] as const;
/** Robot thumb's rest direction (left hand; the right mirrors x), from robot.bin's thumbAxis. */
const THUMB_AXIS_LEFT: Vec3 = [-0.752, -0.5977, 0.278];
const MCP_FLEX: [number, number] = [-20 * D, 95 * D];
const MCP_SPREAD: [number, number] = [-20 * D, 20 * D];
const PIP_FLEX: [number, number] = [-5 * D, 110 * D];
const DIP_FLEX: [number, number] = [-5 * D, 90 * D];
const THUMB_SWING = [70 * D, 90 * D, 90 * D];
const ID3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Rotation halfway from identity to m (same axis, half the angle). */
function halfway(m: Mat3): Mat3 {
  const r = logMat(m);
  const a = Math.hypot(r[0], r[1], r[2]);
  return a < 1e-9 ? ID3 : rotationAbout([r[0] / a, r[1] / a, r[2] / a], a / 2);
}

/** The swing part of m about a unit axis (m without its twist about that axis), at most `max` radians. */
function swing(m: Mat3, axis: Vec3, max: number): Mat3 {
  const d = mvec(m, axis);
  const ang = Math.min(max, angleOf(axis, d));
  const ax = cross(axis, d);
  const n = Math.hypot(ax[0], ax[1], ax[2]);
  return n < 1e-9 ? ID3 : rotationAbout([ax[0] / n, ax[1] / n, ax[2] / n], ang);
}

/**
 * Per finger (FINGER_NAMES order), the three knuckle rotations (base, middle,
 * end), each relative to the phalanx before it, in the robot hand's rest
 * frame (fingers down, palm towards the body); null = that finger's IMUs
 * aren't sending (it stays straight). All null without a palm reading.
 */
/** Per finger, its three knuckle rotations (base, middle, end) relative to the phalanx before, in the hand's rest frame; null = no IMUs. */
function fingerLocals(side: ArmSide, rotations: (Quat | null)[]): (Mat3[] | null)[] {
  const palm = rotations[10] ?? rotations[11];
  if (!palm) return FINGER_NAMES.map(() => null);
  const C = calibrationHand(side);
  const Ct = mT(C);
  const toRobot = (q: Quat) => mmul(mmul(VIEW_TO_ROBOT, quatToMat(q)), VIEW_TO_ROBOT);
  const palmInv = mT(toRobot(palm));
  // A segment's rotation since calibration, relative to the palm, in the hand's rest frame.
  const local = (q: Quat) => mmul(mmul(Ct, mmul(palmInv, toRobot(q))), C);
  return FINGER_NAMES.map((_, k) => {
    const prox = rotations[2 * k];
    if (!prox) return null;
    const s2 = local(prox);
    const s3 = local(rotations[2 * k + 1] ?? prox);
    const s1 = halfway(s2);
    return [s1, mmul(mT(s1), s2), mmul(mT(s2), s3)];
  });
}

/** A finger knuckle's bend towards the palm (radians, within the human range) and, at the base knuckle, its spread. */
function fingerBend(side: ArmSide, r: Mat3, i: number): [number, number] {
  const m = side === "left" ? 1 : -1;
  // Bend towards the palm about z (palm faces -x on the left hand, +x on the right); spread about x.
  const d = mvec(r, DOWN);
  const flex = clamp(Math.atan2(-m * d[0], -d[1]), i === 0 ? MCP_FLEX : i === 1 ? PIP_FLEX : DIP_FLEX);
  return [flex, i === 0 ? clamp(Math.asin(Math.max(-1, Math.min(1, d[2]))), MCP_SPREAD) : 0];
}

const thumbAxisOf = (side: ArmSide): Vec3 => [THUMB_AXIS_LEFT[0] * (side === "left" ? 1 : -1), THUMB_AXIS_LEFT[1], THUMB_AXIS_LEFT[2]];

/**
 * Per finger (FINGER_NAMES order), the three knuckle rotations (base, middle,
 * end), each relative to the phalanx before it, in the robot hand's rest
 * frame (fingers down, palm towards the body); null = that finger's IMUs
 * aren't sending (it stays straight). All null without a palm reading.
 */
export function fingerJoints(side: ArmSide, rotations: (Quat | null)[]): (Mat3[] | null)[] {
  const m = side === "left" ? 1 : -1;
  const thumbAxis = thumbAxisOf(side);
  return fingerLocals(side, rotations).map((j, k) => {
    if (!j) return null;
    if (k === 0) return j.map((r, i) => swing(r, thumbAxis, THUMB_SWING[i]));
    return j.map((r, i) => {
      const [flex, spread] = fingerBend(side, r, i);
      const bend = rz(-m * flex);
      return i === 0 ? mmul(bend, rx(-spread)) : bend;
    });
  });
}

/**
 * The same knuckles as angles (radians): per finger [base, middle, end] bend
 * towards the palm; for the thumb, how far each of its joints swings from
 * rest (same limits as fingerJoints). For robot hands with fewer motors.
 */
export function fingerAngles(side: ArmSide, rotations: (Quat | null)[]): (number[] | null)[] {
  const thumbAxis = thumbAxisOf(side);
  return fingerLocals(side, rotations).map((j, k) => {
    if (!j) return null;
    if (k === 0) return j.map((r, i) => Math.min(THUMB_SWING[i], angleOf(thumbAxis, mvec(r, thumbAxis))));
    return j.map((r, i) => fingerBend(side, r, i)[0]);
  });
}

// ---------------------------------------------------------------- hands where the person's are
/**
 * The person's arm (cm, adult averages): shoulder half-width, upper arm,
 * forearm. With the measured forearm and the elbow prior it gives where the
 * person's wrist is; the robot's wrist goes to the same place relative to
 * its own shoulder, scaled to the robot's reach (so the arm is in the same
 * posture, within the robot's reach). When the person's two palms are close
 * (working on something together) the robot's palms keep the person's
 * distance between them instead (scaled to the robot's size; its shoulders
 * and hands differ from a person's): fully under 20 cm apart, fading out by
 * 45 cm. Both are smooth in the data, so the hands never jump.
 */
const PERSON = { half: 18, upper: 29, fore: 25, palm: 8 };
const TOGETHER_FULL = 20;
const TOGETHER_NONE = 45;
/** How much the elbow prefers to hang low when the hand's place leaves it free to swivel. */
const ELBOW_LOW = 0.35;

/**
 * A robot's arms for placing its wrists (cm, robot-ik axes: y up, +z
 * forward, its left on +x). `own` = this robot's body, joint limits and
 * wrist limits are the ones in this file (the Starforge O1); otherwise the
 * arm is solved free of them and the robot's own retargeting applies its
 * limits and body (robot-g1.ts). `gap` scales the person's wrist-to-wrist
 * distance when the hands are together (the robot's size against a
 * person's).
 */
export interface ReachBody {
  shoulderHalf: number;
  shoulder: Vec3;
  upper: number;
  fore: number;
  /** Wrist to palm centre. */
  palm: number;
  /** The hand as a solid: from / to (cm from the wrist pivot along the hand), half its width, half its thickness. */
  hand: { from: number; to: number; halfWidth: number; radius: number };
  own: boolean;
  gap: number;
  /** For a body that isn't `own`: does this arm pose keep clear of that robot's body? */
  clear?: (side: ArmSide, frames: ArmFrames, waist: number, lean: number) => boolean;
  /** That robot's own joint angles for an arm pose; `prev` = the previous moment's (continuity). */
  joints?: (side: ArmSide, frames: ArmFrames, waist: number, lean: number, prev: number[] | null) => number[];
}
const shoulderOf = (body: ReachBody, side: ArmSide): Vec3 => [body.shoulder[0] + body.shoulderHalf * (side === "left" ? 1 : -1), body.shoulder[1], body.shoulder[2]];
/** Starforge O1: from the CAD model (robot.bin, cm); the hand runs 33 cm from the wrist pivot to the fingertips, ~10 x 5 cm across. */
export const O1_REACH: ReachBody = { shoulderHalf: LEFT_JOINTS.shoulder[0] - MID_X, shoulder: [MID_X, LEFT_JOINTS.shoulder[1], LEFT_JOINTS.shoulder[2]], upper: ROBOT.upper, fore: ROBOT.fore, palm: ROBOT.palm, hand: { from: 6, to: 33, halfWidth: 3.6, radius: 2.6 }, own: true, gap: 1 };
/**
 * Unitree G1 (Unitree's URDF, g1_29dof_rev_1_0, in cm): shoulder roll axis
 * 14.4 cm off the middle, shoulder to elbow 18.5, elbow to the wrist's last
 * joint 18.4; the Inspire hand's palm centre about 9 cm on, the hand about
 * 19 x 7.5 x 3.5 cm. About 80 % of a person's size.
 */
export const G1_REACH: ReachBody = { shoulderHalf: 14.4, shoulder: [0, 0, 0], upper: 18.5, fore: 18.4, palm: 9, hand: { from: 3, to: 19, halfWidth: 2.4, radius: 1.9 }, own: false, gap: 0.8 };

/** The person's wrist relative to their own shoulder (cm, robot axes); null = no forearm IMU. */
function personWrist(side: ArmSide, t: ArmTargets): Vec3 | null {
  if (!t.fore) return null;
  const u = upperArmPrior(side, t.fore);
  return [0, 1, 2].map((i) => PERSON.upper * u[i] + PERSON.fore * t.fore![i]) as Vec3;
}

/** Where each robot wrist goes (upper body's frame, the body's cm) for both arms' targets; null = that arm has no goal. */
export function wristGoals(left: ArmTargets | null, right: ArmTargets | null, body: ReachBody = O1_REACH): Record<ArmSide, Vec3 | null> {
  const scale = (body.upper + body.fore) / (PERSON.upper + PERSON.fore);
  const pw = { left: left && personWrist("left", left), right: right && personWrist("right", right) };
  const goal = (side: ArmSide): Vec3 | null => {
    const w = pw[side];
    if (!w) return null;
    const S = shoulderOf(body, side);
    return [S[0] + scale * w[0], S[1] + scale * w[1], S[2] + scale * w[2]];
  };
  const out = { left: goal("left"), right: goal("right") };
  if (!out.left || !out.right) return out;
  // Hands together: the robot's palms as far apart as the person's (scaled to the robot's size).
  // Each robot hand is its own length, so the wrists are placed for that: wrist gap = palm gap - the hands' difference.
  const hl = mvec(left!.hand ?? IDENTITY, DOWN);
  const hr = mvec(right!.hand ?? IDENTITY, DOWN);
  const l: Vec3 = [0, 1, 2].map((i) => (i === 0 ? PERSON.half : 0) + pw.left![i] + PERSON.palm * hl[i]) as Vec3;
  const r: Vec3 = [0, 1, 2].map((i) => (i === 0 ? -PERSON.half : 0) + pw.right![i] + PERSON.palm * hr[i]) as Vec3;
  const gap = Math.hypot(l[0] - r[0], l[1] - r[1], l[2] - r[2]);
  const w = Math.min(1, Math.max(0, (TOGETHER_NONE - gap) / (TOGETHER_NONE - TOGETHER_FULL)));
  if (!w) return out;
  const mid: Vec3 = [0, 1, 2].map((i) => (out.left![i] + out.right![i]) / 2) as Vec3;
  const half: Vec3 = [0, 1, 2].map((i) => ((out.left![i] - out.right![i]) * (1 - w) + ((l[i] - r[i]) * body.gap - body.palm * (hl[i] - hr[i])) * w) / 2) as Vec3;
  return { left: [mid[0] + half[0], mid[1] + half[1], mid[2] + half[2]], right: [mid[0] - half[0], mid[1] - half[1], mid[2] - half[2]] };
}

// ---------------------------------------------------------------- the two hands as solids
/** Closest points of segments p1-q1 and p2-q2: their distance and the unit direction from the second to the first. */
function segmentGap(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): { d: number; dir: Vec3 } {
  const d1: Vec3 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2: Vec3 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const r: Vec3 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const c = dot(d1, r);
  const b = dot(d1, d2);
  const den = a * e - b * b;
  let s = den > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = Math.min(1, Math.max(0, -c / a));
  } else if (t > 1) {
    t = 1;
    s = Math.min(1, Math.max(0, (b - c) / a));
  }
  const v: Vec3 = [r[0] + d1[0] * s - d2[0] * t, r[1] + d1[1] * s - d2[1] * t, r[2] + d1[2] * s - d2[2] * t];
  const d = Math.hypot(v[0], v[1], v[2]);
  return { d, dir: d > 1e-6 ? [v[0] / d, v[1] / d, v[2] / d] : [0, 0, 0] };
}

/**
 * How far apart the two hands' surfaces are (cm; negative = one inside the
 * other) for wrist points `wl`, `wr` and hand frames `hl`, `hr`, and the
 * direction to move the left hand to separate them. Each hand is three
 * capsules along its length, across its width (the palm and fingers).
 */
export function handsGap(body: ReachBody, wl: Vec3, hl: Mat3, wr: Vec3, hr: Mat3): { gap: number; dir: Vec3 } {
  const { from, to, halfWidth, radius } = body.hand;
  const segs = (w: Vec3, h: Mat3): [Vec3, Vec3][] => {
    const along = mvec(h, DOWN);
    const across = mvec(h, [0, 0, 1]);
    return [-1, 0, 1].map((k) => {
      const o: Vec3 = [w[0] + across[0] * halfWidth * k, w[1] + across[1] * halfWidth * k, w[2] + across[2] * halfWidth * k];
      return [
        [o[0] + along[0] * from, o[1] + along[1] * from, o[2] + along[2] * from],
        [o[0] + along[0] * to, o[1] + along[1] * to, o[2] + along[2] * to],
      ];
    });
  };
  const L = segs(wl, hl);
  const R = segs(wr, hr);
  let best = { d: Infinity, dir: [1, 0, 0] as Vec3 };
  for (const a of L) for (const b of R) {
    const g = segmentGap(a[0], a[1], b[0], b[1]);
    if (g.d < best.d) best = g;
  }
  return { gap: best.d - 2 * radius, dir: best.dir };
}

/** Whether an arm pose keeps clear of the robot's body (this file's O1 body, or the body's own check); `than` = no deeper than that pose. */
export function armClear(body: ReachBody, side: ArmSide, f: ArmFrames, waist: number, lean: number, than: ArmFrames | null = null): boolean {
  if (body.own) {
    const allowed = than ? Math.max(0, penetration(side, than.upper, than.fore, than.hand, waist, Infinity, lean)) : 0;
    return penetration(side, f.upper, f.fore, f.hand, waist, allowed, lean) <= allowed + 1e-6;
  }
  return !body.clear || body.clear(side, f, waist, lean) || (!!than && !body.clear(side, than, waist, lean));
}

/** The shoulder (the body's cm). */
export const shoulderAt = (body: ReachBody, side: ArmSide): Vec3 => shoulderOf(body, side);

/** Where an arm's wrist is (the body's cm) for its solved link frames. */
export function wristOf(body: ReachBody, side: ArmSide, f: ArmFrames): Vec3 {
  const S = shoulderOf(body, side);
  const u = mvec(f.upper, DOWN);
  const fo = mvec(f.fore, DOWN);
  return [S[0] + body.upper * u[0] + body.fore * fo[0], S[1] + body.upper * u[1] + body.fore * fo[1], S[2] + body.upper * u[2] + body.fore * fo[2]];
}

/** Swivel search: step, how much hand error (deg) a degree of swivel away from the preferred one is worth, continuity. */
const REACH_STEP = 12 * D;
const REACH_HAND_DEG = 4;
const REACH_SWIVEL = 50 * D;
const REACH_KEEP = 20 * D;
/** How far (cm) a goal the arm can't reach clear of the body is moved, nearest first (forward / to its own side). */
const REACH_OFFSETS = [3, 6, 10, 15, 21, 28];

export interface ReachSolution extends Solution {
  /** Upper-arm direction, for the next moment's continuity (solveReach `prevUpper`). */
  upperDir: Vec3;
}

/**
 * Solve one arm of `body` so its wrist is at `goal` (wristGoals) with the
 * hand as the IMU has it. The elbow angle follows from the shoulder-wrist distance (law
 * of cosines). The one free choice, how the elbow swivels about the
 * shoulder-wrist line, is searched all the way round: the swivel that keeps
 * the hand's orientation within the wrist's limits, stays out of the body
 * and within the shoulder's range, and is nearest both the person's forearm
 * direction (with the elbow a little low) and the previous moment's arm
 * (`prevUpper`, so the arm never flips between two equally good poses). If
 * no pose reaches the goal clear of the body (a hand reaching across the
 * chest, say), the nearest goal that can be reached clear is used: moved
 * forward, back towards the arm's own side, or both. Goals out of reach put the wrist as near as it gets. Only
 * if nothing clears is the arm solved without a goal (solveArm).
 */
export function solveReach(side: ArmSide, t: ArmTargets, turns = 0, waist = 0, lean = 0, goal: Vec3 | null = null, prevUpper: Vec3 | null = null, body: ReachBody = O1_REACH): ReachSolution {
  const plain = (): ReachSolution => {
    const sol = solveArm(side, t, turns, waist, lean);
    return { ...sol, upperDir: mvec(sol.frames.upper, DOWN) };
  };
  if (!goal || !t.fore || !t.hand) return plain();
  const base = armBase(side, t)!;
  const a0 = wristEuler(base.fore4, t.hand).a;
  const wrist: Wrist = { target: t.hand, twist: a0 + 2 * Math.PI * turns, ref: base.fore4 };
  const S = shoulderOf(body, side);
  const a = body.upper;
  const b = body.fore;
  const dMin = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(ELBOW_MAX)) + 0.01;
  const dMax = a + b - 0.01;
  const handErr = (hand: Mat3) => Math.hypot(...logMat(mmul(t.hand!, mT(hand)))) / D;

  const attempt = (g: Vec3): ReachSolution | null => {
    let v: Vec3 = [g[0] - S[0], g[1] - S[1], g[2] - S[2]];
    const d = Math.min(dMax, Math.max(dMin, Math.hypot(v[0], v[1], v[2])));
    const n = norm(v);
    v = [n[0] * d, n[1] * d, n[2] * d];
    const elbow = Math.acos(Math.max(-1, Math.min(1, (d * d - a * a - b * b) / (2 * a * b))));
    const alpha = Math.acos(Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d))));
    // Swivel 0: the elbow away from the forearm's direction, a little low (the person's arm).
    const pg: Vec3 = [t.fore![0], t.fore![1] + ELBOW_LOW, t.fore![2]];
    let off: Vec3 = [-(pg[0] - n[0] * dot(pg, n)), -(pg[1] - n[1] * dot(pg, n)), -(pg[2] - n[2] * dot(pg, n))];
    if (Math.hypot(off[0], off[1], off[2]) < 1e-6) off = cross(n, [1, 0, 0]);
    const e1 = norm(off);
    const e2 = cross(n, e1);
    const at = (phi: number) => {
      const c = Math.cos(phi);
      const sn = Math.sin(phi);
      const r: Vec3 = [e1[0] * c + e2[0] * sn, e1[1] * c + e2[1] * sn, e1[2] * c + e2[2] * sn];
      const u = norm([n[0] * Math.cos(alpha) + r[0] * Math.sin(alpha), n[1] * Math.cos(alpha) + r[1] * Math.sin(alpha), n[2] * Math.cos(alpha) + r[2] * Math.sin(alpha)]);
      const fo = norm([v[0] - u[0] * a, v[1] - u[1] * a, v[2] - u[2] * a]);
      const upper = upperFrame(fo, u);
      const fore4 = mmul(upper, rx(-elbow));
      const w = finishWrist(side, fore4, wrist, body.own);
      const err = handErr(w.hand);
      const keep = prevUpper ? angleOf(u, prevUpper) / REACH_KEEP : 0;
      const cost = (err / REACH_HAND_DEG) ** 2 + (wrapPi(phi) / REACH_SWIVEL) ** 2 + keep * keep;
      return { phi, u, upper, fore4, elbow, w, err, cost };
    };
    type C = ReturnType<typeof at>;
    const clear = (c: C) =>
      body.own
        ? shoulderAngles(side, c.upper).q1 >= LIMITS[0][0] && penetration(side, c.upper, c.w.fore, c.w.hand, waist, 0, lean) <= 0
        : !body.clear || body.clear(side, { upper: c.upper, fore: c.w.fore, hand: c.w.hand }, waist, lean);
    const all: C[] = [];
    for (let phi = -Math.PI; phi < Math.PI - 1e-9; phi += REACH_STEP) all.push(at(phi));
    all.sort((x, y) => x.cost - y.cost);
    const best = all.find(clear);
    if (!best) return null;
    // Refine within one step either side (golden section on the cost); kept only if it is still clear.
    let lo = best.phi - REACH_STEP;
    let hi = best.phi + REACH_STEP;
    let pick = best;
    for (let i = 0; i < 6; i++) {
      const m1 = at(lo + (hi - lo) * 0.382);
      const m2 = at(lo + (hi - lo) * 0.618);
      if (m1.cost < pick.cost) pick = m1;
      if (m2.cost < pick.cost) pick = m2;
      if (m1.cost <= m2.cost) hi = lo + (hi - lo) * 0.618;
      else lo = lo + (hi - lo) * 0.382;
    }
    if (pick !== best && !clear(pick)) pick = best;
    const { q1, q2, q3 } = shoulderAngles(side, pick.upper);
    return {
      q: [q1, q2, q3, pick.elbow, pick.w.q5, pick.w.q6, pick.w.q7],
      frames: { upper: pick.upper, fore: pick.w.fore, hand: pick.w.hand },
      foreErrDeg: angleOf(mvec(pick.w.fore, DOWN), t.fore!) / D,
      handErrDeg: pick.err,
      blocked: false,
      upperDir: pick.u,
    };
  };

  const first = attempt(goal);
  if (first) return first;
  // The nearest goal the arm can reach clear of the body: forward, back towards its own side, or both.
  const out = side === "left" ? 1 : -1;
  const ways: Vec3[] = [[0, 0, 1], [out * 0.7071, 0, 0.7071], [out, 0, 0]];
  for (const m of REACH_OFFSETS) {
    for (const w of ways) {
      const r = attempt([goal[0] + w[0] * m, goal[1] + w[1] * m, goal[2] + w[2] * m]);
      if (r) return r;
    }
  }
  return plain();
}
