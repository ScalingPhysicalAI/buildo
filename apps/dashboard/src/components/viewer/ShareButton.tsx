"use client";

import { Check, Copy, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { withBase } from "@/lib/base-path";
import { fmtClock } from "@/lib/format";

import type { PlayerClock } from "../player/clock";

/**
 * Copies a link to this episode's full-screen viewer, optionally starting at
 * the current moment. The link opens only for signed-in staff who can
 * already see this episode (everyone else gets the sign-in page / 404),
 * and every open is in the audit log. A public sample (`sample`) links to
 * /samples/<id> instead, which opens for anyone, no sign-in.
 */
export function ShareButton({ episodeId, clock, dark = false, sample = false }: { episodeId: string; clock: PlayerClock; dark?: boolean; sample?: boolean }) {
  const [open, setOpen] = useState(false);
  const [atTime, setAtTime] = useState(true);
  const [copied, setCopied] = useState(false);
  const [t, setT] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  // Close on a click outside or Esc.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !boxRef.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const link = () => {
    const url = new URL(withBase(`/${sample ? "samples" : "view"}/${episodeId}`), window.location.origin);
    if (atTime && t > 0) url.searchParams.set("t", (t / 1000).toFixed(1));
    return url.toString();
  };
  return (
    <div ref={boxRef} className="relative">
      <button
        className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition ${dark ? "text-white/85 hover:bg-white/10" : "border border-line bg-surface text-ink hover:bg-bg-alt"}`}
        onClick={() => {
          setT(clock.state.timeMs);
          setCopied(false);
          setOpen((o) => !o);
        }}
        title="Share a link to the full-screen viewer"
      >
        <Link2 className="size-3.5" /> Share
      </button>
      {open && (
        // In the player bar (dark) it opens upwards, over the video: below it the
        // player's rounded box would clip it.
        <div
          className={`absolute right-0 z-50 w-80 rounded-xl border border-line bg-surface p-3 text-ink shadow-2xl ${dark ? "bottom-full mb-2" : "top-full mt-2"}`}
        >
          <div className="text-sm font-semibold">Link to the full-screen viewer</div>
          <p className="mt-0.5 text-xs text-muted">
            {sample
              ? "A public sample: anyone with this link can watch it, no sign-in needed. It stays open while it is one of the latest samples."
              : "Opens for signed-in staff who already have access to this episode. Every open is logged."}
          </p>
          <label className="mt-2.5 flex items-center gap-2 text-xs">
            <input type="checkbox" checked={atTime} onChange={(e) => setAtTime(e.target.checked)} />
            Start at {fmtClock(t)}
          </label>
          <div className="mt-2 flex gap-1.5">
            <input readOnly className="input min-w-0 flex-1 py-1.5 font-mono text-[11px]" value={typeof window === "undefined" ? "" : link()} onFocus={(e) => e.target.select()} />
            <button
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-semibold text-accent-ink"
              onClick={async () => {
                await navigator.clipboard.writeText(link()).catch(() => undefined);
                setCopied(true);
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
