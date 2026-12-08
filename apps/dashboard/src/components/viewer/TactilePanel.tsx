"use client";

import { useState } from "react";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { FINGERS, FSR_CHANNELS, fsrLevels, heatColor, rawFsr } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

/** Column labels: two taxels per phalanx, base to tip (see hand.ts for the convention). */
const CHANNEL_LABELS = ["P·a", "P·b", "M·a", "M·b", "D·a", "D·b"];

// Pressure in matrix form: the live 5 x 6 FSR matrix (raw ADC counts,
// cells shaded by pressure above rest).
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
    </div>
  );
}
