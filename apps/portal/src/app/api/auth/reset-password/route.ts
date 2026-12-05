import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { createSessionCookie, hashPassword, isLockedOut, toSafeUser } from "@/lib/auth";
import { resetPasswordSchema } from "@/lib/validations";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = resetPasswordSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const { token, password } = parsed.data;
  const user = await prisma.user.findUnique({ where: { passwordResetToken: token } });

  if (!user || !user.passwordResetExpiry || user.passwordResetExpiry < new Date()) {
    return NextResponse.json(
      { error: "This reset link is invalid or has expired" },
      { status: 400 }
    );
  }

  if (isLockedOut(user)) {
    return NextResponse.json({ error: "This account has been disabled. Contact your team lead." }, { status: 403 });
  }

  const passwordHash = await hashPassword(password);
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash, passwordResetToken: null, passwordResetExpiry: null },
  });

  const sessionToken = await createSessionCookie(updated.id);

  return NextResponse.json({ user: toSafeUser(updated), token: sessionToken });
}
