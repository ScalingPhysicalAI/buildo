import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, json } from "@/server/http";
import { groupCreateSchema, uniqueGroupKey } from "@/server/skills";

// Super admin or admin: add a group to the app's Train tab (shown once it has a skill).
export const POST = handler(async (req: Request) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi();
  const data = await body(req, groupCreateSchema);
  const last = await prisma.skillGroup.aggregate({ _max: { sortOrder: true } });
  const group = await prisma.skillGroup.create({
    data: { ...data, key: await uniqueGroupKey(data.title), sortOrder: (last._max.sortOrder ?? -1) + 1 },
  });
  await audit(staff.id, "skill_group.create", { targetType: "skill_group", targetId: group.id, ip: clientIp(req), detail: { title: group.title } });
  return json({ group }, { status: 201 });
});
