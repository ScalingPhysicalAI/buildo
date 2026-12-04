// No "server-only" guard here so the CLI scripts can use it too; app code
// imports ./kek (guarded) instead.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Envelope encryption for secrets stored in the database (device-pair keys,
// STT provider API keys, TOTP secrets): AES-256-GCM under DASHBOARD_KEK,
// which lives only in the host's secret store. A DB dump alone reveals
// nothing; the KEK alone reveals nothing.
//
// Format: "v1:" + base64(iv(12) | tag(16) | ciphertext). The `aad` binds a
// ciphertext to its row/purpose, so a value can't be swapped into a
// different row (e.g. pair 3's key copied onto pair 1) without failing.

function kek(): Buffer {
  const raw = process.env.DASHBOARD_KEK;
  if (!raw) throw new Error("DASHBOARD_KEK is not set (32 random bytes, base64). See apps/dashboard/.env.example.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("DASHBOARD_KEK must decode to exactly 32 bytes.");
  return key;
}

export function seal(plain: Buffer | string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", kek(), iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(typeof plain === "string" ? Buffer.from(plain, "utf8") : plain), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

export function open(sealed: string, aad: string): Buffer {
  if (!sealed.startsWith("v1:")) throw new Error("Unknown sealed-secret format");
  const b = Buffer.from(sealed.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", kek(), b.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

/** Short, non-reversible identifier for a key, safe to show in the UI. */
export function fingerprint(key: Buffer): string {
  return createHash("sha256").update("looni-key-fp\0").update(key).digest("hex").slice(0, 16);
}

/** AAD binding a wrapped device key to its pair and device. */
export const keyAad = (pairNumber: number, device: "glasses" | "gloves") => `device-pair:${pairNumber}:${device}`;
