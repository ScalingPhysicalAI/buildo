import { timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { audit } from "@/server/audit";
import { createSession, destroySession, dummyHash, gateFor, hashPassword, readSession, verifyPassword } from "@/server/auth";
import { DASHBOARD, prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { loginThrottled } from "@/server/rate-limit";

const schema = z.object({ email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200) });

export const POST = handler(async (req: Request) => {
  const { email, password } = await body(req, schema);
  const ip = clientIp(req);
  if (await loginThrottled(email, ip)) throw new HttpError(429, "Too many attempts. Wait 15 minutes and try again.");

  await bootstrapFirstAdmin(email, password);
  const staff = await prisma.staffUser.findUnique({ where: { dashboard_email: { dashboard: DASHBOARD, email } } });
  const ok = await verifyPassword(password, staff?.passwordHash ?? (await dummyHash()));
  if (!staff || !ok) {
    await audit(staff?.id ?? null, "auth.login_failed", { targetType: "email", targetId: email, ip, detail: { reason: !staff ? "unknown" : "password" } });
    // Same message for every wrong email/password: don't reveal which emails exist.
    throw new HttpError(401, "Invalid email or password");
  }
  if (!staff.active) {
    // Only after a correct password, so this reveals nothing to a guesser.
    // The account's reviews and feedback stay; it just can't sign in.
    await audit(staff.id, "auth.login_failed", { targetType: "email", targetId: email, ip, detail: { reason: "disabled" } });
    throw new HttpError(403, "Your account has been disabled. Contact your super admin.");
  }

  // A fresh session token on every sign-in; any token this browser held before is revoked.
  await destroySession();
  await createSession(staff.id);
  await prisma.staffUser.update({ where: { id: staff.id }, data: { lastLoginAt: new Date() } });
  await audit(staff.id, "auth.login", { ip });
  const gate = gateFor(await readSession());
  return json({ gate });
});

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// First-time setup without a CLI: while NO super admin exists yet, signing in
// with DASHBOARD_ADMIN_EMAIL / DASHBOARD_ADMIN_PASSWORD (env vars) creates the
// first super admin. Once one exists these env vars do nothing, so they can
// (and should) be removed afterwards.
async function bootstrapFirstAdmin(email: string, password: string) {
  const envEmail = process.env.DASHBOARD_ADMIN_EMAIL?.trim().toLowerCase();
  const envPassword = process.env.DASHBOARD_ADMIN_PASSWORD;
  if (!envEmail || !envPassword || envPassword.length < 12) return;
  if (email !== envEmail || !same(password, envPassword)) return;
  if (await prisma.staffUser.count({ where: { role: "SUPER_ADMIN" } })) return;
  const su = await prisma.staffUser.upsert({
    where: { dashboard_email: { dashboard: DASHBOARD, email } },
    create: { email, name: email.split("@")[0], role: "SUPER_ADMIN", passwordHash: await hashPassword(password), mustChangePassword: false },
    update: { role: "SUPER_ADMIN", active: true, passwordHash: await hashPassword(password), mustChangePassword: false },
  });
  // Super admins aren't on teams (they see everyone); drop any left from an admin account with this email.
  await prisma.collectorAssignment.deleteMany({ where: { staffId: su.id } });
  await audit(null, "staff.create", { targetType: "email", targetId: email, detail: { via: "env-bootstrap", role: "SUPER_ADMIN" } });
}
