import { NextResponse } from "next/server";

import { deleteEpisodeData } from "@/lib/episode-delete";
import { pipelineAuthorized } from "@/lib/pipeline-auth";

// Deletes one recording's stored data (see deleteEpisodeData). Server to
// server only: the dashboard checks who may delete it and audits it, then
// calls this with PIPELINE_SECRET. Storage credentials never leave this app.
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!pipelineAuthorized(request)) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { collectionId?: string };
  if (!body.collectionId || !/^[a-z0-9]{10,40}$/i.test(body.collectionId)) return NextResponse.json({ error: "Bad collectionId" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await deleteEpisodeData(body.collectionId)) });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Delete failed" }, { status });
  }
}
