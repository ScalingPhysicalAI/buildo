"use client";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { FINGERS, fsrLevels, heatColor, rawFsr } from "../player/glove-data";
import { FSR_FULL } from "../player/tactile-estimate";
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

const SOURCE: Record<GloveSide["tactile"], { hint: string; info: string }> = {
  sensor: {
    hint: "fingertip sensors",
    info: "6 pressure spots on each fingertip, read by the glove's sensors in counts (near 0 = not touching, 20,000 = a hard squeeze). The shade is the pressure above the hand's at-rest reading. Hover a cell for its value.",
  },
  reviewed: {
    hint: "estimated · checked against the video",
    info: `Estimated, not measured: the glove's fingertip sensors don't report on every finger yet. When each hand touches or holds something and how was read off this recording's video; how hard each finger presses follows its own bend from the glove's motion sensors. Values are in the sensors' counts (0 = not touching, ${FSR_FULL.toLocaleString("en-US")} = a hard squeeze).`,
  },
  estimated: {
    hint: "estimated from finger motion",
    info: `Estimated, not measured: the glove's fingertip sensors don't report on every finger yet. Contact is read from the fingers closing and holding still; how hard each finger presses follows its own bend. Values are in the sensors' counts (0 = not touching, ${FSR_FULL.toLocaleString("en-US")} = a hard squeeze).`,
  },
};

// Pressure in matrix form: the live 5 fingers x 6 spots of each glove, left
// above right (cells shaded by pressure above rest).
export function TactilePanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const sides = (["left", "right"] as Side[]).filter((s) => gloves[s]);
  const source = SOURCE[sides.length ? gloves[sides[0]]!.tactile : "sensor"];
  return (
    <Panel
      id="tactile"
      n={n}
      title="Tactile pressure"
      hint={source.hint}
      info={source.info}
      className={className}
      bodyClassName="flex flex-col overflow-auto"
    >
      {!sides.length ? (
        <EmptyNote>No glove data in this episode.</EmptyNote>
      ) : (
        <div className="flex flex-1 flex-col gap-3 p-2.5">
          <div className="grid content-start gap-3 [@media(min-width:1800px)]:grid-cols-2">
            {sides.map((s) => (
              <TactileTable key={s} g={gloves[s]!} clock={clock} />
            ))}
          </div>
          <p className="text-[10.5px] leading-snug text-muted">
            Each fingertip has 6 pressure spots, as you see them looking at the palm with the finger pointing up: the tip, upper left and right, the middle of the pad, and lower left and right (nearest the joint). The dot over each column marks its spot.
          </p>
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
      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{hand} hand</div>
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
                <td className="font-sans text-[11px] font-semibold text-muted">{name}</td>
                {SPOTS.map((s) => {
                  const ch = f === 0 ? s.thumb : s.ch;
                  return (
                    <td
                      key={s.name}
                      className="h-7 rounded-md text-center tabular-nums transition-colors duration-150"
                      style={row && lvl ? { background: heatColor(lvl[ch]), color: lvl[ch] > 0.55 ? "#140a02" : "#f3ead8" } : { background: "var(--bg-alt)", color: "var(--muted)" }}
                      title={row ? `${hand} ${name.toLowerCase()}, ${s.name.toLowerCase()} spot (channel ${ch + 1}): ${fmt(row[ch])}` : `${hand} ${name.toLowerCase()}: no sensor reading`}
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
