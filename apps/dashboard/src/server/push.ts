import "server-only";

import { prisma } from "./db";

// Sends a notification to every registered app install through Expo's push
// service (which delivers via FCM on Android / APNs on iOS). No secret is
// needed for this; tokens only exist for installs that signed in.
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export interface PushResult {
  devices: number;
  sent: number;
  failed: number;
}

export async function notifyAllCollectors(title: string, body: string, data: Record<string, string> = {}): Promise<PushResult> {
  const tokens = await prisma.pushToken.findMany({ select: { token: true } });
  const result: PushResult = { devices: tokens.length, sent: 0, failed: 0 };
  const dead: string[] = [];
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100);
    try {
      const res = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(batch.map((t) => ({ to: t.token, title, body, data, sound: "default", channelId: "default" }))),
        signal: AbortSignal.timeout(15_000),
      });
      const out = (await res.json().catch(() => null)) as { data?: { status: string; details?: { error?: string } }[] } | null;
      if (!res.ok || !out?.data) {
        result.failed += batch.length;
        continue;
      }
      out.data.forEach((t, j) => {
        if (t.status === "ok") result.sent++;
        else {
          result.failed++;
          if (t.details?.error === "DeviceNotRegistered") dead.push(batch[j].token);
        }
      });
    } catch {
      result.failed += batch.length;
    }
  }
  if (dead.length) await prisma.pushToken.deleteMany({ where: { token: { in: dead } } });
  return result;
}
