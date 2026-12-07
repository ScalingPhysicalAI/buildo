"use client";

import { Hand, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Side } from "@/server/episode-views";

import { Button } from "../ui/Button";
import type { PlayerClock } from "./clock";
import { type AppCalibration, appCalibration, calibrate, type Calibration, drawHand, FINGER_NAMES, pressures, presentCounts, PRESSURE_COLOR, type View, VIEW0 } from "./hand";
import { type GloveTrack, gloveIndexAt } from "./loader";

// Glove playback in sync with the video: a 3D hand per glove plus finger
// pressure bars. Each device has its own clock. Recordings from app
// versions that check the clocks carry each glove's place on the video
// timeline (manifest gloves[side].video), so they line up on their own and
// the slider only fine-tunes; older ones: glove time = video time - offset,
// lined up by hand (e.g. with a tap at the start).
type Span = { startMs: number; endMs: number } | null | undefined;

/** Glove time (ms from its first sample) shown at video time `videoMs`. */
function gloveTimeAt(videoMs: number, span: Span, durationMs: number, offsetMs: number): number {
  if (!span) return videoMs - offsetMs;
  const rate = durationMs > 0 && span.endMs > span.startMs ? durationMs / (span.endMs - span.startMs) : 1;
  return (videoMs - span.startMs) * rate - offsetMs;
}
export function HandsPanel({
  clock,
  tracks,
  offsetMs,
  setOffsetMs,
  saved,
  focus = false,
}: {
  clock: PlayerClock;
  /** Focus (full-screen) view: shorter hand canvases so they fit under the video. */
  focus?: boolean;
  tracks: Partial<Record<Side, GloveTrack | null>>;
  /** The app's calibration + glove boot id per side, from the manifest. */
  saved?: Partial<Record<Side, { calibration?: AppCalibration | null; bootId?: number | null; durationMs?: number; video?: Span }>>;
  offsetMs: number;
  setOffsetMs: (v: number) => void;
}) {
  const sides = (["left", "right"] as Side[]).filter((s) => tracks[s]);
  const autoSynced = sides.length > 0 && sides.every((s) => !!saved?.[s]?.video);
  const [cals, setCals] = useState<Partial<Record<Side, Calibration>>>({});
  useEffect(() => {
    const next: Partial<Record<Side, Calibration>> = {};
    for (const s of sides) next[s] = appCalibration(tracks[s]!, saved?.[s]?.calibration, saved?.[s]?.bootId) ?? calibrate(tracks[s]!);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- derived once when tracks arrive
    setCals(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks.left, tracks.right]);

  if (!sides.length) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-dashed border-line p-4 text-sm text-muted">
        <Hand className="size-5" /> No glove data in this episode.
      </div>
    );
  }

  return (
    <div>
      <div className={`mb-2 flex flex-wrap items-center gap-3 text-xs text-muted ${focus ? "hidden" : ""}`}>
        <span className="font-semibold tracking-wider uppercase">{autoSynced ? "Glove fine-tune" : "Glove sync offset"}</span>
        <input type="range" className="scrub w-48" min={-5000} max={5000} step={20} value={offsetMs} onChange={(e) => setOffsetMs(Number(e.target.value))} />
        <span className="w-16 font-mono">{offsetMs > 0 ? "+" : ""}{offsetMs} ms</span>
        {offsetMs !== 0 && (
          <button className="text-accent hover:underline" onClick={() => setOffsetMs(0)}>
            reset
          </button>
        )}
        <span>{autoSynced ? "Synced to the video automatically (clock check at start and end)." : "No clock check in this recording: line the gloves up by hand."}</span>
      </div>
      <div className={`grid gap-3 ${sides.length === 2 ? "md:grid-cols-2" : ""}`}>
        {sides.map((s) => (
          <HandCard
            key={s}
            side={s}
            clock={clock}
            track={tracks[s]!}
            cal={cals[s] ?? null}
            offsetMs={offsetMs}
            span={saved?.[s]?.video}
            durationMs={saved?.[s]?.durationMs ?? 0}
            focus={focus}
            onRecalibrate={(i) => setCals((c) => ({ ...c, [s]: calibrate(tracks[s]!, i) }))}
          />
        ))}
      </div>
    </div>
  );
}

