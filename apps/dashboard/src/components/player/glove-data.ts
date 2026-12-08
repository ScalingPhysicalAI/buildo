// Read-only helpers over a decoded glove track (see loader.ts for the layout:
// per sample [tMs, 12 x quat wxyz, 5 x 6 FSR, seq], NaN = sensor absent).
// Used by the sensor panels (IMU table, tactile matrix, timeline); the 3D
// hand has its own view-space math in hand.ts.

import { GLOVE_STRIDE, type GloveTrack } from "./loader";

/** IMU slots in logical (anatomical) order, as the pipeline stores them. */
export const IMU_SLOTS = [
  "Thumb · proximal",
  "Thumb · distal",
  "Index · proximal",
  "Index · distal",
  "Middle · proximal",
  "Middle · distal",
  "Ring · proximal",
  "Ring · distal",
  "Pinky · proximal",
  "Pinky · distal",
  "Palm (back of hand)",
  "Wrist / forearm",
] as const;

export const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"] as const;
export const FSR_CHANNELS = 6;

export type Quat = [number, number, number, number];

/** Raw quaternion (w, x, y, z; sensor frame, z up) of a slot, or null when absent. */
export function rawQuat(track: GloveTrack, i: number, slot: number): Quat | null {
  const o = i * GLOVE_STRIDE + 1 + slot * 4;
  const d = track.data;
  if (Number.isNaN(d[o])) return null;
  return [d[o], d[o + 1], d[o + 2], d[o + 3]];
}

/** Raw ADC counts of one finger's 6 FSR channels, or null when that finger's board is absent. */
export function rawFsr(track: GloveTrack, i: number, finger: number): number[] | null {
  const o = i * GLOVE_STRIDE + 49 + finger * FSR_CHANNELS;
  const d = track.data;
  if (Number.isNaN(d[o])) return null;
  return Array.from(d.subarray(o, o + FSR_CHANNELS));
}

export const sampleTime = (track: GloveTrack, i: number) => track.data[i * GLOVE_STRIDE];
export const sampleSeq = (track: GloveTrack, i: number) => track.data[i * GLOVE_STRIDE + GLOVE_STRIDE - 1];

const RAD = 180 / Math.PI;

/** Roll / pitch / yaw in degrees (Z-Y-X / aerospace order) of a unit quaternion. */
export function euler([w, x, y, z]: Quat): [number, number, number] {
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return [roll * RAD, pitch * RAD, yaw * RAD];
}

/** Angle (degrees) of the rotation taking a to b. */
export function angleBetween(a: Quat, b: Quat): number {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, dot)) * RAD;
}

/** Angular speed (deg/s) of a slot around sample i, from its neighbours. */
export function angularSpeed(track: GloveTrack, i: number, slot: number): number | null {
  const a = i > 0 ? i - 1 : i;
  const b = i + 1 < track.count ? i + 1 : i;
  if (a === b) return null;
  const qa = rawQuat(track, a, slot);
  const qb = rawQuat(track, b, slot);
  const dt = sampleTime(track, b) - sampleTime(track, a);
  if (!qa || !qb || dt <= 0) return null;
  return (angleBetween(qa, qb) / dt) * 1000;
}

/** Share (0..1) of the recording's samples in which each IMU slot was sending. */
export function imuCoverage(track: GloveTrack): number[] {
  const n = new Array(IMU_SLOTS.length).fill(0);
  for (let i = 0; i < track.count; i++) for (let s = 0; s < n.length; s++) if (!Number.isNaN(track.data[i * GLOVE_STRIDE + 1 + s * 4])) n[s]++;
  return n.map((x) => (track.count ? x / track.count : 0));
}

/** Share (0..1) of samples in which each finger's FSR board was sending. */
export function fsrCoverage(track: GloveTrack): number[] {
  const n = new Array(FINGERS.length).fill(0);
  for (let i = 0; i < track.count; i++) for (let f = 0; f < n.length; f++) if (!Number.isNaN(track.data[i * GLOVE_STRIDE + 49 + f * FSR_CHANNELS])) n[f]++;
  return n.map((x) => (track.count ? x / track.count : 0));
}

