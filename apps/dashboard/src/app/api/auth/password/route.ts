import { z } from "zod";

import { audit } from "@/server/audit";
import { createSession, hashPassword, passwordProblem, requireStaffApi, revokeAllSessions, verifyPassword } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";

const schema = z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) });

export const POST = handler(async (req: Request) => {
  const ctx = await requireStaffApi({ allow: ["change-password"] });
  const { current, next } = await body(req, schema);
  const row = await prisma.staffUser.findUniqueOrThrow({ where: { id: ctx.staff.id } });
  if (!(await verifyPassword(current, row.passwordHash))) throw new HttpError(400, "Your current password is wrong.");
  const problem = passwordProblem(next);
  if (problem) throw new HttpError(400, problem);
  if (current === next) throw new HttpError(400, "Pick a new password, not the current one.");
  await prisma.staffUser.update({ where: { id: row.id }, data: { passwordHash: await hashPassword(next), mustChangePassword: false } });
  // Every device is signed out; this one gets a fresh session.
  await revokeAllSessions(row.id);
  await createSession(row.id);
  await audit(row.id, "auth.password_changed", { ip: clientIp(req) });
  return json({ ok: true });
});
