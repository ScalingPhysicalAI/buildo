import "server-only";

import type { Prisma } from "@prisma/client";

import type { Staff } from "./auth";
import { prisma } from "./db";
import { HttpError } from "./http";

// Row-level access control. Every query that returns collector or episode
// data goes through one of these, so an executive can only ever reach the
// collectors a super admin assigned to them (and only until the grant's
// expiry). Out-of-scope ids answer 404, not 403, so ids can't be probed.

export const isSuper = (s: Pick<Staff, "role">) => s.role === "SUPER_ADMIN";

/** "all" for super admins, otherwise the currently-valid assigned collector ids. */
export async function visibleCollectorIds(staff: Staff): Promise<"all" | string[]> {
  if (isSuper(staff)) return "all";
  const rows = await prisma.collectorAssignment.findMany({
    where: { staffId: staff.id, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { collectorId: true },
  });
  return rows.map((r) => r.collectorId);
}

export async function collectorWhere(staff: Staff): Promise<Prisma.UserWhereInput> {
  const ids = await visibleCollectorIds(staff);
  return ids === "all" ? {} : { id: { in: ids } };
}

export async function collectionWhere(staff: Staff): Promise<Prisma.SkillCollectionSessionWhereInput> {
  const ids = await visibleCollectorIds(staff);
  return ids === "all" ? {} : { userId: { in: ids } };
}

export async function assertCollectorAccess(staff: Staff, collectorId: string) {
  const ids = await visibleCollectorIds(staff);
  if (ids !== "all" && !ids.includes(collectorId)) throw new HttpError(404, "Not found");
}

export async function getAccessibleCollection(staff: Staff, collectionId: string) {
  const c = await prisma.skillCollectionSession.findUnique({
    where: { id: collectionId },
    include: { user: { select: { id: true, name: true, email: true } }, skill: { select: { slug: true, name: true, category: true } } },
  });
  if (!c) throw new HttpError(404, "Not found");
  await assertCollectorAccess(staff, c.userId);
  return c;
}

export function requireCapability(staff: Staff, cap: "canAnnotate" | "canReview") {
  if (isSuper(staff)) return;
  if (!staff[cap]) throw new HttpError(403, cap === "canAnnotate" ? "You don't have annotation rights" : "You don't have review rights");
}
