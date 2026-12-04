import { z } from "zod";

import { audit } from "@/server/audit";
import { gateFor, requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { open } from "@/server/kek";
import { verifyTotp } from "@/server/totp";

const schema = z.object({ code: z.string().trim().max(10) });

export const POST = handler(async (req: Request) => {
  const ctx = await requireStaffApi({ allow: ["setup-2fa", "change-password"] });
  const { code } = await body(req, schema);
  const row = await prisma.staffUser.findUniqueOrThrow({ where: { id: ctx.staff.id }, select: { totpSecretEnc: true, totpEnabledAt: true } });
  if (row.totpEnabledAt) throw new HttpError(400, "Two-factor is already on.");
  if (!row.totpSecretEnc) throw new HttpError(400, "Start the setup first.");
  const secret = open(row.totpSecretEnc, `totp:${ctx.staff.id}`).toString("utf8");
  if (!verifyTotp(secret, code)) throw new HttpError(400, "That code isn't right. Try the next one your app shows.");
  const now = new Date();
  await prisma.$transaction([
    prisma.staffUser.update({ where: { id: ctx.staff.id }, data: { totpEnabledAt: now } }),
    prisma.staffSession.update({ where: { id: ctx.session.id }, data: { mfaPassed: true } }),
  ]);
  await audit(ctx.staff.id, "auth.totp_enabled", { ip: clientIp(req) });
  return json({ gate: gateFor({ staff: { ...ctx.staff, totpEnabledAt: now }, session: { ...ctx.session, mfaPassed: true } }) });
});
