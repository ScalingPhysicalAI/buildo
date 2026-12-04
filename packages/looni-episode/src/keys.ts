import type { DeviceKey } from "./decrypt";

/**
 * Parses the hardware team's server_keys.json shape
 * ({ keys: [{ pair, device: "glasses" | "gloves", key_hex }] }) into the key
 * ring the decryptor uses. In production this JSON lives ONLY in the
 * backend pipeline's secret env var (LOONI_DEVICE_KEYS), never in a database,
 * a UI or the dashboard.
 */
export function parseDeviceKeys(json: string): DeviceKey[] {
  const parsed = JSON.parse(json) as { keys?: { pair: number; device: string; key_hex: string }[] };
  const ring = new Map<number, DeviceKey>();
  for (const k of parsed.keys ?? []) {
    if (!Number.isInteger(k.pair) || !/^[0-9a-fA-F]{32}$/.test(k.key_hex)) throw new Error(`Malformed key entry for pair ${k.pair}`);
    const e = ring.get(k.pair) ?? { pairNumber: k.pair, glasses: null, gloves: null };
    if (k.device === "glasses") e.glasses = Buffer.from(k.key_hex, "hex");
    else if (k.device === "gloves") e.gloves = Buffer.from(k.key_hex, "hex");
    else throw new Error(`Unknown device "${k.device}" for pair ${k.pair}`);
    ring.set(k.pair, e);
  }
  return [...ring.values()].sort((a, b) => a.pairNumber - b.pairNumber);
}
