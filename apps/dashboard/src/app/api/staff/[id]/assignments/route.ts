import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { collectorIdsIn, requireActiveAdmin } from "@/server/team";

type Ctx = { params: Promise<{ id: string }> };

const ids = z.array(z.string().max(40)).max(5000).default([]);
const schema = z.object({ add: ids, remove: ids });

// Changes an admin's team (super admin only). Explicit add/remove lists, so a
// stale or partial list in the browser can never drop people by omission.
// Added collectors move here from whatever team they were on; removed ones
// become unassigned.
export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const input = await body(req, schema);
  if (input.add.some((c) => input.remove.includes(c))) throw new HttpError(400, "A collector can't be both added and removed");
  await requireActiveAdmin(id);
  const add = await collectorIdsIn(input.add);
  const movedFromOtherTeams = await prisma.collectorAssignment.count({ where: { collectorId: { in: add }, staffId: { not: id } } });
  await prisma.$transaction([
    prisma.collectorAssignment.deleteMany({ where: { staffId: id, collectorId: { in: input.remove } } }),
    ...add.map((collectorId) =>
      prisma.collectorAssignment.upsert({
        where: { dashboard_collectorId: { dashboard: DASHBOARD, collectorId } },
        create: { staffId: id, collectorId, grantedById: staff.id },
        update: { staffId: id, grantedById: staff.id },
      })
    ),
  ]);
  await audit(staff.id, "team.set", { targetType: "staff", targetId: id, ip: clientIp(req), detail: { added: add, removed: input.remove, movedFromOtherTeams } });
  return json({ ok: true, movedFromOtherTeams });
});
