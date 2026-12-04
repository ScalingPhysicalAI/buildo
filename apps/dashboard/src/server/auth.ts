import "server-only";

import { createHash, randomBytes } from "node:crypto";

import bcrypt from "bcryptjs";
import type { StaffSession, StaffUser } from "@prisma/client";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { prisma } from "./db";
import { HttpError } from "./http";

// Staff sessions: an opaque 256-bit random token in an httpOnly, Secure,
// SameSite=Strict cookie; the DB stores only its SHA-256. Unlike a stateless
// JWT, every request is checked against the DB, so disabling a user,
// changing a password or "sign out everywhere" takes effect immediately.

const IS_PROD = process.env.NODE_ENV === "production";
// __Host- prefix: browser enforces Secure, Path=/ and no Domain (no subdomain can set/overwrite it).
export const SESSION_COOKIE = IS_PROD ? "__Host-looni_staff" : "looni_staff";
const ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000; // re-login at least every 12 h
const IDLE_TTL_MS = 2 * 60 * 60 * 1000; // ... or after 2 h of inactivity
const TOUCH_EVERY_MS = 5 * 60 * 1000;

export type Staff = Omit<StaffUser, "passwordHash" | "totpSecretEnc">;
export interface StaffContext {
  staff: Staff;
  session: StaffSession;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

// A real bcrypt hash of a random string: comparing against it when the email
// doesn't exist keeps login timing the same for unknown and known accounts.
let dummy: Promise<string> | null = null;
export const dummyHash = () => (dummy ??= bcrypt.hash(randomBytes(16).toString("hex"), 12));

/** 18 random bytes -> 24 url-safe chars, with a digit guaranteed for the password policy. */
export function tempPassword() {
  return `${randomBytes(18).toString("base64url")}7`;
}

export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return "Use at least 12 characters.";
  if (pw.length > 200) return "That password is too long.";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Use both letters and numbers.";
  return null;
}

export function twoFactorRequired(staff: Pick<StaffUser, "role">): boolean {
  if (staff.role === "SUPER_ADMIN" && IS_PROD) return true;
  return process.env.STAFF_REQUIRE_2FA === "true";
}

export async function createSession(staffId: string, mfaPassed: boolean): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const h = await headers();
  await prisma.staffSession.create({
    data: {
      staffId,
      tokenHash: sha256(token),
      mfaPassed,
      ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
      userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
      expiresAt: new Date(Date.now() + ABSOLUTE_TTL_MS),
    },
  });
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: "strict",
    path: "/",
    maxAge: ABSOLUTE_TTL_MS / 1000,
  });
}

export async function destroySession(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  jar.delete(SESSION_COOKIE);
  if (!token) return null;
  const s = await prisma.staffSession.findUnique({ where: { tokenHash: sha256(token) } });
  if (s) await prisma.staffSession.update({ where: { id: s.id }, data: { revokedAt: new Date() } });
  return s?.staffId ?? null;
}

export async function revokeAllSessions(staffId: string, exceptSessionId?: string) {
  await prisma.staffSession.updateMany({
    where: { staffId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date() },
  });
}

/** Reads and validates the session cookie. Null if absent/expired/revoked/disabled. */
export async function readSession(): Promise<StaffContext | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || token.length > 100) return null;
  const session = await prisma.staffSession.findUnique({ where: { tokenHash: sha256(token) }, include: { staff: true } });
  if (!session || session.revokedAt) return null;
  const now = Date.now();
  if (session.expiresAt.getTime() < now || session.lastSeenAt.getTime() + IDLE_TTL_MS < now) return null;
  if (!session.staff.active) return null;
  if (now - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    await prisma.staffSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
  }
  const { staff, ...rest } = session;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { passwordHash, totpSecretEnc, ...safe } = staff;
  return { staff: safe, session: rest };
}

export type Gate = "ok" | "login" | "mfa" | "setup-2fa" | "change-password";

export function gateFor(ctx: StaffContext | null): Gate {
  if (!ctx) return "login";
  if (ctx.staff.totpEnabledAt && !ctx.session.mfaPassed) return "mfa";
  if (!ctx.staff.totpEnabledAt && twoFactorRequired(ctx.staff)) return "setup-2fa";
  if (ctx.staff.mustChangePassword) return "change-password";
  return "ok";
}

const GATE_PATH: Record<Exclude<Gate, "ok">, string> = {
  login: "/login",
  mfa: "/login/verify",
  "setup-2fa": "/setup-2fa",
  "change-password": "/change-password",
};

/** For server components/pages: a fully signed-in staff member, or a redirect. */
export async function requireStaffPage(opts: { superOnly?: boolean } = {}): Promise<StaffContext> {
  const ctx = await readSession();
  const gate = gateFor(ctx);
  if (gate !== "ok") redirect(GATE_PATH[gate]);
  if (opts.superOnly && ctx!.staff.role !== "SUPER_ADMIN") redirect("/");
  return ctx!;
}

/**
 * For route handlers. `allow` lets the onboarding endpoints (2FA setup,
 * password change) run before the session is fully unlocked.
 */
export async function requireStaffApi(opts: { superOnly?: boolean; allow?: Gate[] } = {}): Promise<StaffContext> {
  const ctx = await readSession();
  const gate = gateFor(ctx);
  if (!ctx) throw new HttpError(401, "Not signed in");
  if (gate !== "ok" && !(opts.allow ?? []).includes(gate)) throw new HttpError(403, "Finish signing in first");
  if (opts.superOnly && ctx.staff.role !== "SUPER_ADMIN") throw new HttpError(403, "Super admin only");
  return ctx;
}
