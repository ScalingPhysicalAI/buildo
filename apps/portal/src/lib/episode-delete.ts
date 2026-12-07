import "server-only";

import { Prisma } from "@prisma/client";
import { del, list } from "@vercel/blob";

import { prisma } from "@/lib/prisma";

/**
 * Deletes a recording's data (the raw upload and the decrypted artifacts)
 * from storage, to drop bad data and save space. The database row stays as
 * a record that it existed (who, which skill, when, how long), with its
 * review and feedback; it just no longer counts as uploaded, so the
 * collector's app offers the skill again. Who deleted it and why is in the
 * dashboard's audit log.
 */
export async function deleteEpisodeData(collectionId: string): Promise<{ blobs: number; bytes: number }> {
  const c = await prisma.skillCollectionSession.findUnique({ where: { id: collectionId }, select: { videoUrl: true, rawFiles: true, sizeBytes: true } });
  if (!c) throw Object.assign(new Error("Recording not found"), { status: 404 });
  const artifact = await prisma.episodeArtifact.findUnique({ where: { collectionId }, select: { status: true, startedAt: true } });
  if (artifact?.status === "PROCESSING" && artifact.startedAt && Date.now() - artifact.startedAt.getTime() < 7 * 60_000) {
    throw Object.assign(new Error("The server is processing this recording right now. Try again in a few minutes."), { status: 409 });
  }

  const urls = new Set<string>();
  const isBlob = (u: string) => {
    try {
      return new URL(u).hostname.endsWith(".blob.vercel-storage.com");
    } catch {
      return false;
    }
  };
  if (c.videoUrl && isBlob(c.videoUrl)) urls.add(c.videoUrl);
  if (Array.isArray(c.rawFiles)) for (const f of c.rawFiles as { url?: string }[]) if (f.url && isBlob(f.url)) urls.add(f.url);
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: `decrypted/${collectionId}/`, cursor, limit: 1000 });
    page.blobs.forEach((b) => urls.add(b.url));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  // Storage first: if this fails part-way, the row still lists the files and a retry finishes the job.
  const all = [...urls];
  for (let i = 0; i < all.length; i += 100) await del(all.slice(i, i + 100));

  await prisma.$transaction([
    prisma.episodeArtifact.deleteMany({ where: { collectionId } }),
    prisma.skillCollectionSession.update({ where: { id: collectionId }, data: { videoUrl: null, rawFiles: Prisma.DbNull } }),
  ]);
  return { blobs: all.length, bytes: c.sizeBytes ?? 0 };
}
