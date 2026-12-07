import "server-only";

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { memorySource, parseDeviceKeys, runEpisodeJob, type ArtifactSink, type DeviceKey, type EpisodeJobState, type RawSource, type RawSources } from "@looni/episode";
import { Prisma } from "@prisma/client";
import { del, put } from "@vercel/blob";
import { unzipSync } from "fflate";

import { RECORDING_FILE } from "@/lib/episode-upload-paths";
import { prisma } from "@/lib/prisma";

// Backend decrypt pipeline. This is the ONLY place device keys exist: they
// come from the LOONI_DEVICE_KEYS secret env var (server_keys.json content),
// are used in memory, and are never stored in the database, sent to any
// client, or given to the dashboard or any person. For each uploaded episode
// it decrypts once and writes the decrypted artifacts (JPEG frame chunks,
// glove samples, manifest) to private Blob storage under
// decrypted/<collectionId>/. The dashboard reads only those.
//
// Long recordings (an hour is ~2 GB) don't fit one function run or memory,
// so processing is streaming and resumable (packages/looni-episode/src/
// stream.ts): each run reads the raw files in windows straight from storage,
// writes artifacts as it goes, and when its time budget is used up saves a
// checkpoint (decrypted/<id>/_job.json) and asks for the next run (POST
// /api/admin/episodes/process). A failed run resumes from the last
// checkpoint too, so nothing is decrypted twice.
//
// Runs claim an episode atomically (claim()), so two runs never work on the
// same episode at once, however many triggers fire.
//
// Preview recordings (made on the app's Preview screen, with the devices in
// their unencrypted test mode) skip decryption and the keys entirely: their
// plain frames go straight into the same artifacts.

/** A run that holds an episode longer than this is presumed dead and may be taken over. */
const STALE_PROCESSING_MS = 7 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
/** Default work per run; the process route allows 300 s, the rest is margin for the last writes. */
export const RUN_BUDGET_MS = 200_000;
/** Older zip uploads that aren't plain stored zips are unzipped in memory; above this they can't be. */
const MAX_INMEMORY_ZIP_BYTES = 600 * 1024 * 1024;
const IS_DEV = process.env.NODE_ENV !== "production";
const STATE_FILE = "_job.json";

let ringCache: DeviceKey[] | null = null;
function keyRing(): DeviceKey[] {
  if (ringCache) return ringCache;
  const raw = process.env.LOONI_DEVICE_KEYS;
  if (!raw) throw new Error("LOONI_DEVICE_KEYS is not configured on the backend");
  ringCache = parseDeviceKeys(raw);
  return ringCache;
}

// ------------------------------------------------------------------ reading uploads

function blobToken(): string | undefined {
  return process.env.BLOB_READ_WRITE_TOKEN;
}

function assertBlobUrl(url: string) {
  if (!new URL(url).hostname.endsWith(".blob.vercel-storage.com")) throw new Error("Episode URL is not a Vercel Blob URL");
}

async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw new Error(`${what}: ${last instanceof Error ? last.message : String(last)}`);
}

/** Range reads of a private Blob (`base` = where this file starts inside the blob, for zip entries). */
function blobSource(url: string, size: number, base = 0): RawSource {
  assertBlobUrl(url);
  return {
    size,
    read: (offset, length) =>
      withRetry(`Reading ${url.split("/").pop()}`, async () => {
        if (length === 0) return Buffer.alloc(0);
        const start = base + offset;
        const token = blobToken();
        const res = await fetch(url, {
          headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), range: `bytes=${start}-${start + length - 1}` },
          cache: "no-store",
        });
        if (res.status !== 206 && res.status !== 200) throw new Error(`storage answered ${res.status}`);
        let body = Buffer.from(await res.arrayBuffer());
        // A server that ignores Range sends the whole file.
        if (res.status === 200) body = body.subarray(start, start + length);
        if (body.length !== length) throw new Error(`short read (${body.length} of ${length} bytes)`);
        return body;
      }),
  };
}

