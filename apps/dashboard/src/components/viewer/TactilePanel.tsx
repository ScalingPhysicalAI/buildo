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
    <Panel id="tactile" n={n} title="Tactile pressure" hint="FSR matrix · fingertips" className={className} bodyClassName="flex flex-col overflow-auto">
      {!sides.length ? (
        <EmptyNote>No glove data in this episode.</EmptyNote>
      ) : (
        <div className="flex flex-col gap-3 p-2.5">
          {sides.map((s) => (
            <TactileTable key={s} g={gloves[s]!} clock={clock} />
          ))}
          <div className="text-[10px] text-muted">
            Each finger has 6 pressure sensors (ch0 to ch5), all on the fingertip. Seen from the palm, finger up: ch3 tip, ch2 / ch5 upper
            left / right, ch0 centre, ch1 / ch4 lower left / right (thumb: left and right swapped). Values 0 to 1024. Shade = pressure above
            the at-rest baseline (
            {sides.some((s) => gloves[s]!.cal.fromApp) ? "app calibration" : "first 1.2 s"}).
          </div>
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
      <div className="mb-1 text-[11px] font-semibold tracking-wider text-muted uppercase">{g.side === "left" ? "Left glove" : "Right glove"}</div>
      <table className="w-full table-fixed border-separate border-spacing-0.5 font-mono text-[10px]">
        <thead>
          <tr className="text-muted">
            <th className="w-14 text-left font-semibold">finger</th>
            {Array.from({ length: FSR_CHANNELS }, (_, k) => (
              <th key={k} className="font-semibold">
                ch{k}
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
                    className="h-6 rounded-sm text-center tabular-nums"
                    style={row && lvl ? { background: heatColor(lvl[c]), color: lvl[c] > 0.55 ? "#140a02" : "#f3ead8" } : { background: "var(--bg-alt)", color: "var(--muted)" }}
                    title={row ? `${name} ch${c}: ${clampCount(row[c])}` : `${name}: sensor absent`}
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
