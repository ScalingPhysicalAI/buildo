import { after, NextResponse } from "next/server";
import { randomBytes } from "crypto";

import { prisma } from "@/lib/prisma";
import { isThrottled, recordAttempt, TOO_MANY } from "@/lib/rate-limit";
import { forgotPasswordSchema } from "@/lib/validations";
import { sendPasswordResetEmail } from "@/lib/mailer";

const GENERIC_MESSAGE = "If an account exists for that email, we've sent a reset link.";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = forgotPasswordSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const { email } = parsed.data;
  if (await isThrottled("forgot", request, email)) {
    return NextResponse.json(TOO_MANY, { status: 429 });
  }
  await recordAttempt("forgot", request, email);
  const user = await prisma.user.findUnique({ where: { email } });

  // Always respond the same way whether or not the account exists, so this
  // endpoint can't be used to enumerate registered emails.
  // Banned or erased accounts get no reset email (the reset would be refused anyway).
  if (user && !user.bannedAt && !user.deletedAt) {
    const passwordResetToken = randomBytes(32).toString("hex");
    const passwordResetExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 h

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordResetToken, passwordResetExpiry },
    });

    after(() =>
      sendPasswordResetEmail(user.email, user.name, passwordResetToken).catch((err) => {
        console.error("[forgot-password] Failed to send reset email:", err);
      })
    );
  }

  return NextResponse.json({ message: GENERIC_MESSAGE });
}
