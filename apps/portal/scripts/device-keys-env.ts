// Builds the LOONI_DEVICE_KEYS secret for the backend decrypt pipeline from
// the per-pair key folders:
//
//   keys/pair-0001/glasses.bin   (16 bytes)
//   keys/pair-0001/gloves.bin    (16 bytes)
//   keys/pair-0002/...
//
// The key JSON is written ONLY to a pipe, never to a terminal, so it doesn't
// end up on screen or in scrollback. A summary with fingerprints (not keys)
// goes to stderr so you can check what's in it. Typical use:
//
//   pnpm --filter @buildo/portal exec tsx scripts/device-keys-env.ts | vercel env add LOONI_DEVICE_KEYS production --sensitive
//   pnpm --filter @buildo/portal exec tsx scripts/device-keys-env.ts | wl-copy      # or xclip -selection clipboard
//
// Options: --dir <path>  (default: apps/portal/keys)
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const dirArg = argv.indexOf("--dir");
const dir = dirArg === -1 ? join(HERE, "..", "keys") : argv[dirArg + 1];

const fp = (b: Buffer) => createHash("sha256").update("looni-key-fp\0").update(b).digest("hex").slice(0, 12);

function main() {
  if (!existsSync(dir)) throw new Error(`No key directory at ${dir}`);
  const keys: { pair: number; device: "glasses" | "gloves"; key_hex: string }[] = [];
  const pairs = readdirSync(dir)
    .filter((n) => /^pair-\d+$/.test(n))
    .sort();
  if (!pairs.length) throw new Error(`No pair-NNNN folders in ${dir}`);

  for (const p of pairs) {
    const pair = Number(p.slice(5));
    for (const device of ["glasses", "gloves"] as const) {
      const file = join(dir, p, `${device}.bin`);
      if (!existsSync(file)) {
        console.error(`  pair ${pair}: no ${device}.bin, skipped`);
        continue;
      }
      const key = readFileSync(file);
      if (key.length !== 16) throw new Error(`${file} is ${key.length} bytes; a board key must be exactly 16`);
      keys.push({ pair, device, key_hex: key.toString("hex") });
      console.error(`  pair ${String(pair).padStart(4)}  ${device.padEnd(7)}  fingerprint ${fp(key)}`);
    }
  }

  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k.key_hex)) throw new Error(`Pair ${k.pair} ${k.device} reuses a key that another device already has; refusing.`);
    seen.add(k.key_hex);
  }

  const value = JSON.stringify({ keys });
  console.error(`\n${pairs.length} pair folder(s), ${keys.length} key(s), ${value.length} characters.`);

  if (process.stdout.isTTY) {
    console.error("\nNot printing the keys to a terminal. Pipe the output instead, e.g.:\n  ... | vercel env add LOONI_DEVICE_KEYS production --sensitive\n  ... | wl-copy");
    process.exit(2);
  }
  process.stdout.write(value);
}

try {
  main();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
