import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "./db";

export type AuditAction =
  | "auth.login"
  | "auth.login_failed"
  | "auth.mfa_failed"
  | "auth.logout"
  | "auth.totp_enabled"
  | "auth.totp_reset"
  | "auth.password_changed"
  | "episode.view"
  | "episode.data"
  | "episode.review"
  | "episode.assign"
  | "annotation.create"
  | "annotation.update"
  | "annotation.delete"
  | "staff.create"
  | "staff.update"
  | "staff.password_reset"
  | "staff.sessions_revoked"
  | "assignment.set"
  | "pipeline.trigger"
  | "stt.provider_create"
  | "stt.provider_update"
  | "stt.provider_delete"
  | "stt.transcribe"
  | "skill.create"
  | "skill.update"
  | "skill_group.create"
  | "skill_group.update"
  | "push.send";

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
