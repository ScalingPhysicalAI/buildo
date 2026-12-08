// Contrastive view of one glove: tactile embeddings u_i vs hand-pose
// embeddings p_i over synchronized time windows, and their similarity matrix
// S_ij = u_i · p_j (cosine, both L2-normalised), CLIP-style.
//
//   tactile window  T_i: FSR levels, 5 fingers x 6 taxels x 8 time steps
//     f(T_i) = MaxPool2x2( ReLU( Conv2D_3x3(T_i) ) )      -> 2 x 3 x 8 = 48
//   pose window     P_i: 12 IMUs x (rotation from rest as a rotation vector, 3
//                   + mean turning speed, 1)              -> 48
//   u_i = normalize(W_u^T (f_i - mean)),  p_i = normalize(W_p^T (g_i - mean))
//
// No trained model exists for this data, so: the conv filters are fixed
// (seeded, He-initialised), and the projection heads W_u, W_p are fitted on
// this recording by regularised CCA, the closed-form linear counterpart of a
// contrastive (InfoNCE) objective. They're fitted on the even windows; the
// metrics are measured on the odd (held-out) ones. Because each glove packet
// carries both modalities, the windows are synchronized by construction: a
// sharp diagonal means touch and hand motion move together in time.

import { angularSpeed, FINGERS, FSR_CHANNELS, fsrLevels, IMU_SLOTS, sampleTime } from "./glove-data";
import { rotations } from "./hand";
import type { GloveTrack } from "./loader";
import type { Calibration } from "./hand";
import type { FsrScale } from "./glove-data";

export const T_STEPS = 8; // time steps per window (conv input channels)
export const FILTERS = 8;
export const K = 3; // conv kernel size
export const EMBED_DIM = 8;
export const TAU = 0.07; // InfoNCE temperature
/** The similarity matrix is always MATRIX_SIZE x MATRIX_SIZE (that many synchronized windows). */
export const MATRIX_SIZE = 256;
/** A window always spans at least this many glove samples (they overlap on short recordings). */
const MIN_SPAN = 16;
const POOL_H = Math.floor(FINGERS.length / 2); // 2
const POOL_W = Math.floor(FSR_CHANNELS / 2); // 3
export const TACTILE_DIM = POOL_H * POOL_W * FILTERS; // 48
export const POSE_DIM = IMU_SLOTS.length * 4; // 48

// ------------------------------------------------------------ tactile encoder

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fixed conv weights [filter][inChannel][ky][kx], He-normal, seed 7 (same for every episode). */
export const CONV_W: number[][][][] = (() => {
  const rnd = mulberry32(7);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const std = Math.sqrt(2 / (T_STEPS * K * K));
  return Array.from({ length: FILTERS }, () => Array.from({ length: T_STEPS }, () => Array.from({ length: K }, () => Array.from({ length: K }, () => gauss() * std))));
})();

export interface TactileActivations {
  /** Input [t][finger][taxel], 0..1. */
  input: number[][][];
  /** After Conv2D + ReLU: [filter][finger][taxel]. */
  relu: number[][][];
  /** After MaxPool 2x2: [filter][2][3]. */
  pooled: number[][][];
  /** Flattened pooled map (the tactile feature vector f_i). */
  features: number[];
}

/** Conv2D 3x3 ("same" zero padding) -> ReLU -> MaxPool 2x2 on one window. */
export function encodeTactile(input: number[][][]): TactileActivations {
  const H = FINGERS.length;
  const W = FSR_CHANNELS;
  const relu = CONV_W.map((w) =>
    Array.from({ length: H }, (_, y) =>
      Array.from({ length: W }, (_, x) => {
        let s = 0;
        for (let c = 0; c < T_STEPS; c++)
          for (let ky = 0; ky < K; ky++)
            for (let kx = 0; kx < K; kx++) {
              const yy = y + ky - 1;
              const xx = x + kx - 1;
              if (yy >= 0 && yy < H && xx >= 0 && xx < W) s += w[c][ky][kx] * input[c][yy][xx];
            }
        return Math.max(0, s);
      })
    )
  );
  const pooled = relu.map((m) =>
    Array.from({ length: POOL_H }, (_, py) => Array.from({ length: POOL_W }, (_, px) => Math.max(m[2 * py][2 * px], m[2 * py][2 * px + 1], m[2 * py + 1][2 * px], m[2 * py + 1][2 * px + 1])))
  );
  return { input, relu, pooled, features: pooled.flatMap((m) => m.flat()) };
}

// ------------------------------------------------------------ windows

export interface Window {
  /** Glove sample range [from, to). */
  from: number;
  to: number;
  /** Glove time (ms) of the window's centre. */
  centerMs: number;
  tactile: TactileActivations | null; // null = no FSR data in the window
  pose: number[];
  hasPose: boolean;
}

