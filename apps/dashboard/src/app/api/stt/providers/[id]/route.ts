import { z } from "zod";

import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { seal } from "@/server/kek";
import { sttKeyAad } from "@/server/stt";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  enabled: z.boolean().optional(),
  model: z.string().trim().max(100).nullable().optional(),
  baseUrl: z.string().trim().url().max(300).nullable().optional(),
  apiKey: z.string().trim().min(8).max(500).optional(),
});

export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const { apiKey, ...rest } = await body(req, schema);
  const row = await prisma.sttProvider.update({ where: { id }, data: { ...rest, ...(apiKey ? { apiKeyEnc: seal(apiKey, sttKeyAad(id)) } : {}) } }).catch(() => null);
  if (!row) throw new HttpError(404, "Not found");
  await audit(staff.id, "stt.provider_update", { targetType: "sttProvider", targetId: id, ip: clientIp(req), detail: { ...rest, keyReplaced: !!apiKey } });
  return json({ ok: true });
});

export const DELETE = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const row = await prisma.sttProvider.delete({ where: { id } }).catch(() => null);
  if (!row) throw new HttpError(404, "Not found");
  await audit(staff.id, "stt.provider_delete", { targetType: "sttProvider", targetId: id, ip: clientIp(req), detail: { name: row.name } });
  return json({ ok: true });
});
