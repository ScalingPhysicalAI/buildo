"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Button } from "../ui/Button";

/** Deletes a bad recording's data (with a reason, which goes in the audit log). */
export function DeleteEpisode({ episodeId, backHref }: { episodeId: string; backHref: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button className="inline-flex items-center gap-1.5 text-sm font-medium text-bad hover:underline" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" /> Delete episode…
      </button>
    );
  }
  return (
    <div className="card w-full max-w-md space-y-2 p-4">
      <p className="text-sm">
        Deletes this recording&apos;s video and glove data from storage for good, and the episode leaves every list. The deletion and your reason are
        kept in the audit log, and the collector can record the skill again. Why is it being deleted?
      </p>
      <textarea className="input min-h-[70px] w-full" value={reason} maxLength={500} placeholder="e.g. hands out of frame the whole time" onChange={(e) => setReason(e.target.value)} />
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <Button
          variant="danger"
          loading={busy}
          disabled={reason.trim().length < 3}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await api(`/api/episodes/${episodeId}`, { method: "DELETE", body: { reason } });
              router.push(backHref);
              router.refresh();
            } catch (err) {
              setError(err instanceof Error ? err.message : "Delete failed");
              setBusy(false);
            }
          }}
        >
          Delete for good
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
