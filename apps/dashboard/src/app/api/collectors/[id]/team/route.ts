import { z } from "zod";

import { isSuper } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { requireActiveAdmin, requireCollector, setCollectorTeam } from "@/server/team";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ adminId: z.string().max(40).nullable() });

// Super admin: put a collector on any admin's team, move them, or unassign
// them (their recordings go with them). Admin: only remove a collector from
// their own team; they then show up as unassigned for the super admin.
export const PUT = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id } = await params;
  const { adminId } = await body(req, schema);
  const current = await prisma.collectorAssignment.findUnique({ where: { dashboard_collectorId: { dashboard: DASHBOARD, collectorId: id } } });

  if (!isSuper(staff)) {
    if (!current || current.staffId !== staff.id) throw new HttpError(404, "Not found");
    if (adminId !== null) throw new HttpError(403, "Only a super admin can add collectors to a team");
  }
  await requireCollector(id);
  if (adminId) await requireActiveAdmin(adminId);
  await setCollectorTeam(id, adminId, staff.id, isSuper(staff) ? undefined : staff.id);
  await audit(staff.id, adminId ? "team.add" : "team.remove", {
    targetType: "collector",
    targetId: id,
    ip: clientIp(req),
    detail: { from: current?.staffId ?? null, to: adminId },
  });
  return json({ ok: true });
});
