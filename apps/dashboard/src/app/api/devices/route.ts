import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { keyHex, wrapKeys } from "@/server/devices";
import { invalidateKeyRing } from "@/server/keyring";

const schema = z.object({
  pairNumber: z.number().int().min(0).max(1_000_000),
  label: z.string().trim().max(100).nullable().optional(),
  glassesKeyHex: keyHex.nullable().optional(),
  glovesKeyHex: keyHex.nullable().optional(),
  issuedToUserId: z.string().max(40).nullable().optional(),
});

export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const input = await body(req, schema);
  if (await prisma.devicePair.findUnique({ where: { pairNumber: input.pairNumber } })) throw new HttpError(409, `Pair ${input.pairNumber} already exists`);
  const created = await prisma.devicePair.create({
    data: {
      pairNumber: input.pairNumber,
      label: input.label ?? null,
      issuedToUserId: input.issuedToUserId ?? null,
      ...wrapKeys(input.pairNumber, input.glassesKeyHex, input.glovesKeyHex),
    },
    select: { id: true, pairNumber: true, glassesFingerprint: true, glovesFingerprint: true },
  });
  invalidateKeyRing();
  await audit(staff.id, "device.create", { targetType: "devicePair", targetId: created.id, ip: clientIp(req), detail: { pairNumber: created.pairNumber } });
  return json(created, { status: 201 });
});
