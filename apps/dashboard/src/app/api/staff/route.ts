import { z } from "zod";

import { audit } from "@/server/audit";
import { hashPassword, requireStaffApi, tempPassword } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(200),
  role: z.enum(["SUPER_ADMIN", "EXECUTIVE"]).default("EXECUTIVE"),
  canAnnotate: z.boolean().default(true),
  canReview: z.boolean().default(true),
});

export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const input = await body(req, schema);
  if (await prisma.staffUser.findUnique({ where: { email: input.email } })) throw new HttpError(409, "Someone already uses that email");
  const password = tempPassword();
  const created = await prisma.staffUser.create({
    data: { ...input, passwordHash: await hashPassword(password), mustChangePassword: true, createdById: staff.id },
    select: { id: true, email: true, name: true, role: true },
  });
  await audit(staff.id, "staff.create", { targetType: "staff", targetId: created.id, ip: clientIp(req), detail: { email: created.email, role: created.role } });
  // The temporary password is shown exactly once, to the super admin, to hand over in person.
  return json({ ...created, temporaryPassword: password }, { status: 201 });
});
