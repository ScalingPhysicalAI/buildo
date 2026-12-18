"use client";

import { ClipboardCheck, Loader2, Maximize, Minimize, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { BRAND } from "@/lib/brand";

import { BackLink } from "../nav/BackLink";

import { useCaptureGuard } from "../player/capture-guard";
import { usePlayerKeys } from "../player/keys";
import { useEpisodePlayer } from "../player/useEpisodePlayer";
import type { Layout } from "../player/VideoStage";
import { useGloveSides } from "./gloves";
import { DenseViewer, type ViewState } from "./SensorViewer";
import { ShareButton } from "./ShareButton";

/**
 * The full-viewport viewer behind a shared link: /view/<id>?t=... for signed-in
 * staff, or /samples/<id>?t=... for a public sample (`viewer` null: no sign-in,
 * data from /api/samples, nothing that leads into the staff pages).
 */
export function ViewerApp({
  episodeId,
  startAtMs,
  viewer,
  visitCode,
  title,
  subtitle,
  publicSample,
}: {
  episodeId: string;
  startAtMs: number;
  viewer: { email: string } | null;
  /** Public samples: this visit's code (also in the audit log), shown in the watermark so a leak can be traced. */
  visitCode?: string;
  title: string;
  subtitle: React.ReactNode;
  /** Super admins on a prepared Preview recording: the Share menu can make it a public sample. */
  publicSample?: { isPublic: boolean };
}) {
  const sample = !viewer;
  const player = useEpisodePlayer(episodeId, startAtMs, sample ? `/api/samples/${episodeId}` : undefined);
  const gloves = useGloveSides(player);
  const { clock, stores } = player;
  const [layout, setLayout] = useState<Layout>("both");
  const [overlay, setOverlay] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const [isFull, setIsFull] = useState(false);

  const hasLeft = !!stores.left;
  const hasRight = !!stores.right;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pick a layout once the cameras are known
    setLayout(hasLeft && hasRight ? "both" : hasLeft ? "left" : "right");
  }, [hasLeft, hasRight]);
  useEffect(() => {
    const onChange = () => setIsFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen();
  };
  const stepFrame = (dir: 1 | -1) => {
    clock.pause();
    const st = stores[layout === "right" ? "right" : "left"] ?? stores.right;
    if (!st) return clock.seek(clock.state.timeMs + dir * 50);
    const i = Math.min(st.count - 1, Math.max(0, st.indexAt(clock.state.timeMs) + dir));
    clock.seek(st.timesMs[i]);
  };
  usePlayerKeys(clock, { stepFrame, toggleOverlay: () => setOverlay((v) => !v), fullscreen });
  useCaptureGuard(clock);

  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const watermark = viewer ? `${viewer.email} · ${stamp}` : `${BRAND.name} · sample · ${visitCode ?? "—"} · ${stamp}`;
  const v: ViewState = { layout, setLayout, overlay, setOverlay, stepFrame, onFullscreen: fullscreen, watermark };

  const header = (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface-2 px-3 py-2">
      {sample ? (
        <BackLink href="/samples" label="Samples" iconClassName="size-3.5" className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" />
      ) : (
        <BackLink href="/episodes" label="Episodes" iconClassName="size-3.5" className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" />
      )}
      <div className="font-display text-sm tracking-[0.18em] text-accent-text uppercase">
        {BRAND.name} · {sample ? "Sample" : "Viewer"}
      </div>
      <div className="min-w-0">
        <span className="font-display text-lg leading-none tracking-wide uppercase">{title}</span>
        <span className="ml-2 text-xs text-muted">{subtitle}</span>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        {!sample && (
          <Link
            href={`/episodes/${episodeId}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-xs font-semibold hover:bg-bg-alt"
            title="Review this episode and see its details"
          >
            <ClipboardCheck className="size-3.5" /> Review &amp; details
          </Link>
        )}
        <ShareButton episodeId={episodeId} clock={clock} sample={sample} publicSample={publicSample} />
        <button className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-xs font-semibold hover:bg-bg-alt" onClick={fullscreen} title="Full screen (F)">
          {isFull ? <Minimize className="size-3.5" /> : <Maximize className="size-3.5" />} {isFull ? "Exit full screen" : "Full screen"}
        </button>
      </div>
    </header>
  );

  if (player.error || player.preparing) {
    const working = player.preparing && (player.preparing.status === "PENDING" || player.preparing.status === "PROCESSING");
    return (
      <div className="flex h-dvh flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          {working ? <Loader2 className="size-7 animate-spin text-accent-text" /> : <ShieldAlert className="size-7 text-warn" />}
          <div className="font-semibold">{working ? "The backend is still preparing this recording" : "This recording can't be shown"}</div>
          <p className="max-w-md text-sm text-muted">{player.error ?? (working ? "This page checks again every few seconds." : (player.preparing?.error ?? player.preparing?.status))}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} data-protected className="h-dvh">
      {!player.manifest ? (
        <div className="flex h-full flex-col">
          {header}
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted">
            <Loader2 className="size-5 animate-spin text-accent-text" /> {sample ? "Loading recording…" : "Loading decrypted recording…"}
          </div>
        </div>
      ) : (
        <DenseViewer p={player} v={v} gloves={gloves} header={header} />
      )}
    </div>
  );
}