function quatToRotVec(q: [number, number, number, number]): [number, number, number] {
  let [w, x, y, z] = q;
  if (w < 0) [w, x, y, z] = [-w, -x, -y, -z];
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return [0, 0, 0];
  const angle = 2 * Math.atan2(s, w);
  return [(x / s) * angle, (y / s) * angle, (z / s) * angle];
}

/** Splits a glove track into `n` equal windows of samples and extracts both modalities from each. */
export function makeWindows(track: GloveTrack, cal: Calibration, scale: FsrScale, n: number): Window[] {
  const out: Window[] = [];
  const per = track.count / n;
  const span = Math.max(per, Math.min(MIN_SPAN, track.count));
  for (let w = 0; w < n; w++) {
    // Evenly spaced centres; each window spans `span` samples around its centre.
    const c = (w + 0.5) * per;
    const from = Math.max(0, Math.min(track.count - Math.ceil(span), Math.floor(c - span / 2)));
    const to = Math.min(track.count, Math.max(from + 1, Math.floor(from + span)));
    // Tactile: T_STEPS frames spread over the window.
    const input: number[][][] = [];
    let anyFsr = false;
    for (let t = 0; t < T_STEPS; t++) {
      const i = Math.min(track.count - 1, from + Math.floor(((t + 0.5) * (to - from)) / T_STEPS));
      const lv = fsrLevels(track, i, scale);
      input.push(lv.map((ch) => (ch ? ((anyFsr = true), ch) : new Array(FSR_CHANNELS).fill(0))));
    }
    // Pose: rotation from rest at the window's centre + mean turning speed per IMU.
    const mid = Math.min(track.count - 1, Math.floor((from + to) / 2));
    const R = rotations(track, mid, cal);
    const pose: number[] = [];
    let anyPose = false;
    IMU_SLOTS.forEach((_, s) => {
      const r = R[s];
      if (r) anyPose = true;
      pose.push(...(r ? quatToRotVec(r) : [0, 0, 0]));
      let sp = 0;
      let cnt = 0;
      for (let i = from; i < to; i += Math.max(1, Math.floor((to - from) / 6))) {
        const v = angularSpeed(track, i, s);
        if (v !== null) {
          sp += v;
          cnt++;
        }
      }
      pose.push(cnt ? Math.min(720, sp / cnt) / 180 : 0); // ~radians-ish scale
    });
    out.push({ from, to, centerMs: sampleTime(track, mid), tactile: anyFsr ? encodeTactile(input) : null, pose, hasPose: anyPose });
  }
  return out;
}

// ------------------------------------------------------------ linear algebra

type Mat = number[][];
const zeros = (r: number, c: number): Mat => Array.from({ length: r }, () => new Array(c).fill(0));
const T = (a: Mat): Mat => a[0].map((_, j) => a.map((row) => row[j]));
const mul = (a: Mat, b: Mat): Mat => a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));

/** Eigen-decomposition of a symmetric matrix (cyclic Jacobi): values descending, vectors as columns. */
function eigSym(A: Mat): { values: number[]; vectors: Mat } {
  const n = A.length;
  const a = A.map((r) => [...r]);
  const v = zeros(n, n).map((r, i) => ((r[i] = 1), r));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] * a[p][q];
    if (off < 1e-14) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  const order = a.map((r, i) => [r[i], i] as const).sort((x, y) => y[0] - x[0]);
  return { values: order.map((o) => o[0]), vectors: v.map((row) => order.map((o) => row[o[1]])) };
}

/** C^{-1/2} of a symmetric positive (regularised) matrix. */
function invSqrt(C: Mat): Mat {
  const { values, vectors } = eigSym(C);
  const d = values.map((x) => 1 / Math.sqrt(Math.max(x, 1e-9)));
  return mul(
    vectors.map((row) => row.map((v, j) => v * d[j])),
    T(vectors)
  );
}

function cov(X: Mat, Y: Mat): Mat {
  const n = X.length;
  const C = zeros(X[0].length, Y[0].length);
  for (let i = 0; i < n; i++) for (let a = 0; a < X[0].length; a++) for (let b = 0; b < Y[0].length; b++) C[a][b] += (X[i][a] * Y[i][b]) / Math.max(1, n - 1);
  return C;
}

function regularise(C: Mat, lambda: number): Mat {
  const tr = C.reduce((s, r, i) => s + r[i], 0) / C.length || 1;
  return C.map((r, i) => r.map((v, j) => v + (i === j ? lambda * tr : 0)));
}

// ------------------------------------------------------------ contrastive result

export interface ContrastiveResult {
  windows: Window[];
  /** Indices into `windows` that have both modalities (the matrix rows/cols). */
  idx: number[];
  /** Tactile embeddings u_i and pose embeddings p_i (L2-normalised, EMBED_DIM). */
  u: number[][];
  p: number[][];
  /** Cosine similarity S[i][j] = u_i · p_j. */
  S: number[][];
  /** Canonical correlations of the fitted heads (strength of each embedding dim). */
  corr: number[];
  /** On held-out (odd) windows: top-1 tactile->pose retrieval and mean diagonal vs off-diagonal similarity. */
  heldOut: { top1: number; diag: number; off: number; infoNce: number; n: number };
}

