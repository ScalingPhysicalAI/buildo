import { getAccessibleCollection, isSuper, requireCapability } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

import { annotationSchema } from "@/server/schemas";

type Ctx = { params: Promise<{ id: string; annotationId: string }> };

async function load(staffId: string, superAdmin: boolean, collectionId: string, annotationId: string) {
  const a = await prisma.episodeAnnotation.findUnique({ where: { id: annotationId } });
  if (!a || a.collectionId !== collectionId) throw new HttpError(404, "Not found");
  // Authors edit their own; super admins can edit anyone's.
  if (!superAdmin && a.authorId !== staffId) throw new HttpError(403, "You can only change your own annotations");
  return a;
}

export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  requireCapability(staff, "canAnnotate");
  const { id, annotationId } = await params;
  await getAccessibleCollection(staff, id);
  await load(staff.id, isSuper(staff), id, annotationId);
  const input = await body(req, annotationSchema.partial());
  const updated = await prisma.episodeAnnotation.update({
    where: { id: annotationId },
    data: input,
    include: { author: { select: { id: true, name: true } } },
  });
  await audit(staff.id, "annotation.update", { targetType: "annotation", targetId: annotationId, ip: clientIp(req) });
  return json(updated);
});

export const DELETE = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  requireCapability(staff, "canAnnotate");
  const { id, annotationId } = await params;
  await getAccessibleCollection(staff, id);
  await load(staff.id, isSuper(staff), id, annotationId);
  await prisma.episodeAnnotation.delete({ where: { id: annotationId } });
  await audit(staff.id, "annotation.delete", { targetType: "annotation", targetId: annotationId, ip: clientIp(req) });
  return json({ ok: true });
});
