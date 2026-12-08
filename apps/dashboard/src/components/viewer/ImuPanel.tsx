"use client";

import { useMemo, useState } from "react";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { angleBetween, angularSpeed, euler, IMU_SLOTS, imuCoverage, rawQuat, restQuats } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

type Mode = "quat" | "euler";

// The glove's 12 IMUs at the playhead: each one's orientation quaternion
// exactly as recorded (w, x, y, z), or as roll / pitch / yaw, plus how far it
// has turned from the start of the recording and how fast it's turning.
export function ImuPanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const first: Side = gloves.right ? "right" : "left";
  const [side, setSide] = useState<Side>(first);
  const [mode, setMode] = useState<Mode>("quat");
  const g = gloves[side] ?? gloves[first];
  return (
    <Panel
      id="imu"
      n={n}
      title="IMU"
      hint="12 per glove · orientation"
      className={className}
      bodyClassName="overflow-auto"
      actions={
        <>
          <Seg value={mode} onChange={setMode} options={[["quat", "Quaternion"], ["euler", "Euler"]]} />
          <Seg value={g?.side ?? side} onChange={setSide} options={[["left", "Left", !gloves.left], ["right", "Right", !gloves.right]]} />
        </>
      }
    >
      {!g ? <EmptyNote>No glove data in this episode.</EmptyNote> : <ImuTable key={g.side} g={g} clock={clock} mode={mode} />}
    </Panel>
  );
}

const f3 = (v: number) => (v >= 0 ? " " : "") + v.toFixed(3);
const deg = (v: number) => `${v >= 0 ? " " : ""}${v.toFixed(1)}°`;

function ImuTable({ g, clock, mode }: { g: GloveSide; clock: PlayerClock; mode: Mode }) {
  const i = useSampleIndex(clock, g, 10);
  const rest = useMemo(() => restQuats(g.track), [g.track]);
  const cover = useMemo(() => imuCoverage(g.track), [g.track]);
  const recorded = cover.filter((c) => c > 0).length;
  return (
    <>
    <div className="border-b border-line px-2 py-1 text-[10.5px] text-muted">
      <span className="font-semibold text-ink">{recorded}/12 IMUs</span> sent data in this recording
      {recorded < 12 && <> · never sent: {IMU_SLOTS.filter((_, s) => !cover[s]).join(", ")}</>}
    </div>
    <table className="w-full border-collapse font-mono text-[10.5px] tabular-nums">
      <thead className="sticky top-0 bg-surface text-muted">
        <tr className="border-b border-line text-right [&>th]:px-1.5 [&>th]:py-1 [&>th]:font-semibold">
          <th className="text-left">#</th>
          <th className="text-left">Sensor</th>
          {mode === "quat" ? (
            <>
              <th>w</th>
              <th>x</th>
              <th>y</th>
              <th>z</th>
              <th title="Length of the quaternion; a valid orientation is 1.000">|q|</th>
            </>
          ) : (
            <>
              <th>roll</th>
              <th>pitch</th>
              <th>yaw</th>
            </>
          )}
          <th title="Rotation since this sensor's first sample in the recording">Δ start</th>
          <th title="How fast it is turning">°/s</th>
          <th title="Share of this recording in which the sensor was sending">in rec.</th>
        </tr>
      </thead>
      <tbody>
        {IMU_SLOTS.map((name, s) => {
          const q = i >= 0 ? rawQuat(g.track, i, s) : null;
          const sp = q ? angularSpeed(g.track, i, s) : null;
          const e = q ? euler(q) : null;
          return (
            <tr key={name} className={`border-b border-line/60 text-right [&>td]:px-1.5 [&>td]:py-[3px] ${s === 10 ? "border-t border-line-strong" : ""}`}>
              <td className="text-left text-muted">{s}</td>
              <td className="text-left font-sans text-[11px] whitespace-nowrap">
                <span className={`mr-1.5 inline-block size-1.5 rounded-full ${q ? "bg-ok" : "bg-muted/40"}`} />
                {name}
              </td>
              {!q ? (
                <td colSpan={mode === "quat" ? 7 : 5} className="text-center text-muted">
                  {cover[s] ? "not sending at this moment" : "never sent in this recording"}
                </td>
              ) : (
                <>
                  {mode === "quat" ? (
                    <>
                      <td>{f3(q[0])}</td>
                      <td>{f3(q[1])}</td>
                      <td>{f3(q[2])}</td>
                      <td>{f3(q[3])}</td>
                      <td className="text-muted">{Math.hypot(...q).toFixed(3)}</td>
                    </>
                  ) : (
                    <>
                      <td>{deg(e![0])}</td>
                      <td>{deg(e![1])}</td>
                      <td>{deg(e![2])}</td>
                    </>
                  )}
                  <td>{rest[s] ? `${angleBetween(rest[s]!, q).toFixed(1)}°` : "—"}</td>
                  <td className={sp !== null && sp > 180 ? "text-accent" : ""}>{sp === null ? "—" : sp.toFixed(0)}</td>
                </>
              )}
              <td className={cover[s] < 0.9 ? "text-warn" : "text-muted"}>{Math.round(cover[s] * 100)}%</td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </>
  );
}
