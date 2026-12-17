import "server-only";

import type { Staff } from "./auth";
import { getAccessibleCollection } from "./access";
import { readManifest } from "./artifacts";
import { prisma } from "./db";
import { HttpError } from "./http";

/** Access-checked collection + its READY artifact manifest, or a 409 explaining why not. */
export async function readyEpisode(staff: Staff, collectionId: string) {
  const c = await getAccessibleCollection(staff, collectionId);
  if (!c.videoUrl) throw new HttpError(404, "Not found");
  const artifact = await prisma.episodeArtifact.findUnique({ where: { collectionId } });
  if (!artifact || artifact.status !== "READY" || !artifact.manifestUrl) {
    throw new HttpError(409, artifact?.status ?? "PENDING");
  }
  const manifest = await readManifest(artifact.manifestUrl, artifact.processedAt);
  return { c, artifact, manifest, manifestUrl: artifact.manifestUrl };
}
