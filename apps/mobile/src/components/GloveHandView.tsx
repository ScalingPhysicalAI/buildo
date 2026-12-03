// 3D-style render of one glove's hand -- a direct port of this project's
// own reference dashboard's "Glove sensors · 3D" panel
// (temp_test_device/dashboard.py + dashboard.html, gitignored, not shipped
// in this repo): same hand model (capsule bones + a filled palm polygon +
// a fingertip ball per finger), same quaternion math, same two-step
// calibration (rest pose, then a tilt to resolve each sensor's own free
// heading), same orbit camera + simple directional lighting + painter's-
// algorithm depth sort.
//
// The dashboard's renderer turns out to be a hand-rolled software
// rasterizer drawn on a plain 2D <canvas> -- not WebGL/Three.js -- so it
// translates directly to react-native-svg primitives (stroked lines for
// capsules, a filled polygon for the palm, a radial-gradient circle per
// fingertip) with no new native dependency and no rebuild needed.
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Defs, G, Line, Polygon, RadialGradient, Stop } from "react-native-svg";

import { getSavedGloveCalibration, saveGloveCalibration } from "../lib/gloves/glove-calibration-store";
import type { GloveSide, WireFsrFinger, WireHandPacket, WireImuSample } from "../lib/gloves/protocol";
import { useTheme } from "../lib/theme-context";
import { Button } from "./Button";
import { fonts, radii, spacing, type Colors } from "../theme";

// -- Vector / quaternion math -- names match the dashboard's own V/Q
// objects 1:1 so this can be diffed against dashboard.html directly. ------

type Vec3 = [number, number, number];
type Quat = [number, number, number, number]; // [w, x, y, z]

const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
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
  axisAngle: (ax: Vec3, a: number): Quat => {
    const s = Math.sin(a / 2);
    return [Math.cos(a / 2), ax[0] * s, ax[1] * s, ax[2] * s];
  },
  toAxisAngle: (q: Quat): { angle: number; axis: Vec3 } => {
    const k = q[0] < 0 ? -1 : 1;
    const s = Math.hypot(q[1], q[2], q[3]);
    return { angle: 2 * Math.atan2(s, k * q[0]), axis: s > 1e-9 ? [(k * q[1]) / s, (k * q[2]) / s, (k * q[3]) / s] : [1, 0, 0] };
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
    return [
      (Math.sin((1 - t) * th) * a[0] + Math.sin(t * th) * bb[0]) / s,
      (Math.sin((1 - t) * th) * a[1] + Math.sin(t * th) * bb[1]) / s,
      (Math.sin((1 - t) * th) * a[2] + Math.sin(t * th) * bb[2]) / s,
      (Math.sin((1 - t) * th) * a[3] + Math.sin(t * th) * bb[3]) / s,
    ];
  },
};

const DEG = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// Sensor world (z up) -> view (y up, x right, z towards the viewer):
// (x, y, z) -> (x, z, -y). Exact port of dashboard.html's toView().
function toView(s: WireImuSample): Quat {
  return Q.norm([s.w, s.x, s.z, -s.y]);
}

// One finger's pressure above its own rest baseline -- exact port of
// dashboard.html's own `v = Math.max(0, ...f.slice(2).map((x, c) => x -
// ((base[k] || [])[c] || 0)))`: the max over per-channel deltas, not the
// delta of the two maxes (those can disagree whenever a different channel
// becomes the largest one under pressure than the one that happened to be
// largest at rest).
function fsrDelta(f: WireFsrFinger, baseline: WireFsrFinger["channels"] | undefined): number {
  return Math.max(0, ...f.channels.map((v, c) => v - (baseline?.[c] ?? 0)));
}

// -- Slots -------------------------------------------------------------

// Logical IMU slots, per tools/glove_data.py (same numbering
// protocol.ts's own comment documents): thumb..pinky, mid then tip
// phalanx each, 10 = back of the palm, 11 = forearm/wrist. Nothing senses
// the proximal phalanx (or the thumb's metacarpal) -- it's drawn halfway
// between the palm and the next segment (see buildHand's slerp below).
const SLOT_NAMES = [
  "Thumb mid", "Thumb tip", "Index mid", "Index tip", "Middle mid", "Middle tip",
  "Ring mid", "Ring tip", "Pinky mid", "Pinky tip", "Palm", "Forearm",
];
const FINGER_NAMES = ["Thumb", "Index", "Middle", "Ring", "Pinky"];
const PALM_SLOT = 10;
const WRIST_SLOT = 11; // "Forearm" in the dashboard's own naming

// -- Calibration ---------------------------------------------------------
// The IMUs report a "game rotation vector": gravity is shared, but each
// sensor's heading is its own. Two steps resolve it: (1) a known pose
// (flat hand) gives every sensor's rest orientation; (2) tilting the
// stiff hand down turns every sensor about the same real axis
// (left-right), which tells each sensor's heading. Then
// bone_i = A_i * (q_i * rest_i^-1) * A_i^-1.

