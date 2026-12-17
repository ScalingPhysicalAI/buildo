import { ARTIFACT_VERSION } from "@looni/episode";
import { after } from "next/server";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { readyEpisode } from "@/server/episode-data";
import { toEpisodeManifest } from "@/server/episode-views";
import { assertPageFetch, clientIp, handler, HttpError, json } from "@/server/http";
import { triggerPipeline } from "@/server/pipeline";

type Ctx = { params: Promise<{ id: string }> };

// The player's entry point. Returns the decrypted episode's manifest, or 409
// with the pipeline status while the backend is still preparing it.
//
// An episode prepared by an older pipeline (manifest version below
// ARTIFACT_VERSION, e.g. before both cameras shared one timeline) is redone
// once, the first time someone opens it: it's put back to PENDING
// atomically (so two viewers can't both start it) and the viewer waits like
// for a new upload. Not again within 10 min of its last run, so a stale
// cached copy of the old manifest can't start a loop.
const REDO_AFTER_MS = 10 * 60_000;

export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { staff } = await requireStaffApi();
  const { id } = await params;
  try {
    const { c, artifact, manifest } = await readyEpisode(staff, id);
    if ((manifest.version ?? 1) < ARTIFACT_VERSION && (!artifact.processedAt || Date.now() - artifact.processedAt.getTime() > REDO_AFTER_MS)) {
      const { count } = await prisma.episodeArtifact.updateMany({
        where: { collectionId: id, status: "READY", manifestUrl: artifact.manifestUrl },
        data: { status: "PENDING", manifestUrl: null, progress: 0, stateUrl: null, startedAt: null, attempts: 0, error: null },
      });
      if (count === 1) after(() => triggerPipeline({ collectionId: id, background: true }).catch((e) => console.error("[dashboard] pipeline trigger failed", id, e)));
      return json({ pending: true, status: "PENDING", error: null, attempts: 0, progress: 0 }, { status: 409 });
    }
    await audit(staff.id, "episode.data", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { collectorId: c.userId } });
    return json(toEpisodeManifest(c, manifest));
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) {
      const a = await prisma.episodeArtifact.findUnique({ where: { collectionId: id }, select: { status: true, error: true, attempts: true, progress: true, startedAt: true } });
      // Waiting with no run working on it (a run chain that broke, a
      // trigger that never arrived): ask for one. The backend claims the
      // episode atomically, so extra requests can't double-process it.
      const idle = !a || a.status === "PENDING" || (a.status === "PROCESSING" && (!a.startedAt || Date.now() - a.startedAt.getTime() > 7 * 60_000));
      if (idle) after(() => triggerPipeline({ collectionId: id, background: true }).catch((e) => console.error("[dashboard] pipeline trigger failed", id, e)));
      return json(
        { pending: true, status: a?.status ?? "PENDING", error: a?.error ?? null, attempts: a?.attempts ?? 0, progress: a?.progress ?? null },
        { status: 409 }
      );
    }
    throw e;
  }
});