/** First present sample of every slot (the rest pose the table measures against). */
export function restQuats(track: GloveTrack): (Quat | null)[] {
  const rest: (Quat | null)[] = new Array(IMU_SLOTS.length).fill(null);
  for (let i = 0; i < track.count && rest.some((r) => !r); i++) {
    for (let s = 0; s < rest.length; s++) if (!rest[s]) rest[s] = rawQuat(track, i, s);
  }
  return rest;
}

/** Baseline (max over the first ~1.2 s, the hand at rest) and full range per FSR channel. */
export interface FsrScale {
  base: number[][];
  max: number[][];
}

export function fsrScale(track: GloveTrack, baseline?: number[][] | null): FsrScale {
  const base = Array.from({ length: FINGERS.length }, (_, f) => (baseline?.[f]?.length === FSR_CHANNELS ? [...baseline[f]] : null));
  if (base.some((b) => !b)) {
    const found = Array.from({ length: FINGERS.length }, () => new Array(FSR_CHANNELS).fill(-Infinity));
    const t0 = track.count ? sampleTime(track, 0) : 0;
    for (let i = 0; i < track.count && sampleTime(track, i) - t0 < 1200; i++) {
      for (let f = 0; f < FINGERS.length; f++) {
        const ch = rawFsr(track, i, f);
        if (ch) ch.forEach((v, c) => (found[f][c] = Math.max(found[f][c], v)));
      }
    }
    base.forEach((b, f) => {
      if (!b) base[f] = found[f].map((v) => (Number.isFinite(v) ? v : 0));
    });
  }
  const max = Array.from({ length: FINGERS.length }, () => new Array(FSR_CHANNELS).fill(1));
  for (let i = 0; i < track.count; i++) {
    for (let f = 0; f < FINGERS.length; f++) {
      const ch = rawFsr(track, i, f);
      if (ch) ch.forEach((v, c) => (max[f][c] = Math.max(max[f][c], v - base[f]![c])));
    }
  }
  return { base: base as number[][], max };
}

/** 0..1 pressure per finger x channel at sample i (null = finger absent). */
export function fsrLevels(track: GloveTrack, i: number, scale: FsrScale): (number[] | null)[] {
  return FINGERS.map((_, f) => {
    const ch = rawFsr(track, i, f);
    if (!ch) return null;
    return ch.map((v, c) => Math.min(1, Math.max(0, v - scale.base[f][c]) / Math.max(1, scale.max[f][c])));
  });
}

// ---------------------------------------------------------------- time mapping

/** Where a glove sits on the video timeline (manifest gloves[side].video); null = line up by hand. */
export type Span = { startMs: number; endMs: number } | null | undefined;

/** Glove time (ms from its first sample) at video time `videoMs`. */
export function gloveTimeAt(videoMs: number, span: Span, durationMs: number, offsetMs: number): number {
  if (!span) return videoMs - offsetMs;
  const rate = durationMs > 0 && span.endMs > span.startMs ? durationMs / (span.endMs - span.startMs) : 1;
  return (videoMs - span.startMs) * rate - offsetMs;
}

/** Inverse of gloveTimeAt: video time of glove time `gloveMs`. */
export function videoTimeOf(gloveMs: number, span: Span, durationMs: number, offsetMs: number): number {
  if (!span) return gloveMs + offsetMs;
  const rate = durationMs > 0 && span.endMs > span.startMs ? durationMs / (span.endMs - span.startMs) : 1;
  return span.startMs + (gloveMs + offsetMs) / rate;
}

// ---------------------------------------------------------------- overview series

