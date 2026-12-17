import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { createSessionCookie, isLockedOut, toSafeUser, verifyPassword } from "@/lib/auth";
import { isThrottled, recordAttempt, TOO_MANY } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validations";

// bcrypt hash of a random string, cost 10 (same cost as real hashes).
const DUMMY_HASH = "$2b$10$NtHfbtPQLUBcrNEGHnK4T.s93fafImjccfpQHhG6utGCsNI8/aNpm";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const { email, password } = parsed.data;
  if (await isThrottled("login_failed", request, email)) {
    return NextResponse.json(TOO_MANY, { status: 429 });
  }
  const user = await prisma.user.findUnique({ where: { email } });

  // Compare against a dummy hash when there's no such user, so response time
  // doesn't reveal which emails have accounts.
  const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    await recordAttempt("login_failed", request, email);
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  if (isLockedOut(user)) {
    return NextResponse.json({ error: "This account has been disabled. Contact your team lead." }, { status: 403 });
  }

  const token = await createSessionCookie(user.id);

  return NextResponse.json({ user: toSafeUser(user), token });
}
