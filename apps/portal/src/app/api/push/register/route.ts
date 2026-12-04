import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUserId } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// The mobile app registers its Expo push token here after sign-in, so the
// Looni Dashboard can notify collectors (e.g. "new skills to record").
// Re-registering the same token just moves it to the signed-in user.
const schema = z.object({
  token: z.string().regex(/^Expo(nent)?PushToken\[[^\]]{8,200}\]$/, "Not an Expo push token"),
  platform: z.enum(["android", "ios"]),
});

export async function POST(request: Request) {
  const userId = await getSessionUserId(request);
  if (!userId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const { token, platform } = parsed.data;
  await prisma.pushToken.upsert({ where: { token }, create: { token, platform, userId }, update: { userId, platform } });
  return NextResponse.json({ ok: true });
}

// Called on sign-out so a shared phone stops getting the previous user's notifications.
export async function DELETE(request: Request) {
  const userId = await getSessionUserId(request);
  if (!userId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const token = new URL(request.url).searchParams.get("token");
  if (token) await prisma.pushToken.deleteMany({ where: { token, userId } });
  return NextResponse.json({ ok: true });
}
