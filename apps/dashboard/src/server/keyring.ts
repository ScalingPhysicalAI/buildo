import "server-only";

import type { DeviceKey } from "./crypto/episode";
import { prisma } from "./db";
import { keyAad, open } from "./kek";

// The decryption key ring: every active device pair's board keys, unwrapped
// from the DB with the KEK. Held in server memory only (never serialized,
// never sent to a client), refreshed at most once a minute.

const TTL_MS = 60_000;
let cache: { at: number; ring: DeviceKey[] } | null = null;

export { keyAad };

export function invalidateKeyRing() {
  cache = null;
}

export async function getKeyRing(): Promise<DeviceKey[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.ring;
  const pairs = await prisma.devicePair.findMany({ where: { active: true }, orderBy: { pairNumber: "asc" } });
  const ring = pairs.map((p) => ({
    pairNumber: p.pairNumber,
    glasses: p.glassesKeyEnc ? open(p.glassesKeyEnc, keyAad(p.pairNumber, "glasses")) : null,
    gloves: p.glovesKeyEnc ? open(p.glovesKeyEnc, keyAad(p.pairNumber, "gloves")) : null,
  }));
  cache = { at: Date.now(), ring };
  return ring;
}
