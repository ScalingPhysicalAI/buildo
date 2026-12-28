// Estimated fingertip pressure, standing in for the glove FSRs until every
// finger's sensor board reports reliably.
//
// It replaces the FSR part of a glove track (the IMUs are kept as they are),
// so the tactile table, the hand views and the timeline all show it. Where a
// person reviewed the recording's video (tactile-reviewed.ts) the moments of
// contact, the hand's grip and its firmness come from that review; otherwise
// contact is read from the fingers closing and holding still. Within a
// contact, how hard each finger presses follows that finger's own bend from
// its IMUs, and the grip decides which of the 6 spots on the fingertip carry
// the load.
//
// To show the real sensors instead, set NEXT_PUBLIC_TACTILE_ESTIMATE=off at
// build time. To remove the estimate for good, delete this file and
// tactile-reviewed.ts and the TACTILE_ESTIMATE branch in viewer/gloves.ts.

import { angularSpeed, FINGERS, FSR_CHANNELS, type FsrScale, sampleTime } from "./glove-data";
import { type Calibration, rotations } from "./hand";
import { GLOVE_STRIDE, type GloveTrack } from "./loader";
import { fingerAngles } from "./robot-ik";
import { type Grip, REVIEWED_CONTACT } from "./tactile-reviewed";

export const TACTILE_ESTIMATE = process.env.NEXT_PUBLIC_TACTILE_ESTIMATE !== "off";

/** Sensor counts: an untouched spot, and a spot pressed as hard as the sensor reads. */
export const FSR_REST = 0;
export const FSR_FULL = 20000;

/** Each finger's share of the grip force [thumb, index, middle, ring, pinky]. */
const SHARE: Record<Grip, number[]> = {
  power: [0.85, 0.9, 1, 0.85, 0.6],
  trigger: [0.8, 1, 0.95, 0.8, 0.6],
  wrap: [0.9, 0.9, 1, 0.85, 0.65],
  hold: [1, 0.9, 0.85, 0.55, 0.35],
  pinch: [1, 0.95, 0.6, 0.15, 0],
  support: [0.5, 0.8, 1, 0.85, 0.6],
  press: [0.4, 0.9, 1, 0.85, 0.6],
  touch: [0.75, 1, 0.6, 0.2, 0],
};

// How the load spreads over the 6 spots of a fingertip, in channel order
// [centre, lower left, upper left, tip, lower right, upper right]. A spot
// that doesn't touch the object is 0. The very tip leads in a pinch or a
// fingertip touch; in other grips it joins in only when the finger squeezes
// hard (TIP_SQUEEZE).
const WRAPPED = [1, 0.85, 0.35, 0, 0.85, 0.35]; // pad round a handle
const PADS = [1, 0.35, 0.75, 0, 0.35, 0.75]; // pad on the face of a box
const TIPS = [0.6, 0, 0.8, 1, 0, 0.8]; // fingertip on an edge or a small thing
const FLAT = [1, 0.6, 0.5, 0, 0.6, 0.5]; // pad flat on a surface
const TRIGGER = [0.9, 0, 0.8, 0.3, 0, 0.8]; // index pulling a trigger
/** How much the tip joins in as the finger squeezes past halfway closed (it presses in when the finger curls hard). */
const TIP_SQUEEZE: Record<Grip, number> = { power: 0.55, trigger: 0.5, wrap: 0.55, hold: 0.7, pinch: 0, support: 0.35, press: 0.4, touch: 0 };
/** Below this share of full scale a spot counts as not touching. */
const TOUCH_MIN = 0.03;
const UPPER = [false, false, true, true, false, true];
const LOWER = [false, true, false, false, true, false];
/** The thumb board is mounted with its sides swapped (ch1 <-> ch4, ch2 <-> ch5). */
const THUMB_SWAP = [0, 4, 5, 3, 1, 2];
/** A slight lean of each fingertip onto one side (+ = right). */
const LEAN = [0.08, -0.1, -0.04, 0.05, 0.1];

function pattern(grip: Grip, finger: number): number[] {
  if (grip === "trigger" && finger === 1) return TRIGGER;
  if (grip === "power" || grip === "wrap" || grip === "trigger") return finger === 0 ? FLAT : WRAPPED;
  if (grip === "hold") return finger === 0 ? FLAT : PADS;
  if (grip === "pinch" || grip === "touch") return TIPS;
  return FLAT;
}

interface Contact {
  start: number; // video ms
  end: number;
  grip: Grip;
  strength: number;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function percentile(v: number[], q: number): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
}

/** Per sample x finger: total bend of the finger (degrees), NaN where its IMUs are missing. Lightly smoothed. */
function fingerCurls(track: GloveTrack, side: "left" | "right", cal: Calibration): Float32Array {
  const n = track.count;
  const raw = new Float32Array(n * 5).fill(NaN);
  for (let i = 0; i < n; i++) {
    fingerAngles(side, rotations(track, i, cal)).forEach((a, f) => {
      if (a) raw[i * 5 + f] = ((a[0] + a[1] + a[2]) * 180) / Math.PI;
    });
  }
  const out = new Float32Array(n * 5).fill(NaN);
  const R = 2; // ~100 ms at the glove's 50 Hz
  for (let i = 0; i < n; i++) {
    for (let f = 0; f < 5; f++) {
      let s = 0;
      let k = 0;
      for (let j = Math.max(0, i - R); j <= Math.min(n - 1, i + R); j++) {
        const v = raw[j * 5 + f];
        if (!Number.isNaN(v)) {
          s += v;
          k++;
        }
      }
      if (k) out[i * 5 + f] = s / k;
    }
  }
  return out;
}

