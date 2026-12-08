import { z } from "zod";

import { getAccessibleCollection } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    status: z.enum(["PENDING", "APPROVED", "REJECTED", "NEEDS_RERECORD"]).optional(),
    note: z.string().trim().max(4000).nullable().optional(),
    qualityScore: z.number().int().min(1).max(5).nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.note !== undefined || v.qualityScore !== undefined, "Nothing to save");

// Anyone who can see the episode reviews it: the collector's team admin, or a
// super admin. Who reviews what follows from teams; there is no allotting.
export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  const c = await getAccessibleCollection(staff, id);
  if (!c.videoUrl) throw new HttpError(404, "Not found"); // not fully uploaded yet
  const input = await body(req, schema);

  const current = await prisma.episodeReview.findUnique({ where: { dashboard_collectionId: { dashboard: DASHBOARD, collectionId: id } } });
  const status = input.status ?? current?.status ?? "PENDING";
  const note = input.note !== undefined ? input.note || null : (current?.note ?? null);
  if ((status === "REJECTED" || status === "NEEDS_RERECORD") && !note) {
    throw new HttpError(400, "Say what's wrong in the feedback box first, so the collector knows what to fix.");
  }

  const data = {
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.note !== undefined ? { note: input.note || null } : {}),
    ...(input.qualityScore !== undefined ? { qualityScore: input.qualityScore } : {}),
    // A verdict records who made it; moving back to "to review" clears it.
    ...(input.status === "PENDING" ? { reviewerId: null, reviewedAt: null } : input.status ? { reviewerId: staff.id, reviewedAt: new Date() } : {}),
  };
  const review = await prisma.episodeReview.upsert({
    where: { dashboard_collectionId: { dashboard: DASHBOARD, collectionId: id } },
    create: { collectionId: id, ...data },
    update: data,
    include: { reviewer: { select: { name: true } } },
  });
  await audit(staff.id, "episode.review", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { ...input, collectorId: c.userId } });
  return json({
    status: review.status,
    note: review.note,
    qualityScore: review.qualityScore,
    reviewer: review.reviewer,
    reviewedAt: review.reviewedAt?.toISOString() ?? null,
  });
});
