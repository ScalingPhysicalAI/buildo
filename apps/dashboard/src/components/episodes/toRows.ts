import type { PipelineStatus } from "../ui/EpisodeStatus";
import type { EpisodeRow } from "./EpisodesTable";

type Listed = {
  id: string;
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
  fileName: string | null;
  user: { id: string; name: string; email: string };
  skill: { name: string; category: string };
  review: { status: EpisodeRow["status"]; reviewer: { id: string; name: string } | null } | null;
  pipeline: PipelineStatus;
};

/** The app names Preview-screen recordings preview_<skill>_<time>.zip. */
export const isPreviewFile = (fileName: string | null) => !!fileName?.startsWith("preview_");

export function toRows(rows: Listed[]): EpisodeRow[] {
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    durationSec: r.durationSec,
    sizeBytes: r.sizeBytes,
    pipeline: r.pipeline,
    user: r.user,
    skill: r.skill,
    status: r.review?.status ?? null,
    reviewer: r.review && r.review.status !== "PENDING" ? r.review.reviewer : null,
    preview: isPreviewFile(r.fileName),
  }));
}
