import QRCode from "qrcode";

import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { handler, HttpError, json } from "@/server/http";
import { seal } from "@/server/kek";
import { newTotpSecret, otpauthUri } from "@/server/totp";

// Starts (or restarts) TOTP enrollment: a fresh secret, stored encrypted but
// not active until /enable verifies a code from it.
export const POST = handler(async () => {
  const ctx = await requireStaffApi({ allow: ["setup-2fa", "change-password"] });
  if (ctx.staff.totpEnabledAt) throw new HttpError(400, "Two-factor is already on. A super admin can reset it.");
  const secret = newTotpSecret();
  await prisma.staffUser.update({ where: { id: ctx.staff.id }, data: { totpSecretEnc: seal(secret, `totp:${ctx.staff.id}`) } });
  const uri = otpauthUri(secret, ctx.staff.email);
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
  return json({ secret, uri, qr });
});
