"use client";

import clsx from "clsx";
import { ClipboardCheck, Info, Keyboard, Loader2, Lock, MessageSquareText, RefreshCw, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "@/lib/api";
import { withBase } from "@/lib/base-path";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { PlayerClock, useClock } from "../player/clock";
import { Controls } from "../player/Controls";
import { FrameStore } from "../player/frames";
import { HandsPanel } from "../player/HandsPanel";
import { type GloveTrack, loadGloves, loadVideo } from "../player/loader";
import { Timeline } from "../player/Timeline";
import { type Layout, VideoStage } from "../player/VideoStage";
import { type Annotation, AnnotationsPanel, type ProviderOption } from "./AnnotationsPanel";
import { Button } from "../ui/Button";
import { DetailsPanel } from "./DetailsPanel";
import { ReviewPanel, type ReviewState } from "./ReviewPanel";

interface Props {
  episodeId: string;
  viewer: { id: string; name: string; email: string };
  superAdmin: boolean;
  canAnnotate: boolean;
  canReview: boolean;
  review: ReviewState;
  staff: { id: string; name: string }[];
  initialAnnotations: Annotation[];
  providers: ProviderOption[];
}

type Tab = "annotate" | "review" | "details";

const SHORTCUTS: [string, string][] = [
  ["Space / K", "Play · pause"],
  ["J / L", "Slower · faster"],
  ["← / →", "−5 s · +5 s (Shift: 1 s)"],
  [", / .", "Previous · next frame"],
  ["0–9", "Jump to 0–90 %"],
  ["M", "Add a note at this moment"],
  ["O", "Hand-tracker overlay"],
  ["F", "Fullscreen"],
];

export function EpisodeWorkspace(p: Props) {
  const clock = useMemo(() => new PlayerClock(), []);
  const [manifest, setManifest] = useState<EpisodeManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<{ status: string; error: string | null } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [stores, setStores] = useState<Partial<Record<Side, FrameStore>>>({});
  const [gloves, setGloves] = useState<Partial<Record<Side, GloveTrack | null>>>({});
  const [buffered, setBuffered] = useState(0);
  const [layout, setLayout] = useState<Layout>("left");
  const [overlay, setOverlay] = useState(true);
  const [offsetMs, setOffsetMs] = useState(0);
  const [tab, setTab] = useState<Tab>("annotate");
  const [annotations, setAnnotations] = useState(p.initialAnnotations);
  const [showKeys, setShowKeys] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  // Persist the glove offset per episode in this browser.
  useEffect(() => {
    const v = Number(localStorage.getItem(`looni-offset-${p.episodeId}`));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore a saved preference once
    if (Number.isFinite(v) && v) setOffsetMs(v);
  }, [p.episodeId]);
  useEffect(() => {
    localStorage.setItem(`looni-offset-${p.episodeId}`, String(offsetMs));
  }, [offsetMs, p.episodeId]);

  // 1) decrypt + manifest, 2) stream frames for both cameras, 3) glove tracks.
  useEffect(() => {
    const ac = new AbortController();
    let made: FrameStore[] = [];
    (async () => {
      try {
        const res = await fetch(withBase(`/api/episodes/${p.episodeId}/manifest`), { cache: "no-store", signal: ac.signal });
        if (res.status === 409) {
          // The backend pipeline hasn't finished decrypting this one yet.
          const info = (await res.json()) as { status: string; error: string | null };
          setPreparing(info);
          if (info.status === "PENDING" || info.status === "PROCESSING") setTimeout(() => !ac.signal.aborted && setReloadKey((k) => k + 1), 5000);
          return;
        }
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Couldn't load (${res.status})`);
        const m = (await res.json()) as EpisodeManifest;
        if (ac.signal.aborted) return;
        setPreparing(null);
        setManifest(m);
        const s: Partial<Record<Side, FrameStore>> = {};
        for (const side of ["left", "right"] as Side[]) {
          const v = m.video[side];
          if (v.count) s[side] = new FrameStore(v.timesMs, v.width, v.height);
        }
        made = Object.values(s);
        setStores(s);
        setLayout(s.left ? "left" : s.right ? "right" : "left");
        const end = (side: Side) => {
          const t = m.video[side].timesMs;
          return t.length ? t[t.length - 1] + (t.length > 1 ? (t[t.length - 1] - t[0]) / (t.length - 1) : 0) : 0;
        };
        const gloveEnd = Math.max(m.gloves.left.durationMs, m.gloves.right.durationMs);
        clock.setDuration(Math.max(end("left"), end("right"), gloveEnd, 1000));
        // Playback waits for the slowest visible camera.
        clock.setBufferSource(() => Math.min(...Object.values(s).map((st) => st.bufferedUntilMs()), Infinity));
        const progress = () => {
          setBuffered(Math.min(...Object.values(s).map((st) => st.bufferedUntilMs()), clock.state.durationMs));
          clock.poke();
        };
        const prio = (st: FrameStore) => () => st.indexAt(clock.state.timeMs);
        await Promise.all([
          ...Object.entries(s).map(([side, st]) => loadVideo(p.episodeId, side as Side, st, prio(st), progress, ac.signal)),
          (async () => {
            const [l, r] = await Promise.all([
              m.gloves.left.count ? loadGloves(p.episodeId, "left", ac.signal) : null,
              m.gloves.right.count ? loadGloves(p.episodeId, "right", ac.signal) : null,
            ]);
            if (!ac.signal.aborted) setGloves({ left: l, right: r });
          })(),
        ]);
        if (!Object.keys(s).length) setBuffered(clock.state.durationMs);
      } catch (e) {
        if (!ac.signal.aborted) setError((e as Error).message);
      }
    })();
    return () => {
      ac.abort();
      clock.destroy();
      made.forEach((st) => st.destroy());
    };
  }, [p.episodeId, clock, reloadKey]);

  const detections = useMemo(() => {
    const out = { left: new Map<number, [number, number, number]>(), right: new Map<number, [number, number, number]>() };
    if (manifest) for (const side of ["left", "right"] as Side[]) for (const [i, x, y, s] of manifest.detections[side]) out[side].set(i, [x, y, s]);
    return out;
  }, [manifest]);

  const stepFrame = (dir: 1 | -1) => {
    clock.pause();
    const st = stores[layout === "right" ? "right" : "left"] ?? stores.right;
    if (!st) return clock.seek(clock.state.timeMs + dir * 50);
    const i = Math.min(st.count - 1, Math.max(0, st.indexAt(clock.state.timeMs) + dir));
    clock.seek(st.timesMs[i]);
  };

  const fullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen();
  };

  // Keyboard shortcuts (ignored while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      // Space always drives the player, never "clicks" a focused button or scrolls.
      if (e.key === " " && el.closest("button")) (el.closest("button") as HTMLButtonElement).blur();
      const r = clock.state.rate;
      const steps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5];
      switch (e.key) {
        case " ":
        case "k":
          e.preventDefault();
          clock.toggle();
          break;
        case "j":
          clock.setRate([...steps].reverse().find((s) => s < r) ?? 0.25);
          break;
        case "l":
          clock.setRate(steps.find((s) => s > r) ?? 5);
          break;
        case "ArrowLeft":
          e.preventDefault();
          clock.seek(clock.state.timeMs - (e.shiftKey ? 1000 : 5000));
          break;
        case "ArrowRight":
          e.preventDefault();
          clock.seek(clock.state.timeMs + (e.shiftKey ? 1000 : 5000));
          break;
        case ",":
          stepFrame(-1);
          break;
        case ".":
          stepFrame(1);
          break;
        case "o":
          setOverlay((v) => !v);
          break;
        case "f":
          fullscreen();
          break;
        case "m":
          e.preventDefault();
          setTab("annotate");
          setTimeout(() => document.querySelector<HTMLInputElement>("[data-annotation-input]")?.focus(), 0);
          break;
        case "?":
          setShowKeys((v) => !v);
          break;
        default:
          if (/^[0-9]$/.test(e.key)) clock.seek((Number(e.key) / 10) * clock.state.durationMs);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  });

  const t = useClock(clock, (s) => Math.floor(s.timeMs / 100));
  const activeId = useMemo(() => {
    const now = t * 100;
    const hit = annotations.filter((a) => now >= a.startMs && now <= Math.max(a.endMs, a.startMs + 1500));
    return hit.length ? hit[hit.length - 1].id : null;
  }, [annotations, t]);
  const activeText = annotations.find((a) => a.id === activeId)?.text;

  if (error) {
    return (
      <div className="card flex flex-col items-center px-6 py-16 text-center">
        <ShieldAlert className="mb-3 size-8 text-bad" />
        <div className="font-semibold">Couldn&apos;t open this episode</div>
        <p className="mt-1 max-w-md text-sm text-muted">{error}</p>
      </div>
    );
  }

  if (preparing) {
    return <PreparingState episodeId={p.episodeId} superAdmin={p.superAdmin} status={preparing.status} error={preparing.error} onRetry={() => setReloadKey((k) => k + 1)} />;
  }

  const hasVideo = !!(stores.left || stores.right);
  const watermark = `${p.viewer.email} · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-4">
        <div ref={stageRef} className="overflow-hidden rounded-2xl bg-[#0d0c0a] shadow-card">
          {!manifest ? (
            <div className="flex aspect-[4/3] max-h-[62vh] w-full flex-col items-center justify-center gap-3 text-white/70">
              <Loader2 className="size-7 animate-spin text-accent" />
              <div className="text-sm">Loading decrypted recording…</div>
              <div className="flex items-center gap-1.5 text-xs text-white/40">
                <Lock className="size-3" /> decrypted by the backend pipeline · no keys in this app
              </div>
            </div>
          ) : hasVideo ? (
            <div className="relative">
              <VideoStage clock={clock} stores={stores} layout={layout} overlay={overlay} detections={detections} watermark={watermark} />
              {activeText && (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-6">
                  <span className="max-w-[80%] rounded-lg bg-black/70 px-3 py-1.5 text-center text-sm text-white backdrop-blur">{activeText}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex aspect-[16/6] items-center justify-center text-sm text-white/60">This episode has no camera video. Glove data is below.</div>
          )}
          {manifest && (
            <div className="space-y-2 border-t border-white/5 px-3 pt-2 pb-3">
              <Timeline
                clock={clock}
                bufferedMs={buffered}
                marks={annotations}
                events={manifest.events}
                activeId={activeId}
                onMarkClick={(m) => {
                  clock.seek(m.startMs);
                  setTab("annotate");
                }}
              />
              <Controls
                clock={clock}
                layout={layout}
                setLayout={setLayout}
                hasLeft={!!stores.left}
                hasRight={!!stores.right}
                overlay={overlay}
                setOverlay={setOverlay}
                stepFrame={stepFrame}
                onFullscreen={fullscreen}
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Hand gestures</h2>
          <button className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" onClick={() => setShowKeys((v) => !v)}>
            <Keyboard className="size-3.5" /> Shortcuts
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
        {manifest ? (
          gloves.left !== undefined || gloves.right !== undefined || (!manifest.gloves.left.count && !manifest.gloves.right.count) ? (
            <HandsPanel clock={clock} tracks={gloves} offsetMs={offsetMs} setOffsetMs={setOffsetMs} saved={manifest?.gloves} />
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" /> Loading glove data…
            </div>
          )
        ) : null}
      </div>

      <aside className="card flex max-h-[calc(100dvh-7rem)] min-h-[520px] flex-col overflow-hidden xl:sticky xl:top-6">
        <div className="flex border-b border-line">
          {(
            [
              ["annotate", "Annotations", MessageSquareText],
              ["review", "Verify", ClipboardCheck],
              ["details", "Details", Info],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={clsx(
                "flex flex-1 items-center justify-center gap-1.5 border-b-2 py-3 text-sm font-semibold transition",
                tab === k ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "annotate" && (
            <AnnotationsPanel
              episodeId={p.episodeId}
              clock={clock}
              annotations={annotations}
              setAnnotations={setAnnotations}
              canAnnotate={p.canAnnotate}
              viewerId={p.viewer.id}
              superAdmin={p.superAdmin}
              providers={p.providers}
              activeId={activeId}
            />
          )}
          {tab === "review" && <ReviewPanel episodeId={p.episodeId} initial={p.review} canReview={p.canReview} superAdmin={p.superAdmin} staff={p.staff} />}
          {tab === "details" &&
            (manifest ? (
              <DetailsPanel m={manifest} />
            ) : (
              <div className="p-6 text-sm text-muted">Decrypting…</div>
            ))}
        </div>
      </aside>
    </div>
  );
}

function PreparingState({ episodeId, superAdmin, status, error, onRetry }: { episodeId: string; superAdmin: boolean; status: string; error: string | null; onRetry: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const working = status === "PENDING" || status === "PROCESSING";
  return (
    <div className="card flex flex-col items-center px-6 py-16 text-center">
      {working ? <Loader2 className="mb-3 size-8 animate-spin text-accent" /> : <ShieldAlert className="mb-3 size-8 text-warn" />}
      <div className="font-semibold">
        {working ? "The backend is preparing this recording" : status === "NO_KEY" ? "No device key matches this recording" : "Decryption failed"}
      </div>
      <p className="mt-1 max-w-md text-sm text-muted">
        {working
          ? "It's decrypted once on the server, then it plays here. This page checks again every few seconds."
          : status === "NO_KEY"
            ? "The backend pipeline has no key for the glasses/gloves pair this was recorded with. Add that pair's key to the backend's LOONI_DEVICE_KEYS secret, then retry."
            : (error ?? "Unknown error")}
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
          <RefreshCw className="size-4" /> {working ? "Process now" : "Retry decryption"}
        </Button>
      )}
      {msg && <p className="mt-3 text-xs text-muted">{msg}</p>}
    </div>
  );
}
