import { z } from "zod";

import { getAccessibleCollection, isSuper, requireCapability, visibleCollectorIds } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  status: z.enum(["PENDING", "IN_REVIEW", "APPROVED", "REJECTED", "NEEDS_RERECORD"]).optional(),
  note: z.string().max(4000).nullable().optional(),
  qualityScore: z.number().int().min(1).max(5).nullable().optional(),
  assigneeId: z.string().max(40).nullable().optional(),
});

export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  const c = await getAccessibleCollection(staff, id);
  const input = await body(req, schema);

  if (input.assigneeId !== undefined) {
    if (!isSuper(staff)) throw new HttpError(403, "Only a super admin can assign reviewers");
    if (input.assigneeId) {
      const assignee = await prisma.staffUser.findUnique({ where: { id: input.assigneeId } });
      if (!assignee?.active) throw new HttpError(400, "That staff member doesn't exist or is disabled");
      // The assignee must be able to see this collector's data.
      if (assignee.role !== "SUPER_ADMIN") {
        const ids = await visibleCollectorIds(assignee);
        if (ids !== "all" && !ids.includes(c.userId)) throw new HttpError(400, `${assignee.name} isn't assigned to ${c.user.name}. Assign the collector to them first (Team).`);
      }
    }
  }
  if (input.status !== undefined || input.note !== undefined || input.qualityScore !== undefined) requireCapability(staff, "canReview");

  const decided = input.status && ["APPROVED", "REJECTED", "NEEDS_RERECORD"].includes(input.status);
  const data = {
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.qualityScore !== undefined ? { qualityScore: input.qualityScore } : {}),
    ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
    ...(decided ? { reviewerId: staff.id, reviewedAt: new Date() } : {}),
  };
  const review = await prisma.episodeReview.upsert({ where: { collectionId: id }, create: { collectionId: id, ...data }, update: data });
  await audit(staff.id, input.assigneeId !== undefined ? "episode.assign" : "episode.review", {
    targetType: "collection",
    targetId: id,
    ip: clientIp(req),
    detail: { ...input },
  });
  return json(review);
});