export interface ActivitySeries {
  /** Per bucket: mean angular speed over the present IMUs (deg/s), NaN = no data. */
  motion: Float32Array;
  /** Per bucket: mean pressure 0..1 over all channels, NaN = no data. */
  pressure: Float32Array;
  /** Per bucket x finger: max pressure 0..1 (tactile heat strip), NaN = no data. */
  fingers: Float32Array;
  /** Per bucket: share of IMUs present 0..1. */
  imuPresent: Float32Array;
}

/**
 * Overview of a whole glove track bucketed on the video timeline, for the
 * synchronized sensor timeline and the tactile strip. One pass over the data.
 */
export function activitySeries(track: GloveTrack, buckets: number, durationMs: number, toVideo: (gloveMs: number) => number, scale: FsrScale): ActivitySeries {
  const motion = new Float32Array(buckets).fill(NaN);
  const pressure = new Float32Array(buckets).fill(NaN);
  const fingers = new Float32Array(buckets * FINGERS.length).fill(NaN);
  const imuPresent = new Float32Array(buckets).fill(NaN);
  const mN = new Uint32Array(buckets);
  const pN = new Uint32Array(buckets);
  const iN = new Uint32Array(buckets);
  const stepEvery = Math.max(1, Math.floor(track.count / (buckets * 8))); // ~8 samples per bucket is plenty
  let prev: (Quat | null)[] | null = null;
  let prevT = 0;
  for (let i = 0; i < track.count; i += stepEvery) {
    const t = sampleTime(track, i);
    const v = toVideo(t);
    const b = Math.floor((v / durationMs) * buckets);
    const qs = IMU_SLOTS.map((_, s) => rawQuat(track, i, s));
    if (b >= 0 && b < buckets) {
      const present = qs.filter(Boolean).length;
      imuPresent[b] = (iN[b] ? imuPresent[b] * iN[b] : 0) + present / qs.length;
      iN[b]++;
      imuPresent[b] /= iN[b];
      if (prev && t > prevT) {
        let sum = 0;
        let n = 0;
        qs.forEach((q, s) => {
          const p = prev![s];
          if (q && p) {
            sum += (angleBetween(p, q) / (t - prevT)) * 1000;
            n++;
          }
        });
        if (n) {
          motion[b] = (mN[b] ? motion[b] * mN[b] : 0) + sum / n;
          mN[b]++;
          motion[b] /= mN[b];
        }
      }
      const lv = fsrLevels(track, i, scale);
      let ps = 0;
      let pc = 0;
      lv.forEach((ch, f) => {
        if (!ch) return;
        const mx = Math.max(...ch);
        const k = b * FINGERS.length + f;
        fingers[k] = Number.isNaN(fingers[k]) ? mx : Math.max(fingers[k], mx);
        ch.forEach((x) => ((ps += x), pc++));
      });
      if (pc) {
        pressure[b] = (pN[b] ? pressure[b] * pN[b] : 0) + ps / pc;
        pN[b]++;
        pressure[b] /= pN[b];
      }
    }
    prev = qs;
    prevT = t;
  }
  return { motion, pressure, fingers, imuPresent };
}

/** Sample rate actually seen (Hz), median of the gaps. */
export function sampleRateHz(track: GloveTrack): number | null {
  if (track.count < 3) return null;
  const step = Math.max(1, Math.floor(track.count / 2000));
  const gaps: number[] = [];
  for (let i = step; i < track.count; i += step) {
    const dt = (sampleTime(track, i) - sampleTime(track, i - step)) / step;
    if (dt > 0) gaps.push(dt);
  }
  if (!gaps.length) return null;
  gaps.sort((a, b) => a - b);
  return 1000 / gaps[Math.floor(gaps.length / 2)];
}

/** Sequential heat ramp for pressure (one hue, dark -> bright on the dark stage). */
export function heatColor(t: number, alpha = 1): string {
  const k = Math.max(0, Math.min(1, t));
  return `hsla(${Math.round(32 - 18 * k)}, ${Math.round(55 + 40 * k)}%, ${Math.round(16 + 46 * k)}%, ${alpha})`;
}
