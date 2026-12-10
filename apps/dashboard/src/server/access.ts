import "server-only";

import type { Prisma } from "@prisma/client";

import type { Staff } from "./auth";
import { prisma } from "./db";
import { BRAND } from "@/lib/brand";

import { HttpError } from "./http";

// Row-level access control. There is one rule: a super admin sees everything;
// an admin sees the collectors on their team (CollectorAssignment) and every
// episode those collectors recorded. Every query that returns collector or
// episode data goes through one of these. Out-of-scope ids answer 404, not
// 403, so ids can't be probed.

export const isSuper = (s: Pick<Staff, "role">) => s.role === "SUPER_ADMIN";

/** Actions that change data both dashboards share (collector accounts, recordings, the app's skills): Looni only. */
export function requireCollectorAppOwner() {
  if (!BRAND.ownsCollectorApp) throw new HttpError(403, `The ${BRAND.name} can't change this: it's managed from the Looni Dashboard.`);
}

export const ROLE_LABEL = { SUPER_ADMIN: "Super admin", ADMIN: "Admin" } as const;

export async function collectorIdsOnTeams(): Promise<string[]> {
  return (await prisma.collectorAssignment.findMany({ select: { collectorId: true } })).map((r) => r.collectorId);
}

/**
 * Which portal accounts count as data collectors: anyone who has recorded at
 * least once, or who is on a team. Developers and robot owners never show up.
 */
export async function collectorBase(): Promise<Prisma.UserWhereInput> {
  return { OR: [{ skillCollections: { some: {} } }, { id: { in: await collectorIdsOnTeams() } }] };
}

/** "all" for super admins, otherwise the ids of the collectors on this admin's team. */
export async function visibleCollectorIds(staff: Pick<Staff, "id" | "role">): Promise<"all" | string[]> {
  if (isSuper(staff)) return "all";
  const rows = await prisma.collectorAssignment.findMany({ where: { staffId: staff.id }, select: { collectorId: true } });
  return rows.map((r) => r.collectorId);
}

export async function collectorWhere(staff: Staff): Promise<Prisma.UserWhereInput> {
  const ids = await visibleCollectorIds(staff);
  return ids === "all" ? await collectorBase() : { id: { in: ids } };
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
    include: {
      user: { select: { id: true, name: true, email: true } },
      skill: { select: { slug: true, name: true, category: true, summary: true, instructions: true, group: { select: { key: true, title: true } } } },
    },
  });
  if (!c) throw new HttpError(404, "Not found");
  await assertCollectorAccess(staff, c.userId);
  return c;
}
