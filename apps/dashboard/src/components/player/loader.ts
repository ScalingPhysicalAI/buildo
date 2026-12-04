"use client";

import { withBase } from "@/lib/base-path";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { FrameStore } from "./frames";

export const GLOVE_STRIDE = 80;

export interface GloveTrack {
  count: number;
  /** count x 80 floats: [tMs, 12 quats wxyz (NaN = absent), 5x6 fsr (NaN = absent), seq] */
  data: Float32Array;
}

const CHUNK = 120;

function parseVideoChunk(buf: ArrayBuffer): { index: number; tMs: number; blob: Blob }[] {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "LVF1") throw new Error("Unexpected frame stream format");
  const n = dv.getUint32(4, true);
  let off = 8 + n * 12;
  const out = [];
  for (let i = 0; i < n; i++) {
    const index = dv.getUint32(8 + i * 12, true);
    const tMs = dv.getUint32(12 + i * 12, true);
    const len = dv.getUint32(16 + i * 12, true);
    out.push({ index, tMs, blob: new Blob([new Uint8Array(buf, off, len)], { type: "image/jpeg" }) });
    off += len;
  }
  return out;
}

/**
 * Streams every frame of one side in CHUNK-sized ranges, front to back, but
 * jumps ahead to wherever the viewer seeks (`priority()` returns the frame
 * index the player currently needs).
 */
export async function loadVideo(
  episodeId: string,
  side: Side,
  store: FrameStore,
  priority: () => number,
  onProgress: () => void,
  signal: AbortSignal
) {
  const done = new Set<number>();
  const chunks = Math.ceil(store.count / CHUNK);
  while (done.size < chunks && !signal.aborted) {
    const want = Math.floor(Math.max(0, priority()) / CHUNK);
    let next = -1;
    for (let c = want; c < chunks; c++) if (!done.has(c)) { next = c; break; }
    if (next === -1) for (let c = 0; c < chunks; c++) if (!done.has(c)) { next = c; break; }
    const res = await fetch(withBase(`/api/episodes/${episodeId}/video/${side}?from=${next * CHUNK}&count=${CHUNK}`), { cache: "no-store", signal });
    if (!res.ok) throw new Error(`Couldn't load ${side} video (${res.status})`);
    for (const f of parseVideoChunk(await res.arrayBuffer())) store.put(f.index, f.blob);
    done.add(next);
    onProgress();
  }
}

export async function loadGloves(episodeId: string, side: Side, signal: AbortSignal): Promise<GloveTrack | null> {
  const res = await fetch(withBase(`/api/episodes/${episodeId}/gloves/${side}`), { cache: "no-store", signal });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const n = dv.getUint32(4, true);
  if (!n) return null;
  return { count: n, data: new Float32Array(buf, 8, n * GLOVE_STRIDE) };
}

/** Index of the glove sample showing at glove-time `ms` (last with t <= ms), or -1. */
export function gloveIndexAt(track: GloveTrack, ms: number): number {
  const { data, count } = track;
  if (!count || ms < data[0]) return -1;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (data[mid * GLOVE_STRIDE] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export type Manifest = EpisodeManifest;
