import "server-only";

import { timingSafeEqual } from "node:crypto";

export function secretMatches(expected: string | undefined, got: string): boolean {
  if (!expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Server-to-server calls carry a shared secret in x-pipeline-secret:
 *   - PIPELINE_SECRET: the pipeline itself and the Looni Dashboard (everything);
 *   - STARFORGE_PIPELINE_SECRET: the Starforge Dashboard, only where
 *     `allowStarforge` is set (processing, never deleting recordings).
 */
export function pipelineAuthorized(request: Request, opts: { allowStarforge?: boolean } = {}): boolean {
  const got = request.headers.get("x-pipeline-secret");
  if (!got) return false;
  return secretMatches(process.env.PIPELINE_SECRET, got) || (!!opts.allowStarforge && secretMatches(process.env.STARFORGE_PIPELINE_SECRET, got));
}