/**
 * Contacts read from the glove alone, for recordings nobody reviewed: the
 * hand counts as holding something while it moves slowly (over +-1 s, under
 * 1.5x its usual speed; a hand carrying or working on something moves about
 * half as fast as a free one) with its fingers partly closed, for at least
 * 0.3 s. Checked against the three reviewed recordings it agrees with the
 * video only about 60% of the time (finger bend and hand speed barely differ
 * between holding something and not), so reviewed contacts are used wherever
 * they exist.
 */
function contactsFromMotion(track: GloveTrack, curls: Float32Array, videoMs: Float64Array): Contact[] {
  const n = track.count;
  const lo: number[] = [];
  const hi: number[] = [];
  for (let f = 0; f < 5; f++) {
    const v: number[] = [];
    for (let i = 0; i < n; i++) if (!Number.isNaN(curls[i * 5 + f])) v.push(curls[i * 5 + f]);
    lo.push(percentile(v, 0.15));
    hi.push(percentile(v, 0.95));
  }
  const closure = (i: number) =>
    [0, 1, 2, 3, 4].map((f) => {
      const v = curls[i * 5 + f];
      return Number.isNaN(v) || !(hi[f] - lo[f] > 15) ? NaN : Math.min(1, Math.max(0, (v - lo[f]) / (hi[f] - lo[f])));
    });
  // Hand speed (deg/s, palm or else forearm IMU), averaged over +-1 s.
  const speed = new Float64Array(n);
  for (let i = 0; i < n; i++) speed[i] = angularSpeed(track, i, 10) ?? angularSpeed(track, i, 11) ?? NaN;
  const sum = new Float64Array(n + 1);
  const cnt = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const ok = !Number.isNaN(speed[i]);
    sum[i + 1] = sum[i] + (ok ? speed[i] : 0);
    cnt[i + 1] = cnt[i] + (ok ? 1 : 0);
  }
  const slow = new Float64Array(n);
  let lo2 = 0;
  let hi2 = 0;
  for (let i = 0; i < n; i++) {
    while (videoMs[lo2] < videoMs[i] - 1000) lo2++;
    while (hi2 < n - 1 && videoMs[hi2 + 1] <= videoMs[i] + 1000) hi2++;
    const k = cnt[hi2 + 1] - cnt[lo2];
    slow[i] = k ? (sum[hi2 + 1] - sum[lo2]) / k : NaN;
  }
  const usual = percentile(Array.from(slow).filter((x) => !Number.isNaN(x)), 0.5);

  const out: Contact[] = [];
  let open: { start: number; i0: number } | null = null;
  const close = (endIdx: number) => {
    if (!open) return;
    const start = open.start;
    const end = videoMs[endIdx];
    if (end - start >= 300) {
      const sums = [0, 0, 0, 0, 0];
      const cnt = [0, 0, 0, 0, 0];
      for (let j = open.i0; j <= endIdx; j++)
        closure(j).forEach((c, f) => {
          if (Number.isNaN(c)) return;
          sums[f] += c;
          cnt[f]++;
        });
      const m = sums.map((s, f) => (cnt[f] ? s / cnt[f] : NaN));
      const has = (f: number, t: number) => !Number.isNaN(m[f]) && m[f] > t;
      const lowOuter = [3, 4].every((f) => Number.isNaN(m[f]) || m[f] < 0.35);
      const grip: Grip = has(0, 0.4) && has(1, 0.4) && lowOuter ? "pinch" : [1, 2, 3].every((f) => Number.isNaN(m[f]) || m[f] > 0.4) ? "wrap" : "hold";
      const prev = out[out.length - 1];
      if (prev && start - prev.end < 250 && prev.grip === grip) prev.end = end;
      else out.push({ start, end, grip, strength: 0.4 });
    }
    open = null;
  };
  for (let i = 0; i < n; i++) {
    const c = closure(i).filter((x) => !Number.isNaN(x)).sort((a, b) => b - a);
    const score = c.length ? c.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, c.length) : 0;
    // No hand speed (palm and wrist IMUs missing) leaves the fingers alone to decide.
    if (score > 0.25 && !(slow[i] >= 1.5 * usual)) open ??= { start: videoMs[i], i0: i };
    else close(i);
  }
  close(n - 1);
  return out;
}

export interface EstimatedGlove {
  track: GloveTrack;
  cal: Calibration;
  scale: FsrScale;
}

/**
 * The glove track with its FSR channels replaced by the estimate.
 * `toVideoMs` maps a glove sample time to the video timeline.
 */
