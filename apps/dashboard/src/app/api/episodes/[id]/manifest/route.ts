import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { readyEpisode } from "@/server/episode-data";
import { toEpisodeManifest } from "@/server/episode-views";
import { clientIp, handler, HttpError, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

// The player's entry point. Returns the decrypted episode's manifest, or 409
// with the pipeline status while the backend is still preparing it.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  try {
    const { c, manifest } = await readyEpisode(staff, id);
    await audit(staff.id, "episode.data", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { collectorId: c.userId } });
    return json(toEpisodeManifest(c, manifest));
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) {
      const a = await prisma.episodeArtifact.findUnique({ where: { collectionId: id }, select: { status: true, error: true, attempts: true } });
      return json({ pending: true, status: a?.status ?? "PENDING", error: a?.error ?? null, attempts: a?.attempts ?? 0 }, { status: 409 });
    }
    throw e;
  }
});
