"use client";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { FINGERS, FSR_CHANNELS, fsrLevels, heatColor, rawFsr } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel } from "./Panel";

/** All 6 FSRs of a finger sit on its fingertip; readings are shown on the glove's 0-1024 scale. */
const MAX_COUNT = 1024;
const clampCount = (v: number) => Math.min(MAX_COUNT, Math.max(0, Math.round(v)));

// Pressure in matrix form: the live 5 x 6 FSR matrix of each glove, left
// above right (cells shaded by pressure above rest).
export function TactilePanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const sides = (["left", "right"] as Side[]).filter((s) => gloves[s]);
  return (
    <Panel
      id="tactile"
      n={n}
      title="Tactile pressure"
      hint="fingertip sensors"
      info="6 pressure sensors on each fingertip, 0 to 1024; the shade is the pressure above the hand's at-rest reading. Hover a cell for its value."
      className={className}
      bodyClassName="flex flex-col overflow-auto"
    >
      {!sides.length ? (
        <EmptyNote>No glove data in this episode.</EmptyNote>
      ) : (
        <div className="grid flex-1 content-start gap-3 p-2.5 [@media(min-width:1800px)]:grid-cols-2">
          {sides.map((s) => (
            <TactileTable key={s} g={gloves[s]!} clock={clock} />
          ))}
        </div>
      )}
    </Panel>
  );
}

function TactileTable({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const i = useSampleIndex(clock, g, 15);
  const raw = i >= 0 ? FINGERS.map((_, f) => rawFsr(g.track, i, f)) : null;
  const lv = i >= 0 ? fsrLevels(g.track, i, g.scale) : null;
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{g.side === "left" ? "Left" : "Right"}</div>
      <table className="w-full table-fixed border-separate border-spacing-1 font-mono text-[10px]">
        <thead>
          <tr className="text-muted">
            <th className="w-14" />
            {Array.from({ length: FSR_CHANNELS }, (_, k) => (
              <th key={k} className="font-normal">
                {k + 1}
              </th>
            ))}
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
                    className="h-7 rounded-md text-center tabular-nums transition-colors duration-150"
                    style={row && lvl ? { background: heatColor(lvl[c]), color: lvl[c] > 0.55 ? "#140a02" : "#f3ead8" } : { background: "var(--bg-alt)", color: "var(--muted)" }}
                    title={row ? `${name}, sensor ${c + 1}: ${clampCount(row[c])}` : `${name}: sensor absent`}
                  >
                    {row ? clampCount(row[c]) : "—"}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
