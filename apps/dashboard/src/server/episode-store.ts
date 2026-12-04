import "server-only";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { unzipSync } from "fflate";

import { decryptEpisode, type DecryptedEpisode, type RawEpisodeFiles } from "./crypto/episode";
import { HttpError } from "./http";
import { getKeyRing } from "./keyring";

// Fetches an uploaded episode zip from private Blob storage and decrypts it
// in memory. Decrypted data is NEVER written to disk or to any store: it
// lives in a small per-instance LRU (DECRYPT_CACHE_MB, 10 min TTL) so the
// several range requests one player makes don't each re-download/re-decrypt.

const MAX_ZIP_BYTES = 600 * 1024 * 1024;
const TTL_MS = 10 * 60 * 1000;
const CAPACITY = Number(process.env.DECRYPT_CACHE_MB ?? 512) * 1024 * 1024;

interface Entry {
  ep: DecryptedEpisode;
  bytes: number;
  at: number;
}
const g = globalThis as unknown as { __looniEpisodes?: Map<string, Entry>; __looniInflight?: Map<string, Promise<DecryptedEpisode>> };
const cache = (g.__looniEpisodes ??= new Map());
const inflight = (g.__looniInflight ??= new Map());

function sizeOf(ep: DecryptedEpisode): number {
  let n = 0;
  for (const side of ["left", "right"] as const) {
    for (const f of ep.video[side].frames) n += f.jpeg.length + 64;
    n += ep.gloves[side].samples.length * 600;
  }
  return n + ep.data.messages.length * 800;
}

function evict() {
  const now = Date.now();
  let total = 0;
  for (const [k, e] of cache) {
    if (now - e.at > TTL_MS) cache.delete(k);
    else total += e.bytes;
  }
  // Map iteration order = insertion order; re-inserted on hit, so oldest first.
  for (const [k, e] of cache) {
    if (total <= CAPACITY) break;
    cache.delete(k);
    total -= e.bytes;
  }
}

function readTree(dir: string): RawEpisodeFiles {
  const out: RawEpisodeFiles = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

function localRaw(collectionId: string): RawEpisodeFiles | null {
  const dir = process.env.LOCAL_EPISODES_DIR;
  if (!dir || process.env.NODE_ENV === "production") return null;
  if (!/^[a-z0-9]+$/i.test(collectionId)) return null; // no path tricks
  const base = resolve(process.cwd(), dir);
  const rawDir = join(base, collectionId, "raw");
  if (existsSync(rawDir)) return readTree(rawDir);
  const zip = join(base, `${collectionId}.zip`);
  if (existsSync(zip)) return unzipSync(new Uint8Array(readFileSync(zip)));
  return null;
}

async function blobRaw(url: string): Promise<RawEpisodeFiles> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new HttpError(500, "Server is missing BLOB_READ_WRITE_TOKEN");
  const host = new URL(url).hostname;
  // Only ever send the Blob token to Vercel Blob itself.
  if (!host.endsWith(".blob.vercel-storage.com")) throw new HttpError(500, "Episode URL is not a Vercel Blob URL");
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) throw new HttpError(502, `Couldn't fetch the episode from storage (${res.status})`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_ZIP_BYTES) throw new HttpError(413, "Episode archive is too large");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_ZIP_BYTES) throw new HttpError(413, "Episode archive is too large");
  // Only the files the decryptor reads; skip anything unexpected.
  return unzipSync(bytes, { filter: (f) => /^(meta\.json|episode\.json|data\.jsonl|video-(left|right)\.rtp|glove(-(left|right))?-data\.bin)$/.test(f.name) });
}

export async function getDecryptedEpisode(collection: { id: string; videoUrl: string | null }): Promise<DecryptedEpisode> {
  evict();
  const hit = cache.get(collection.id);
  if (hit) {
    cache.delete(collection.id);
    cache.set(collection.id, hit);
    return hit.ep;
  }
  const pending = inflight.get(collection.id);
  if (pending) return pending;

  const p = (async () => {
    const raw = localRaw(collection.id) ?? (collection.videoUrl ? await blobRaw(collection.videoUrl) : null);
    if (!raw) throw new HttpError(404, "This episode hasn't finished uploading yet");
    const ep = decryptEpisode(raw, await getKeyRing());
    cache.set(collection.id, { ep, bytes: sizeOf(ep), at: Date.now() });
    evict();
    return ep;
  })();
  inflight.set(collection.id, p);
  try {
    return await p;
  } finally {
    inflight.delete(collection.id);
  }
}

export function hasLocalCopy(collectionId: string): boolean {
  return localRaw(collectionId) !== null;
}
