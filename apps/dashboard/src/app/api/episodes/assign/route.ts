import { z } from "zod";

import { visibleCollectorIds } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

const schema = z.object({ collectionIds: z.array(z.string().max(40)).min(1).max(500), assigneeId: z.string().max(40).nullable() });

// Bulk "allot these recordings to X for verification" (super admin).
export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { collectionIds, assigneeId } = await body(req, schema);
  let allowed: "all" | string[] = "all";
  if (assigneeId) {
    const assignee = await prisma.staffUser.findUnique({ where: { id: assigneeId } });
    if (!assignee?.active) throw new HttpError(400, "That staff member doesn't exist or is disabled");
    allowed = await visibleCollectorIds(assignee);
  }
  const rows = await prisma.skillCollectionSession.findMany({ where: { id: { in: collectionIds } }, select: { id: true, userId: true } });
  const ok = rows.filter((r) => allowed === "all" || allowed.includes(r.userId));
  await prisma.$transaction(
    ok.map((r) => prisma.episodeReview.upsert({ where: { collectionId: r.id }, create: { collectionId: r.id, assigneeId }, update: { assigneeId } }))
  );
  await audit(staff.id, "episode.assign", { targetType: "staff", targetId: assigneeId ?? undefined, ip: clientIp(req), detail: { collectionIds: ok.map((r) => r.id) } });
  return json({ assigned: ok.length, skipped: rows.length - ok.length + (collectionIds.length - rows.length) });
});
