// LOCAL DEVELOPMENT ONLY. Creates demo collectors + episode rows for every
// capture under LOCAL_EPISODES_DIR (e.g. apps/portal/.decrypted-episodes), so
// the dashboard can be tried end to end without production data.
// Refuses to run unless DATABASE_URL points at localhost.
//
//   pnpm --filter @looni/dashboard exec tsx scripts/dev-seed-local.ts
import "./_env";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { PrismaClient } from "@prisma/client";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("Refusing: DATABASE_URL is not a localhost database.");
  process.exit(1);
}
const dir = resolve(__dirname, "..", process.env.LOCAL_EPISODES_DIR ?? "../portal/.decrypted-episodes");

const COLLECTORS = [
  { name: "Aarav Sharma", email: "aarav@example.com" },
  { name: "Priya Nair", email: "priya@example.com" },
  { name: "Rohan Gupta", email: "rohan@example.com" },
];
const SKILLS = [
  { slug: "fold-towel", name: "Fold a towel", category: "Home" },
  { slug: "stack-boxes", name: "Stack boxes", category: "Warehouse" },
  { slug: "pick-place", name: "Pick and place", category: "Shops" },
];

async function main() {
  const prisma = new PrismaClient();
  const users = [];
  for (const c of COLLECTORS) {
    users.push(await prisma.user.upsert({ where: { email: c.email }, create: { ...c, passwordHash: "x", emailVerified: true }, update: {} }));
  }
  const skills = [];
  for (const s of SKILLS) {
    skills.push(
      await prisma.skillDefinition.upsert({ where: { slug: s.slug }, create: { ...s, summary: s.name, instructions: "-", reward: 0 }, update: {} })
    );
  }
  const ids = readdirSync(dir).filter((d) => existsSync(join(dir, d, "raw")));
  let i = 0;
  for (const id of ids) {
    const raw = join(dir, id, "raw");
    const ep = existsSync(join(raw, "episode.json")) ? JSON.parse(readFileSync(join(raw, "episode.json"), "utf8")) : {};
    const size = readdirSync(raw).reduce((n, f) => n + statSync(join(raw, f)).size, 0);
    await prisma.skillCollectionSession.upsert({
      where: { id },
      create: {
        id,
        userId: users[i % users.length].id,
        skillId: skills[i % skills.length].id,
        fileName: `${id}.zip`,
        durationSec: ep.durationSec ?? null,
        sizeBytes: size,
        videoUrl: `https://local.invalid/${id}.zip`, // read from LOCAL_EPISODES_DIR instead
        createdAt: ep.startedAt ? new Date(ep.startedAt) : new Date(),
      },
      update: {},
    });
    i++;
  }
  console.log(`Seeded ${users.length} collectors, ${skills.length} skills, ${ids.length} episodes from ${dir}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
