"use client";

import { useState } from "react";

// Single-series bar chart (uploads per day). One series -> no legend; the
// card title names it. Bars: 4px rounded data-end, 2px gaps, baseline
// anchored; hover tooltip per bar; a table view for screen readers.
export function UploadsBars({ days }: { days: { day: string; count: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.count));
  const ticks = max <= 4 ? [max] : [Math.ceil(max / 2), max];
  const label = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div>
      <div className="relative h-40">
        {ticks.map((t) => (
          <div key={t} className="absolute inset-x-0 border-t border-dashed border-line" style={{ bottom: `${(t / max) * 100}%` }}>
            <span className="absolute -top-2.5 right-0 bg-surface pl-1 text-[10px] text-muted">{t}</span>
          </div>
        ))}
        <div className="absolute inset-0 flex items-end gap-[2px] pr-6" aria-hidden>
          {days.map((d, i) => (
            <div key={d.day} className="relative flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <div
                className="w-full rounded-t-[4px] transition-opacity"
                style={{ height: `${(d.count / max) * 100}%`, minHeight: d.count ? 3 : 0, background: "var(--chart-bar)", opacity: hover === null || hover === i ? 1 : 0.45 }}
              />
              {hover === i && (
                <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 -translate-x-1/2 rounded-md border border-line bg-surface px-2 py-1 text-xs whitespace-nowrap shadow-card">
                  <div className="text-muted">{label(d.day)}</div>
                  <div className="font-semibold">
                    {d.count} episode{d.count === 1 ? "" : "s"}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="absolute inset-x-0 bottom-0 border-t border-line-strong" />
      </div>
      <div className="mt-1.5 flex justify-between pr-6 text-[10px] text-muted">
        <span>{label(days[0].day)}</span>
        <span>{label(days[days.length - 1].day)}</span>
      </div>
      <table className="sr-only">
        <caption>Episodes uploaded per day</caption>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th>{d.day}</th>
              <td>{d.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