/**
 * Older app versions upload one zip. The app writes stored (uncompressed)
 * entries, so each entry is read in place with range requests, never
 * downloading the whole zip. Zips with compressed entries (from the oldest
 * app versions) are small and are unzipped in memory.
 */
async function zipSources(url: string): Promise<RawSources> {
  const sizeRes = await withRetry("Reading the zip", async () => {
    const token = blobToken();
    const res = await fetch(url, { method: "HEAD", headers: token ? { authorization: `Bearer ${token}` } : {}, cache: "no-store" });
    if (!res.ok) throw new Error(`storage answered ${res.status}`);
    return res;
  });
  const size = Number(sizeRes.headers.get("content-length") ?? 0);
  if (!size) throw new Error("Couldn't read the episode zip's size");
  const whole = blobSource(url, size);
  const tailLen = Math.min(size, 65_557);
  const tail = await whole.read(size - tailLen, tailLen);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("Not a zip file");
  const entries = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || entries === 0xffff) throw new Error("Zip64 archives aren't supported");
  const cd = await whole.read(cdOffset, cdSize);
  const sources: RawSources = {};
  let p = 0;
  let compressed = false;
  for (let i = 0; i < entries; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt zip directory");
    const method = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!RECORDING_FILE.test(name)) continue;
    if (method !== 0) {
      compressed = true;
      continue;
    }
    const local = await whole.read(localOffset, 30);
    const dataStart = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    sources[name] = blobSource(url, compSize, dataStart);
  }
  if (!compressed) return sources;
  if (size > MAX_INMEMORY_ZIP_BYTES) throw new Error("Episode archive is compressed and too large to unzip");
  const bytes = await whole.read(0, size);
  const files = unzipSync(bytes, { filter: (f) => RECORDING_FILE.test(f.name) });
  return Object.fromEntries(Object.entries(files).map(([n, b]) => [n, memorySource(b)]));
}

function localSources(dir: string): RawSources {
  const out: RawSources = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = memorySource(new Uint8Array(readFileSync(p)));
    }
  };
  walk(dir);
  return out;
}

type RawFile = { name: string; url: string; size: number };

async function loadSources(collectionId: string, videoUrl: string, rawFiles: unknown): Promise<RawSources> {
  // Local development only: read captures from disk instead of Blob.
  const localDir = process.env.LOCAL_EPISODES_DIR;
  if (IS_DEV && localDir && /^[a-z0-9]+$/i.test(collectionId)) {
    const rawDir = join(resolve(process.cwd(), localDir), collectionId, "raw");
    if (existsSync(rawDir)) return localSources(rawDir);
  }
  if (Array.isArray(rawFiles)) {
    const sources: RawSources = {};
    for (const f of rawFiles as RawFile[]) {
      if (RECORDING_FILE.test(f.name)) sources[f.name] = blobSource(f.url, f.size);
    }
    return sources;
  }
  return zipSources(videoUrl);
}

// ------------------------------------------------------------------ writing artifacts

function artifactPath(collectionId: string, name: string) {
  return `decrypted/${collectionId}/${name}`;
}

