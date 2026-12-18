"use client";

import { Check, Copy, Globe, Link2, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";

import { withBase } from "@/lib/base-path";
import { fmtClock } from "@/lib/format";

import type { PlayerClock } from "../player/clock";

/**
 * Copies a link to this episode's full-screen viewer, optionally starting at
 * the current moment. The link opens only for signed-in staff who can
 * already see this episode (everyone else gets the sign-in page / 404),
 * and every open is in the audit log. A public sample (`sample`) links to
 * /samples/<id> instead, which opens for anyone, no sign-in.
 *
 * `publicSample` (super admins, on a prepared Preview recording): also offers
 * showing it on this dashboard's public samples page, with its public link.
 */
export function ShareButton({
  episodeId,
  clock,
  dark = false,
  sample = false,
  publicSample,
}: {
  episodeId: string;
  clock: PlayerClock;
  dark?: boolean;
  sample?: boolean;
  publicSample?: { isPublic: boolean };
}) {
  const router = useRouter();
  const [isPublic, setIsPublic] = useState(publicSample?.isPublic ?? false);
  const [busy, setBusy] = useState(false);
  const [pubError, setPubError] = useState<string | null>(null);
  const [pubCopied, setPubCopied] = useState(false);
  const publicLink = () => new URL(withBase(`/samples/${episodeId}`), window.location.origin).toString();
  const togglePublic = async () => {
    setBusy(true);
    setPubError(null);
    try {
      await api(`/api/episodes/${episodeId}/public-sample`, { method: "PUT", body: { public: !isPublic } });
      setIsPublic(!isPublic);
      setPubCopied(false);
      router.refresh();
    } catch (e) {
      setPubError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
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
            <input readOnly className="input min-w-0 flex-1 py-1.5 font-mono text-[11px]" value={link()} onFocus={(e) => e.target.select()} />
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
          {publicSample && (
            <div className="mt-3 border-t border-line pt-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-semibold">Public samples page</div>
                {isPublic && <span className="rounded bg-info-soft px-1.5 py-0.5 text-[11px] font-semibold text-info">Public</span>}
              </div>
              <p className="mt-0.5 text-xs text-muted">
                {isPublic
                  ? "Anyone can watch this recording on the public samples page, no sign-in needed (up to 5 newest picks are shown)."
                  : "Only signed-in staff can watch it. Make it public to show it on the samples page, where anyone can watch it without signing in."}
              </p>
              {isPublic && (
                <div className="mt-2 flex gap-1.5">
                  <input readOnly className="input min-w-0 flex-1 py-1.5 font-mono text-[11px]" value={publicLink()} onFocus={(e) => e.target.select()} aria-label="Public link" />
                  <button
                    className="inline-flex items-center gap-1 rounded-lg border border-line-strong px-2.5 text-xs font-semibold"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(publicLink()).catch(() => undefined);
                      setPubCopied(true);
                    }}
                  >
                    {pubCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {pubCopied ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
              <button
                className={`mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60 ${isPublic ? "border border-line-strong text-ink hover:bg-bg-alt" : "bg-accent text-accent-ink"}`}
                onClick={togglePublic}
                disabled={busy}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Globe className="size-3.5" />} {isPublic ? "Make private again" : "Make public"}
              </button>
              {pubError && <p className="mt-1.5 text-xs text-bad">{pubError}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
