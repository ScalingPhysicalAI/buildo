"use client";

import clsx from "clsx";
import { Star } from "lucide-react";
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
          Reason / feedback
        </label>
        <textarea
          id="review-note"
          className="input min-h-24 text-sm"
          placeholder="e.g. right glove drops out at 0:42; re-record with the cable seated."
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <p className="mt-1 text-xs text-muted">Required to reject or ask for a re-record. {BRAND.ownsCollectorApp ? "The collector sees it in the app when you ask for a re-record." : "Seen by admins only."}</p>
      </div>

      <div>
        <div className="label">Verdict</div>
        <div className="grid grid-cols-3 gap-1.5">
          {DECIDED.map((s) => (
            <button
              key={s}
              disabled={busy}
              onClick={() => save({ status: s, note: note.trim() || null }, DONE_MESSAGE[s] ?? "Saved.")}
              className={clsx(
                "rounded-lg border px-2 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60",
                VERDICT_STYLE[s],
                r.status === s && "ring-2 ring-current"
              )}
            >
              {VERB[s]}
            </button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {note.trim() !== (r.note ?? "") && (
            <Button size="sm" loading={busy} onClick={() => save({ note: note.trim() || null }, "Feedback saved.")}>
              Save feedback only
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
        <div className="label">Data quality (optional)</div>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} disabled={busy} onClick={() => save({ qualityScore: r.qualityScore === n ? null : n }, "Quality saved.")} title={`${n} / 5`}>
              <Star className={clsx("size-6 transition", (r.qualityScore ?? 0) >= n ? "fill-accent text-accent-text" : "text-line-strong hover:text-accent-text")} />
            </button>
          ))}
        </div>
      </div>

      {msg && <p className={clsx("rounded-lg px-3 py-2 text-xs", msg.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>{msg.text}</p>}
      {decided && nextId !== undefined && (
        <Link
          href={nextId ? `/episodes/${nextId}` : "/queue"}
          className="flex h-10 items-center justify-center rounded-[10px] bg-accent text-sm font-semibold text-accent-ink hover:brightness-105"
        >
          {nextId ? "Next in queue →" : "Queue done: back to queue"}
        </Link>
      )}
    </div>
  );
}
