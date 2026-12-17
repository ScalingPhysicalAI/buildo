import { streamArtifact } from "@/server/artifacts";
import { requireStaffApi } from "@/server/auth";
import { readyEpisode } from "@/server/episode-data";
import { assertPageFetch, handler, HttpError, NO_STORE } from "@/server/http";

type Ctx = { params: Promise<{ id: string; side: string }> };

// The glasses' microphone for one side (16-bit mono PCM WAV), when the recording has one.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { staff } = await requireStaffApi();
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const { manifest, manifestUrl } = await readyEpisode(staff, id);
  const name = manifest.audio?.[side]?.file;
  if (!name) throw new HttpError(404, "No microphone audio for this side");
  return new Response(await streamArtifact(manifestUrl, name), { headers: { ...NO_STORE, "content-type": "audio/wav" } });
});
