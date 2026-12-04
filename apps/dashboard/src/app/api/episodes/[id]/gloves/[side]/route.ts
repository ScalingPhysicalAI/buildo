import { getAccessibleCollection } from "@/server/access";
import { requireStaffApi } from "@/server/auth";
import { getDecryptedEpisode } from "@/server/episode-store";
import { gloveBinary } from "@/server/episode-views";
import { handler, HttpError, NO_STORE } from "@/server/http";

type Ctx = { params: Promise<{ id: string; side: string }> };

export const GET = handler(async (_req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id, side } = await params;
  if (side !== "left" && side !== "right") throw new HttpError(400, "side must be left or right");
  const c = await getAccessibleCollection(staff, id);
  const bin = gloveBinary(await getDecryptedEpisode(c), side);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const CHUNK = 1 << 20;
      for (let o = 0; o < bin.length; o += CHUNK) controller.enqueue(new Uint8Array(bin.subarray(o, o + CHUNK)));
      controller.close();
    },
  });
  return new Response(stream, { headers: { ...NO_STORE, "content-type": "application/octet-stream" } });
});
