// Decrypts every already-uploaded episode that the pipeline hasn't processed
// yet, by calling the backend's /api/admin/episodes/process in batches until
// nothing is left. Safe to re-run: finished episodes are skipped, failed ones
// are retried (up to 5 attempts).
//
//   PIPELINE_SECRET=... pnpm --filter @buildo/portal backfill:episodes [--server https://portal.starforgerobotics.com] [--batch 3]
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
for (const f of [".env", ".env.local"]) {
  const p = join(HERE, "..", f);
  if (existsSync(p)) process.loadEnvFile(p);
}

const argv = process.argv.slice(2);
const arg = (f: string) => {
  const i = argv.indexOf(f);
  return i === -1 ? undefined : argv[i + 1];
};
const server = arg("--server") ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://portal.starforgerobotics.com";
const batch = Number(arg("--batch") ?? 3);
const secret = process.env.PIPELINE_SECRET;

async function main() {
  if (!secret) throw new Error("Set PIPELINE_SECRET (same value as on the portal deployment).");
  let total = 0;
  for (;;) {
    const res = await fetch(`${server}/api/admin/episodes/process`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pipeline-secret": secret },
      body: JSON.stringify({ limit: batch }),
    });
    if (!res.ok) throw new Error(`Pipeline call failed: ${res.status} ${await res.text()}`);
    const { results, remaining } = (await res.json()) as { results: { collectionId: string; status: string; error?: string }[]; remaining: number };
    for (const r of results) console.log(`${r.collectionId}  ${r.status}${r.error ? `  (${r.error})` : ""}`);
    total += results.length;
    if (!results.length || remaining === 0) break;
    if (results.every((r) => r.status === "FAILED")) {
      console.log("Every episode in the last batch failed; stopping. Fix the cause and re-run.");
      break;
    }
  }
  console.log(`Done. Processed ${total} episode(s) this run.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
