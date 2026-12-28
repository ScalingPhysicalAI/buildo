"use client";

import clsx from "clsx";
import { ChevronLeft, ChevronRight, Crosshair, Maximize, Pause, Play, Repeat, Rewind, FastForward } from "lucide-react";
import { useState } from "react";

import { fmtClock } from "@/lib/format";

import { MAX_RATE, MIN_RATE, type PlayerClock, SPEEDS, useClock } from "./clock";
import type { Layout } from "./VideoStage";

const btn = "inline-flex size-8 items-center justify-center rounded-md text-white/85 transition hover:bg-white/10 hover:text-white";

export function Controls({
  clock,
  layout,
  setLayout,
  hasLeft,
  hasRight,
  overlay,
  setOverlay,
  stepFrame,
  onFullscreen,
}: {
  clock: PlayerClock;
  layout: Layout;
  setLayout: (l: Layout) => void;
  hasLeft: boolean;
  hasRight: boolean;
  overlay: boolean;
  setOverlay: (v: boolean) => void;
  stepFrame: (dir: 1 | -1) => void;
  onFullscreen: () => void;
}) {
  const playing = useClock(clock, (s) => s.playing);
  const stalled = useClock(clock, (s) => s.stalled);
  const rate = useClock(clock, (s) => s.rate);
  const t = useClock(clock, (s) => s.timeMs);
  const dur = useClock(clock, (s) => s.durationMs);
  const loop = useClock(clock, (s) => s.loopRange);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [loopStart, setLoopStart] = useState<number | null>(null);

  return (
    <div className="flex flex-wrap items-center gap-1 text-white">
      <button className={btn} onClick={() => clock.seek(t - 5000)} title="Back 5 s (←)">
        <Rewind className="size-4" />
      </button>
      <button className={btn} onClick={() => stepFrame(-1)} title="Previous frame (,)">
        <ChevronLeft className="size-4" />
      </button>
      <button className="inline-flex size-8 items-center justify-center rounded-[var(--r-2)] bg-accent text-accent-ink" onClick={() => clock.toggle()} title="Play / pause (space)" aria-label={playing ? "Pause" : "Play"}>
        {playing ? <Pause className="size-4" /> : <Play className="size-4 translate-x-px" />}
      </button>
      <button className={btn} onClick={() => stepFrame(1)} title="Next frame (.)">
        <ChevronRight className="size-4" />
      </button>
      <button className={btn} onClick={() => clock.seek(t + 5000)} title="Forward 5 s (→)">
        <FastForward className="size-4" />
      </button>
      <span className="ml-2 font-mono text-xs text-white/85 tabular-nums">
        {fmtClock(t)} <span className="text-white/45">/ {fmtClock(dur)}</span>
      </span>
      {stalled && <span className="ml-2 font-mono text-xs text-accent-text">buffering</span>}

      <div className="ml-auto flex items-center gap-1">
        <div className="relative">
          <button
            className={clsx("h-8 rounded-md px-2.5 font-mono text-xs font-bold transition hover:bg-white/10", rate !== 1 && "text-accent-text")}
            onClick={() => setSpeedOpen((o) => !o)}
            title="Playback speed (J / L)"
          >
            {rate}×
          </button>
          {speedOpen && (
            <div className="absolute right-0 bottom-10 z-30 w-56 rounded-[var(--r-3)] border border-line bg-surface p-3 text-ink shadow-pop" onMouseLeave={() => setSpeedOpen(false)}>
              <div className="label">Speed</div>
              <div className="grid grid-cols-5 gap-1">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    onClick={() => clock.setRate(s)}
                    className={clsx("rounded-[var(--r-1)] py-1 font-mono text-xs", rate === s ? "bg-accent text-accent-ink" : "bg-bg-alt hover:bg-line")}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <input
                type="range"
                className="scrub mt-3 w-full"
                min={MIN_RATE}
                max={MAX_RATE}
                step={0.05}
                value={rate}
                onChange={(e) => clock.setRate(Number(e.target.value))}
                aria-label="Fine speed"
              />
              <div className="mt-1 flex justify-between font-mono text-[10px] text-muted">
                <span>{MIN_RATE}×</span>
                <span>{MAX_RATE}×</span>
              </div>
            </div>
          )}
        </div>
        <button
          className={clsx(btn, loop && "text-info")}
          title={loop ? "Clear A–B loop" : loopStart === null ? "Set loop start (A)" : "Set loop end (B)"}
          onClick={() => {
            if (loop) {
              clock.setLoop(null);
              setLoopStart(null);
            } else if (loopStart === null) setLoopStart(t);
            else {
              clock.setLoop([Math.min(loopStart, t), Math.max(loopStart, t)]);
              setLoopStart(null);
            }
          }}
        >
          <Repeat className="size-4" />
          {loopStart !== null && !loop && <span className="absolute mt-6 text-[9px] text-info">A</span>}
        </button>
        <button className={clsx(btn, overlay && "text-accent-text")} onClick={() => setOverlay(!overlay)} title="Hand-tracker overlay (O)" aria-label="Hand-tracker overlay">
          <Crosshair className="size-4" />
        </button>
        <div className="mx-1 flex rounded-md bg-white/5 p-0.5 text-[11px] font-semibold">
          {(
            [
              ["left", "L", hasLeft],
              ["both", "L+R", hasLeft && hasRight],
              ["right", "R", hasRight],
            ] as [Layout, string, boolean][]
          ).map(([l, label, ok]) => (
            <button key={l} disabled={!ok} onClick={() => setLayout(l)} className={clsx("rounded px-2 py-1 disabled:opacity-30", layout === l ? "bg-white/15 text-white" : "text-white/60 hover:text-white")}>
              {label}
            </button>
          ))}
        </div>
        <button className={btn} onClick={onFullscreen} title="Full screen (F)" aria-label="Full screen">
          <Maximize className="size-4" />
        </button>
      </div>
    </div>
  );
}
