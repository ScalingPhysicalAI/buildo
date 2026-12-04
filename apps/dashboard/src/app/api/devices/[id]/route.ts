import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { keyHex, wrapKeys } from "@/server/devices";
import { invalidateKeyRing } from "@/server/keyring";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  label: z.string().trim().max(100).nullable().optional(),
  active: z.boolean().optional(),
  glassesKeyHex: keyHex.optional(),
  glovesKeyHex: keyHex.optional(),
  issuedToUserId: z.string().max(40).nullable().optional(),
});

export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const pair = await prisma.devicePair.findUnique({ where: { id } });
  if (!pair) throw new HttpError(404, "Not found");
  const { glassesKeyHex, glovesKeyHex, ...rest } = await body(req, schema);
  await prisma.devicePair.update({ where: { id }, data: { ...rest, ...wrapKeys(pair.pairNumber, glassesKeyHex, glovesKeyHex) } });
  invalidateKeyRing();
  await audit(staff.id, "device.update", {
    targetType: "devicePair",
    targetId: id,
    ip: clientIp(req),
    detail: { ...rest, glassesKeyReplaced: !!glassesKeyHex, glovesKeyReplaced: !!glovesKeyHex },
  });
  return json({ ok: true });
});

export const DELETE = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const pair = await prisma.devicePair.delete({ where: { id } }).catch(() => null);
  if (!pair) throw new HttpError(404, "Not found");
  invalidateKeyRing();
  await audit(staff.id, "device.delete", { targetType: "devicePair", targetId: id, ip: clientIp(req), detail: { pairNumber: pair.pairNumber } });
  return json({ ok: true });
});
