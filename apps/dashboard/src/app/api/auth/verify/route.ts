import { z } from "zod";

import { audit } from "@/server/audit";
import { destroySession, gateFor, readSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { open } from "@/server/kek";
import { mfaFailures } from "@/server/rate-limit";
import { verifyTotp } from "@/server/totp";

const schema = z.object({ code: z.string().trim().max(10) });

// Second step of sign-in for accounts with TOTP enabled.
export const POST = handler(async (req: Request) => {
  const ctx = await readSession();
  if (!ctx) throw new HttpError(401, "Your sign-in expired. Start again.");
  if (gateFor(ctx) !== "mfa") return json({ gate: gateFor(ctx) });
  const { code } = await body(req, schema);
  const ip = clientIp(req);

  const row = await prisma.staffUser.findUniqueOrThrow({ where: { id: ctx.staff.id }, select: { totpSecretEnc: true } });
  const secret = row.totpSecretEnc ? open(row.totpSecretEnc, `totp:${ctx.staff.id}`).toString("utf8") : null;
  if (!secret || !verifyTotp(secret, code)) {
    await audit(ctx.staff.id, "auth.mfa_failed", { ip });
    if ((await mfaFailures(ctx.staff.id)) >= 5) {
      await destroySession();
      throw new HttpError(429, "Too many wrong codes. Sign in again in 15 minutes.");
    }
    throw new HttpError(401, "That code isn't right. Check your authenticator app's clock.");
  }
  await prisma.staffSession.update({ where: { id: ctx.session.id }, data: { mfaPassed: true } });
  return json({ gate: gateFor({ ...ctx, session: { ...ctx.session, mfaPassed: true } }) });
});
