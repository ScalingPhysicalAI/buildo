"use client";

import { BASE_PATH, withBase } from "@/lib/base-path";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { FrameStore } from "./frames";

export const GLOVE_STRIDE = 80;

export interface GloveTrack {
  count: number;
  /** count x 80 floats: [tMs, 12 quats wxyz (NaN = absent), 5x6 fsr (NaN = absent), seq] */
  data: Float32Array;
}

const CHUNK = 120;

/** A staff session that ran out mid-viewing: sign in again, then come back here. */
export function signInAgainIf401(res: Response) {
  if (res.status !== 401) return;
  const here = window.location.pathname.slice(BASE_PATH.length) + window.location.search;
  window.location.assign(withBase(`/login?next=${encodeURIComponent(here)}`));
}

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

/** Episodes with up to this many chunks per side (~8 min at 30 fps) are loaded whole. */
const KEEP_ALL_CHUNKS = 120;
/** Long episodes: chunks kept loaded ahead of / behind the viewer. */
const AHEAD = 10;
const BEHIND = 4;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * Streams one side's frames in CHUNK-sized ranges, starting wherever the
 * viewer is (`priority()` returns the frame index the player needs). Short
 * episodes end up fully loaded. Long ones (an hour is ~2 GB of JPEGs) keep
 * only a window around the viewer, so the browser never holds the whole
 * recording; seeking loads the new window.
 */
export async function loadVideo(
  /** The episode's API base, e.g. /api/episodes/<id>. */
  api: string,
  side: Side,
  store: FrameStore,
  priority: () => number,
  onProgress: () => void,
  signal: AbortSignal
) {
  const done = new Set<number>();
  const chunks = Math.ceil(store.count / CHUNK);
  const windowed = chunks > KEEP_ALL_CHUNKS;
  while (!signal.aborted) {
    const at = Math.max(0, priority());
    store.cursor = at;
    const want = Math.floor(at / CHUNK);
    let next = -1;
    const last = windowed ? Math.min(chunks, want + AHEAD) : chunks;
    for (let c = want; c < last; c++) if (!done.has(c)) { next = c; break; }
    if (next === -1 && !windowed) for (let c = 0; c < chunks; c++) if (!done.has(c)) { next = c; break; }
    if (next === -1) {
      if (!windowed) return;
      for (const c of [...done]) {
        if (c < want - BEHIND || c >= want + AHEAD + BEHIND) {
          store.drop(c * CHUNK, (c + 1) * CHUNK);
          done.delete(c);
        }
      }
      onProgress();
      await sleep(250, signal);
      continue;
    }
    let res: Response | null = null;
    for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
      try {
        res = await fetch(withBase(`${api}/video/${side}?from=${next * CHUNK}`), { cache: "no-store", signal });
        if (res.ok) break;
        if (res.status < 500) break; // 4xx won't change on retry
      } catch (err) {
        if (signal.aborted) return;
        if (attempt === 2) throw err;
      }
      await sleep(1000 * (attempt + 1), signal);
    }
    if (signal.aborted) return;
    if (res) signInAgainIf401(res);
    if (!res?.ok) throw new Error(`Couldn't load ${side} video (${res?.status ?? "network error"})`);
    for (const f of parseVideoChunk(await res.arrayBuffer())) store.put(f.index, f.blob);
    done.add(next);
    onProgress();
  }
}

/** A side's glove track; long recordings come in several files (`parts`), joined here. */
export async function loadGloves(api: string, side: Side, signal: AbortSignal, parts = 1): Promise<GloveTrack | null> {
  const pieces: Float32Array[] = [];
  let count = 0;
  for (let part = 0; part < Math.max(1, parts); part++) {
    const res = await fetch(withBase(`${api}/gloves/${side}?part=${part}`), { cache: "no-store", signal });
    // 404: this side (or part) doesn't exist. Anything else is a real failure, not "no gloves".
    if (res.status === 404) return part === 0 ? null : { count, data: join(pieces, count) };
    signInAgainIf401(res);
    if (!res.ok) throw new Error(`Couldn't load ${side} glove data (${res.status})`);
    const buf = await res.arrayBuffer();
    const n = new DataView(buf).getUint32(4, true);
    pieces.push(new Float32Array(buf, 8, n * GLOVE_STRIDE));
    count += n;
  }
  if (!count) return null;
  return { count, data: join(pieces, count) };
}

function join(pieces: Float32Array[], count: number): Float32Array {
  if (pieces.length === 1) return pieces[0];
  const out = new Float32Array(count * GLOVE_STRIDE);
  let o = 0;
  for (const p of pieces) {
    out.set(p, o);
    o += p.length;
  }
  return out;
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
