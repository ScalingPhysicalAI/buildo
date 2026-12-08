"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { fmtClock } from "@/lib/format";
import type { Side } from "@/server/episode-views";

import { type PlayerClock, useClock } from "../player/clock";
import { activitySeries, FINGERS, FSR_CHANNELS, fsrLevels, heatColor, rawFsr } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

/** Column labels: two taxels per phalanx, base to tip (see hand.ts for the convention). */
const CHANNEL_LABELS = ["P·a", "P·b", "M·a", "M·b", "D·a", "D·b"];
const STRIP_BUCKETS = 720;

// Pressure in matrix form: the live 5 x 6 FSR matrix (raw ADC counts,
// cells shaded by pressure above rest) and the whole recording as a heat
// strip per finger, with the playhead. Click the strip to jump there.
export function TactilePanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const first: Side = gloves.right ? "right" : "left";
  const [side, setSide] = useState<Side>(first);
  const g = gloves[side] ?? gloves[first];
  return (
    <Panel
      id="tactile"
      n={n}
      title="Tactile pressure"
      hint="FSR matrix"
      className={className}
      bodyClassName="flex flex-col"
      actions={<Seg value={g?.side ?? side} onChange={setSide} options={[["left", "Left", !gloves.left], ["right", "Right", !gloves.right]]} />}
    >
      {!g ? <EmptyNote>No glove data in this episode.</EmptyNote> : <TactileBody key={g.side} g={g} clock={clock} />}
    </Panel>
  );
}

function TactileBody({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const i = useSampleIndex(clock, g, 15);
  const raw = i >= 0 ? FINGERS.map((_, f) => rawFsr(g.track, i, f)) : null;
  const lv = i >= 0 ? fsrLevels(g.track, i, g.scale) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5">
      <table className="w-full table-fixed border-separate border-spacing-0.5 font-mono text-[10px]">
        <thead>
          <tr className="text-muted">
            <th className="w-14 text-left font-semibold">finger</th>
            {CHANNEL_LABELS.map((c, k) => (
              <th key={c} className="font-semibold" title={`channel ${k}`}>
                ch{k} <span className="opacity-60">{c}</span>
              </th>
            ))}
            <th className="w-10 font-semibold">max</th>
          </tr>
        </thead>
        <tbody>
          {FINGERS.map((name, f) => {
            const row = raw?.[f] ?? null;
            const lvl = lv?.[f] ?? null;
            return (
              <tr key={name}>
                <td className="font-sans text-[11px] font-semibold text-muted">{name}</td>
                {Array.from({ length: FSR_CHANNELS }, (_, c) => (
                  <td
                    key={c}
                    className="h-6 rounded-sm text-center tabular-nums"
                    style={row && lvl ? { background: heatColor(lvl[c]), color: lvl[c] > 0.55 ? "#140a02" : "#f3ead8" } : { background: "var(--bg-alt)", color: "var(--muted)" }}
                    title={row && lvl ? `${name} ch${c}: ${Math.round(row[c])} counts (${Math.round(lvl[c] * 100)}% of its range)` : `${name}: sensor absent`}
                  >
                    {row ? Math.round(row[c]) : "—"}
                  </td>
                ))}
                <td className="text-center tabular-nums text-muted">{lvl ? `${Math.round(Math.max(...lvl) * 100)}%` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="text-[10px] text-muted">
        Raw 16-bit ADC counts per channel. Shade = pressure above the at-rest baseline ({g.cal.fromApp ? "app calibration" : "first 1.2 s"}), scaled to each channel&apos;s
        range in this recording. P / M / D = proximal / middle / distal phalanx.
      </div>
      <HeatStrip g={g} clock={clock} />
    </div>
  );
}

function HeatStrip({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const dur = useClock(clock, (s) => s.durationMs) || 1;
  const series = useMemo(() => activitySeries(g.track, STRIP_BUCKETS, dur, g.toVideo, g.scale), [g, dur]);
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const base = document.createElement("canvas");
    base.width = STRIP_BUCKETS;
    base.height = FINGERS.length;
    const bctx = base.getContext("2d")!;
    for (let b = 0; b < STRIP_BUCKETS; b++) {
      for (let f = 0; f < FINGERS.length; f++) {
        const v = series.fingers[b * FINGERS.length + f];
        bctx.fillStyle = Number.isNaN(v) ? "rgba(128,128,128,.12)" : heatColor(v);
        bctx.fillRect(b, f, 1, 1);
      }
    }
    let lastX = -1;
    const draw = (force = false) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      const x = Math.round((clock.state.timeMs / dur) * r.width);
      if (!force && x === lastX) return;
      lastX = x;
      if (canvas.width !== Math.round(r.width * dpr)) {
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, r.width, r.height);
      ctx.drawImage(base, 0, 0, r.width, r.height);
      ctx.fillStyle = "rgba(0,0,0,.35)";
      for (let f = 1; f < FINGERS.length; f++) ctx.fillRect(0, (f * r.height) / FINGERS.length, r.width, 1);
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - 1, 0, 2, r.height);
    };
    const ro = new ResizeObserver(() => draw(true));
    ro.observe(canvas);
    const unsub = clock.subscribe(() => draw());
    draw(true);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [series, clock, dur]);

  const msAt = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * dur;
  };

  return (
    <div className="mt-auto">
      <div className="mb-1 flex items-center justify-between text-[10px] font-semibold tracking-wider text-muted uppercase">
        <span>Pressure over the recording ({g.side} hand)</span>
        {hover !== null && <span className="font-mono normal-case">{fmtClock(hover)}</span>}
      </div>
      <div className="flex gap-1.5">
        <div className="flex h-24 flex-col justify-around text-right text-[9px] text-muted">
          {FINGERS.map((f) => (
            <span key={f}>{f}</span>
          ))}
        </div>
        <canvas
          ref={ref}
          className="h-24 min-w-0 flex-1 cursor-pointer rounded-sm"
          onPointerDown={(e) => clock.seek(msAt(e))}
          onPointerMove={(e) => {
            setHover(msAt(e));
            if (e.buttons) clock.seek(msAt(e));
          }}
          onPointerLeave={() => setHover(null)}
          aria-label="Pressure heat strip; click to seek"
        />
      </div>
    </div>
  );
}
