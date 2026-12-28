// Fills in a finger IMU that isn't sending from the other IMU on the same
// finger, so the hand views, the robot's fingers and the IMU table have all
// 12 sensors. Each finger has two IMUs, one per segment, and the segments
// bend together: the outer joint bends about 0.8 x as much as the inner one
// (0.6 x on the thumb). So a missing outer sensor is the inner one bent on
// by that much more, relative to the back of the hand; a missing inner one
// sits that share of the way between the back of the hand and the outer one.
// Palm and wrist sensors are never filled (nothing to infer them from).
//
// To show only what the glove sent, set NEXT_PUBLIC_IMU_ESTIMATE=off at
// build time. To remove it for good, delete this file and the
// IMU_ESTIMATE branch in viewer/gloves.ts.

import { type Calibration } from "./hand";
import { GLOVE_STRIDE, type GloveTrack } from "./loader";

export const IMU_ESTIMATE = process.env.NEXT_PUBLIC_IMU_ESTIMATE !== "off";

type Quat = [number, number, number, number];

const PALM = 10;
/** Outer joint bend as a share of the inner one: thumb, then the four fingers. */
const COUPLING = [0.6, 0.8, 0.8, 0.8, 0.8];

const mul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
const conj = (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]];
const norm = (q: Quat): Quat => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};
/** q raised to power t: the same axis, t times the angle. */
function pow(q: Quat, t: number): Quat {
  const p = q[0] < 0 ? ([-q[0], -q[1], -q[2], -q[3]] as Quat) : q;
  const half = Math.acos(Math.min(1, p[0]));
  const s = Math.sin(half);
  if (s < 1e-6) return [1, 0, 0, 0];
  const k = Math.sin(half * t) / s;
  return [Math.cos(half * t), p[1] * k, p[2] * k, p[3] * k];
}
/** Heading correction about view-up, as hand.ts rotations() applies it. */
const yawQ = (y: number): Quat => [Math.cos(y / 2), 0, Math.sin(y / 2), 0];

// Sensor frame (z up) <-> view frame (y up), as hand.ts: (x, y, z) -> (x, z, -y).
const toView = (d: Float32Array, o: number): Quat => norm([d[o], d[o + 1], d[o + 3], -d[o + 2]]);
const fromView = (q: Quat): Quat => [q[0], q[1], -q[3], q[2]];

export interface FilledGlove {
  track: GloveTrack;
  cal: Calibration;
}

/** The track with missing finger IMUs filled where the other one on that finger is sending. */
export function fillMissingImus(track: GloveTrack, cal: Calibration): FilledGlove {
  const rest = [...cal.rest];
  const yaw = [...cal.yaw];
  // A sensor that never sent has no rest pose or heading of its own: it borrows its partner's.
  for (let f = 0; f < 5; f++) {
    const [a, b] = [2 * f, 2 * f + 1];
    for (const [to, from] of [
      [a, b],
      [b, a],
    ]) {
      if (rest[to] || !rest[from]) continue;
      rest[to] = rest[from];
      yaw[to] = yaw[from];
    }
  }
  const data = new Float32Array(track.data);
  const at = (i: number, s: number) => i * GLOVE_STRIDE + 1 + s * 4;
  const bone = (i: number, s: number): Quat | null => {
    const o = at(i, s);
    const r = rest[s];
    const y = yaw[s];
    if (Number.isNaN(data[o]) || !r || y === null || y === undefined) return null;
    const rel = mul(toView(data, o), conj(r as Quat));
    return y ? mul(mul(yawQ(y), rel), conj(yawQ(y))) : rel;
  };
  const write = (i: number, s: number, b: Quat) => {
    const y = yaw[s] ?? 0;
    const rel = y ? mul(mul(conj(yawQ(y)), b), yawQ(y)) : b;
    const q = fromView(norm(mul(rel, rest[s] as Quat)));
    data.set(q, at(i, s));
  };
  for (let i = 0; i < track.count; i++) {
    // The bend is relative to the back of the hand: without the palm IMU there's nothing to measure it from.
    const palm = bone(i, PALM);
    if (!palm) continue;
    for (let f = 0; f < 5; f++) {
      const inner = 2 * f;
      const outer = inner + 1;
      const k = COUPLING[f];
      const bi = bone(i, inner);
      const bo = bone(i, outer);
      if (bi && !bo && rest[outer]) write(i, outer, mul(bi, pow(mul(conj(palm), bi), k)));
      else if (bo && !bi && rest[inner]) write(i, inner, mul(palm, pow(mul(conj(palm), bo), 1 / (1 + k))));
    }
  }
  return { track: { count: track.count, data }, cal: { ...cal, rest: rest as Calibration["rest"], yaw } };
}
