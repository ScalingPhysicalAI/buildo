import "server-only";

import { z } from "zod";

import { prisma } from "./db";
import { HttpError } from "./http";

// Saved microphone subtitles (see EpisodeTranscript in the schema). Made once
// in a reviewer's browser, then served to everyone who opens the recording.

const sideSchema = z.enum(["left", "right"]);
const taskSchema = z.enum(["translate", "transcribe"]);

export const transcriptSaveSchema = z.object({
  task: taskSchema,
  language: z.string().trim().min(2).max(20),
  model: z.string().trim().min(3).max(100),
  chunks: z
    .array(z.object({ start: z.number().finite().min(0), end: z.number().finite().min(0).nullable(), text: z.string().max(2000) }))
    .max(20_000),
});

export function parseSide(side: string) {
  const r = sideSchema.safeParse(side);
  if (!r.success) throw new HttpError(400, "side must be left or right");
  return r.data;
}

export function parseTask(req: Request) {
  const r = taskSchema.safeParse(new URL(req.url).searchParams.get("task") ?? "translate");
  if (!r.success) throw new HttpError(400, "task must be translate or transcribe");
  return r.data;
}

/** The saved transcript, or null when none has been made yet. */
export async function savedTranscript(collectionId: string, side: string, task: string) {
  const t = await prisma.episodeTranscript.findUnique({
    where: { collectionId_side_task: { collectionId, side, task } },
    select: { task: true, language: true, model: true, chunks: true, updatedAt: true },
  });
  return t ? { ...t, updatedAt: t.updatedAt.toISOString() } : null;
}
