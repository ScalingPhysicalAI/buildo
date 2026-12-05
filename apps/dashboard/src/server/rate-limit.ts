import "server-only";

import { prisma } from "./db";

// Login throttling backed by the audit log (works across serverless
// instances, no extra infra): at most 8 failures per email and 30 per IP in
// any 15-minute window.
const WINDOW_MS = 15 * 60 * 1000;

export async function loginThrottled(email: string, ip: string | null): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MS);
  const [byEmail, byIp] = await Promise.all([
    prisma.staffAuditLog.count({ where: { action: "auth.login_failed", targetId: email, createdAt: { gte: since } } }),
    ip ? prisma.staffAuditLog.count({ where: { action: "auth.login_failed", ip, createdAt: { gte: since } } }) : 0,
  ]);
  return byEmail >= 8 || byIp >= 30;
}
