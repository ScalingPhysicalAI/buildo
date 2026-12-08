import { after, NextResponse } from "next/server";

import { pipelineAuthorized } from "@/lib/pipeline-auth";
import { pendingCollectionIds, processEpisode, RUN_BUDGET_MS, type ProcessResult } from "@/lib/episode-pipeline";

// Runs the decrypt pipeline: one episode ({ collectionId, force? }) or a
// batch of not-yet-processed uploads ({ limit }). With background: true the
// episode runs after the response is sent (how the pipeline starts its own
// next run for a long episode, and how uploads hand off processing); the
// caller gets 202 at once. Long episodes take several runs either way. Server-to-server only,
// authenticated with PIPELINE_SECRET (the dashboard's "process now" button
// and scripts/backfill-episodes.ts use it). Never callable from a browser
// session.
export const maxDuration = 300;


export async function POST(request: Request) {
  if (!pipelineAuthorized(request, { allowStarforge: true })) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { collectionId?: string; force?: boolean; limit?: number; background?: boolean };
  const origin = new URL(request.url).origin;

  if (body.collectionId) {
    if (!/^[a-z0-9]{10,40}$/i.test(body.collectionId)) return NextResponse.json({ error: "Bad collectionId" }, { status: 400 });
    const id = body.collectionId;
    if (body.background) {
      after(() => processEpisode(id, { force: !!body.force, origin }).then(() => undefined));
      return NextResponse.json({ collectionId: id, status: "QUEUED" }, { status: 202 });
    }
    return NextResponse.json(await processEpisode(id, { force: !!body.force, origin }));
  }

  const limit = Math.min(20, Math.max(1, Number(body.limit) || 5));
  const { ids } = await pendingCollectionIds(limit);
  const started = Date.now();
  const results: ProcessResult[] = [];
  for (const id of ids) {
    const left = RUN_BUDGET_MS - (Date.now() - started);
    if (left < 20_000) break;
    results.push(await processEpisode(id, { origin, budgetMs: left }));
  }
  const { remaining } = await pendingCollectionIds(1);
  return NextResponse.json({ results, remaining });
}
