import { z } from "zod";

import { audit } from "@/server/audit";
import { createSession, dummyHash, gateFor, readSession, verifyPassword } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { loginThrottled } from "@/server/rate-limit";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200) });

export const POST = handler(async (req: Request) => {
  const { email, password } = await body(req, schema);
  const ip = clientIp(req);
  if (await loginThrottled(email, ip)) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");

  const staff = await prisma.staffUser.findUnique({ where: { email } });
  const ok = await verifyPassword(password, staff?.passwordHash ?? (await dummyHash()));
  if (!staff || !ok || !staff.active) {
    await audit(staff?.id ?? null, "auth.login_failed", { targetType: "email", targetId: email, ip, detail: { reason: !staff ? "unknown" : !ok ? "password" : "disabled" } });
    // Same message for every failure: don't reveal which emails exist.
    throw new HttpError(401, "Invalid email or password");
  }

  await createSession(staff.id, !staff.totpEnabledAt);
  await prisma.staffUser.update({ where: { id: staff.id }, data: { lastLoginAt: new Date() } });
  await audit(staff.id, "auth.login", { ip });
  const gate = gateFor(await readSession());
  return json({ gate });
});
