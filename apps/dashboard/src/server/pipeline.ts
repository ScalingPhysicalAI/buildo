import "server-only";

import { HttpError } from "./http";

// Asks the backend (apps/portal) to run its decrypt pipeline. Server to
// server, authenticated with PIPELINE_SECRET; the dashboard never sees keys.
export async function triggerPipeline(body: { collectionId?: string; force?: boolean; limit?: number }) {
  const base = process.env.PORTAL_URL;
  const secret = process.env.PIPELINE_SECRET;
  if (!base || !secret) throw new HttpError(500, "PORTAL_URL / PIPELINE_SECRET are not configured");
  const res = await fetch(`${base.replace(/\/+$/, "")}/api/admin/episodes/process`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pipeline-secret": secret },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, (data as { error?: string }).error ?? `Pipeline returned ${res.status}`);
  return data as Record<string, unknown>;
}
