import "server-only";

import { z } from "zod";

import { fingerprint, seal } from "./kek";
import { keyAad } from "./keyring";

export const keyHex = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{32}$/, "A board key is 16 bytes: exactly 32 hex characters");

export function wrapKeys(pairNumber: number, glassesKeyHex?: string | null, glovesKeyHex?: string | null) {
  const out: Record<string, string | null> = {};
  if (glassesKeyHex) {
    const k = Buffer.from(glassesKeyHex, "hex");
    out.glassesKeyEnc = seal(k, keyAad(pairNumber, "glasses"));
    out.glassesFingerprint = fingerprint(k);
  }
  if (glovesKeyHex) {
    const k = Buffer.from(glovesKeyHex, "hex");
    out.glovesKeyEnc = seal(k, keyAad(pairNumber, "gloves"));
    out.glovesFingerprint = fingerprint(k);
  }
  return out;
}
