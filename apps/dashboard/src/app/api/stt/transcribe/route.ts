import { getAccessibleCollection, requireCapability } from "@/server/access";
import { audit } from "@/server/audit";
import { requireStaffApi } from "@/server/auth";
import { prisma } from "@/server/db";
import { clientIp, handler, HttpError, json } from "@/server/http";
import { transcribe } from "@/server/stt";

// Vercel functions accept ~4.5 MB request bodies; 32 kbps Opus is ~15 min.
const MAX_AUDIO = 4 * 1024 * 1024;

// Transcribes a reviewer's recorded narration with a configured provider and
// maps each segment onto the video timeline:
//   videoMs = videoStartMs + segmentSec * 1000 * playbackRate
export const POST = handler(async (req: Request) => {
  const { staff } = await requireStaffApi();
  requireCapability(staff, "canAnnotate");
  const form = await req.formData().catch(() => {
    throw new HttpError(400, "Expected multipart form data");
  });
  const audio = form.get("audio");
  const providerId = String(form.get("providerId") ?? "");
  const collectionId = String(form.get("collectionId") ?? "");
  const videoStartMs = Number(form.get("videoStartMs") ?? 0);
  const rate = Math.min(5, Math.max(0.1, Number(form.get("rate") ?? 1)));
  const language = form.get("language") ? String(form.get("language")).slice(0, 10) : undefined;
  if (!(audio instanceof Blob) || audio.size === 0) throw new HttpError(400, "No audio");
  if (audio.size > MAX_AUDIO) throw new HttpError(413, "Recording too long for one request. Narrate in shorter passes (about 15 minutes max).");

  await getAccessibleCollection(staff, collectionId);
  const provider = await prisma.sttProvider.findUnique({ where: { id: providerId } });
  if (!provider?.enabled) throw new HttpError(404, "That speech-to-text provider isn't available");

  const segments = await transcribe(provider, audio, language);
  await audit(staff.id, "stt.transcribe", {
    targetType: "collection",
    targetId: collectionId,
    ip: clientIp(req),
    detail: { provider: provider.name, bytes: audio.size, segments: segments.length },
  });
  return json({
    provider: provider.name,
    segments: segments.map((s) => ({
      startMs: Math.round(videoStartMs + s.startSec * 1000 * rate),
      endMs: Math.round(videoStartMs + s.endSec * 1000 * rate),
      text: s.text,
    })),
  });
});
