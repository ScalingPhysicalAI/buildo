import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { skillUpdateSchema } from "@/server/skills";

// Super admin or admin: edit a skill, move it to another group, or hide/show it in
// the app. Skills are never deleted here: existing recordings point at them.
export const PATCH = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi();
  const { id } = await ctx.params;
  const data = await body(req, skillUpdateSchema);
  const found = await prisma.skillDefinition.findUnique({ where: { id } });
  if (!found || found.isCustom) throw new HttpError(404, "Skill not found");
  let category: string | undefined;
  if (data.groupId) {
    const group = await prisma.skillGroup.findUnique({ where: { id: data.groupId } });
    if (!group) throw new HttpError(404, "Group not found");
    category = group.key;
  }
  const skill = await prisma.skillDefinition.update({ where: { id }, data: { ...data, ...(category ? { category } : {}) } });
  await audit(staff.id, "skill.update", { targetType: "skill", targetId: id, ip: clientIp(req), detail: data });
  return json({ skill });
});
