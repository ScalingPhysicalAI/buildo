import "server-only";

import type { ArtifactManifest, GloveCalibration, Side } from "@looni/episode";

export type { Side };

/** What the player receives: the pipeline's manifest plus who/what it is. */
export type EpisodeManifest = Omit<ArtifactManifest, "video" | "gloves"> & {
  id: string;
  collector: { id: string; name: string; email: string };
  skill: EpisodeSkill;
  createdAt: string;
  sizeBytes: number | null;
  video: Record<Side, { count: number; width: number; height: number; timesMs: number[] }>;
  /** parts = how many glove files the track is split into (long recordings). */
  gloves: Record<
    Side,
    {
      count: number;
      durationMs: number;
      parts: number;
      bootId?: number | null;
      calibration?: GloveCalibration | null;
      /** Glove start/end on the video timeline, from the app's clock checks (null: line up by hand). */
      video?: { startMs: number; endMs: number } | null;
    }
  >;
  /** The glasses' microphone per side, when the recording has one. */
  audio?: Partial<Record<Side, { rate: number; startMs: number; durationMs: number }>>;
};

/** What the episode was recorded for: the app group (e.g. Hospital), the skill and its instructions. */
export interface EpisodeSkill {
  slug: string;
  name: string;
  category: string;
  summary?: string;
  instructions?: string;
  group?: { key: string; title: string } | null;
}

interface Base {
  id: string;
  user: { id: string; name: string; email: string };
  skill: EpisodeSkill;
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
}

export function toEpisodeManifest(base: Base, m: ArtifactManifest): EpisodeManifest {
  const strip = <T extends { chunks?: string[]; file?: string | null; files?: string[] }>(v: T) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { chunks, file, files, ...rest } = v;
    return rest;
  };
  const gloves = (g: ArtifactManifest["gloves"]["left"]) => ({ ...strip(g), parts: g.files?.length ?? (g.file ? 1 : 0) });
  return {
    ...m,
    durationSec: base.durationSec ?? m.durationSec,
    id: base.id,
    collector: base.user,
    skill: base.skill,
    createdAt: base.createdAt.toISOString(),
    sizeBytes: base.sizeBytes,
    video: { left: strip(m.video.left), right: strip(m.video.right) },
    gloves: { left: gloves(m.gloves.left), right: gloves(m.gloves.right) },
    audio: m.audio
      ? Object.fromEntries(Object.entries(m.audio).map(([side, a]) => [side, { rate: a.rate, startMs: a.startMs, durationMs: a.durationMs }]))
      : undefined,
  } as EpisodeManifest;
}