interface Calibration {
  boot: number;
  rest: (Quat | null)[]; // length 12, in view space (already toView'd)
  yaw: (number | null)[] | null; // length 12, radians; null until step 2
  // length 5, each the full 6-channel reading at calibration time -- kept
  // per-channel, not collapsed to one number, to match the reference
  // dashboard's own fsr0 exactly (dashboard.html's onGlovePacket: `fsr0:
  // pkt.fsr.map(f => f.slice(2))`). A single scalar (e.g. the max channel
  // at rest) would compare the wrong channels against each other once a
  // different channel becomes the max under pressure.
  fsrBaseline: WireFsrFinger["channels"][];
}

function rotations(packet: WireHandPacket | null, calib: Calibration | null): (Quat | null)[] | null {
  // Exact port of the reference dashboard's own rotations() (dashboard.html):
  // hard-gated on calib.boot === packet.bootId. A real reboot resets the
  // IMUs' own fusion state, so a calibration captured before it is stale --
  // the dashboard freezes the hand and says so (see the overlay text below)
  // rather than rendering a wrong pose silently. This is safe against a
  // flaky single-packet misread because calib.boot itself is only ever set
  // from a real packet at the moment a capture window closes (see the
  // auto-calibrate window above, and the manual rest-pose capture below),
  // never from a transient read.
  if (!packet || !calib || !calib.yaw || calib.boot !== packet.bootId) return null;
  const yaw = calib.yaw;
  return packet.imu.map((s, i) => {
    const r = calib.rest[i];
    const y = yaw[i];
    if (!s.present || !r || y === null || y === undefined) return null;
    const A = Q.axisAngle([0, 1, 0], y);
    return Q.mul(Q.mul(A, Q.mul(toView(s), Q.conj(r))), Q.conj(A));
  });
}

type TiltBest = ({ angle: number; axis: Vec3 } | null)[];

// Accumulated across the whole rest-pose capture window, not just whatever
// single packet happens to be live the instant the timer elapses -- a real
// glove's IMUs don't all report `present` continuously (firmware's own
// documented behaviour: a transient I2C read miss or bus hiccup drops a
// slot's `present` flag for up to ~1s before it self-heals on its own,
// nothing wrong with the hardware), so landing on one unlucky packet used
// to permanently miss whatever slot it happened to catch mid-blip --
// exactly the "palm sensor never found" symptom, for the entire session,
// with no way to recover short of restarting calibration and hoping for a
// luckier packet. Same "capture whichever slot's first still-present
// sample arrives, across the capture window" pattern the auto-calibrate
// (dummy-data) path below already uses, now also for the real manual path.
interface RestCapture {
  rest: (Quat | null)[];
  fsrBaseline: WireFsrFinger["channels"][];
}

type CalRun = { kind: "rest"; at: number; captured: RestCapture } | { kind: "tilt"; until: number; best: TiltBest };

// -- Hand model (cm), right hand: wrist at the origin, palm down, fingers
// towards -z. Exact port of dashboard.html's GEO/PALM_OUTLINE. -----------

interface FingerGeo {
  base: Vec3;
  dir: Vec3;
  len: [number, number, number];
  r: number;
}
const GEO: FingerGeo[] = [
  { base: [-2.3, -0.9, -1.6], dir: [-0.55, -0.2, -0.81], len: [4.0, 3.1, 2.5], r: 0.95 }, // thumb
  { base: [-2.6, 0, -9.1], dir: [-0.05, 0, -1], len: [4.4, 2.6, 2.1], r: 0.82 }, // index
  { base: [-0.8, 0, -9.5], dir: [0, 0, -1], len: [4.8, 3.0, 2.3], r: 0.85 }, // middle
  { base: [1.0, 0, -9.2], dir: [0.06, 0, -1], len: [4.5, 2.8, 2.2], r: 0.8 }, // ring
  { base: [2.7, 0, -8.3], dir: [0.13, 0, -1], len: [3.6, 2.1, 1.9], r: 0.7 }, // pinky
];
const PALM_OUTLINE: Vec3[] = [
  [-3.1, 0, 0.4], [3.0, 0, 0.4], [3.3, 0, -8.0], [1.4, 0, -9.0], [-0.8, 0, -9.4], [-2.9, 0, -9.0], [-3.4, 0, -3.5],
];

type HandTone = "hand" | "hand-2";
type Prim =
  | { kind: "cap"; a: Vec3; b: Vec3; r: number; color: HandTone }
  | { kind: "poly"; pts: Vec3[]; n: Vec3; t: number; color: "hand" }
  | { kind: "ball"; c: Vec3; r: number; finger: number };

