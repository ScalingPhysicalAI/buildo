import { z } from "zod";

import { getAccessibleCollection, requireCapability } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, json } from "@/server/http";
import { annotationSchema } from "@/server/schemas";

type Ctx = { params: Promise<{ id: string }> };


const include = { author: { select: { id: true, name: true } } } as const;

export const GET = handler(async (_req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  await getAccessibleCollection(staff, id);
  return json(await prisma.episodeAnnotation.findMany({ where: { collectionId: id }, orderBy: { startMs: "asc" }, include }));
});

const createSchema = z.union([annotationSchema, z.object({ items: z.array(annotationSchema).min(1).max(500) })]);

export const POST = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  requireCapability(staff, "canAnnotate");
  const { id } = await params;
  await getAccessibleCollection(staff, id);
  const input = await body(req, createSchema);
  const items = "items" in input ? input.items : [input];
  const created = await prisma.$transaction(
    items.map((a) =>
      prisma.episodeAnnotation.create({
        data: { ...a, endMs: Math.max(a.endMs, a.startMs), collectionId: id, authorId: staff.id },
        include,
      })
    )
  );
  await audit(staff.id, "annotation.create", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { count: created.length } });
  return json(created, { status: 201 });
});