export type ContrastiveOutcome = { ok: true; r: ContrastiveResult } | { ok: false; reason: string };

const center = (X: Mat) => {
  const m = X[0].map((_, j) => X.reduce((s, r) => s + r[j], 0) / X.length);
  return { m, Xc: X.map((r) => r.map((v, j) => v - m[j])) };
};
const normalize = (v: number[]) => {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};

/** Top-`k` principal directions (columns, dx x k) of centred rows X. */
function pca(Xc: Mat, k: number): Mat {
  const { vectors } = eigSym(cov(Xc, Xc));
  return vectors.map((row) => row.slice(0, k));
}

export function contrastive(track: GloveTrack, cal: Calibration, scale: FsrScale, nWindows = MATRIX_SIZE): ContrastiveOutcome {
  if (track.count < MIN_SPAN * 4) return { ok: false, reason: `Too short: ${track.count} glove samples (need ${MIN_SPAN * 4}+).` };
  const windows = makeWindows(track, cal, scale, nWindows);
  if (!windows.some((w) => w.tactile)) return { ok: false, reason: "No tactile (FSR) data in this glove's recording." };
  if (!windows.some((w) => w.hasPose)) return { ok: false, reason: "No hand-pose (IMU) data in this glove's recording." };
  // Every window is a row/column, so the matrix is always nWindows x nWindows;
  // a window missing one sensor contributes zeros for it.
  const idx = windows.map((_, i) => i);
  const zeros48 = new Array(TACTILE_DIM).fill(0);
  const X = idx.map((i) => windows[i].tactile?.features ?? zeros48);
  const Y = idx.map((i) => windows[i].pose);
  const fit = idx.map((_, k) => k).filter((k) => k % 2 === 0);
  const test = idx.map((_, k) => k).filter((k) => k % 2 === 1);

  // Fit CCA heads on the even windows.
  const { m: mx } = center(fit.map((k) => X[k]));
  const { m: my } = center(fit.map((k) => Y[k]));
  // Reduce each side to its main directions first: with a few dozen windows, a
  // 48 x 48 fit would just memorise them.
  const R = Math.min(EMBED_DIM, Math.floor(fit.length / 4));
  const Px = pca(fit.map((k) => X[k].map((v, j) => v - mx[j])), R);
  const Py = pca(fit.map((k) => Y[k].map((v, j) => v - my[j])), R);
  const Xf = mul(fit.map((k) => X[k].map((v, j) => v - mx[j])), Px);
  const Yf = mul(fit.map((k) => Y[k].map((v, j) => v - my[j])), Py);
  const Cxx = regularise(cov(Xf, Xf), 0.1);
  const Cyy = regularise(cov(Yf, Yf), 0.1);
  const Cxy = cov(Xf, Yf);
  const Ax = invSqrt(Cxx);
  const Ay = invSqrt(Cyy);
  const M = mul(mul(Ax, Cxy), Ay); // dx x dy
  const { values, vectors: Uvec } = eigSym(mul(M, T(M)));
  const k = R;
  const corr = values.slice(0, k).map((v) => Math.sqrt(Math.max(0, v)));
  const Uk = Uvec.map((row) => row.slice(0, k));
  const Vk = mul(T(M), Uk).map((row) => row.map((v, j) => v / (corr[j] || 1)));
  const Wu = mul(Px, mul(Ax, Uk)); // dx x k: PCA, whitening, canonical directions
  const Wp = mul(Py, mul(Ay, Vk)); // dy x k

  const embed = (v: number[], m: number[], W: Mat) => normalize(W[0].map((_, j) => v.reduce((s, x, a) => s + (x - m[a]) * W[a][j], 0)));
  const u = X.map((x) => embed(x, mx, Wu));
  const p = Y.map((y) => embed(y, my, Wp));
  const S = u.map((ui) => p.map((pj) => ui.reduce((s, v, d) => s + v * pj[d], 0)));

  // Held-out metrics on the odd windows (their own sub-matrix).
  let top1 = 0;
  let diag = 0;
  let off = 0;
  let offN = 0;
  let nce = 0;
  for (const a of test) {
    let best = -Infinity;
    let arg = -1;
    let lse = 0;
    for (const b of test) {
      const s = S[a][b];
      if (s > best) [best, arg] = [s, b];
      lse += Math.exp(s / TAU);
      if (a !== b) {
        off += s;
        offN++;
      }
    }
    if (arg === a) top1++;
    diag += S[a][a];
    nce += -(S[a][a] / TAU - Math.log(lse));
  }
  const n = test.length || 1;
  return {
    ok: true,
    r: { windows, idx, u, p, S, corr, heldOut: { top1: top1 / n, diag: diag / n, off: offN ? off / offN : 0, infoNce: nce / n, n: test.length } },
  };
}
