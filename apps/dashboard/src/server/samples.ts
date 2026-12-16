import "server-only";

import type { ArtifactManifest } from "@looni/episode";

import { readManifest } from "./artifacts";
import { prisma } from "./db";
import { type EpisodeManifest, type EpisodeSkill, toEpisodeManifest } from "./episode-views";
import { HttpError } from "./http";

// Public samples: the only recordings anyone can watch without signing in.
//
// A sample is one of the SAMPLE_COUNT most recent Preview recordings (made on
// the app's Preview screen, with the devices in their unencrypted test mode)
// that the backend has finished preparing. Nothing else is ever public:
//   - the app names Preview uploads "preview_<skill>_<ms>", and the prepared
//     manifest must also say source "preview" (fileName is client-reported,
//     so it alone is not trusted);
//   - recordings by banned or erased collector accounts never qualify;
//   - every public request re-checks that its id is still in the current set,
//     so an older sample stops opening as soon as newer ones push it out.
// Who recorded it is never sent: the public manifest has no collector.

export const SAMPLE_COUNT = 5;
/** Preview uploads looked at to find SAMPLE_COUNT ready ones. */
const CANDIDATES = 25;
/** The set is recomputed at most this often per server instance. */
const CACHE_MS = 30_000;

export interface PublicSample {
  id: string;
  skill: EpisodeSkill;
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
  /** Server-only: where the prepared artifacts are. Never sent to a browser. */
  manifestUrl: string;
  manifest: ArtifactManifest;
}

const g = globalThis as unknown as { __looniSamples?: { at: number; list: Promise<PublicSample[]> } };

async function computeSamples(): Promise<PublicSample[]> {
  const rows = await prisma.skillCollectionSession.findMany({
    where: { fileName: { startsWith: "preview_" }, videoUrl: { not: null }, user: { bannedAt: null, deletedAt: null } },
    orderBy: { createdAt: "desc" },
    take: CANDIDATES,
    select: {
      id: true,
      createdAt: true,
      durationSec: true,
      sizeBytes: true,
      skill: { select: { slug: true, name: true, category: true, summary: true, instructions: true, group: { select: { key: true, title: true } } } },
    },
  });
  if (!rows.length) return [];
  const artifacts = await prisma.episodeArtifact.findMany({
    where: { collectionId: { in: rows.map((r) => r.id) }, status: "READY", manifestUrl: { not: null } },
    select: { collectionId: true, manifestUrl: true },
  });
  const urls = new Map(artifacts.map((a) => [a.collectionId, a.manifestUrl!]));
  const out: PublicSample[] = [];
  for (const r of rows) {
    if (out.length >= SAMPLE_COUNT) break;
    const manifestUrl = urls.get(r.id);
    if (!manifestUrl) continue;
    let manifest: ArtifactManifest;
    try {
      manifest = await readManifest(manifestUrl);
    } catch (err) {
      console.error("[dashboard] sample manifest unreadable", r.id, err);
      continue;
    }
    if (manifest.source !== "preview") continue;
    out.push({ ...r, skill: { ...r.skill, summary: r.skill.summary ?? undefined, instructions: r.skill.instructions ?? undefined }, manifestUrl, manifest });
  }
  return out;
}

/** The current public samples, newest first. */
export async function publicSamples(): Promise<PublicSample[]> {
  const hit = g.__looniSamples;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  const list = computeSamples();
  g.__looniSamples = { at: Date.now(), list };
  // A failed lookup isn't kept: the next request tries again.
  list.catch(() => {
    if (g.__looniSamples?.list === list) g.__looniSamples = undefined;
  });
  return list;
}

/** The sample with this id, or 404 if it isn't (or is no longer) public. */
export async function publicSample(id: string): Promise<PublicSample> {
  const s = (await publicSamples()).find((x) => x.id === id);
  if (!s) throw new HttpError(404, "Not found");
  return s;
}

/** The player's manifest for a sample, with nothing about who recorded it. */
export function publicManifest(s: PublicSample): EpisodeManifest {
  return toEpisodeManifest({ ...s, user: { id: "", name: "", email: "" } }, s.manifest);
}
