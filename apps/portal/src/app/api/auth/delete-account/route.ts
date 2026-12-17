import { randomBytes } from "crypto";

import { del } from "@vercel/blob";
import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUserId, verifyPassword } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const schema = z.object({ password: z.string().min(1).max(200) });

// The signed-in user deletes their own account (required by the app stores
// for any app with sign-up). Personal data goes: name, email, password,
// wallet, ID photo, referral code, push tokens. Every session stops working
// at once (deletedAt). Recordings already uploaded stay, without the name.
// Unlike a dashboard erase, the email is freed (not banned), so the person
// can sign up again later.
export async function POST(request: Request) {
  const userId = await getSessionUserId(request);
  if (!userId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter your password to confirm" }, { status: 400 });

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, kycIdImageUrl: true } });
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!(await verifyPassword(parsed.data.password, user.passwordHash))) {
    return NextResponse.json({ error: "That password isn't right" }, { status: 403 });
  }

  await prisma.$transaction([
    prisma.pushToken.deleteMany({ where: { userId } }),
    prisma.user.update({
      where: { id: userId },
      data: {
        name: `Deleted account ${userId.slice(-6)}`,
        email: `deleted-${userId}@deleted.invalid`,
        passwordHash: `!deleted-${randomBytes(16).toString("hex")}`,
        walletAddress: null,
        kycIdImageUrl: null,
        kycSubmittedAt: null,
        referralCode: null,
        emailVerifyToken: null,
        emailVerifyExpiry: null,
        passwordResetToken: null,
        passwordResetExpiry: null,
        deletedAt: new Date(),
      },
    }),
  ]);
  // The ID photo is the most sensitive file we hold: remove it from storage too.
  if (user.kycIdImageUrl) {
    await del(user.kycIdImageUrl).catch((err) => console.error("[delete-account] couldn't delete ID photo", userId, err));
  }
  return NextResponse.json({ ok: true });
}
