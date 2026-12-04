"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/lib/api";

import { Button } from "../ui/Button";

export function ProcessBatchButton({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-3">
      {msg && <span className="text-xs text-muted">{msg}</span>}
      <Button
        variant="primary"
        loading={busy}
        disabled={disabled}
        onClick={async () => {
          setBusy(true);
          setMsg(null);
          try {
            const r = await api<{ results: { status: string }[]; remaining: number }>("/api/pipeline", { method: "POST" });
            const ok = r.results.filter((x) => x.status === "READY").length;
            setMsg(`${r.results.length} processed (${ok} ready) · ${r.remaining} left`);
            router.refresh();
          } catch (e) {
            setMsg((e as Error).message);
          }
          setBusy(false);
        }}
      >
        <RefreshCw className="size-4" /> Process next batch
      </Button>
    </div>
  );
}

export function RetryButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        await api(`/api/episodes/${id}/process`, { method: "POST" }).catch(() => {});
        setBusy(false);
        router.refresh();
      }}
    >
      Retry
    </Button>
  );
}
