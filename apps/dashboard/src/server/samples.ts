import "server-only";

import type { ArtifactManifest } from "@looni/episode";

import { readManifest } from "./artifacts";
import { DASHBOARD, prisma } from "./db";
import { type EpisodeManifest, type EpisodeSkill, toEpisodeManifest } from "./episode-views";
import { HttpError } from "./http";

// Public samples: the only recordings anyone can watch without signing in.
//
// A sample is a Preview recording (made on the app's Preview screen, with the
// devices in their unencrypted test mode) that a super admin of this
// dashboard picked with "Show on public samples" (a PublicSample row; Looni
// and Starforge each keep their own list). The SAMPLE_COUNT newest picked
// ones that the backend has prepared are public. Nothing else ever is:
//   - only staff create picks; nothing the uploading app sends counts;
//   - the prepared manifest must still say source "preview";
//   - recordings by banned or erased collector accounts never qualify;
//   - every public request re-checks that its id is still in the current set,
//     so a sample stops opening as soon as it's unpicked or pushed out.
// Who recorded it is never sent: the public manifest has no collector, and
// no episode name or environment typed on the phone.

export const SAMPLE_COUNT = 5;
/** Picked recordings looked at to find SAMPLE_COUNT ready ones. */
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
    // The relation filter isn't scoped automatically (see db.ts): name the dashboard.
    where: { publicSamples: { some: { dashboard: DASHBOARD } }, videoUrl: { not: null }, user: { bannedAt: null, deletedAt: null } },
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
    select: { collectionId: true, manifestUrl: true, processedAt: true },
  });
  const byId = new Map(artifacts.map((a) => [a.collectionId, a]));
  const out: PublicSample[] = [];
  for (const r of rows) {
    if (out.length >= SAMPLE_COUNT) break;
    const artifact = byId.get(r.id);
    if (!artifact) continue;
    const manifestUrl = artifact.manifestUrl!;
    let manifest: ArtifactManifest;
    try {
      manifest = await readManifest(manifestUrl, artifact.processedAt);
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
  const m = toEpisodeManifest({ ...s, user: { id: "", name: "", email: "" } }, s.manifest);
  // The public viewer needs none of the device pairing ids, decrypt warnings or board diagnostics.
  const decrypt = { ...m.decrypt, glassesPair: null, glovesPair: { left: null, right: null }, warnings: [] };
  return { ...m, episodeName: null, environment: null, decrypt, boardSummary: null, events: m.events.map((e) => ({ ...e, detail: undefined })) };
}

/** Drops the cached set, so a pick or unpick shows on this instance at once. */
export function forgetSamples() {
  g.__looniSamples = undefined;
}
