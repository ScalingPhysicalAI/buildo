import "server-only";

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { artifactFiles, decryptEpisode, isPreviewRecording, parseDeviceKeys, previewEpisode, type ArtifactFile, type DeviceKey, type RawEpisodeFiles } from "@looni/episode";
import { put } from "@vercel/blob";
import { unzipSync } from "fflate";

import { prisma } from "@/lib/prisma";

// Backend decrypt pipeline. This is the ONLY place device keys exist: they
// come from the LOONI_DEVICE_KEYS secret env var (server_keys.json content),
// are used in memory, and are never stored in the database, sent to any
// client, or given to the dashboard or any person. For each uploaded episode
// it decrypts once and writes the decrypted artifacts (JPEG frame chunks,
// glove samples, manifest) to private Blob storage under
// decrypted/<collectionId>/. The dashboard reads only those.
//
// Triggered automatically when an upload completes (see the upload-url
// route), and by POST /api/admin/episodes/process for backfills/retries.
//
// Preview recordings (made on the app's Preview screen, with the devices in
// their unencrypted test mode) skip decryption and the keys entirely: their
// plain frames go straight into the same artifacts.

const MAX_ZIP_BYTES = 600 * 1024 * 1024;
const STALE_PROCESSING_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
const IS_DEV = process.env.NODE_ENV !== "production";

let ringCache: DeviceKey[] | null = null;
function keyRing(): DeviceKey[] {
  if (ringCache) return ringCache;
  const raw = process.env.LOONI_DEVICE_KEYS;
  if (!raw) throw new Error("LOONI_DEVICE_KEYS is not configured on the backend");
  ringCache = parseDeviceKeys(raw);
  return ringCache;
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

const WANTED = /^(meta\.json|episode\.json|data\.jsonl|video-(left|right)\.rtp|glove(-(left|right))?-data\.bin|preview-(video|glove)-(left|right)\.bin)$/;

async function loadRaw(collectionId: string, videoUrl: string): Promise<RawEpisodeFiles> {
  // Local development only: read captures from disk instead of Blob.
  const localDir = process.env.LOCAL_EPISODES_DIR;
  if (IS_DEV && localDir && /^[a-z0-9]+$/i.test(collectionId)) {
    const rawDir = join(resolve(process.cwd(), localDir), collectionId, "raw");
    if (existsSync(rawDir)) return readTree(rawDir);
  }
  const host = new URL(videoUrl).hostname;
  if (!host.endsWith(".blob.vercel-storage.com")) throw new Error("Episode URL is not a Vercel Blob URL");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const res = await fetch(videoUrl, { headers: token ? { authorization: `Bearer ${token}` } : {}, cache: "no-store" });
  if (!res.ok) throw new Error(`Couldn't download the episode zip (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_ZIP_BYTES) throw new Error("Episode archive is too large");
  return unzipSync(bytes, { filter: (f) => WANTED.test(f.name) });
}

/** Writes one artifact file; returns where it can be read from. */
async function writeArtifact(collectionId: string, file: ArtifactFile): Promise<string> {
  const localOut = process.env.LOCAL_ARTIFACT_DIR;
  if (IS_DEV && localOut) {
    const path = join(resolve(process.cwd(), localOut), collectionId, file.name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.body);
    return `local:${collectionId}/${file.name}`;
  }
  const blob = await put(`decrypted/${collectionId}/${file.name}`, file.body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: file.contentType,
  });
  return blob.url;
}

async function writeAll(collectionId: string, files: ArtifactFile[]): Promise<string> {
  // Manifest is last in `files` and written only after every other file exists.
  const body = files.slice(0, -1);
  const manifest = files[files.length - 1];
  for (let i = 0; i < body.length; i += 6) {
    await Promise.all(body.slice(i, i + 6).map((f) => writeArtifact(collectionId, f)));
  }
  return writeArtifact(collectionId, manifest);
}

export type ProcessResult = { collectionId: string; status: string; error?: string };

export async function processEpisode(collectionId: string, opts: { force?: boolean } = {}): Promise<ProcessResult> {
  const collection = await prisma.skillCollectionSession.findUnique({ where: { id: collectionId }, select: { id: true, videoUrl: true } });
  if (!collection?.videoUrl) return { collectionId, status: "SKIPPED", error: "upload not finished" };

  const existing = await prisma.episodeArtifact.findUnique({ where: { collectionId } });
  if (!opts.force && existing) {
    if (existing.status === "READY") return { collectionId, status: "READY" };
    if (existing.status === "PROCESSING" && existing.startedAt && Date.now() - existing.startedAt.getTime() < STALE_PROCESSING_MS) {
      return { collectionId, status: "PROCESSING" };
    }
  }
  await prisma.episodeArtifact.upsert({
    where: { collectionId },
    create: { collectionId, status: "PROCESSING", startedAt: new Date(), attempts: 1 },
    update: { status: "PROCESSING", startedAt: new Date(), error: null, attempts: { increment: 1 } },
  });

  try {
    const raw = await loadRaw(collectionId, collection.videoUrl);
    const preview = isPreviewRecording(raw);
    const ep = preview ? previewEpisode(raw) : decryptEpisode(raw, keyRing());
    const frames = ep.video.left.frames.length + ep.video.right.frames.length;
    const gloveSamples = ep.gloves.left.samples.length + ep.gloves.right.samples.length;
    const anyKeyMatched = ep.glassesPair !== null || ep.glovesPair.left !== null || ep.glovesPair.right !== null;
    // Encrypted content present but no configured key opens it.
    if (!preview && !anyKeyMatched && ep.warnings.some((w) => /no registered device key/i.test(w))) {
      await prisma.episodeArtifact.update({
        where: { collectionId },
        data: { status: "NO_KEY", error: ep.warnings.join(" "), processedAt: new Date() },
      });
      return { collectionId, status: "NO_KEY" };
    }
    const { files } = artifactFiles(ep);
    const manifestUrl = await writeAll(collectionId, files);
    await prisma.episodeArtifact.update({
      where: { collectionId },
      data: { status: "READY", manifestUrl, glassesPair: ep.glassesPair, frameCount: frames, gloveSamples, error: ep.warnings.join(" ") || null, processedAt: new Date() },
    });
    return { collectionId, status: "READY" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[episode-pipeline] ${collectionId} failed:`, err);
    await prisma.episodeArtifact.update({ where: { collectionId }, data: { status: "FAILED", error: message.slice(0, 1000) } });
    return { collectionId, status: "FAILED", error: message };
  }
}

/** Uploaded episodes the pipeline still has to (re)process, newest first. */
export async function pendingCollectionIds(limit: number): Promise<{ ids: string[]; remaining: number }> {
  const settled = await prisma.episodeArtifact.findMany({
    where: {
      OR: [
        { status: { in: ["READY", "NO_KEY"] } },
        { status: "FAILED", attempts: { gte: MAX_ATTEMPTS } },
        { status: "PROCESSING", startedAt: { gt: new Date(Date.now() - STALE_PROCESSING_MS) } },
      ],
    },
    select: { collectionId: true },
  });
  const where = { videoUrl: { not: null }, id: { notIn: settled.map((s) => s.collectionId) } };
  const [rows, remaining] = await Promise.all([
    prisma.skillCollectionSession.findMany({ where, orderBy: { createdAt: "desc" }, take: limit, select: { id: true } }),
    prisma.skillCollectionSession.count({ where }),
  ]);
  return { ids: rows.map((r) => r.id), remaining };
}
