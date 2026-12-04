"use client";

import clsx from "clsx";
import { Star } from "lucide-react";
import { useState } from "react";

import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { REVIEW_LABEL, REVIEW_STATUSES, type ReviewStatus } from "@/lib/review";

import { Button } from "../ui/Button";
import { ReviewBadge } from "../ui/ReviewBadge";

export interface ReviewState {
  status: ReviewStatus;
  note: string | null;
  qualityScore: number | null;
  assigneeId: string | null;
  reviewer: { name: string } | null;
  reviewedAt: string | null;
}

const ACTIVE: Record<ReviewStatus, string> = {
  PENDING: "border-line-strong bg-bg-alt",
  IN_REVIEW: "border-info bg-info-soft text-info",
  APPROVED: "border-ok bg-ok-soft text-ok",
  REJECTED: "border-bad bg-bad-soft text-bad",
  NEEDS_RERECORD: "border-warn bg-warn-soft text-warn",
};

export function ReviewPanel({
  episodeId,
  initial,
  canReview,
  superAdmin,
  staff,
}: {
  episodeId: string;
  initial: ReviewState;
  canReview: boolean;
  superAdmin: boolean;
  staff: { id: string; name: string }[];
}) {
  const [r, setR] = useState(initial);
  const [note, setNote] = useState(initial.note ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const patch = async (body: Record<string, unknown>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const u = await api<ReviewState & { reviewedAt: string | null }>(`/api/episodes/${episodeId}/review`, { method: "PATCH", body });
      setR((x) => ({ ...x, ...u, reviewer: body.status && ["APPROVED", "REJECTED", "NEEDS_RERECORD"].includes(String(body.status)) ? { name: "you" } : x.reviewer }));
      setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };

  return (
    <div className="space-y-5 p-4">
      <div className="flex items-center justify-between">
        <ReviewBadge status={r.status} />
        {r.reviewedAt && (
          <span className="text-xs text-muted">
            decided by {r.reviewer?.name ?? "—"} · {fmtDate(r.reviewedAt)}
          </span>
        )}
      </div>

      <div>
        <div className="label">Verdict</div>
        <div className="grid grid-cols-2 gap-1.5">
          {REVIEW_STATUSES.map((s) => (
            <button
              key={s}
              disabled={!canReview || busy}
              onClick={() => patch({ status: s, note: note || null }, `Marked ${REVIEW_LABEL[s].toLowerCase()}.`)}
              className={clsx(
                "rounded-lg border px-2 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60",
                r.status === s ? ACTIVE[s] : "border-line hover:border-accent",
                s === "PENDING" && "col-span-2"
              )}
            >
              {REVIEW_LABEL[s]}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="label">Data quality</div>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} disabled={!canReview || busy} onClick={() => patch({ qualityScore: r.qualityScore === n ? null : n }, "Quality saved.")} title={`${n} / 5`}>
              <Star className={clsx("size-6 transition", (r.qualityScore ?? 0) >= n ? "fill-accent text-accent" : "text-line-strong hover:text-accent")} />
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="label" htmlFor="review-note">
          Feedback for the collector / team
        </label>
        <textarea
          id="review-note"
          className="input min-h-24 text-sm"
          placeholder="e.g. right glove drops out at 0:42; re-record with the cable seated."
          value={note}
          disabled={!canReview}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        {canReview && (
          <Button size="sm" className="mt-2" loading={busy} disabled={note === (r.note ?? "")} onClick={() => patch({ note: note || null }, "Note saved.")}>
            Save note
          </Button>
        )}
      </div>

      {superAdmin && (
        <div>
          <label className="label" htmlFor="assignee">
            Allotted to
          </label>
          <select id="assignee" className="input text-sm" value={r.assigneeId ?? ""} disabled={busy} onChange={(e) => patch({ assigneeId: e.target.value || null }, "Reviewer updated.")}>
            <option value="">Nobody</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {!canReview && <p className="text-xs text-muted">You can watch and annotate this episode, but a super admin hasn&apos;t given you review rights.</p>}
      {msg && <p className={clsx("rounded-lg px-3 py-2 text-xs", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p>}
    </div>
  );
}
