import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  collectorIds: z.array(z.string().max(40)).max(5000),
  expiresAt: z.string().datetime().nullable().optional(),
});

// Replaces the set of collectors an executive can see.
export const PUT = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const { collectorIds, expiresAt } = await body(req, schema);
  const target = await prisma.staffUser.findUnique({ where: { id } });
  if (!target) throw new HttpError(404, "Not found");
  if (target.role === "SUPER_ADMIN") throw new HttpError(400, "Super admins already see every collector");
  const valid = await prisma.user.findMany({ where: { id: { in: collectorIds } }, select: { id: true } });
  const ids = valid.map((v) => v.id);
  const exp = expiresAt ? new Date(expiresAt) : null;
  await prisma.$transaction([
    prisma.collectorAssignment.deleteMany({ where: { staffId: id, collectorId: { notIn: ids } } }),
    ...ids.map((collectorId) =>
      prisma.collectorAssignment.upsert({
        where: { staffId_collectorId: { staffId: id, collectorId } },
        create: { staffId: id, collectorId, grantedById: staff.id, expiresAt: exp },
        update: { expiresAt: exp, grantedById: staff.id },
      })
    ),
  ]);
  await audit(staff.id, "assignment.set", { targetType: "staff", targetId: id, ip: clientIp(req), detail: { collectorIds: ids, expiresAt } });
  return json({ ok: true, count: ids.length });
});
