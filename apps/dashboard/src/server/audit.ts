import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "./db";

export type AuditAction =
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.password_changed"
  | "episode.view"
  | "sample.view"
  | "sample.publish"
  | "sample.unpublish"
  | "episode.delete"
  | "episode.data"
  | "episode.review"
  | "episode.transcript"
  | "staff.create"
  | "staff.update"
  | "staff.disable"
  | "staff.enable"
  | "staff.password_reset"
  | "staff.sessions_revoked"
  | "team.set"
  | "team.add"
  | "team.remove"
  | "collector.ban"
  | "collector.unban"
  | "collector.erase"
  | "pipeline.trigger"
  | "skill.create"
  | "skill.update"
  | "skill_group.create"
  | "skill_group.update";

export async function audit(
  staffId: string | null,
  action: AuditAction,
  opts: { targetType?: string; targetId?: string; ip?: string | null; detail?: Prisma.InputJsonValue } = {}
) {
  try {
    await prisma.staffAuditLog.create({
      data: { staffId, action, targetType: opts.targetType, targetId: opts.targetId, ip: opts.ip ?? null, detail: opts.detail },
    });
  } catch (err) {
    // Never let an audit write failure take a request down, but make it loud.
    console.error("[dashboard] audit write failed", action, err);
  }
}

/** audit(), unless the same person logged the same action on the same target in the last `withinMs` (a page refresh). */
export async function auditOnce(
  staffId: string,
  action: AuditAction,
  opts: { targetType?: string; targetId: string; detail?: Prisma.InputJsonValue },
  withinMs = 10 * 60_000
) {
  const seen = await prisma.staffAuditLog.findFirst({
    where: { staffId, action, targetId: opts.targetId, createdAt: { gte: new Date(Date.now() - withinMs) } },
    select: { id: true },
  });
  if (!seen) await audit(staffId, action, opts);
}