function buildHand(R: (Quat | null)[] | null, handedness: "left" | "right"): Prim[] {
  const mx = handedness === "left" ? -1 : 1;
  const M = (p: Vec3): Vec3 => [p[0] * mx, p[1], p[2]];
  const at = (i: number): Quat | null => (R ? R[i] : null) ?? null;
  const palm = at(PALM_SLOT) ?? at(WRIST_SLOT) ?? ID;
  const fore = at(WRIST_SLOT) ?? palm;
  const prims: Prim[] = [
    { kind: "cap", a: [0, 0, 0], b: Q.rot(fore, [0, 0, 13]), r: 2.0, color: "hand-2" },
    { kind: "poly", pts: PALM_OUTLINE.map((p) => Q.rot(palm, M(p))), n: Q.rot(palm, [0, 1, 0]), t: 1.1, color: "hand" },
  ];
  GEO.forEach((f, k) => {
    const mid = at(2 * k) ?? palm;
    const tip = at(2 * k + 1) ?? mid;
    let p = Q.rot(palm, M(f.base));
    const dir = V.norm(M(f.dir));
    ([Q.slerp(palm, mid, 0.5), mid, tip] as Quat[]).forEach((q, j) => {
      const e = V.add(p, V.mul(Q.rot(q, dir), f.len[j]));
      prims.push({ kind: "cap", a: p, b: e, r: f.r * (1 - 0.1 * j), color: j ? "hand" : "hand-2" });
      p = e;
    });
    prims.push({ kind: "ball", c: p, r: f.r * 0.86, finger: k });
  });
  return prims;
}

// -- Camera + lighting -- exact port of dashboard.html's camera()/LIGHT. -

interface ViewState {
  yaw: number;
  pitch: number;
  dist: number;
}
const VIEW0: ViewState = { yaw: 1.95, pitch: 0.5, dist: 46 }; // from the right, a little in front: curls show in profile
const TARGET: Vec3 = [0, 1.5, -8];
const LIGHT = V.norm([0.35, 0.85, -0.4]);

type Screen = [number, number, number, number]; // [x, y, viewDepth, perspectiveScale]

