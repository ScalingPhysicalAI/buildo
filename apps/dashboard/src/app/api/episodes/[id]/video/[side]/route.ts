import { getAccessibleCollection } from "@/server/access";
import { requireStaffApi } from "@/server/auth";
import { getDecryptedEpisode } from "@/server/episode-store";
import { videoRangeStream } from "@/server/episode-views";
import { handler, HttpError, NO_STORE } from "@/server/http";

type Ctx = { params: Promise<{ id: string; side: string }> };
const MAX_COUNT = 240;

// A range of decrypted JPEG frames, streamed (see videoRangeStream for the format).
export const GET = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const url = new URL(req.url);
  const from = Math.max(0, Number.parseInt(url.searchParams.get("from") ?? "0", 10) || 0);
  const count = Math.min(MAX_COUNT, Math.max(1, Number.parseInt(url.searchParams.get("count") ?? "120", 10) || 120));
  const c = await getAccessibleCollection(staff, id);
  const ep = await getDecryptedEpisode(c);
  return new Response(videoRangeStream(ep, side, from, count), {
    headers: { ...NO_STORE, "content-type": "application/octet-stream", "x-content-type-options": "nosniff" },
  });
});
