import type { ReviewStatus } from "@/lib/review";

import { Badge } from "./Badge";
import { ReviewBadge } from "./ReviewBadge";

export type PipelineStatus = "PENDING" | "PROCESSING" | "READY" | "FAILED" | "NO_KEY";

const PIPELINE: Record<Exclude<PipelineStatus, "READY">, { label: string; tone: "info" | "bad" | "warn" }> = {
  PENDING: { label: "Preparing", tone: "info" },
  PROCESSING: { label: "Preparing", tone: "info" },
  FAILED: { label: "Decrypt failed", tone: "bad" },
  NO_KEY: { label: "No device key", tone: "warn" },
};

/** Until the backend has decrypted an episode, its pipeline state; afterwards, its review state. */
export function EpisodeStatus({ pipeline, review }: { pipeline: PipelineStatus; review: ReviewStatus | null | undefined }) {
  if (pipeline === "READY") return <ReviewBadge status={review} />;
  const p = PIPELINE[pipeline];
  return (
    <Badge tone={p.tone}>
      <span className={`size-1.5 rounded-full bg-current ${pipeline === "PROCESSING" || pipeline === "PENDING" ? "pulse-dot" : ""}`} />
      {p.label}
    </Badge>
  );
}
