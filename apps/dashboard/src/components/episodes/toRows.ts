import type { PipelineStatus } from "../ui/EpisodeStatus";
import type { EpisodeRow } from "./EpisodesTable";

type Listed = {
  id: string;
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
  videoUrl: string | null;
  user: { id: string; name: string; email: string };
  skill: { name: string; category: string };
  review: { status: EpisodeRow["status"]; assignee: { id: string; name: string } | null } | null;
  annotations: number;
  pipeline: PipelineStatus;
};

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
    assignee: r.review?.assignee ?? null,
    annotations: r.annotations,
  }));
}
