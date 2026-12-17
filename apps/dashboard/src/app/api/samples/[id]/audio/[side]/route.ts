import { streamArtifact } from "@/server/artifacts";
import { assertPageFetch, handler, HttpError, NO_STORE } from "@/server/http";
import { publicSample } from "@/server/samples";

type Ctx = { params: Promise<{ id: string; side: string }> };

// Public (no sign-in): a sample's glasses microphone for one side (WAV), when it has one.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const { manifest, manifestUrl } = await publicSample(id);
  const name = manifest.audio?.[side]?.file;
  if (!name) throw new HttpError(404, "No microphone audio for this side");
  return new Response(await streamArtifact(manifestUrl, name), { headers: { ...NO_STORE, "content-type": "audio/wav" } });
});
