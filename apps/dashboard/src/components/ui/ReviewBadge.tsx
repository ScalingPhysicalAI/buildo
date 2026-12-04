import { REVIEW_LABEL, REVIEW_TONE, type ReviewStatus } from "@/lib/review";

import { Badge } from "./Badge";

export function ReviewBadge({ status }: { status: ReviewStatus | null | undefined }) {
  const s = status ?? "PENDING";
  return (
    <Badge tone={REVIEW_TONE[s]}>
      <span className="size-1.5 rounded-full bg-current" />
      {REVIEW_LABEL[s]}
    </Badge>
  );
}
