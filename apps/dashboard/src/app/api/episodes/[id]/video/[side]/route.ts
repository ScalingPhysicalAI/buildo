import { FRAMES_PER_CHUNK } from "@looni/episode";

import { streamArtifact } from "@/server/artifacts";
import { requireStaffApi } from "@/server/auth";
import { readyEpisode } from "@/server/episode-data";
import { assertPageFetch, handler, HttpError, NO_STORE } from "@/server/http";

type Ctx = { params: Promise<{ id: string; side: string }> };

// One chunk of decrypted JPEG frames (FRAMES_PER_CHUNK per chunk), streamed
// straight from private storage. ?from= must be a chunk boundary.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { staff } = await requireStaffApi();
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const from = Math.max(0, Number.parseInt(new URL(req.url).searchParams.get("from") ?? "0", 10) || 0);
  const { manifest, manifestUrl } = await readyEpisode(staff, id);
  const name = manifest.video[side].chunks[Math.floor(from / FRAMES_PER_CHUNK)];
  if (!name) throw new HttpError(404, "No such frames");
  return new Response(await streamArtifact(manifestUrl, name), {
    headers: { ...NO_STORE, "content-type": "application/octet-stream", "x-content-type-options": "nosniff" },
  });
});
