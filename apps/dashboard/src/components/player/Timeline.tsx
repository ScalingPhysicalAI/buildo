"use client";

import { useRef, useState } from "react";

import { fmtClock } from "@/lib/format";

import { type PlayerClock, useClock } from "./clock";

export interface TimelineMark {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
}

// Scrubber: played/buffered bars, annotation spans, episode events, and a
// hover preview of the time under the pointer.
export function Timeline({
  clock,
  bufferedMs,
  marks,
  events,
  activeId,
  onMarkClick,
}: {
  clock: PlayerClock;
  bufferedMs: number;
  marks: TimelineMark[];
  events: { tMs: number; event: string }[];
  activeId: string | null;
  onMarkClick: (m: TimelineMark) => void;
}) {
  const t = useClock(clock, (s) => s.timeMs);
  const dur = useClock(clock, (s) => s.durationMs) || 1;
  const loop = useClock(clock, (s) => s.loopRange);
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const pct = (ms: number) => `${Math.min(100, Math.max(0, (ms / dur) * 100))}%`;
  const msAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * dur;
  };

  return (
    <div className="select-none">
      <div className="relative mb-1 h-3">
        {marks.map((m) => (
          <button
            key={m.id}
            title={`${fmtClock(m.startMs)} · ${m.text}`}
            onClick={() => onMarkClick(m)}
            className={`absolute top-0 h-3 min-w-[3px] rounded-sm transition ${m.id === activeId ? "bg-accent" : "bg-accent/45 hover:bg-accent/80"}`}
            style={{ left: pct(m.startMs), width: `max(3px, ${((m.endMs - m.startMs) / dur) * 100}%)` }}
          />
        ))}
      </div>
      <div
        ref={ref}
        className="group relative h-5 cursor-pointer"
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(t)}
        aria-valuetext={fmtClock(t)}
        tabIndex={-1}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          clock.seek(msAt(e.clientX));
        }}
        onPointerMove={(e) => {
          setHover(msAt(e.clientX));
          if (dragging.current) clock.seek(msAt(e.clientX));
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerLeave={() => setHover(null)}
      >
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-white/15 transition-all group-hover:h-2">
          <div className="absolute inset-y-0 left-0 bg-white/25" style={{ width: pct(bufferedMs) }} />
          {loop && <div className="absolute inset-y-0 bg-info/50" style={{ left: pct(loop[0]), width: pct(loop[1] - loop[0]) }} />}
          <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: pct(t) }} />
        </div>
        {events.map((e, i) => (
          <div key={i} title={e.event} className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2 bg-white/70" style={{ left: pct(e.tMs) }} />
        ))}
        <div className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black bg-accent shadow" style={{ left: pct(t) }} />
        {hover !== null && (
          <div className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[11px] text-white" style={{ left: pct(hover) }}>
            {fmtClock(hover)}
          </div>
        )}
      </div>
    </div>
  );
}
