import "server-only";

import { ARTIFACT_VERSION, type ArtifactManifest } from "@looni/episode";

import { HttpError } from "./http";

// Reads the backend pipeline's decrypted artifacts from private storage.
// This app holds no device keys and never decrypts anything itself.

const NAME = /^(manifest\.json|video-(left|right)-\d{3,5}\.bin|gloves-(left|right)(-\d{3,5})?\.bin|audio-(left|right)\.wav)$/;

/** URL (or local dev path) of a sibling file next to the manifest. */
function siblingUrl(manifestUrl: string, name: string): string {
  if (!NAME.test(name)) throw new HttpError(400, "Bad artifact name");
  return manifestUrl.replace(/manifest\.json$/, name);
}

async function fetchArtifact(manifestUrl: string, name: string): Promise<Response> {
  const url = siblingUrl(manifestUrl, name);
  if (url.startsWith("local:")) {
    // Development only. Written inline so production builds drop it entirely
    // (otherwise the file tracer would bundle the whole monorepo).
    if (process.env.NODE_ENV !== "production") {
      const dir = process.env.LOCAL_ARTIFACT_DIR;
      if (!dir) throw new HttpError(500, "LOCAL_ARTIFACT_DIR is not set");
      const fs = await import("node:fs");
      const path = await import("node:path");
      const file = path.join(dir, url.slice("local:".length));
      if (!fs.existsSync(file)) throw new HttpError(404, "Artifact missing");
      return new Response(fs.readFileSync(file));
    }
    throw new HttpError(500, "Local artifacts are only available in development");
  }
  if (!new URL(url).hostname.endsWith(".blob.vercel-storage.com")) throw new HttpError(500, "Artifact URL is not a Vercel Blob URL");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new HttpError(500, "Server is missing BLOB_READ_WRITE_TOKEN");
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  // 403 from Blob storage on a file we're allowed to read means the store itself is blocked,
  // which is what happens when the storage plan's limit is exceeded.
  if (res.status === 403) throw new HttpError(503, "Recording storage is blocked, usually because the storage plan's limit was reached. Free space or upgrade the plan; the recordings are not lost.");
  if (!res.ok || !res.body) throw new HttpError(502, `Couldn't read the decrypted data (${res.status})`);
  return res;
}

const g = globalThis as unknown as { __looniManifests?: Map<string, { m: ArtifactManifest; at: number }> };
const manifests = (g.__looniManifests ??= new Map());

/** `processedAt` keys the cache, so a reprocessed episode (same URL) isn't served stale. */
export async function readManifest(manifestUrl: string, processedAt?: Date | null): Promise<ArtifactManifest> {
  const key = `${manifestUrl}@${processedAt?.getTime() ?? 0}`;
  const hit = manifests.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.m;
  const m = (await (await fetchArtifact(manifestUrl, "manifest.json")).json()) as ArtifactManifest;
  // An outdated one is about to be redone (see the manifest route): don't keep it.
  if ((m.version ?? 1) >= ARTIFACT_VERSION) manifests.set(key, { m, at: Date.now() });
  if (manifests.size > 300) manifests.delete(manifests.keys().next().value!);
  return m;
}

/** Streams an artifact file through (no buffering, no decoding). */
export async function streamArtifact(manifestUrl: string, name: string): Promise<ReadableStream<Uint8Array>> {
  const res = await fetchArtifact(manifestUrl, name);
  return res.body!;
}
