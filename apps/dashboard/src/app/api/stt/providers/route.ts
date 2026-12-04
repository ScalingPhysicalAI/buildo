import { z } from "zod";

import { isSuper } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { seal } from "@/server/kek";
import { sttKeyAad } from "@/server/stt";

const schema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["OPENAI_COMPATIBLE", "DEEPGRAM"]),
  baseUrl: z.string().trim().url().max(300).nullable().optional(),
  model: z.string().trim().max(100).nullable().optional(),
  apiKey: z.string().trim().min(8).max(500),
});

const publicFields = { id: true, name: true, kind: true, model: true, baseUrl: true, enabled: true, createdAt: true } as const;

// Everyone sees the enabled providers' names (to pick one); only super admins see/edit config.
export const GET = handler(async () => {
  const { staff } = await requireStaffApi();
  const rows = await prisma.sttProvider.findMany({ where: isSuper(staff) ? {} : { enabled: true }, select: publicFields, orderBy: { name: "asc" } });
  return json(isSuper(staff) ? rows : rows.map(({ id, name, kind }) => ({ id, name, kind })));
});

export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi({ superOnly: true });
  const { apiKey, ...input } = await body(req, schema);
  if (await prisma.sttProvider.findUnique({ where: { name: input.name } })) throw new HttpError(409, "A provider with that name exists");
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.sttProvider.create({ data: { ...input, apiKeyEnc: "pending" } });
    return tx.sttProvider.update({ where: { id: row.id }, data: { apiKeyEnc: seal(apiKey, sttKeyAad(row.id)) }, select: publicFields });
  });
  await audit(staff.id, "stt.provider_create", { targetType: "sttProvider", targetId: created.id, ip: clientIp(req), detail: { name: created.name, kind: created.kind } });
  return json(created, { status: 201 });
});
