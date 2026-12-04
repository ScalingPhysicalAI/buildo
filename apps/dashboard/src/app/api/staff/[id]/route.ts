import { z } from "zod";

import { audit } from "@/server/audit";
import { hashPassword, requireStaffApi, revokeAllSessions, tempPassword } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  role: z.enum(["SUPER_ADMIN", "EXECUTIVE"]).optional(),
  active: z.boolean().optional(),
  canAnnotate: z.boolean().optional(),
  canReview: z.boolean().optional(),
  resetPassword: z.literal(true).optional(),
  resetTotp: z.literal(true).optional(),
  revokeSessions: z.literal(true).optional(),
});

export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const input = await body(req, schema);
  const target = await prisma.staffUser.findUnique({ where: { id } });
  if (!target) throw new HttpError(404, "Not found");

  // Never let the last active super admin lock everyone out.
  const demoting = target.role === "SUPER_ADMIN" && ((input.role && input.role !== "SUPER_ADMIN") || input.active === false);
  if (demoting) {
    const supers = await prisma.staffUser.count({ where: { role: "SUPER_ADMIN", active: true } });
    if (supers <= 1) throw new HttpError(400, "This is the last active super admin. Promote someone else first.");
  }

  const { resetPassword, resetTotp, revokeSessions, ...fields } = input;
  let temporaryPassword: string | undefined;
  const data: Record<string, unknown> = { ...fields };
  if (resetPassword) {
    temporaryPassword = tempPassword();
    data.passwordHash = await hashPassword(temporaryPassword);
    data.mustChangePassword = true;
  }
  if (resetTotp) {
    data.totpSecretEnc = null;
    data.totpEnabledAt = null;
  }
  await prisma.staffUser.update({ where: { id }, data });
  // Any security-relevant change signs the person out everywhere.
  if (resetPassword || resetTotp || revokeSessions || input.active === false || input.role) await revokeAllSessions(id);

  const ip = clientIp(req);
  if (resetPassword) await audit(staff.id, "staff.password_reset", { targetType: "staff", targetId: id, ip });
  if (resetTotp) await audit(staff.id, "auth.totp_reset", { targetType: "staff", targetId: id, ip });
  if (revokeSessions) await audit(staff.id, "staff.sessions_revoked", { targetType: "staff", targetId: id, ip });
  if (Object.keys(fields).length) await audit(staff.id, "staff.update", { targetType: "staff", targetId: id, ip, detail: fields });
  return json({ ok: true, temporaryPassword });
});
