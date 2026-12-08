import { z } from "zod";

import { audit } from "@/server/audit";
import { hashPassword, requireStaffApi, tempPassword } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

// Super admins add ADMIN accounts only. There is no way to create (or promote
// anyone to) a super admin from the dashboard.
const schema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(200),
});

export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const input = await body(req, schema);
  if (await prisma.staffUser.findUnique({ where: { dashboard_email: { dashboard: DASHBOARD, email: input.email } } })) throw new HttpError(409, "Someone already uses that email");
  const password = tempPassword();
  const created = await prisma.staffUser.create({
    data: { ...input, role: "ADMIN", passwordHash: await hashPassword(password), mustChangePassword: true, createdById: staff.id },
    select: { id: true, email: true, name: true },
  });
  await audit(staff.id, "staff.create", { targetType: "staff", targetId: created.id, ip: clientIp(req), detail: { email: created.email } });
  // The temporary password is shown exactly once, to the super admin, to hand over in person.
  return json({ ...created, temporaryPassword: password }, { status: 201 });
});
