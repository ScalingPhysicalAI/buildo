import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { pendingCollectionIds, processEpisode, type ProcessResult } from "@/lib/episode-pipeline";

// Runs the decrypt pipeline: one episode ({ collectionId, force? }) or a
// batch of not-yet-processed uploads ({ limit }). Server-to-server only,
// authenticated with PIPELINE_SECRET (the dashboard's "process now" button
// and scripts/backfill-episodes.ts use it). Never callable from a browser
// session.
export const maxDuration = 300;
const TIME_BUDGET_MS = 240_000;

function authorized(request: Request): boolean {
  const expected = process.env.PIPELINE_SECRET;
  const got = request.headers.get("x-pipeline-secret");
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { collectionId?: string; force?: boolean; limit?: number };

  if (body.collectionId) {
    if (!/^[a-z0-9]{10,40}$/i.test(body.collectionId)) return NextResponse.json({ error: "Bad collectionId" }, { status: 400 });
    return NextResponse.json(await processEpisode(body.collectionId, { force: !!body.force }));
  }

  const limit = Math.min(20, Math.max(1, Number(body.limit) || 5));
  const { ids } = await pendingCollectionIds(limit);
  const started = Date.now();
  const results: ProcessResult[] = [];
  for (const id of ids) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    results.push(await processEpisode(id));
  }
  const { remaining } = await pendingCollectionIds(1);
  return NextResponse.json({ results, remaining });
}