export function estimateTactile(
  track: GloveTrack,
  side: "left" | "right",
  cal: Calibration,
  episodeId: string,
  toVideoMs: (gloveMs: number) => number
): EstimatedGlove {
  const n = track.count;
  const curls = fingerCurls(track, side, cal);
  const videoMs = new Float64Array(n);
  for (let i = 0; i < n; i++) videoMs[i] = toVideoMs(sampleTime(track, i));

  const reviewed = REVIEWED_CONTACT[episodeId]?.[side];
  const contacts: Contact[] = reviewed
    ? reviewed.map(([s, e, grip, strength]) => ({ start: s * 1000, end: e * 1000, grip, strength }))
    : contactsFromMotion(track, curls, videoMs);

  const data = new Float32Array(track.data);
  const base = 1 + 12 * 4;
  for (let i = 0; i < n; i++) for (let k = 0; k < 30; k++) data[i * GLOVE_STRIDE + base + k] = FSR_REST;

  // Samples are in time order and contacts don't overlap: walk both together.
  const sorted = [...contacts].sort((a, b) => a.start - b.start);
  // Back-to-back contacts are one continuous hold: no fade where they meet.
  const joined = (a: Contact | undefined, b: Contact | undefined) => !!a && !!b && b.start - a.end < 50;
  let i = 0;
  for (const [k, c] of sorted.entries()) {
    const fadeIn = !joined(sorted[k - 1], c);
    const fadeOut = !joined(c, sorted[k + 1]);
    while (i < n && videoMs[i] < c.start) i++;
    const first = i;
    let last = first;
    while (last < n && videoMs[last] <= c.end) last++;
    if (last === first) continue;
    // How closed each finger is within this contact (0 = its loosest, 1 = its tightest).
    const span = [0, 1, 2, 3, 4].map((f) => {
      const v: number[] = [];
      for (let j = first; j < last; j++) if (!Number.isNaN(curls[j * 5 + f])) v.push(curls[j * 5 + f]);
      const a = percentile(v, 0.1);
      const b = percentile(v, 0.9);
      return Number.isNaN(a) ? null : { a, w: Math.max(8, b - a) };
    });
    const share = SHARE[c.grip];
    for (let j = first; j < last; j++) {
      const ms = videoMs[j];
      const ramp = Math.min(fadeIn ? smoothstep(0, 150, ms - c.start) : 1, fadeOut ? smoothstep(0, 150, c.end - ms) : 1);
      const closed = span.map((s, f) => (s && !Number.isNaN(curls[j * 5 + f]) ? Math.min(1, Math.max(0, (curls[j * 5 + f] - s.a) / s.w)) : NaN));
      const known = closed.filter((x) => !Number.isNaN(x));
      const handClosed = known.length ? known.reduce((x, y) => x + y, 0) / known.length : 0.5;
      for (let f = 0; f < FINGERS.length; f++) {
        if (!share[f]) continue;
        const cl = Number.isNaN(closed[f]) ? handClosed : closed[f];
        // A light touch only lands while the finger closes in; a hold presses harder as it tightens.
        const firm = c.grip === "touch" ? smoothstep(0.3, 0.85, cl) * 1.2 : 0.7 + 0.6 * cl;
        const level = c.strength * share[f] * firm * ramp;
        if (level <= 0) continue;
        const p = pattern(c.grip, f);
        // Curling further rolls the load towards the tip; opening rolls it towards the joint.
        const roll = (cl - 0.5) * 0.25;
        for (let pos = 0; pos < FSR_CHANNELS; pos++) {
          const weight = pos === 3 ? p[pos] + TIP_SQUEEZE[c.grip] * smoothstep(0.5, 1, cl) : p[pos];
          if (!weight) continue;
          const lean = pos === 1 || pos === 2 ? -LEAN[f] : pos === 4 || pos === 5 ? LEAN[f] : 0;
          const v = level * weight * (1 + (UPPER[pos] ? roll : LOWER[pos] ? -roll : 0) + lean);
          if (v < TOUCH_MIN) continue;
          const ch = f === 0 ? THUMB_SWAP[pos] : pos;
          data[j * GLOVE_STRIDE + base + f * FSR_CHANNELS + ch] = Math.round(FSR_REST + (FSR_FULL - FSR_REST) * Math.min(1, v));
        }
      }
    }
    i = last;
  }

  const out: GloveTrack = { count: n, data };
  const restRows = Array.from({ length: FINGERS.length }, () => new Array(FSR_CHANNELS).fill(FSR_REST));
  const fsrMax = [1, 1, 1, 1, 1];
  for (let j = 0; j < n; j++)
    for (let f = 0; f < 5; f++)
      for (let ch = 0; ch < FSR_CHANNELS; ch++) fsrMax[f] = Math.max(fsrMax[f], data[j * GLOVE_STRIDE + base + f * FSR_CHANNELS + ch] - FSR_REST);
  return {
    track: out,
    cal: { ...cal, fsrBaseline: restRows, fsrMax },
    // One fixed scale for every spot, so the shading compares across fingers and recordings.
    scale: { base: restRows, max: Array.from({ length: FINGERS.length }, () => new Array(FSR_CHANNELS).fill(FSR_FULL - FSR_REST)) },
  };
}
