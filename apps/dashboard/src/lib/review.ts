export type ReviewStatus = "PENDING" | "APPROVED" | "REJECTED" | "NEEDS_RERECORD";

export const REVIEW_STATUSES: ReviewStatus[] = ["PENDING", "APPROVED", "REJECTED", "NEEDS_RERECORD"];
export const DECIDED: ReviewStatus[] = ["APPROVED", "REJECTED", "NEEDS_RERECORD"];

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  PENDING: "To review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  NEEDS_RERECORD: "Re-record",
};

export const REVIEW_TONE: Record<ReviewStatus, "muted" | "info" | "ok" | "bad" | "warn"> = {
  PENDING: "muted",
  APPROVED: "ok",
  REJECTED: "bad",
  NEEDS_RERECORD: "warn",
};
