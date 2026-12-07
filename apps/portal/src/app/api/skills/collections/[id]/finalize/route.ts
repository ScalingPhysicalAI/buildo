import { Prisma } from "@prisma/client";
import { head } from "@vercel/blob";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUserId } from "@/lib/auth";
import { processEpisode, requestRun } from "@/lib/episode-pipeline";
import { parseRecordingPath } from "@/lib/episode-upload-paths";
import { prisma } from "@/lib/prisma";

// The mobile app calls this once every file of a recording has been uploaded
// (each straight to Blob storage, see upload-url). Only this marks the
// recording as uploaded: each file is checked to really be in storage at
// the size the phone has, so a half-finished upload can never be processed
// or shown as done. Idempotent: calling it again after success is a no-op.
export const maxDuration = 60;

const bodySchema = z.object({
  files: z
    .array(z.object({ pathname: z.string().min(1).max(400), size: z.number().int().nonnegative() }))
    .min(1)
    .max(20),
});

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const userId = await getSessionUserId(request);
  if (!userId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const { id } = await params;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });

  const collection = await prisma.skillCollectionSession.findUnique({ where: { id }, select: { userId: true, rawFiles: true, videoUrl: true } });
  if (!collection || collection.userId !== userId) return NextResponse.json({ error: "Not your recording" }, { status: 404 });
  if (collection.rawFiles && collection.videoUrl) return NextResponse.json({ ok: true, already: true });

  const names = new Set<string>();
  const files: { name: string; url: string; size: number }[] = [];
  for (const f of parsed.data.files) {
    const target = parseRecordingPath(f.pathname, id);
    if (target?.kind !== "file") return NextResponse.json({ error: `Not a file of this recording: ${f.pathname}` }, { status: 400 });
    if (names.has(target.name)) return NextResponse.json({ error: `Listed twice: ${target.name}` }, { status: 400 });
    names.add(target.name);
    let blob: Awaited<ReturnType<typeof head>>;
    try {
      blob = await head(f.pathname);
    } catch {
      return NextResponse.json({ error: `Not uploaded yet: ${target.name}`, missing: target.name }, { status: 409 });
    }
    if (blob.size !== f.size) {
      return NextResponse.json({ error: `${target.name} is ${blob.size} bytes on the server, ${f.size} on the phone`, missing: target.name }, { status: 409 });
    }
    files.push({ name: target.name, url: blob.url, size: blob.size });
  }
  const episodeJson = files.find((f) => f.name === "episode.json");
  if (!episodeJson) return NextResponse.json({ error: "episode.json is missing" }, { status: 400 });

  const sizeBytes = files.reduce((n, f) => n + f.size, 0);
  // Guarded on rawFiles still being null, so two racing calls finalize once.
  const updated = await prisma.skillCollectionSession.updateMany({
    where: { id, userId, rawFiles: { equals: Prisma.DbNull } },
    data: { rawFiles: files, videoUrl: episodeJson.url, sizeBytes },
  });
  if (updated.count === 1) {
    // Processing runs in the process route (its own, longer time limit);
    // if that can't be reached, start it here with what time this route has.
    const origin = new URL(request.url).origin;
    after(async () => {
      if (!(await requestRun(id, origin))) await processEpisode(id, { origin, budgetMs: 40_000 });
    });
  }
  return NextResponse.json({ ok: true });
}
