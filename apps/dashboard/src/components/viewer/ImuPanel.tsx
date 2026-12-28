"use client";

import { useMemo, useState } from "react";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { angleBetween, angularSpeed, euler, IMU_SLOTS, rawQuat, restQuats } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

type Mode = "quat" | "euler";

// The glove's 12 IMUs at the playhead: each one's orientation quaternion
// exactly as recorded (w, x, y, z), or as roll / pitch / yaw, plus how far it
// has turned since the start of the recording and how fast it's turning.
export function ImuPanel({ clock, gloves, className }: { clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const first: Side = gloves.right ? "right" : "left";
  const [side, setSide] = useState<Side>(first);
  const [mode, setMode] = useState<Mode>("quat");
  const g = gloves[side] ?? gloves[first];
  return (
    <Panel
      id="imu"
      title="IMU"
      className={className}
      bodyClassName="overflow-auto"
      actions={
        <>
          <Seg value={mode} onChange={setMode} options={[["quat", "Quat"], ["euler", "Euler"]]} />
          <Seg value={g?.side ?? side} onChange={setSide} options={[["left", "L", !gloves.left], ["right", "R", !gloves.right]]} />
        </>
      }
    >
      {!g ? <EmptyNote>No glove data</EmptyNote> : <ImuTable key={g.side} g={g} clock={clock} mode={mode} />}
    </Panel>
  );
}

/** Row names that fit the panel: finger + segment, palm, wrist. */
const SHORT = IMU_SLOTS.map((n) => n.replace(" · proximal", " prox").replace(" · distal", " dist").replace(" (back of hand)", "").replace(" / forearm", ""));

const f3 = (v: number) => (v >= 0 ? " " : "") + v.toFixed(3);
const deg = (v: number) => `${v >= 0 ? " " : ""}${v.toFixed(1)}°`;

function ImuTable({ g, clock, mode }: { g: GloveSide; clock: PlayerClock; mode: Mode }) {
  const i = useSampleIndex(clock, g, 10);
  const rest = useMemo(() => restQuats(g.track), [g.track]);
  return (
    <table className="w-full border-collapse font-mono text-[10.5px] tabular-nums">
      <thead className="sticky top-0 bg-surface-2 text-muted">
        <tr className="border-b border-line-strong text-right [&>th]:px-1.5 [&>th]:py-1 [&>th]:font-medium">
          <th className="text-left">Sensor</th>
          {mode === "quat" ? (
            <>
              <th>w</th>
              <th>x</th>
              <th>y</th>
              <th>z</th>
            </>
          ) : (
            <>
              <th>roll</th>
              <th>pitch</th>
              <th>yaw</th>
            </>
          )}
          <th>Turned</th>
          <th>°/s</th>
        </tr>
      </thead>
      <tbody>
        {IMU_SLOTS.map((name, s) => {
          const q = i >= 0 ? rawQuat(g.track, i, s) : null;
          const e = q ? euler(q) : null;
          const sp = q ? angularSpeed(g.track, i, s) : null;
          return (
            <tr key={name} className={`border-b border-line/60 text-right [&>td]:px-1.5 [&>td]:py-[3px] ${s === 10 ? "border-t border-line-strong" : ""}`}>
              <td className="text-left font-sans text-[11px] whitespace-nowrap">
                <span className={`mr-1.5 inline-block size-1.5 rounded-full ${q ? "bg-ok" : "bg-muted/40"}`} />
                {SHORT[s]}
              </td>
              {!q ? (
                <td colSpan={mode === "quat" ? 6 : 5} className="text-center text-faint">
                  —
                </td>
              ) : (
                <>
                  {mode === "quat" ? (
                    <>
                      <td>{f3(q[0])}</td>
                      <td>{f3(q[1])}</td>
                      <td>{f3(q[2])}</td>
                      <td>{f3(q[3])}</td>
                    </>
                  ) : (
                    <>
                      <td>{deg(e![0])}</td>
                      <td>{deg(e![1])}</td>
                      <td>{deg(e![2])}</td>
                    </>
                  )}
                  <td>{rest[s] ? `${angleBetween(rest[s]!, q).toFixed(1)}°` : "—"}</td>
                  <td className={sp !== null && sp > 180 ? "text-accent-text" : ""}>{sp === null ? "—" : sp.toFixed(0)}</td>
                </>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
