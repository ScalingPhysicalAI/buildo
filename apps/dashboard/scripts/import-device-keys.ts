// Imports device-pair board keys into the dashboard's encrypted key registry.
//
//   pnpm --filter @looni/dashboard keys:import ../portal/keys/server_keys.json
//
// Accepts the hardware team's server_keys.json ({ keys: [{ pair, device,
// key_hex }] }). Each 16-byte key is wrapped with DASHBOARD_KEK (AES-256-GCM)
// before it touches the database; existing pairs get their keys replaced.
// After importing, move server_keys.json off this machine into offline
// storage: the dashboard no longer needs it.
import "./_env";

import { readFileSync } from "node:fs";

import { PrismaClient } from "@prisma/client";

import { fingerprint, keyAad, seal } from "../src/server/kek-core";

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: keys:import <server_keys.json>");
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(file, "utf8")) as { keys?: { pair: number; device: string; key_hex: string }[] };
  const pairs = new Map<number, { glasses?: Buffer; gloves?: Buffer }>();
  for (const k of manifest.keys ?? []) {
    if (!Number.isInteger(k.pair) || !/^[0-9a-f]{32}$/i.test(k.key_hex) || !["glasses", "gloves"].includes(k.device)) {
      console.error(`Skipping malformed entry for pair ${k.pair} (${k.device})`);
      continue;
    }
    const e = pairs.get(k.pair) ?? {};
    e[k.device as "glasses" | "gloves"] = Buffer.from(k.key_hex, "hex");
    pairs.set(k.pair, e);
  }
  const prisma = new PrismaClient();
  for (const [pairNumber, keys] of [...pairs].sort((a, b) => a[0] - b[0])) {
    const data = {
      ...(keys.glasses ? { glassesKeyEnc: seal(keys.glasses, keyAad(pairNumber, "glasses")), glassesFingerprint: fingerprint(keys.glasses) } : {}),
      ...(keys.gloves ? { glovesKeyEnc: seal(keys.gloves, keyAad(pairNumber, "gloves")), glovesFingerprint: fingerprint(keys.gloves) } : {}),
    };
    await prisma.devicePair.upsert({ where: { pairNumber }, create: { pairNumber, label: `Pair ${pairNumber}`, ...data }, update: data });
    console.log(`pair ${pairNumber}: glasses ${data.glassesFingerprint ?? "-"}  gloves ${data.glovesFingerprint ?? "-"}`);
  }
  await prisma.staffAuditLog.create({ data: { action: "device.create", detail: { via: "cli", pairs: [...pairs.keys()] } } });
  await prisma.$disconnect();
  console.log(`Imported ${pairs.size} pair(s).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
