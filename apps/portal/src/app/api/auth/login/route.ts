import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { createSessionCookie, isLockedOut, toSafeUser, verifyPassword } from "@/lib/auth";
import { loginSchema } from "@/lib/validations";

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
  const user = await prisma.user.findUnique({ where: { email } });

  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  if (isLockedOut(user)) {
    return NextResponse.json({ error: "This account has been disabled. Contact your team lead." }, { status: 403 });
  }

  const token = await createSessionCookie(user.id);

  return NextResponse.json({ user: toSafeUser(user), token });
}