function HandCard({
  side,
  clock,
  track,
  cal,
  offsetMs,
  span,
  durationMs,
  onRecalibrate,
  focus,
}: {
  focus: boolean;
  span: Span;
  durationMs: number;
  side: Side;
  clock: PlayerClock;
  track: GloveTrack;
  cal: Calibration | null;
  offsetMs: number;
  onRecalibrate: (index: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const viewRef = useRef<View>({ ...VIEW0 });
  const idxRef = useRef(-1);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const colors = { stage: "", grid: "" };
    const css = () => {
      const st = getComputedStyle(document.documentElement);
      colors.stage = st.getPropertyValue("--stage").trim() || "#f1f0ec";
      colors.grid = st.getPropertyValue("--stage-grid").trim() || "#e1e0d9";
    };
    css();
    const mo = new MutationObserver(() => {
      css();
      render(true);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    let lastIdx = -2;
    const render = (force = false) => {
      const i = gloveIndexAt(track, gloveTimeAt(clock.state.timeMs, span, durationMs, offsetMs));
      idxRef.current = i;
      if (!force && i === lastIdx) return;
      lastIdx = i;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      if (canvas.width !== Math.round(r.width * dpr)) {
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawHand(ctx, r.width, r.height, { track, index: i, cal, handedness: side, view: viewRef.current, stage: colors.stage, grid: colors.grid });
      if (i < 0) {
        ctx.fillStyle = "rgba(127,127,127,.8)";
        ctx.font = "13px system-ui";
        ctx.textAlign = "center";
        ctx.fillText("No glove sample at this time", r.width / 2, 22);
      }
      // Pressure bars + sensor status, updated without React re-renders.
      const p = i >= 0 && cal ? pressures(track, i, cal) : [null, null, null, null, null];
      barsRef.current?.querySelectorAll<HTMLElement>("[data-bar]").forEach((el, f) => {
        el.style.width = `${Math.round((p[f] ?? 0) * 100)}%`;
        el.parentElement!.style.opacity = p[f] === null ? "0.35" : "1";
      });
      if (statusRef.current) {
        const c = i >= 0 ? presentCounts(track, i) : { imu: 0, fsr: 0 };
        statusRef.current.textContent = i >= 0 ? `sample ${i + 1}/${track.count} · ${c.imu}/12 IMU · ${c.fsr}/5 FSR` : "—";
      }
    };
    (canvas as HTMLCanvasElement & { __render?: (f?: boolean) => void }).__render = render;
    const ro = new ResizeObserver(() => render(true));
    ro.observe(canvas);
    const unsub = clock.subscribe(() => render());
    render(true);
    return () => {
      ro.disconnect();
      mo.disconnect();
      unsub();
    };
  }, [clock, track, cal, offsetMs, side, span, durationMs]);

  const rerender = () => (canvasRef.current as HTMLCanvasElement & { __render?: (f?: boolean) => void })?.__render?.(true);

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold capitalize">{side} glove</span>
          <span
            className="rounded-full bg-bg-alt px-2 py-0.5 text-[11px] text-muted"
            title={cal?.fromApp ? "Using the calibration the app had when this was recorded" : "No app calibration saved with this recording: rest pose taken from the first frame"}
          >
            {cal?.fromApp ? "App calibration" : "Auto calibration"}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => idxRef.current >= 0 && onRecalibrate(idxRef.current)} title="Use the current frame as the flat-hand rest pose">
            Set rest pose here
          </Button>
          <button
            className="rounded-md p-1.5 text-muted hover:bg-bg-alt hover:text-ink"
            title="Reset view"
            onClick={() => {
              viewRef.current = { ...VIEW0 };
              rerender();
            }}
          >
            <RotateCcw className="size-3.5" />
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className={`block w-full cursor-grab touch-none active:cursor-grabbing ${focus ? "h-[24vh]" : "h-56"}`}
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, yaw: viewRef.current.yaw, pitch: viewRef.current.pitch };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          viewRef.current = {
            ...viewRef.current,
            yaw: drag.current.yaw - (e.clientX - drag.current.x) * 0.01,
            pitch: Math.min(1.45, Math.max(-1.45, drag.current.pitch + (e.clientY - drag.current.y) * 0.01)),
          };
          rerender();
        }}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => {
          viewRef.current = { ...viewRef.current, dist: Math.min(110, Math.max(18, viewRef.current.dist + e.deltaY * 0.03)) };
          rerender();
        }}
        aria-label={`${side} hand pose`}
      />
      <div ref={barsRef} className="grid grid-cols-5 gap-2 border-t border-line px-3 py-2.5">
        {FINGER_NAMES.map((n) => (
          <div key={n} className="transition-opacity">
            <div className="mb-1 text-[10px] font-semibold tracking-wide text-muted uppercase">{n}</div>
            <div className="h-1.5 overflow-hidden rounded-full bg-bg-alt">
              <div data-bar className="h-full rounded-full" style={{ width: 0, background: PRESSURE_COLOR }} />
            </div>
          </div>
        ))}
      </div>
      <div className="border-t border-line px-3 py-1.5 font-mono text-[10px] text-muted">
        <span ref={statusRef} /> · drag to orbit, scroll to zoom
      </div>
    </div>
  );
}
