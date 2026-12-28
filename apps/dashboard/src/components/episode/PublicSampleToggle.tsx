"use client";

import { Globe } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

/** Super admin: show or hide this Preview recording on the public samples page. */
export function PublicSampleToggle({ episodeId, isPublic }: { episodeId: string; isPublic: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink disabled:opacity-50"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api(`/api/episodes/${episodeId}/public-sample`, { method: "PUT", body: { public: !isPublic } });
            router.refresh();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Globe className="size-4" /> {isPublic ? "Remove from public samples" : "Show on public samples"}
      </button>
      {error && <p className="text-xs text-bad">{error}</p>}
    </div>
  );
}
