import { streamArtifact } from "@/server/artifacts";
import { assertPageFetch, handler, HttpError, NO_STORE } from "@/server/http";
import { publicSample } from "@/server/samples";

type Ctx = { params: Promise<{ id: string; side: string }> };

// Public (no sign-in): one of a sample's glove files (?part=, default 0).
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const { manifest, manifestUrl } = await publicSample(id);
  const part = Math.max(0, Number.parseInt(new URL(req.url).searchParams.get("part") ?? "0", 10) || 0);
  const g = manifest.gloves[side];
  const name = g.files ? g.files[part] : part === 0 ? g.file : null;
  if (!name) throw new HttpError(404, "No glove data for this side");
  return new Response(await streamArtifact(manifestUrl, name), { headers: { ...NO_STORE, "content-type": "application/octet-stream" } });
});