function makeCamera(view: ViewState, w: number, h: number) {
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

// -- Colors -- exact hex values from dashboard.html's :root (light theme). -

const HAND_TONE: [number, number, number] = [0xd2, 0xbe, 0xa6];
const HAND_TONE_2: [number, number, number] = [0xbb, 0xa5, 0x8a];
const PRESSURE_TONE: [number, number, number] = [0xeb, 0x68, 0x34]; // dashboard's --s2
const STAGE_BG = "#f1f0ec";
const GRID_COLOR = "#e1e0d9";

function toneRgb(t: HandTone): [number, number, number] {
  return t === "hand" ? HAND_TONE : HAND_TONE_2;
}
function paint(c: [number, number, number], k = 1, a = 1): string {
  return `rgba(${c.map((v) => Math.round(clamp(v * k, 0, 255))).join(",")},${a})`;
}
function blend(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// -- Project + depth-sort -- exact port of dashboard.html's drawHand(). --

type Projected =
  | { kind: "cap"; sa: Screen; sb: Screen; r: number; color: HandTone; depth: number; k: number }
  | { kind: "poly"; sp: Screen[]; t: number; depth: number; k: number }
  | { kind: "ball"; sc: Screen; r: number; finger: number; depth: number };

function project(prims: Prim[], P: (p: Vec3) => Screen): Projected[] {
  return prims.map((p): Projected => {
    if (p.kind === "cap") {
      const sa = P(p.a);
      const sb = P(p.b);
      const dir = V.norm(V.sub(p.b, p.a));
      const k = 0.7 + 0.38 * Math.sqrt(Math.max(0, 1 - V.dot(dir, LIGHT) ** 2));
      return { kind: "cap", sa, sb, r: p.r, color: p.color, depth: (sa[2] + sb[2]) / 2, k };
    }
    if (p.kind === "poly") {
      const sp = p.pts.map(P);
      const k = 0.68 + 0.36 * Math.abs(V.dot(p.n, LIGHT));
      return { kind: "poly", sp, t: p.t, depth: sp.reduce((s, q) => s + q[2], 0) / sp.length + 0.5, k };
    }
    const sc = P(p.c);
    return { kind: "ball", sc, r: p.r, finger: p.finger, depth: sc[2] - 0.6 };
  });
}

function projectedFrontZ(p: Projected): number {
  return p.kind === "cap" ? p.sa[2] : p.kind === "poly" ? p.sp[0][2] : p.sc[2];
}

// -- Rendering: react-native-svg primitives instead of canvas draw calls. -

function CapPrim({ p }: { p: Extract<Projected, { kind: "cap" }> }) {
  const c = toneRgb(p.color);
  const w = p.r * (p.sa[3] + p.sb[3]);
  let nx = -(p.sb[1] - p.sa[1]);
  let ny = p.sb[0] - p.sa[0];
  const nl = Math.hypot(nx, ny) || 1;
  nx /= nl;
  ny /= nl;
  if (nx + ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const ox = nx * w * 0.2;
  const oy = ny * w * 0.2;
  return (
    <>
      <Line x1={p.sa[0]} y1={p.sa[1]} x2={p.sb[0]} y2={p.sb[1]} stroke={paint(c, 0.55, 0.6)} strokeWidth={w + 1.5} strokeLinecap="round" />
      <Line x1={p.sa[0]} y1={p.sa[1]} x2={p.sb[0]} y2={p.sb[1]} stroke={paint(c, p.k)} strokeWidth={w} strokeLinecap="round" />
      <Line
        x1={p.sa[0] + ox}
        y1={p.sa[1] + oy}
        x2={p.sb[0] + ox}
        y2={p.sb[1] + oy}
        stroke={paint(c, p.k * 1.16, 0.55)}
        strokeWidth={w * 0.32}
        strokeLinecap="round"
      />
    </>
  );
}

function PolyPrim({ p }: { p: Extract<Projected, { kind: "poly" }> }) {
  const c = HAND_TONE;
  const sc = p.sp.reduce((s, q) => s + q[3], 0) / p.sp.length;
  const points = p.sp.map((q) => `${q[0]},${q[1]}`).join(" ");
  return (
    <>
      <Polygon points={points} fill="none" stroke={paint(c, 0.55, 0.6)} strokeWidth={2 * p.t * sc + 1.5} strokeLinejoin="round" />
      <Polygon points={points} fill={paint(c, p.k)} stroke={paint(c, p.k * 0.9)} strokeWidth={2 * p.t * sc} strokeLinejoin="round" />
    </>
  );
}

function BallPrim({ p, pressure, gradId }: { p: Extract<Projected, { kind: "ball" }>; pressure: number; gradId: string }) {
  const base = blend(HAND_TONE, PRESSURE_TONE, pressure);
  const r = p.r * p.sc[3];
  const x = p.sc[0];
  const y = p.sc[1];
  return (
    <>
      <Defs>
        <RadialGradient id={gradId} cx={x} cy={y} r={r} fx={x - r * 0.35} fy={y - r * 0.35} gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor={paint(base, 1.15)} />
          <Stop offset="1" stopColor={paint(base, 0.78)} />
        </RadialGradient>
      </Defs>
      <Circle cx={x} cy={y} r={r} fill={`url(#${gradId})`} />
    </>
  );
}

function FloorGrid({ P }: { P: (p: Vec3) => Screen }) {
  const lines: { key: string; sa: Screen; sb: Screen }[] = [];
  const seg = (a: Vec3, b: Vec3, key: string) => {
    const sa = P(a);
    const sb = P(b);
    if (sa[2] > 1 && sb[2] > 1) lines.push({ key, sa, sb });
  };
  for (let x = -20; x <= 20; x += 5) seg([x, -9, -30], [x, -9, 22], `gx${x}`);
  for (let z = -30; z <= 22; z += 4) seg([-20, -9, z], [20, -9, z], `gz${z}`);
  return (
    <>
      {lines.map((l) => (
        <Line key={l.key} x1={l.sa[0]} y1={l.sa[1]} x2={l.sb[0]} y2={l.sb[1]} stroke={GRID_COLOR} strokeWidth={1} />
      ))}
    </>
  );
}

// -- The component --------------------------------------------------------

interface Props {
  packet: WireHandPacket | null;
  // The glove protocol carries no handedness field -- this mirrors the
  // same hand model horizontally, standing in for "the other hand" until
  // there's a second real glove to drive a genuinely independent pose.
  handedness?: "left" | "right";
  // Hides the drag hint and pressure legend so two of these can sit side
  // by side under one shared caption (the calibration controls themselves
  // always show when autoCalibrate is off -- they're required, not extra).
  compact?: boolean;
  label?: string;
  // For a dummy-data preview, not real hardware: there's no real per-sensor
  // heading ambiguity to resolve (we made the data up), so skip the
  // two-step manual calibration and capture rest + assume yaw=0 from the
  // first frame.
  autoCalibrate?: boolean;
  // When set (a real glove's side), a completed manual calibration is
  // saved under this key and restored on mount, so the ~15s two-step dance
  // only has to happen once per physical glove, not once per test run --
  // the mounting heading and flat-pose reading are properties of the
  // hardware itself, not the boot session (see glove-calibration-store.ts).
  persistKey?: GloveSide;
}

export function GloveHandView({ packet, handedness = "right", compact = false, label, autoCalibrate = false, persistKey }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [calib, setCalib] = useState<Calibration | null>(null);
  const [calRun, setCalRun] = useState<CalRun | null>(null);
  const [calNote, setCalNote] = useState("");
  const autoCalibratedRef = useRef(false);
  const calRunRef = useRef<CalRun | null>(null);
  const calibRef = useRef<Calibration | null>(null);
  // In-progress auto-calibration capture -- see the effect below for why
  // this can't just grab the very first packet and be done.
  const autoWindowRef = useRef<{
    startedAt: number;
    boot: number;
    rest: (Quat | null)[];
    fsrBaseline: WireFsrFinger["channels"][];
  } | null>(null);
  // True once a load attempt (found or not) has resolved, so the one-shot
  // restore below never clobbers a calibration the user has since captured
  // by hand (e.g. the storage read is still in flight when step 1 finishes).
  const loadedPersistedRef = useRef(false);

  // Restore a previously-saved calibration for this physical glove, if
  // there is one. Its own `boot` comes along with it (not fudged to match
  // whatever packet happens to be live right now) -- rotations()/the
  // overlay above compare that against the live packet's bootId, so this
  // only skips the two-step dance when the glove hasn't actually rebooted
  // since the saved calibration was captured, exactly like the reference
  // dashboard's own calibration storage.
  useEffect(() => {
    if (!persistKey) {
      loadedPersistedRef.current = true;
      return;
    }
    let cancelled = false;
    getSavedGloveCalibration(persistKey).then((saved) => {
      if (cancelled || loadedPersistedRef.current) return;
      loadedPersistedRef.current = true;
      if (saved) setCalib({ boot: saved.boot, rest: saved.rest, yaw: saved.yaw, fsrBaseline: saved.fsrBaseline });
    });
    return () => {
      cancelled = true;
    };
  }, [persistKey]);

  useEffect(() => {
    calRunRef.current = calRun;
  }, [calRun]);
  useEffect(() => {
    calibRef.current = calib;
  }, [calib]);

  // Auto path (dummy-data previews only -- real gloves always use the
  // manual two-step below, matching the reference dashboard, which has no
  // auto-calibrate mode at all): builds the rest pose up across the first
  // ~1.2s of packets, not just whichever frame happens to arrive first. A
  // real glove's IMUs don't all report `present` in the very same frame
  // the moment streaming starts -- some can take a beat to warm up -- and
  // locking the rest pose onto an early, incomplete frame freezes every
  // bone that frame missed for the entire session (nothing else ever
  // re-calibrates it). Dummy data's first frame is always fully populated,
  // so this still resolves in one tick there.
  //
  // Locks onto the FIRST packet's bootId and keeps it for the whole
  // window, rather than restarting the capture whenever a packet's bootId
  // doesn't match -- a single misread/flaky bootId mid-capture would
  // otherwise wipe out everything captured so far and restart the clock,
  // and if that keeps happening the window never finishes at all.
  useEffect(() => {
    if (!autoCalibrate || !packet || autoCalibratedRef.current) return;
    const now = Date.now();
    if (!autoWindowRef.current) {
      autoWindowRef.current = {
        startedAt: now,
        boot: packet.bootId,
        rest: new Array(12).fill(null),
        fsrBaseline: new Array(5).fill(null).map(() => [0, 0, 0, 0, 0, 0]),
      };
    }
    const win = autoWindowRef.current;
    packet.imu.forEach((s, i) => {
      if (s.present && !win.rest[i]) win.rest[i] = toView(s);
    });
    packet.fsr.forEach((f, i) => {
      if (f.present) win.fsrBaseline[i] = win.fsrBaseline[i].map((v, c) => Math.max(v, f.channels[c])) as WireFsrFinger["channels"];
    });
    const fullyCaptured = win.rest.every((r) => r !== null);
    const windowElapsed = now - win.startedAt > 1200;
    if (fullyCaptured || windowElapsed) {
      autoCalibratedRef.current = true;
      setCalib({ boot: win.boot, rest: win.rest, yaw: new Array(12).fill(0), fsrBaseline: win.fsrBaseline });
    }
  }, [autoCalibrate, packet]);

  function finishTilt(best: TiltBest) {
    setCalRun(null);
    // Tilting the fingers down turns the hand about -x. Each sensor's
    // measured axis, flattened, gives the heading that maps it there:
    // rotating about +y by psi multiplies (x - iz) by e^(i*psi).
    const yaw = best.map((aa) => {
      if (!aa || aa.angle < 20 * DEG || Math.hypot(aa.axis[0], aa.axis[2]) < 0.5) return null;
      return Math.PI - Math.atan2(-aa.axis[2], aa.axis[0]);
    });
    if (yaw[PALM_SLOT] === null) {
      setCalNote("The palm sensor didn't tilt enough. Tilt further (fingers at the floor) and capture again.");
      return;
    }
    setCalib((prev) => (prev ? { ...prev, yaw } : prev));
    const weak = SLOT_NAMES.filter((_, i) => calibRef.current?.rest[i] && yaw[i] === null);
    setCalNote(
      `Calibrated ${yaw.filter((v) => v !== null).length} sensors.` +
        (weak.length ? ` Not aligned: ${weak.join(", ")} (moved too little; they follow their neighbour). Repeat step 2 with a bigger tilt.` : "")
    );
    // Save so the next test run on this glove starts already calibrated,
    // as long as it's still the same boot (see rotations() and this
    // component's persistKey effect above for why `boot` comes along too).
    const rest = calibRef.current?.rest;
    const boot = calibRef.current?.boot;
    if (persistKey && rest && boot !== undefined) {
      saveGloveCalibration(persistKey, { boot, rest, yaw, fsrBaseline: calibRef.current?.fsrBaseline ?? [] }).catch(() => undefined);
    }
  }

  // Manual path (real glove): drive the two-step capture off each new
  // packet's timestamp, same cadence the reference dashboard uses.
  useEffect(() => {
    if (autoCalibrate || !packet) return;
    const run = calRunRef.current;
    if (!run) return;
    const now = Date.now();
    if (run.kind === "rest") {
      const rest = run.captured.rest.slice();
      const fsrBaseline = run.captured.fsrBaseline.slice();
      let changed = false;
      packet.imu.forEach((s, i) => {
        if (s.present && !rest[i]) {
          rest[i] = toView(s);
          changed = true;
        }
      });
      packet.fsr.forEach((f, i) => {
        if (f.present) {
          fsrBaseline[i] = f.channels.map((v, c) => Math.max(v, fsrBaseline[i][c])) as WireFsrFinger["channels"];
          changed = true;
        }
      });
      if (now >= run.at) {
        setCalib({ boot: packet.bootId, rest, fsrBaseline, yaw: null });
        setCalRun(null);
        setCalNote(`Rest pose saved (${rest.filter((r) => r !== null).length} of 12 sensors). Now step 2.`);
      } else if (changed) {
        setCalRun({ ...run, captured: { rest, fsrBaseline } });
      }
    } else {
      const best = run.best.slice();
      const restArr = calibRef.current?.rest;
      packet.imu.forEach((s, i) => {
        const r = restArr?.[i];
        if (!s.present || !r) return;
        const aa = Q.toAxisAngle(Q.mul(toView(s), Q.conj(r)));
        if (!best[i] || aa.angle > best[i]!.angle) best[i] = aa;
      });
      if (now >= run.until) finishTilt(best);
      else setCalRun({ ...run, best });
    }
    // finishTilt is a fresh closure every render (it reads calibRef/persistKey)
    // but this effect must still only re-run off packet/autoCalibrate, exactly
    // like the auto-calibrate effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packet, autoCalibrate]);

  function onCaptureRest() {
    // The user is now explicitly (re)calibrating by hand -- a slow storage
    // read for a previously-saved calibration must never land after this
    // and overwrite what's about to be captured.
    loadedPersistedRef.current = true;
    setCalNote("");
    setCalRun({
      kind: "rest",
      at: Date.now() + 3000,
      captured: { rest: new Array(12).fill(null), fsrBaseline: new Array(5).fill(null).map(() => [0, 0, 0, 0, 0, 0]) },
    });
  }
  function onCaptureTilt() {
    setCalNote("");
    setCalRun({ kind: "tilt", until: Date.now() + 4000, best: new Array(12).fill(null) });
  }

  // -- Orbit camera: drag to turn, pinch to zoom, double-tap to reset --
  const [view, setView] = useState<ViewState>(() => ({ ...VIEW0 }));
  const viewLiveRef = useRef(view);
  useEffect(() => {
    viewLiveRef.current = view;
  }, [view]);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const pinchRef = useRef<{ dist: number; viewDist: number } | null>(null);
  const lastTapRef = useRef(0);

  // PanResponder's own handlers only ever run later, from real touch
  // events dispatched by the native gesture system -- never during React's
  // render phase -- despite being *constructed* here. The
  // react-hooks/refs, react-hooks/purity and
  // react-hooks/preserve-manual-memoization rules can't tell the two apart
  // for this pattern (the same one every PanResponder/gesture-handler
  // usage needs: stable handlers reading live state via refs, not via
  // render-scoped closures that would go stale).
  /* eslint-disable react-hooks/refs, react-hooks/purity, react-hooks/preserve-manual-memoization */
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt: GestureResponderEvent) => {
          const touches = evt.nativeEvent.touches;
          if (touches.length >= 2) {
            const [t0, t1] = touches;
            pinchRef.current = { dist: Math.hypot(t0.pageX - t1.pageX, t0.pageY - t1.pageY), viewDist: viewLiveRef.current.dist };
            dragRef.current = null;
            return;
          }
          const t = touches[0] ?? evt.nativeEvent;
          const now = Date.now();
          if (now - lastTapRef.current < 300) {
            setView({ ...VIEW0 });
          } else {
            dragRef.current = { x: t.pageX, y: t.pageY, yaw: viewLiveRef.current.yaw, pitch: viewLiveRef.current.pitch };
          }
          pinchRef.current = null;
          lastTapRef.current = now;
        },
        onPanResponderMove: (evt: GestureResponderEvent) => {
          const touches = evt.nativeEvent.touches;
          if (touches.length >= 2 && pinchRef.current) {
            const [t0, t1] = touches;
            const dist = Math.hypot(t0.pageX - t1.pageX, t0.pageY - t1.pageY);
            const scale = pinchRef.current.dist / Math.max(1, dist);
            // Snapshot into a local now, synchronously -- the updater below
            // can run after a fast lift-off has already nulled pinchRef
            // (release and this move can land in the same batch), and
            // re-reading pinchRef.current!.foo inside the updater would
            // then throw on a null ref instead of just using a stale value.
            const targetDist = clamp(pinchRef.current.viewDist * scale, 18, 110);
            setView((v) => ({ ...v, dist: targetDist }));
            return;
          }
          if (!dragRef.current) return;
          const t = touches[0] ?? evt.nativeEvent;
          const dx = t.pageX - dragRef.current.x;
          const dy = t.pageY - dragRef.current.y;
          const targetYaw = dragRef.current.yaw - dx * 0.01;
          const targetPitch = clamp(dragRef.current.pitch + dy * 0.01, -1.45, 1.45);
          setView((v) => ({ ...v, yaw: targetYaw, pitch: targetPitch }));
        },
        onPanResponderRelease: () => {
          dragRef.current = null;
          pinchRef.current = null;
        },
        onPanResponderTerminate: () => {
          dragRef.current = null;
          pinchRef.current = null;
        },
      }),
    []
  );
  /* eslint-enable react-hooks/refs, react-hooks/purity, react-hooks/preserve-manual-memoization */

  // -- Build + project the scene --
  const R = useMemo(() => rotations(packet, calib), [packet, calib]);
  const prims = useMemo(() => buildHand(R, handedness), [R, handedness]);
  const stageW = 380;
  const stageH = compact ? 260 : 340;
  const P = useMemo(() => makeCamera(view, stageW, stageH), [view, stageW, stageH]);
  const projected = useMemo(() => project(prims, P), [prims, P]);
  const cameraInside = projected.some((p) => projectedFrontZ(p) < 1); // camera landed inside the hand -- skip this frame's hand, same as dashboard.html
  const sorted = useMemo(() => (cameraInside ? [] : [...projected].sort((a, b) => b.depth - a.depth)), [projected, cameraInside]);

  // Auto-ranging per finger (dashboard's own fsrMax): the running max goes
  // through state + an effect, not a ref mutated inside this memo -- a ref
  // write during render can double-apply under strict-mode re-invocation.
  const [fsrMax, setFsrMax] = useState<number[]>([300, 300, 300, 300, 300]);
  useEffect(() => {
    if (!packet) return;
    // Syncing derived "running max so far" state to each newly arrived
    // external packet, same pattern/precedent as GlassesVideoPanel.tsx's
    // own effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFsrMax((prev) => {
      let changed = false;
      const next = prev.slice();
      for (let i = 0; i < 5; i++) {
        const f = packet.fsr[i];
        if (!f?.present) continue;
        const v = fsrDelta(f, calib?.fsrBaseline[i]);
        if (v > next[i]) {
          next[i] = v;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [packet, calib]);

  // Raw delta above rest, per finger -- null when that finger has no
  // present sample this packet (shown as "none"/"—", never 0, which would
  // look like "pressing exactly as hard as at rest").
  const pressureRaw = useMemo(() => {
    return [0, 1, 2, 3, 4].map((i) => {
      const f = packet?.fsr[i];
      if (!f?.present) return null;
      return fsrDelta(f, calib?.fsrBaseline[i]);
    });
  }, [packet, calib]);

  const pressures = useMemo(() => {
    return [0, 1, 2, 3, 4].map((i) => {
      const v = pressureRaw[i];
      if (v === null) return 0;
      return v / Math.max(fsrMax[i], v, 1);
    });
  }, [pressureRaw, fsrMax]);

  // Diagnostic, shown regardless of compact mode: if this stays at 0 (or
  // very low) with real data, the glove itself isn't reporting sensor
  // readings -- that's a firmware/hardware-side fact no amount of
  // calibration or rendering logic here can work around.
  const presentImuCount = packet ? packet.imu.filter((s) => s.present).length : 0;
  const presentFsrCount = packet ? packet.fsr.filter((f) => f.present).length : 0;
  // Same condition rotations() gates on -- "the calibration currently
  // applies to this live packet", exact match for dashboard.html's calOk.
  const calOk = !!R;

  const instanceId = `${handedness}-${label ?? "hand"}`;
  // Exact port of dashboard.html's own overlay text, including the
  // boot-mismatch case -- see rotations() above for why that's a hard
  // gate, not just informational.
  const overlay = !packet
    ? "No hand packets yet -- start recording with the glove connected to see it move."
    : autoCalibrate
      ? null
      : !calib || !calib.rest
        ? "Calibrate below (two steps) to make the hand follow the glove."
        : calib.boot !== packet.bootId
          ? "The glove restarted -- calibrate again."
          : !calib.yaw
            ? "Step 1 done -- now Capture tilt."
            : null;

  return (
    <View>
      {label ? <Text style={styles.handLabel}>{label}</Text> : null}
      <View style={[styles.stage, { height: stageH }]} {...panResponder.panHandlers}>
        <Svg width="100%" height={stageH} viewBox={`0 0 ${stageW} ${stageH}`}>
          <FloorGrid P={P} />
          <G opacity={R ? 1 : 0.55}>
            {sorted.map((p, i) => {
              if (p.kind === "cap") return <CapPrim key={i} p={p} />;
              if (p.kind === "poly") return <PolyPrim key={i} p={p} />;
              return <BallPrim key={i} p={p} pressure={pressures[p.finger]} gradId={`fsr-${instanceId}-${p.finger}`} />;
            })}
          </G>
        </Svg>
        {overlay ? <Text style={styles.overlayText}>{overlay}</Text> : null}
      </View>
      {packet ? (
        <>
          <Text style={styles.sensorCount}>
            Sensors reporting: {presentImuCount}/12 IMU · {presentFsrCount}/5 FSR{calOk ? "" : " · not yet calibrated"}
          </Text>
          {/* Per-slot/per-finger breakdown, shown regardless of compact --
              exact port of dashboard.html's own .g-chips/.g-fsr rows, so
              every slot's actual state (present? aligned? accuracy?) is
              visible here the same way it is there, not just a count. */}
          <View style={styles.chipsRow}>
            {SLOT_NAMES.map((name, i) => {
              const smp = packet.imu[i];
              const color = !smp.present ? colors.error : calOk ? (calib?.yaw?.[i] == null ? colors.sandDark : colors.success) : colors.textMuted;
              const detail = !smp.present ? "not found" : `acc ${smp.accuracy}/3${calOk && calib?.yaw?.[i] == null ? " · not aligned" : ""}`;
              return (
                <View key={name} style={[styles.chip, { borderColor: color }]}>
                  <Text style={[styles.chipText, { color }]}>{name}</Text>
                  <Text style={[styles.chipDetail, { color }]}>{detail}</Text>
                </View>
              );
            })}
          </View>
          <View style={styles.fsrRows}>
            {FINGER_NAMES.map((name, i) => {
              const f = packet.fsr[i];
              const v = pressureRaw[i];
              return (
                <View key={name} style={styles.fsrRow}>
                  <Text style={styles.fsrLabel}>{name}</Text>
                  <View style={styles.fsrTrack}>
                    <View style={[styles.fsrFill, { width: `${Math.round(pressures[i] * 100)}%` }]} />
                  </View>
                  <Text style={styles.fsrNum}>{!f?.present ? "none" : v}</Text>
                </View>
              );
            })}
          </View>
        </>
      ) : null}

      {/* The manual two-step calibration (when autoCalibrate is off) is
          functionally required for an accurate render, never just extra
          info -- so, unlike the drag hint and legend below, it must show
          regardless of `compact`. A compact layout just tightens its
          spacing via calStepsCompact. */}
      {autoCalibrate ? null : (
        <View style={[styles.calSteps, compact ? styles.calStepsCompact : null]}>
          <View style={styles.calStep}>
            <Text style={styles.hint}>
              1. Hold the hand flat, palm down, fingers straight and together pointing forward, thumb beside the index.
            </Text>
            <Button label="Capture rest pose" variant="secondary" disabled={!packet || !!calRun} onPress={onCaptureRest} style={styles.calBtn} />
          </View>
          <View style={styles.calStep}>
            <Text style={styles.hint}>2. Keep it flat and stiff, and tilt the whole hand down until the fingers point at the floor, then back.</Text>
            <Button
              label="Capture tilt"
              variant="secondary"
              disabled={!packet || !!calRun || !calib?.rest}
              onPress={onCaptureTilt}
              style={styles.calBtn}
            />
          </View>
          {calRun ? <Text style={styles.hint}>{calRun.kind === "rest" ? "Hold still…" : "Tilt down now…"}</Text> : null}
          {calNote ? <Text style={styles.hint}>{calNote}</Text> : null}
        </View>
      )}

      {compact ? null : (
        <>
          <Text style={styles.hint}>Drag to turn · pinch to zoom · double-tap to reset the view.</Text>
          <Text style={[styles.hint, { marginTop: spacing.sm }]}>Fingertip pressure (gold = more than rest):</Text>
          <View style={styles.legendRow}>
            {FINGER_NAMES.map((n, i) => (
              <LegendDot key={n} color={paint(blend(HAND_TONE, PRESSURE_TONE, pressures[i]))} label={n} />
            ))}
          </View>
        </>
      )}
    </View>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendSwatch, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  handLabel: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 12,
    color: colors.textPrimary,
    marginBottom: 4,
    textAlign: "center",
  },
  stage: {
    backgroundColor: STAGE_BG,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  overlayText: {
    position: "absolute",
    left: spacing.sm,
    right: spacing.sm,
    top: spacing.sm,
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
  },
  sensorCount: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 4,
    textAlign: "center",
  },
  chipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    marginTop: spacing.xs,
    justifyContent: "center",
  },
  chip: {
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 6,
    paddingVertical: 3,
    alignItems: "center",
  },
  chipText: {
    fontFamily: fonts.technical,
    fontSize: 9,
    fontWeight: "600",
  },
  chipDetail: {
    fontFamily: fonts.technical,
    fontSize: 8,
  },
  fsrRows: {
    marginTop: spacing.sm,
    gap: 3,
  },
  fsrRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  fsrLabel: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    width: 42,
  },
  fsrTrack: {
    flex: 1,
    height: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.border,
    overflow: "hidden",
  },
  fsrFill: {
    height: "100%",
    backgroundColor: paint(PRESSURE_TONE),
  },
  fsrNum: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    width: 36,
    textAlign: "right",
  },
  hint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    lineHeight: 17,
    marginTop: spacing.xs,
  },
  calSteps: {
    marginTop: spacing.sm,
    gap: spacing.sm,
  },
  calStepsCompact: {
    gap: spacing.xs,
  },
  calStep: {
    gap: 4,
  },
  calBtn: {
    minHeight: 40,
    paddingVertical: 10,
    alignSelf: "flex-start",
    paddingHorizontal: spacing.md,
  },
  legendRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  legendSwatch: {
    width: 10,
    height: 10,
    borderRadius: radii.sm / 2,
  },
  legendLabel: {
    fontFamily: fonts.body,
    fontSize: 11,
    color: colors.textMuted,
  },
});
