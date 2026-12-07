import "server-only";

import { timingSafeEqual } from "node:crypto";

/** Server-to-server calls (the dashboard, the pipeline itself) carry PIPELINE_SECRET. */
export function pipelineAuthorized(request: Request): boolean {
  const expected = process.env.PIPELINE_SECRET;
  const got = request.headers.get("x-pipeline-secret");
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}
