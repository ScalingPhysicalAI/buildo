import "server-only";

import type { ArtifactManifest, GloveCalibration, Side } from "@looni/episode";

export type { Side };

/** What the player receives: the pipeline's manifest plus who/what it is. */
export type EpisodeManifest = Omit<ArtifactManifest, "video" | "gloves"> & {
  id: string;
  collector: { id: string; name: string; email: string };
  skill: { slug: string; name: string; category: string };
  createdAt: string;
  sizeBytes: number | null;
  video: Record<Side, { count: number; width: number; height: number; timesMs: number[] }>;
  gloves: Record<Side, { count: number; durationMs: number; bootId?: number | null; calibration?: GloveCalibration | null }>;
};

interface Base {
  id: string;
  user: { id: string; name: string; email: string };
  skill: { slug: string; name: string; category: string };
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
}

export function toEpisodeManifest(base: Base, m: ArtifactManifest): EpisodeManifest {
  const strip = <T extends { chunks?: string[]; file?: string | null }>(v: T) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { chunks, file, ...rest } = v;
    return rest;
  };
  return {
    ...m,
    durationSec: base.durationSec ?? m.durationSec,
    id: base.id,
    collector: base.user,
    skill: base.skill,
    createdAt: base.createdAt.toISOString(),
    sizeBytes: base.sizeBytes,
    video: { left: strip(m.video.left), right: strip(m.video.right) },
    gloves: { left: strip(m.gloves.left), right: strip(m.gloves.right) },
  } as EpisodeManifest;
}
