import { z } from "zod";

import { getAccessibleCollection } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, json } from "@/server/http";
import { BRAND } from "@/lib/brand";
import { deleteEpisodeOnBackend } from "@/server/pipeline";

const schema = z.object({ reason: z.string().trim().min(3).max(500) });

// Super admin on either dashboard (any recording), or on Looni an admin (own
// team only): delete a bad recording's data to free storage. It is gone for
// both dashboards. The recording's row, its review and feedback stay; who
// deleted it, when and why goes in the audit log. The collector's app then
// offers the skill again.
export const DELETE = handler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  // Starforge: super admins only. Looni (runs the app): admins too.
  const { staff } = await requireStaffApi({ superOnly: !BRAND.ownsCollectorApp });
  const { id } = await params;
  const { reason } = await body(req, schema);
  const c = await getAccessibleCollection(staff, id);
  const review = await prisma.episodeReview.findUnique({ where: { dashboard_collectionId: { dashboard: DASHBOARD, collectionId: id } }, select: { status: true } });
  const result = await deleteEpisodeOnBackend(id);
  // Subtitles are made from the recording's audio: they go with it.
  await prisma.episodeTranscript.deleteMany({ where: { collectionId: id } });
  await audit(staff.id, "episode.delete", {
    targetType: "collection",
    targetId: id,
    ip: clientIp(req),
    detail: { reason, collectorId: c.userId, skill: c.skill.slug, durationSec: c.durationSec, sizeBytes: c.sizeBytes, review: review?.status ?? "PENDING", ...result },
  });
  return json({ ok: true, ...result });
});
