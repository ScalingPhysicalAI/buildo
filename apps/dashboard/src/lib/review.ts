export type ReviewStatus = "PENDING" | "IN_REVIEW" | "APPROVED" | "REJECTED" | "NEEDS_RERECORD";

export const REVIEW_STATUSES: ReviewStatus[] = ["PENDING", "IN_REVIEW", "APPROVED", "REJECTED", "NEEDS_RERECORD"];

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  PENDING: "To review",
  IN_REVIEW: "In review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  NEEDS_RERECORD: "Re-record",
};

export const REVIEW_TONE: Record<ReviewStatus, "muted" | "info" | "ok" | "bad" | "warn"> = {
  PENDING: "muted",
  IN_REVIEW: "info",
  APPROVED: "ok",
  REJECTED: "bad",
  NEEDS_RERECORD: "warn",
};
