// Permanently deletes uploaded collections (episodes) recorded BEFORE a
// cutoff time: the database rows plus their files in Blob storage (the
// encrypted episode zip and the pipeline's decrypted/<id>/ output), and the
// dashboard's reviews and pipeline status for them. Use it to clear
// out test data. Everything recorded after the cutoff is untouched, and so is
// everything else (users, skills, device keys, staff accounts, wallets).
//
// Without --confirm it only lists what it would delete.
//
//   pnpm --filter @buildo/portal exec tsx scripts/purge-collections.ts --before 2026-12-04T18:00:00+05:30
//   pnpm --filter @buildo/portal exec tsx scripts/purge-collections.ts --before 2026-12-04T18:00:00+05:30 --confirm
//
// Needs DATABASE_URL and BLOB_READ_WRITE_TOKEN in the environment (or in
// apps/portal/.env / .env.local; values already exported win).
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { del, list } from "@vercel/blob";
import { PrismaClient } from "@prisma/client";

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
const confirm = argv.includes("--confirm");

async function blobsFor(id: string, videoUrl: string | null): Promise<string[]> {
  const urls = new Set<string>();
  if (videoUrl) urls.add(videoUrl);
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: `decrypted/${id}/`, cursor, limit: 1000 });
    page.blobs.forEach((b) => urls.add(b.url));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return [...urls];
}

async function main() {
  const beforeArg = arg("--before");
  if (!beforeArg) throw new Error("Pass --before <date-time>, e.g. --before 2026-12-04T18:00:00+05:30. Only collections created before it are deleted.");
  const before = new Date(beforeArg);
  if (Number.isNaN(before.getTime())) throw new Error(`Not a date: ${beforeArg}`);
  if (before.getTime() > Date.now()) throw new Error("--before is in the future; refusing.");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token || !token.startsWith("vercel_blob_rw_")) throw new Error("Set BLOB_READ_WRITE_TOKEN (the real token from the Blob store page).");
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL.");

  const prisma = new PrismaClient();
  try {
    console.log(`Database:  ${new URL(process.env.DATABASE_URL).host}`);
    console.log(`Cutoff:    collections created before ${before.toISOString()}`);

    const rows = await prisma.skillCollectionSession.findMany({
      where: { createdAt: { lt: before } },
      select: { id: true, createdAt: true, videoUrl: true, sizeBytes: true, user: { select: { email: true, name: true } }, skill: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    });
    const kept = await prisma.skillCollectionSession.count({ where: { createdAt: { gte: before } } });
    const ids = rows.map((r) => r.id);
    const inApps = await prisma.appListingSkill.count({ where: { skillCollectionId: { in: ids } } });

    const perUser = new Map<string, number>();
    for (const r of rows) perUser.set(r.user.email ?? r.user.name ?? "?", (perUser.get(r.user.email ?? r.user.name ?? "?") ?? 0) + 1);
    console.log(`\nTo delete: ${rows.length} collection(s), ${(rows.reduce((a, r) => a + (r.sizeBytes ?? 0), 0) / 1e6).toFixed(1)} MB of uploads`);
    for (const [u, n] of perUser) console.log(`  ${String(n).padStart(4)}  ${u}`);
    console.log(`Kept:      ${kept} collection(s) created after the cutoff`);
    if (inApps) console.log(`Note:      ${inApps} of them are linked to app listings; those links are removed too.`);

    if (!rows.length) return;
    if (!confirm) {
      console.log("\nDry run: nothing deleted. Re-run with --confirm to delete permanently (cannot be undone).");
      return;
    }

    let files = 0;
    for (const [i, r] of rows.entries()) {
      const urls = await blobsFor(r.id, r.videoUrl);
      if (urls.length) await del(urls);
      files += urls.length;
      await prisma.$transaction([
        prisma.appListingSkill.deleteMany({ where: { skillCollectionId: r.id } }),
        prisma.episodeReview.deleteMany({ where: { collectionId: r.id } }),
        prisma.episodeArtifact.deleteMany({ where: { collectionId: r.id } }),
        prisma.skillCollectionSession.delete({ where: { id: r.id } }),
      ]);
      process.stdout.write(`\r  deleted ${i + 1}/${rows.length}`);
    }
    console.log(`\nDone: ${rows.length} collection(s) and ${files} file(s) deleted.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
