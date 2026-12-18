import { assertPageFetch, handler, json, NO_STORE } from "@/server/http";
import { publicSample } from "@/server/samples";
import { parseSide, parseTask, savedTranscript } from "@/server/transcripts";

type Ctx = { params: Promise<{ id: string; side: string }> };

// Public (no sign-in): a sample's saved subtitles, read-only. Visitors can make
// their own in the browser, but only staff save them.
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { id, side } = await params;
  await publicSample(id);
  return json({ transcript: await savedTranscript(id, parseSide(side), parseTask(req)) }, { headers: NO_STORE });
});
