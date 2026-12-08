import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { groupUpdateSchema } from "@/server/skills";

// Super admin or admin: rename, reorder, or hide/show a group in the app.
export const PATCH = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi();
  const { id } = await ctx.params;
  const data = await body(req, groupUpdateSchema);
  const found = await prisma.skillGroup.findUnique({ where: { id } });
  if (!found) throw new HttpError(404, "Group not found");
  const group = await prisma.skillGroup.update({ where: { id }, data });
  await audit(staff.id, "skill_group.update", { targetType: "skill_group", targetId: id, ip: clientIp(req), detail: data });
  return json({ group });
});
