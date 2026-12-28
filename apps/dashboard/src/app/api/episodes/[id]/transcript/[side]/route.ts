import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { readyEpisode } from "@/server/episode-data";
import { assertPageFetch, body, clientIp, handler, HttpError, json, NO_STORE } from "@/server/http";
import { parseSide, parseTask, savedTranscript, transcriptSaveSchema } from "@/server/transcripts";

type Ctx = { params: Promise<{ id: string; side: string }> };

// Staff: the saved subtitles for one microphone (null if none yet).
export const GET = handler(async (req: Request, { params }: Ctx) => {
  assertPageFetch(req);
  const { staff } = await requireStaffApi();
  const { id, side } = await params;
  await readyEpisode(staff, id); // access check: same rule as the recording itself
  return json({ transcript: await savedTranscript(id, parseSide(side), parseTask(req)) }, { headers: NO_STORE });
});

// Staff: save the subtitles just made in this browser, so nobody has to make them again.
export const PUT = handler(async (req: Request, { params }: Ctx) => {
  const { staff } = await requireStaffApi();
  const { id, side: rawSide } = await params;
  const side = parseSide(rawSide);
  await readyEpisode(staff, id);
  if (Number(req.headers.get("content-length") ?? 0) > 2_000_000) throw new HttpError(413, "Transcript too large");
  const t = await body(req, transcriptSaveSchema);
  await prisma.episodeTranscript.upsert({
    where: { collectionId_side_task: { collectionId: id, side, task: t.task } },
    create: { collectionId: id, side, task: t.task, language: t.language, model: t.model, chunks: t.chunks, createdById: staff.id },
    update: { language: t.language, model: t.model, chunks: t.chunks, createdById: staff.id },
  });
  await audit(staff.id, "episode.transcript", { targetType: "collection", targetId: id, ip: clientIp(req), detail: { side, task: t.task, model: t.model, lines: t.chunks.length } });
  return json({ ok: true });
});
