"use client";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { FINGERS, fsrLevels, heatColor, rawFsr } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel } from "./Panel";

/**
 * The 6 pressure spots on a fingertip, seen from the palm with the finger
 * pointing up, top row first. `ch` is the board's channel (0-5) at that spot;
 * the thumb board is mounted with its sides swapped. `t` = how far along the
 * fingertip (1 = tip), `x` = side (-1 left, +1 right), for the little diagram.
 */
const SPOTS = [
  { name: "Tip", label: "Tip", ch: 3, thumb: 3, t: 0.9, x: 0 },
  { name: "Upper left", label: "Up L", ch: 2, thumb: 5, t: 0.68, x: -1 },
  { name: "Upper right", label: "Up R", ch: 5, thumb: 2, t: 0.68, x: 1 },
  { name: "Centre", label: "Mid", ch: 0, thumb: 0, t: 0.5, x: 0 },
  { name: "Lower left", label: "Low L", ch: 1, thumb: 4, t: 0.28, x: -1 },
  { name: "Lower right", label: "Low R", ch: 4, thumb: 1, t: 0.28, x: 1 },
];

/** Readings are signed 16-bit counts on the wire. */
const clampCount = (v: number) => Math.min(32767, Math.max(0, Math.round(v)));
const fmt = (v: number) => clampCount(v).toLocaleString("en-US");

// Pressure in matrix form: the live 5 fingers x 6 spots of each glove, left
// above right (cells shaded by pressure above rest).
export function TactilePanel({ clock, gloves, className }: { clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const sides = (["left", "right"] as Side[]).filter((s) => gloves[s]);
  return (
    <Panel
      id="tactile"
      title="Tactile pressure"
      className={className}
      bodyClassName="flex flex-col overflow-auto"
    >
      {!sides.length ? (
        <EmptyNote>No glove data</EmptyNote>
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

function SpotIcon({ active }: { active: number }) {
  return (
    <svg width="14" height="20" viewBox="0 0 14 20" aria-hidden className="mx-auto mb-1 block">
      <path d="M1.5 19.5V7a5.5 5.5 0 0 1 11 0v12.5" fill="none" stroke="currentColor" strokeOpacity="0.45" />
      {SPOTS.map((s, k) => (
        <circle key={k} cx={7 + s.x * 3.2} cy={19.5 - s.t * 17} r={k === active ? 1.9 : 1.2} fill="currentColor" fillOpacity={k === active ? 1 : 0.35} />
      ))}
    </svg>
  );
}

function TactileTable({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const i = useSampleIndex(clock, g, 15);
  const raw = i >= 0 ? FINGERS.map((_, f) => rawFsr(g.track, i, f)) : null;
  const lv = i >= 0 ? fsrLevels(g.track, i, g.scale) : null;
  const hand = g.side === "left" ? "Left" : "Right";
  return (
    <div>
      <div className="label mb-1">{hand}</div>
      <table className="w-full table-fixed border-separate border-spacing-1 font-mono text-[10px]">
        <thead>
          <tr className="text-muted">
            <th className="w-14" />
            {SPOTS.map((s, k) => (
              <th key={s.name} title={`${s.name} spot`} className="px-0 pb-0.5 align-top font-sans text-[10px] leading-none font-normal whitespace-nowrap">
                <SpotIcon active={k} />
                {s.label}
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
                <td className="font-sans text-[11px] text-muted">{name}</td>
                {SPOTS.map((s) => {
                  const ch = f === 0 ? s.thumb : s.ch;
                  const l = lvl ? lvl[ch] : 0;
                  return (
                    <td
                      key={s.name}
                      className="h-6 rounded-[var(--r-1)] border border-line text-center tabular-nums transition-colors duration-150"
                      style={row && l > 0 ? { background: heatColor(l), borderColor: "transparent", color: l > 0.5 ? "var(--accent-ink)" : "var(--text)" } : { color: "var(--faint)" }}
                      title={row ? `${hand} ${name.toLowerCase()}, ${s.name.toLowerCase()}: ${fmt(row[ch])}` : undefined}
                    >
                      {row ? fmt(row[ch]) : "—"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
