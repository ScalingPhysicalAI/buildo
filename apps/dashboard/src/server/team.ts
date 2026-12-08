import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { collectorBase } from "./access";
import { DASHBOARD, prisma } from "./db";
import { HttpError } from "./http";

// Team membership and collector-account actions. A collector is on at most
// one admin's team; everything they ever recorded is reviewed by that team,
// so moving a collector moves their data (that is how work is "transferred").

/** An active ADMIN account, or a 400. */
export async function requireActiveAdmin(adminId: string) {
  const admin = await prisma.staffUser.findUnique({ where: { id: adminId }, select: { id: true, name: true, role: true, active: true } });
  if (!admin || admin.role !== "ADMIN") throw new HttpError(400, "Pick an admin");
  if (!admin.active) throw new HttpError(400, `${admin.name}'s account is disabled`);
  return admin;
}

/**
 * A data collector by id, or a 404. Only accounts that have recorded (or are
 * on a team) qualify: developers and robot owners are never touched from here.
 */
export async function requireCollector(id: string) {
  const u = await prisma.user.findFirst({
    where: { AND: [{ id }, await collectorBase()] },
    select: { id: true, name: true, email: true, bannedAt: true, deletedAt: true },
  });
  if (!u) throw new HttpError(404, "Not found");
  return u;
}

/** The subset of ids that are data collectors. */
export async function collectorIdsIn(ids: string[]) {
  if (!ids.length) return [];
  const rows = await prisma.user.findMany({ where: { AND: [{ id: { in: ids } }, await collectorBase()] }, select: { id: true } });
  return rows.map((r) => r.id);
}

/**
 * The address an erased account's email is replaced with. It keeps a one-way
 * hash of the old email so the portal can refuse a new sign-up with it (an
 * erased collector is banned for good) without storing the email itself.
 * Keep in sync with apps/portal/src/lib/auth.ts (erasedEmailFor).
 */
export function erasedEmailFor(email: string) {
  const h = createHash("sha256").update(`looni-erased\0${email.trim().toLowerCase()}`).digest("hex").slice(0, 40);
  return `erased-${h}@deleted.invalid`;
}

/**
 * Puts a collector on an admin's team (moving them off any other), or off
 * their team with null. `onlyFrom` limits a removal to that admin's own row,
 * so an admin can't undo a move a super admin made a moment earlier.
 */
export async function setCollectorTeam(collectorId: string, adminId: string | null, grantedById: string, onlyFrom?: string) {
  if (!adminId) {
    const r = await prisma.collectorAssignment.deleteMany({ where: { collectorId, ...(onlyFrom ? { staffId: onlyFrom } : {}) } });
    if (onlyFrom && !r.count) throw new HttpError(404, "Not found");
    return;
  }
  await prisma.collectorAssignment.upsert({
    where: { dashboard_collectorId: { dashboard: DASHBOARD, collectorId } },
    create: { collectorId, staffId: adminId, grantedById },
    update: { staffId: adminId, grantedById, createdAt: new Date() },
  });
}

/** Moves a whole team to another admin, or makes them all unassigned (null). */
export async function moveTeam(fromAdminId: string, toAdminId: string | null, grantedById: string) {
  if (!toAdminId) return (await prisma.collectorAssignment.deleteMany({ where: { staffId: fromAdminId } })).count;
  return (await prisma.collectorAssignment.updateMany({ where: { staffId: fromAdminId }, data: { staffId: toAdminId, grantedById } })).count;
}

/**
 * Erases a collector's personal details. The account row stays (recordings
 * reference it and can't be deleted with it), keeps its team, and is locked
 * out for good: the email is replaced, so nobody can sign in to it again.
 */
export async function eraseCollector(id: string, email: string) {
  const tag = id.slice(-6);
  await prisma.$transaction([
    prisma.pushToken.deleteMany({ where: { userId: id } }),
    prisma.user.update({
      where: { id },
      data: {
        name: `Deleted collector ${tag}`,
        email: erasedEmailFor(email),
        passwordHash: `!erased-${randomBytes(16).toString("hex")}`,
        walletAddress: null,
        kycIdImageUrl: null,
        kycSubmittedAt: null,
        referralCode: null,
        emailVerifyToken: null,
        emailVerifyExpiry: null,
        passwordResetToken: null,
        passwordResetExpiry: null,
        bannedAt: new Date(),
        deletedAt: new Date(),
      },
    }),
  ]);
}
