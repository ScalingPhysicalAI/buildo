import { z } from "zod";

import { audit } from "@/server/audit";
import { hashPassword, requireStaffApi, revokeAllSessions, tempPassword } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { moveTeam, requireActiveAdmin } from "@/server/team";

type Ctx = { params: Promise<{ id: string }> };

const schema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    // Disabling needs to say where their team goes: another admin's id, or null (unassigned).
    disable: z.object({ moveTeamTo: z.string().max(40).nullable() }).optional(),
    enable: z.literal(true).optional(),
    resetPassword: z.literal(true).optional(),
    revokeSessions: z.literal(true).optional(),
  })
  .refine((v) => !(v.disable && v.enable), "Pick one: disable or enable");

// Manage an ADMIN account (super admin only). Super admin accounts can't be
// changed from here; each manages their own password in Settings.
export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const input = await body(req, schema);
  const target = await prisma.staffUser.findUnique({ where: { id } });
  if (!target) throw new HttpError(404, "Not found");
  if (target.role !== "ADMIN") throw new HttpError(400, "Only admin accounts can be managed here");
  const ip = clientIp(req);

  let moved = 0;
  if (input.disable) {
    if (input.disable.moveTeamTo === id) throw new HttpError(400, "Pick a different admin for their team");
    if (input.disable.moveTeamTo) await requireActiveAdmin(input.disable.moveTeamTo);
    moved = await moveTeam(id, input.disable.moveTeamTo, staff.id);
  }

  let temporaryPassword: string | undefined;
  const data: Record<string, unknown> = {};
  if (input.name) data.name = input.name;
  if (input.disable) data.active = false;
  if (input.enable) data.active = true;
  if (input.resetPassword) {
    temporaryPassword = tempPassword();
    data.passwordHash = await hashPassword(temporaryPassword);
    data.mustChangePassword = true;
  }
  if (Object.keys(data).length) await prisma.staffUser.update({ where: { id }, data });
  // Any security-relevant change signs the person out everywhere.
  if (input.resetPassword || input.revokeSessions || input.disable) await revokeAllSessions(id);

  if (input.disable) await audit(staff.id, "staff.disable", { targetType: "staff", targetId: id, ip, detail: { moveTeamTo: input.disable.moveTeamTo, moved } });
  if (input.enable) await audit(staff.id, "staff.enable", { targetType: "staff", targetId: id, ip });
  if (input.name) await audit(staff.id, "staff.update", { targetType: "staff", targetId: id, ip, detail: { name: input.name } });
  if (input.resetPassword) await audit(staff.id, "staff.password_reset", { targetType: "staff", targetId: id, ip });
  if (input.revokeSessions) await audit(staff.id, "staff.sessions_revoked", { targetType: "staff", targetId: id, ip });
  return json({ ok: true, temporaryPassword, moved });
});
