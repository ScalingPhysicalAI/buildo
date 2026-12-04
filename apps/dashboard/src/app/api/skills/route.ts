import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { notifyAllCollectors } from "@/server/push";
import { skillCreateSchema, uniqueSkillSlug } from "@/server/skills";

// Super admin: add a skill to the app catalog under a group. It shows up in
// the app the next time the Train tab loads; optionally notify every
// collector's phone right away.
export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { notify, groupId, ...data } = await body(req, skillCreateSchema);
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
    },
  });
  await audit(staff.id, "skill.create", { targetType: "skill", targetId: skill.id, ip: clientIp(req), detail: { name: skill.name, group: group.title } });

  let push = null;
  if (notify) {
    push = await notifyAllCollectors("New skill to record", `${skill.name} (${group.title}) is ready in the app. Train it now!`, { type: "skill", slug: skill.slug });
    await audit(staff.id, "push.send", { targetType: "skill", targetId: skill.id, ip: clientIp(req), detail: { ...push } });
  }
  return json({ skill, push }, { status: 201 });
});
