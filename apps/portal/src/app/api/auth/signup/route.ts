import { after, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isThrottled, recordAttempt, TOO_MANY } from "@/lib/rate-limit";
import { createSessionCookie, erasedEmailFor, hashPassword, toSafeUser } from "@/lib/auth";
import { signupSchema } from "@/lib/validations";
import { sendVerificationEmail } from "@/lib/mailer";

const SIGNUP_CREDIT = 20;

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = signupSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const { name, email, password, role, referralCode } = parsed.data;
  if (await isThrottled("signup", request)) {
    return NextResponse.json(TOO_MANY, { status: 429 });
  }
  await recordAttempt("signup", request);

  // An account erased by a super admin is banned for good: its email can't sign up again.
  if (await prisma.user.findUnique({ where: { email: erasedEmailFor(email) }, select: { id: true } })) {
    return NextResponse.json({ error: "This email can't be used to sign up. Contact your team lead." }, { status: 403 });
  }
  const passwordHash = await hashPassword(password);
  const emailVerifyToken = randomBytes(32).toString("hex");
  const emailVerifyExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 h

  // An unknown/typo'd code is silently ignored rather than blocking signup --
  // referral is a bonus, not a requirement.
  let referredById: string | undefined;
  if (referralCode) {
    const referrer = await prisma.user.findUnique({
      where: { referralCode },
      select: { id: true },
    });
    referredById = referrer?.id;
  }

  let user;
  try {
    user = await prisma.user.create({
      data: { name, email, passwordHash, role, emailVerifyToken, emailVerifyExpiry, referredById },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return NextResponse.json(
        { error: "An account with that email already exists" },
        { status: 409 }
      );
    }
    throw err;
  }

  // Instant signup bonus -- credited immediately, separate from the
  // EMAIL_VERIFY_BONUS credited later on email confirmation. Creator-side
  // only: it credits tokenBalance, which a robot-owner account (apps/owner)
  // never reads, so OWNER signups skip it rather than silently stacking
  // free $ into a wallet that's meant to start at exactly $0.
  if (role !== "OWNER") {
    [user] = await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { tokenBalance: { increment: SIGNUP_CREDIT } },
      }),
      prisma.tokenTransaction.create({
        data: {
          userId: user.id,
          type: "SIGNUP_BONUS",
          amount: SIGNUP_CREDIT,
          note: "Instant signup reward",
        },
      }),
    ]);
  }

  const token = await createSessionCookie(user.id);

  // After the response — a failed email should never block signup. after()
  // keeps the function alive until it's sent (a bare promise can be frozen).
  after(() =>
    sendVerificationEmail(user.email, user.name, emailVerifyToken).catch((err) => {
      console.error("[signup] Failed to send verification email:", err);
    })
  );

  return NextResponse.json({ user: toSafeUser(user), token }, { status: 201 });
}
