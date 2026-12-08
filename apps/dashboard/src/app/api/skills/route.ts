import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { skillCreateSchema, uniqueSkillSlug } from "@/server/skills";

// Super admin or admin: add a skill to the app catalog under a group. It shows up in
// the app the next time the Train tab loads.
export const POST = handler(async (req: Request) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi();
  const { groupId, ...data } = await body(req, skillCreateSchema);
  const group = await prisma.skillGroup.findUnique({ where: { id: groupId } });
  if (!group) throw new HttpError(404, "Group not found");
  const last = await prisma.skillDefinition.aggregate({ where: { groupId }, _max: { sortOrder: true } });
  const skill = await prisma.skillDefinition.create({
    data: {
      ...data,
      slug: await uniqueSkillSlug(data.name),
      // The app labels recordings with the category; keep it the group key.
      category: group.key,
      groupId,
      sortOrder: (last._max.sortOrder ?? -1) + 1,
      isCustom: false,
      active: true,
      // No payments for recording data. Column kept until the next release drops it.
      reward: 0,
    },
  });
  await audit(staff.id, "skill.create", { targetType: "skill", targetId: skill.id, ip: clientIp(req), detail: { name: skill.name, group: group.title } });
  return json({ skill }, { status: 201 });
});
