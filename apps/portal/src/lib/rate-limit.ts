import "server-only";

import { prisma } from "@/lib/prisma";

// Rate limits for the public auth endpoints, counted in the AuthAttempt table
// so they hold across serverless instances. Limits per rolling window:
//   login_failed  8 per email, 30 per IP   in 15 min
//   signup        5 per IP                 in 1 h
//   forgot        3 per email, 10 per IP   in 1 h
type Kind = "login_failed" | "signup" | "forgot";

const RULES: Record<Kind, { windowMs: number; perEmail?: number; perIp: number }> = {
  login_failed: { windowMs: 15 * 60_000, perEmail: 8, perIp: 30 },
  signup: { windowMs: 60 * 60_000, perIp: 5 },
  forgot: { windowMs: 60 * 60_000, perEmail: 3, perIp: 10 },
};

export function clientIp(request: Request): string | null {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip");
}

/** True when this email or IP has used up its attempts. */
export async function isThrottled(kind: Kind, request: Request, email?: string): Promise<boolean> {
  const rule = RULES[kind];
  const since = new Date(Date.now() - rule.windowMs);
  const ip = clientIp(request);
  const [byEmail, byIp] = await Promise.all([
    email && rule.perEmail ? prisma.authAttempt.count({ where: { kind, key: email.toLowerCase(), createdAt: { gte: since } } }) : 0,
    ip ? prisma.authAttempt.count({ where: { kind, key: ip, createdAt: { gte: since } } }) : 0,
  ]);
  return (!!rule.perEmail && byEmail >= rule.perEmail) || byIp >= rule.perIp;
}

/** Counts one attempt against the email and the IP. */
export async function recordAttempt(kind: Kind, request: Request, email?: string): Promise<void> {
  const ip = clientIp(request);
  const keys = [email && RULES[kind].perEmail ? email.toLowerCase() : null, ip].filter((k): k is string => !!k);
  await prisma.authAttempt.createMany({ data: keys.map((key) => ({ kind, key })) });
  // Keep the table small: now and then, drop rows older than a day.
  if (Math.random() < 0.02) {
    await prisma.authAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } } });
  }
}

export const TOO_MANY = { error: "Too many attempts. Wait a few minutes and try again." } as const;
