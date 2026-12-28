"use client";

import clsx from "clsx";
import { Keyboard, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";

import { useCaptureGuard } from "../player/capture-guard";
import { SHORTCUTS, usePlayerKeys } from "../player/keys";
import { type EpisodePlayer, useEpisodePlayer } from "../player/useEpisodePlayer";
import { type Layout, VideoStage } from "../player/VideoStage";
import { Button } from "../ui/Button";
import { useGloveSides } from "../viewer/gloves";
import { DenseViewer, PlayerBar, SensorPanels, type ViewState } from "../viewer/SensorViewer";
import { ShareButton } from "../viewer/ShareButton";
import { DetailsPanel } from "./DetailsPanel";
import { ReviewPanel, type ReviewState } from "./ReviewPanel";

interface Props {
  episodeId: string;
  viewer: { id: string; name: string; email: string };
  superAdmin: boolean;
  review: ReviewState;
  /** Admins: the next episode waiting in their queue (null = none left). */
  nextId?: string | null;
  /** Super admins on a prepared Preview recording: the Share menu can make it a public sample. */
  publicSample?: { isPublic: boolean };
}

type Tab = "review" | "details";

export function EpisodeWorkspace(p: Props) {
  const player = useEpisodePlayer(p.episodeId);
  const { clock, manifest, stores, error, preparing } = player;
  const gloves = useGloveSides(player);
  const [layout, setLayout] = useState<Layout>("left");
  const [overlay, setOverlay] = useState(true);
  const [tab, setTab] = useState<Tab>("review");
  const [showKeys, setShowKeys] = useState(false);
  // Full screen = the dense viewer: every stream of the episode on one screen.
  const focusRef = useRef<HTMLDivElement>(null);
  const [isFull, setIsFull] = useState(false);

  // Start on whichever camera has video (both, once in full screen).
  const hasLeft = !!stores.left;
  const hasRight = !!stores.right;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pick a layout once the cameras are known
    setLayout(hasLeft ? "left" : hasRight ? "right" : "left");
  }, [hasLeft, hasRight]);

  const stepFrame = (dir: 1 | -1) => {
    clock.pause();
    const st = stores[layout === "right" ? "right" : "left"] ?? stores.right;
    if (!st) return clock.seek(clock.state.timeMs + dir * 50);
    const i = Math.min(st.count - 1, Math.max(0, st.indexAt(clock.state.timeMs) + dir));
    clock.seek(st.timesMs[i]);
  };

  const fullscreen = () => {
    const el = focusRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen();
  };
  // Show both cameras while in full screen; put the old layout back after.
  const layoutBeforeFull = useRef<Layout | null>(null);
  useEffect(() => {
    const onChange = () => {
      const full = document.fullscreenElement === focusRef.current && !!focusRef.current;
      setIsFull(full);
      if (full) {
        layoutBeforeFull.current = layout;
        if (hasLeft && hasRight) setLayout("both");
      } else if (layoutBeforeFull.current) {
        setLayout(layoutBeforeFull.current);
        layoutBeforeFull.current = null;
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [layout, hasLeft, hasRight]);

  usePlayerKeys(clock, { stepFrame, toggleOverlay: () => setOverlay((v) => !v), fullscreen, toggleHelp: () => setShowKeys((v) => !v) });
  useCaptureGuard(clock);

  if (error) {
    return (
      <div className="card border-l-[3px] border-l-bad px-6 py-12">
        <div className="text-sm font-medium">Couldn&apos;t open this episode</div>
        <p className="mt-1 max-w-md text-sm text-muted">{error}</p>
      </div>
    );
  }

  if (preparing) {
    return <PreparingState episodeId={p.episodeId} superAdmin={p.superAdmin} status={preparing.status} error={preparing.error} progress={preparing.progress ?? null} onRetry={player.reload} />;
  }

  const hasVideo = hasLeft || hasRight;
  const watermark = `${p.viewer.email} · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const view: ViewState = { layout, setLayout, overlay, setOverlay, stepFrame, onFullscreen: fullscreen, watermark };
  // Keyed by the public state, so the menu restarts when the page's own toggle changes it.
  const share = <ShareButton key={String(p.publicSample?.isPublic)} episodeId={p.episodeId} clock={clock} dark publicSample={p.publicSample} />;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-4">
        {/* Full screen: the dense viewer. Otherwise the player, then every sensor panel below it. */}
        <div ref={focusRef} data-protected className={isFull ? "h-screen" : "rounded-[var(--r-2)]"}>
          {isFull ? (
            <DenseViewer p={player} v={view} gloves={gloves} barExtra={share} />
          ) : (
            <div className="overflow-hidden rounded-[var(--r-2)] border border-line bg-stage">
              {!manifest ? (
                <div className="flex aspect-[4/3] max-h-[62vh] w-full items-center justify-center gap-2 text-sm text-white/70">
                  <Loader2 className="size-4 animate-spin" /> Loading…
                </div>
              ) : hasVideo ? (
                <VideoStage clock={clock} stores={stores} layout={layout} overlay={overlay} detections={player.detections} watermark={watermark} />
              ) : (
                <div className="flex aspect-[16/6] items-center justify-center text-sm text-white/60">No camera video</div>
              )}
              {manifest && (
                <div className="border-t border-white/5">
                  <PlayerBar p={player} v={view} extra={share} />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold">Sensor data</h2>
          {manifest && <GloveSync player={player} />}
          <button className="ml-auto inline-flex items-center gap-1 text-xs text-muted hover:text-ink" onClick={() => setShowKeys((v) => !v)} aria-expanded={showKeys}>
            <Keyboard className="size-3.5" strokeWidth={1.5} /> Shortcuts
          </button>
        </div>
        {showKeys && (
          <div className="card grid grid-cols-2 gap-x-6 gap-y-1.5 p-4 text-sm sm:grid-cols-4">
            {SHORTCUTS.map(([k, v]) => (
              <div key={k}>
                <span className="kbd">{k}</span> <span className="text-muted">{v}</span>
              </div>
            ))}
          </div>
        )}
        {manifest && !isFull && (
          <div data-protected>
            <SensorPanels p={player} gloves={gloves} />
          </div>
        )}
      </div>

      <aside className="card flex max-h-[calc(100dvh-7rem)] min-h-[520px] flex-col overflow-hidden xl:sticky xl:top-6">
        <div className="flex border-b border-line">
          {(
            [
              ["review", "Review"],
              ["details", "Details"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={clsx(
                "flex-1 border-b-2 py-2.5 text-[13px] font-medium transition-colors",
                tab === k ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "review" && <ReviewPanel episodeId={p.episodeId} initial={p.review} nextId={p.nextId} />}
          {tab === "details" &&
            (manifest ? (
              <DetailsPanel m={manifest} />
            ) : (
              <div className="p-6 text-sm text-muted">Loading…</div>
            ))}
        </div>
      </aside>
    </div>
  );
}

/**
 * Glove ↔ video alignment. Recordings with clock checks line up on their own
 * (the slider only fine-tunes); older ones are lined up by hand here.
 */
function GloveSync({ player }: { player: EpisodePlayer }) {
  const m = player.manifest!;
  const sides = (["left", "right"] as const).filter((s) => m.gloves[s].count);
  if (!sides.length) return null;
  const auto = sides.every((s) => !!m.gloves[s].video);
  const { offsetMs, setOffsetMs } = player;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <span className="label mb-0">Glove offset</span>
      <span className="font-mono text-[10px] text-faint">{auto ? "AUTO" : "MANUAL"}</span>
      <input type="range" aria-label="Glove offset" className="scrub w-40" min={-5000} max={5000} step={20} value={offsetMs} onChange={(e) => setOffsetMs(Number(e.target.value))} />
      <span className="w-14 font-mono">
        {offsetMs > 0 ? "+" : ""}
        {offsetMs} ms
      </span>
      {offsetMs !== 0 && (
        <button className="text-accent-text hover:underline" onClick={() => setOffsetMs(0)}>
          reset
        </button>
      )}
    </div>
  );
}

function PreparingState({
  episodeId,
  superAdmin,
  status,
  error,
  progress,
  onRetry,
}: {
  episodeId: string;
  superAdmin: boolean;
  status: string;
  error: string | null;
  progress: number | null;
  onRetry: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const working = status === "PENDING" || status === "PROCESSING";
  return (
    <div className="card px-6 py-12">
      <div className="flex items-center gap-2 text-sm font-medium">
        {working && <Loader2 className="size-4 animate-spin text-accent-text" />}
        {working
          ? `Processing${progress && progress > 0 && progress < 1 ? ` · ${Math.round(progress * 100)}%` : ""}`
          : status === "NO_KEY" ? "No device key for this recording" : "Processing failed"}
      </div>
      <p className="mt-1 max-w-md text-sm text-muted">
        {working ? "Long recordings take a few minutes." : status === "NO_KEY" ? "The server has no key for this glasses and gloves pair." : (error ?? "Unknown error")}
      </p>
      {superAdmin && (
        <Button
          className="mt-5"
          variant="primary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            try {
              const r = await api<{ status?: string; error?: string }>(`/api/episodes/${episodeId}/process`, { method: "POST" });
              setMsg(r.status === "READY" ? "Done." : `Pipeline: ${r.status}${r.error ? ` (${r.error})` : ""}`);
              onRetry();
            } catch (e) {
              setMsg((e as Error).message);
            }
            setBusy(false);
          }}
        >
          <RefreshCw className="size-4" /> {working ? "Process now" : "Retry"}
        </Button>
      )}
      {msg && <p className="mt-3 text-xs text-muted">{msg}</p>}
    </div>
  );
}