async function putPrivate(path: string, body: Buffer, contentType: string): Promise<string> {
  const localOut = process.env.LOCAL_ARTIFACT_DIR;
  if (IS_DEV && localOut) {
    const file = join(resolve(process.cwd(), localOut), path.replace(/^decrypted\//, ""));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    return `local:${path.replace(/^decrypted\//, "")}`;
  }
  const blob = await withRetry(`Writing ${path.split("/").pop()}`, () =>
    put(path, body, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType })
  );
  return blob.url;
}

/** Up to 6 uploads at once; flush() waits for all and reports the first failure. */
function blobSink(collectionId: string): ArtifactSink & { urls: Map<string, string> } {
  const urls = new Map<string, string>();
  const inflight = new Set<Promise<void>>();
  let failure: unknown = null;
  return {
    urls,
    async write(name, body, contentType) {
      if (failure) throw failure;
      while (inflight.size >= 6) await Promise.race(inflight);
      const p: Promise<void> = putPrivate(artifactPath(collectionId, name), body, contentType)
        .then((url) => void urls.set(name, url))
        .catch((err) => {
          failure ??= err;
        })
        .finally(() => inflight.delete(p));
      inflight.add(p);
    },
    async flush() {
      await Promise.all(inflight);
      if (failure) throw failure;
    },
  };
}

async function readState(stateUrl: string): Promise<EpisodeJobState | null> {
  try {
    if (stateUrl.startsWith("local:")) {
      const dir = process.env.LOCAL_ARTIFACT_DIR;
      return dir ? (JSON.parse(readFileSync(join(resolve(process.cwd(), dir), stateUrl.slice(6)), "utf8")) as EpisodeJobState) : null;
    }
    assertBlobUrl(stateUrl);
    const token = blobToken();
    const res = await fetch(stateUrl, { headers: token ? { authorization: `Bearer ${token}` } : {}, cache: "no-store" });
    return res.ok ? ((await res.json()) as EpisodeJobState) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ running

export type ProcessResult = { collectionId: string; status: string; error?: string; progress?: number };

/**
 * Takes the episode for this run if nobody else holds it. With `force`, a
 * finished/failed/given-up episode is redone from scratch (but a run that
 * is actually working on it is never interrupted).
 */
async function claim(collectionId: string, force: boolean): Promise<boolean> {
  await prisma.episodeArtifact.createMany({ data: [{ collectionId, status: "PENDING" }], skipDuplicates: true });
  const stale = new Date(Date.now() - STALE_PROCESSING_MS);
  const idle: Prisma.EpisodeArtifactWhereInput[] = [{ status: { not: "PROCESSING" } }, { startedAt: null }, { startedAt: { lt: stale } }];
  const claimable: Prisma.EpisodeArtifactWhereInput[] = force
    ? idle
    : [
        { status: "PENDING" },
        { status: "PROCESSING", startedAt: null },
        { status: "PROCESSING", startedAt: { lt: stale }, attempts: { lt: MAX_ATTEMPTS } },
        { status: "FAILED", attempts: { lt: MAX_ATTEMPTS } },
      ];
  const { count } = await prisma.episodeArtifact.updateMany({
    where: { collectionId, OR: claimable },
    data: force
      ? { status: "PROCESSING", startedAt: new Date(), attempts: 1, error: null, progress: 0, stateUrl: null, manifestUrl: null }
      : { status: "PROCESSING", startedAt: new Date(), attempts: { increment: 1 } },
  });
  return count === 1;
}

export async function processEpisode(
  collectionId: string,
  opts: { force?: boolean; origin?: string; budgetMs?: number } = {}
): Promise<ProcessResult> {
  const startedAt = Date.now();
  const collection = await prisma.skillCollectionSession.findUnique({ where: { id: collectionId }, select: { id: true, videoUrl: true, rawFiles: true } });
  if (!collection?.videoUrl) return { collectionId, status: "SKIPPED", error: "upload not finished" };

  if (!(await claim(collectionId, !!opts.force))) {
    const current = await prisma.episodeArtifact.findUnique({ where: { collectionId }, select: { status: true, progress: true } });
    return { collectionId, status: current?.status ?? "PENDING", progress: current?.progress ?? undefined };
  }
  const row = await prisma.episodeArtifact.findUnique({ where: { collectionId }, select: { stateUrl: true } });

  try {
    const sources = await loadSources(collectionId, collection.videoUrl, collection.rawFiles);
    const state = row?.stateUrl ? await readState(row.stateUrl) : null;
    const sink = blobSink(collectionId);
    const result = await runEpisodeJob({ sources, keyRing: keyRing(), sink, state, deadline: startedAt + (opts.budgetMs ?? RUN_BUDGET_MS) });

    if (result.status === "NO_KEY") {
      await prisma.episodeArtifact.update({
        where: { collectionId },
        data: { status: "NO_KEY", error: result.warnings.join(" "), processedAt: new Date(), startedAt: null, stateUrl: null },
      });
      return { collectionId, status: "NO_KEY" };
    }

    if (result.status === "YIELD") {
      const stateUrl = await putPrivate(artifactPath(collectionId, STATE_FILE), Buffer.from(JSON.stringify(result.state)), "application/json");
      // Progress was made, so the failure count starts over.
      await prisma.episodeArtifact.update({
        where: { collectionId },
        data: { status: "PROCESSING", startedAt: null, attempts: 0, progress: result.progress, stateUrl, error: null },
      });
      await requestRun(collectionId, opts.origin);
      return { collectionId, status: "PROCESSING", progress: result.progress };
    }

    const manifestUrl = sink.urls.get("manifest.json");
    if (!manifestUrl) throw new Error("The manifest wasn't written");
    await prisma.episodeArtifact.update({
      where: { collectionId },
      data: {
        status: "READY",
        manifestUrl,
        glassesPair: result.glassesPair,
        frameCount: result.frames,
        gloveSamples: result.gloveSamples,
        error: result.warnings.join(" ") || null,
        processedAt: new Date(),
        startedAt: null,
        attempts: 0,
        progress: 1,
        stateUrl: null,
      },
    });
    if (row?.stateUrl && !row.stateUrl.startsWith("local:")) await del(row.stateUrl).catch(() => undefined);
    return { collectionId, status: "READY" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[episode-pipeline] ${collectionId} failed:`, err);
    // stateUrl is kept: the retry continues from the last checkpoint.
    await prisma.episodeArtifact.update({ where: { collectionId }, data: { status: "FAILED", startedAt: null, error: message.slice(0, 1000) } });
    return { collectionId, status: "FAILED", error: message };
  }
}

/**
 * Asks for a separate run of the process route (its own time limit) for one
 * episode. Used after an upload finishes and when a long episode needs
 * another run. Without PIPELINE_SECRET there's no way to call ourselves, so
 * the episode waits for the next manual/backfill run.
 */
export async function requestRun(collectionId: string, origin?: string): Promise<boolean> {
  const base = (process.env.PORTAL_URL || origin || "").replace(/\/+$/, "");
  const secret = process.env.PIPELINE_SECRET;
  if (!base || !secret) {
    console.error(`[episode-pipeline] can't start a run for ${collectionId}: PIPELINE_SECRET${base ? "" : " and PORTAL_URL"} not configured`);
    return false;
  }
  try {
    const res = await fetch(`${base}/api/admin/episodes/process`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pipeline-secret": secret },
      body: JSON.stringify({ collectionId, background: true }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`process route answered ${res.status}`);
    return true;
  } catch (err) {
    console.error(`[episode-pipeline] couldn't start a run for ${collectionId}:`, err);
    return false;
  }
}

/** Uploaded episodes the pipeline still has to (re)process, newest first. One query, however many episodes exist. */
export async function pendingCollectionIds(limit: number): Promise<{ ids: string[]; remaining: number }> {
  const stale = new Date(Date.now() - STALE_PROCESSING_MS);
  const where = Prisma.sql`
    c."videoUrl" IS NOT NULL AND (
      a."collectionId" IS NULL
      OR a.status = 'PENDING'
      OR (a.status = 'PROCESSING' AND a."startedAt" IS NULL)
      OR (a.status = 'PROCESSING' AND a."startedAt" < ${stale} AND a.attempts < ${MAX_ATTEMPTS})
      OR (a.status = 'FAILED' AND a.attempts < ${MAX_ATTEMPTS})
    )`;
  const [rows, count] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "SkillCollectionSession" c
      LEFT JOIN "EpisodeArtifact" a ON a."collectionId" = c.id
      WHERE ${where}
      ORDER BY c."createdAt" DESC LIMIT ${limit}`,
    prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM "SkillCollectionSession" c
      LEFT JOIN "EpisodeArtifact" a ON a."collectionId" = c.id
      WHERE ${where}`,
  ]);
  return { ids: rows.map((r) => r.id), remaining: Number(count[0]?.n ?? 0) };
}
