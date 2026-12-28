"use client";

import clsx from "clsx";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";
import { When } from "@/components/ui/When";
import { BRAND } from "@/lib/brand";
import { DECIDED, type ReviewStatus } from "@/lib/review";

import { Button } from "../ui/Button";
import { ReviewBadge } from "../ui/ReviewBadge";

export interface ReviewState {
  status: ReviewStatus;
  note: string | null;
  qualityScore: number | null;
  reviewer: { name: string } | null;
  reviewedAt: string | null;
}

const VERDICT_STYLE: Record<ReviewStatus, string> = {
  PENDING: "border-line hover:border-accent",
  APPROVED: "border-ok text-ok hover:bg-ok-soft",
  REJECTED: "border-bad text-bad hover:bg-bad-soft",
  NEEDS_RERECORD: "border-warn text-warn hover:bg-warn-soft",
};

const VERB: Record<ReviewStatus, string> = { PENDING: "To review", APPROVED: "Approve", REJECTED: "Reject", NEEDS_RERECORD: "Re-record" };

// One flow: write feedback (required to reject / ask for a re-record), then
// pick a verdict. The verdict saves the feedback with it.
const DONE_MESSAGE: Partial<Record<ReviewStatus, string>> = { APPROVED: "Approved.", REJECTED: "Rejected.", NEEDS_RERECORD: "Re-record requested." };

export function ReviewPanel({ episodeId, initial, nextId }: { episodeId: string; initial: ReviewState; nextId?: string | null }) {
  const router = useRouter();
  const [r, setR] = useState(initial);
  const [note, setNote] = useState(initial.note ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const decided = DECIDED.includes(r.status);

  const save = async (body: Record<string, unknown>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const u = await api<ReviewState>(`/api/episodes/${episodeId}/review`, { method: "PATCH", body });
      setR(u);
      setNote(u.note ?? "");
      setMsg({ ok: true, text: okText });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    setBusy(false);
  };

  return (
    <div className="space-y-5 p-4">
      <div className="flex items-center justify-between">
        <ReviewBadge status={r.status} />
        {decided && r.reviewedAt && (
          <span className="text-xs text-muted">
            by {r.reviewer?.name ?? "—"} · <When at={r.reviewedAt} />
          </span>
        )}
      </div>

      <div>
        <label className="label" htmlFor="review-note">
          Reason
        </label>
        <textarea
          id="review-note"
          className="input min-h-24 text-sm"
          placeholder="What's wrong, and when"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <p className="mt-1 text-xs text-muted">Needed to reject or re-record{BRAND.ownsCollectorApp ? ". The collector sees it." : "."}</p>
      </div>

      <div>
        <div className="label">Verdict</div>
        <div className="grid grid-cols-3 gap-1.5">
          {DECIDED.map((s) => (
            <button
              key={s}
              disabled={busy || (s !== "APPROVED" && !note.trim())}
              onClick={() => save({ status: s, note: note.trim() || null }, DONE_MESSAGE[s] ?? "Saved.")}
              className={clsx(
                "rounded-[var(--r-2)] border px-2 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                VERDICT_STYLE[s],
                r.status === s && "border-current"
              )}
            >
              {VERB[s]}
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {note.trim() !== (r.note ?? "") && (
            <Button size="sm" loading={busy} onClick={() => save({ note: note.trim() || null }, "Feedback saved.")}>
              Save reason
            </Button>
          )}
          {decided && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ status: "PENDING" }, "Moved back to review.")}>
              Undo verdict
            </Button>
          )}
        </div>
      </div>

      <div>
        <div className="label">Quality</div>
        <div className="inline-flex rounded-[var(--r-2)] border border-line p-px font-mono text-[12px]" role="group" aria-label="Quality, 1 to 5">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              disabled={busy}
              aria-pressed={r.qualityScore === n}
              onClick={() => save({ qualityScore: r.qualityScore === n ? null : n }, "Quality saved.")}
              className={clsx("w-8 rounded-[var(--r-1)] py-1 transition-colors", r.qualityScore === n ? "bg-accent text-accent-ink" : "text-muted hover:bg-bg-alt hover:text-ink")}
            >
              {n}
            </button>
          ))}
        </div>
      </div>

      {msg && <p className={clsx("rounded-[var(--r-2)] px-3 py-2 text-xs", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p>}
      {decided && nextId !== undefined && (
        <Link
          href={nextId ? `/episodes/${nextId}` : "/queue"}
          className="flex h-9 items-center justify-center rounded-[var(--r-2)] bg-accent text-sm font-medium text-accent-ink"
        >
          {nextId ? "Next in queue" : "Back to queue"}
        </Link>
      )}
    </div>
  );
}
