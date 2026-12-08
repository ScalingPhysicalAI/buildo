import { z } from "zod";

import { requireCollectorAppOwner } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { body, clientIp, handler, HttpError, json } from "@/server/http";
import { eraseCollector, requireCollector } from "@/server/team";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ban") }),
  z.object({ action: z.literal("unban") }),
  // The super admin types the collector's current email to confirm erasure.
  z.object({ action: z.literal("erase"), confirmEmail: z.string().trim().toLowerCase().max(200) }),
]);

// Collector account actions (super admin only). Recordings are never deleted
// here: a banned or erased collector's episodes stay on their team for review.
// Audit rows carry ids only, so an erased account leaves no personal details
// behind in the log either.
export const PATCH = handler(async (req: Request, { params }: Ctx) => {
  requireCollectorAppOwner();
  const { staff } = await requireStaffApi({ superOnly: true });
  const { id } = await params;
  const input = await body(req, schema);
  const c = await requireCollector(id);
  const ip = clientIp(req);
  if (c.deletedAt) throw new HttpError(400, "This account was already erased");

  if (input.action === "ban") {
    if (c.bannedAt) throw new HttpError(400, "Already banned");
    await prisma.user.update({ where: { id }, data: { bannedAt: new Date() } });
    await audit(staff.id, "collector.ban", { targetType: "collector", targetId: id, ip });
  } else if (input.action === "unban") {
    await prisma.user.update({ where: { id }, data: { bannedAt: null } });
    await audit(staff.id, "collector.unban", { targetType: "collector", targetId: id, ip });
  } else {
    if (input.confirmEmail !== c.email.toLowerCase()) throw new HttpError(400, "The email you typed doesn't match this account");
    await eraseCollector(id, c.email);
    await audit(staff.id, "collector.erase", { targetType: "collector", targetId: id, ip });
  }
  return json({ ok: true });
});
