"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { fmtClock } from "@/lib/format";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { type PlayerClock, useClock } from "../player/clock";
import { useTheme } from "../useTheme";
import { activitySeries, type ActivitySeries, heatColor } from "../player/glove-data";
import { type GloveSides } from "./gloves";
import { Panel } from "./Panel";

const BUCKETS = 900;
const LABEL_W = 132;

type Row =
  | { kind: "frames"; label: string; sub: string; side: Side }
  | { kind: "detections"; label: string; sub: string }
  | { kind: "line"; label: string; sub: string; data: Float32Array; color: string; max: number }
  | { kind: "heat"; label: string; sub: string; data: Float32Array }
  | { kind: "span"; label: string; sub: string; from: number; to: number }
  | { kind: "none"; label: string; sub: string }
  | { kind: "events"; label: string; sub: string };

// Every stream of the episode on one time axis, like an NLE's tracks: camera
// frames (gaps = dropped frames), the hand tracker, each glove's motion and
// pressure, the microphone and the episode's events. Click or drag to seek.
export function SensorTimelinePanel({ clock, manifest, gloves, className }: { clock: PlayerClock; manifest: EpisodeManifest; gloves: GloveSides; className?: string }) {
  const dur = useClock(clock, (s) => s.durationMs) || 1;
  const series = useMemo(() => {
    const out: Partial<Record<Side, ActivitySeries>> = {};
    for (const s of ["left", "right"] as Side[]) {
      const g = gloves[s];
      if (g) out[s] = activitySeries(g.track, BUCKETS, dur, g.toVideo, g.scale);
    }
    return out;
  }, [gloves, dur]);

  const rows = useMemo<Row[]>(() => {
    const r: Row[] = [];
    for (const s of ["left", "right"] as Side[]) {
      const v = manifest.video[s];
      r.push({ kind: "frames", side: s, label: `${s === "left" ? "Left" : "Right"} camera`, sub: v.count ? `${v.count} frames` : "none" });
    }
    r.push({ kind: "detections", label: "Hand tracker", sub: `${manifest.detections.left.length + manifest.detections.right.length} hits` });
    for (const s of ["left", "right"] as Side[]) {
      const a = series[s];
      const name = s === "left" ? "Left glove" : "Right glove";
      if (!a) {
        r.push({ kind: "none", label: name, sub: manifest.gloves[s].count ? "loading…" : "no data" });
        continue;
      }
      let max = 1;
      a.motion.forEach((x) => !Number.isNaN(x) && (max = Math.max(max, x)));
      r.push({ kind: "line", label: `${name} IMU`, sub: "°/s", data: a.motion, color: "var(--info)", max: Math.min(max, 720) });
      r.push({ kind: "heat", label: `${name} FSR`, sub: "pressure", data: a.pressure });
    }
    const audio = manifest.audio;
    const mic = audio && (audio.left ?? audio.right);
    r.push(mic ? { kind: "span", label: "Microphone", sub: `${mic.rate / 1000} kHz mono`, from: mic.startMs, to: mic.startMs + mic.durationMs } : { kind: "none", label: "Microphone", sub: "none" });
    r.push({ kind: "events", label: "Events", sub: `${manifest.events.length}` });
    return r;
  }, [manifest, series]);

  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useTheme(); // the canvas reads the theme colours once per paint setup
  const [hover, setHover] = useState<{ ms: number; x: number } | null>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const css = getComputedStyle(document.documentElement);
    const col = (name: string, fb: string) => css.getPropertyValue(name).trim() || fb;
    const C = { text: col("--text", "#eee"), muted: col("--muted", "#999"), line: col("--line", "#333"), accent: col("--accent", "#e2c044"), info: col("--info", "#7aa2ff"), bad: col("--bad", "#f2605b"), alt: col("--bg-alt", "#1c1a16") };
    let base: HTMLCanvasElement | null = null;
    let lastW = 0;
    let lastH = 0;
    let lastX = -1;

    const paintBase = (W: number, H: number, dpr: number) => {
      const b = document.createElement("canvas");
      b.width = Math.round(W * dpr);
      b.height = Math.round(H * dpr);
      const c = b.getContext("2d")!;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const rh = H / rows.length;
      const plotW = W - LABEL_W;
      const X = (ms: number) => LABEL_W + (ms / dur) * plotW;
      rows.forEach((row, k) => {
        const y = k * rh;
        c.fillStyle = k % 2 ? "rgba(127,127,127,.04)" : "transparent";
        c.fillRect(0, y, W, rh);
        c.fillStyle = C.text;
        c.font = "600 11px system-ui, sans-serif";
        c.textAlign = "left";
        c.fillText(row.label, 8, y + rh / 2 - 1);
        c.fillStyle = C.muted;
        c.font = "9.5px ui-monospace, monospace";
        c.fillText(row.sub, 8, y + rh / 2 + 10);
        const top = y + 4;
        const h = rh - 8;
        if (row.kind === "frames") {
          const t = manifest.video[row.side].timesMs;
          if (!t.length) return;
          const per = new Float32Array(BUCKETS);
          for (const ms of t) per[Math.min(BUCKETS - 1, Math.floor((ms / dur) * BUCKETS))]++;
          const expected = t.length > 1 ? ((t[t.length - 1] - t[0]) / (t.length - 1)) : 33;
          const perBucket = dur / BUCKETS / expected;
          const first = Math.floor((t[0] / dur) * BUCKETS);
          const last = Math.floor((t[t.length - 1] / dur) * BUCKETS);
          for (let bk = first; bk <= last; bk++) {
            const fill = Math.min(1, per[bk] / Math.max(0.5, perBucket));
            c.fillStyle = fill < 0.5 ? C.bad : C.accent;
            c.globalAlpha = fill < 0.5 ? 0.9 : 0.35 + 0.5 * fill;
            c.fillRect(X((bk / BUCKETS) * dur), top + h * 0.2, Math.max(1, plotW / BUCKETS), h * 0.6);
          }
          c.globalAlpha = 1;
        } else if (row.kind === "detections") {
          c.fillStyle = C.accent;
          for (const s of ["left", "right"] as Side[]) {
            const t = manifest.video[s].timesMs;
            for (const [i] of manifest.detections[s]) if (t[i] !== undefined) c.fillRect(X(t[i]), top + (s === "left" ? 0 : h / 2), 1, h / 2);
          }
        } else if (row.kind === "line") {
          c.strokeStyle = row.color.startsWith("var") ? C.info : row.color;
          c.lineWidth = 1.25;
          c.beginPath();
          let pen = false;
          row.data.forEach((v, bk) => {
            if (Number.isNaN(v)) return void (pen = false);
            const px = X(((bk + 0.5) / BUCKETS) * dur);
            const py = top + h - Math.min(1, v / row.max) * h;
            if (pen) c.lineTo(px, py);
            else c.moveTo(px, py);
            pen = true;
          });
          c.stroke();
        } else if (row.kind === "heat") {
          row.data.forEach((v, bk) => {
            if (Number.isNaN(v)) return;
            c.fillStyle = heatColor(Math.min(1, v * 2.5));
            c.fillRect(X((bk / BUCKETS) * dur), top + h * 0.15, Math.max(1, plotW / BUCKETS) + 0.5, h * 0.7);
          });
        } else if (row.kind === "span") {
          c.fillStyle = C.info;
          c.globalAlpha = 0.5;
          c.fillRect(X(row.from), top + h * 0.3, X(row.to) - X(row.from), h * 0.4);
          c.globalAlpha = 1;
        } else if (row.kind === "none") {
          c.strokeStyle = C.line;
          c.setLineDash([3, 4]);
          c.beginPath();
          c.moveTo(LABEL_W, y + rh / 2);
          c.lineTo(W, y + rh / 2);
          c.stroke();
          c.setLineDash([]);
        } else if (row.kind === "events") {
          c.fillStyle = C.text;
          for (const e of manifest.events) c.fillRect(X(e.tMs) - 0.5, top, 1.5, h);
        }
      });
      // Time axis grid.
      const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200].map((s) => s * 1000).find((s) => (dur / s) * 70 < plotW) ?? 1_800_000;
      for (let ms = 0; ms <= dur; ms += step) {
        c.fillStyle = "rgba(127,127,127,.15)";
        c.fillRect(X(ms), 0, 1, H);
      }
      return b;
    };

    const draw = (force = false) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = LABEL_W + (clock.state.timeMs / dur) * (r.width - LABEL_W);
      if (!force && Math.round(x) === lastX && r.width === lastW && r.height === lastH) return;
      if (!base || r.width !== lastW || r.height !== lastH) {
        base = paintBase(r.width, r.height, dpr);
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
      }
      lastW = r.width;
      lastH = r.height;
      lastX = Math.round(x);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = C.accent;
      ctx.fillRect(x - 1, 0, 2, r.height);
      ctx.beginPath();
      ctx.moveTo(x - 5, 0);
      ctx.lineTo(x + 5, 0);
      ctx.lineTo(x, 6);
      ctx.fill();
    };
    const ro = new ResizeObserver(() => draw(true));
    ro.observe(canvas);
    const unsub = clock.subscribe(() => draw());
    draw(true);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [rows, clock, dur, manifest, theme]);

  const msAt = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - r.left;
    return { ms: Math.min(1, Math.max(0, (x - LABEL_W) / (r.width - LABEL_W))) * dur, x, inPlot: x >= LABEL_W };
  };

  return (
    <Panel id="timeline" title="Timeline" className={className} bodyClassName="flex flex-col">
      <div className="relative min-h-0 flex-1">
        <canvas
          ref={ref}
          className="absolute inset-0 h-full w-full cursor-crosshair"
          onPointerDown={(e) => {
            const p = msAt(e);
            if (!p.inPlot) return;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            clock.seek(p.ms);
          }}
          onPointerMove={(e) => {
            const p = msAt(e);
            setHover(p.inPlot ? { ms: p.ms, x: p.x } : null);
            if (e.buttons && p.inPlot) clock.seek(p.ms);
          }}
          onPointerLeave={() => setHover(null)}
          aria-label="Sensor timeline; click to seek"
        />
        {hover && (
          <div className="pointer-events-none absolute top-1 -translate-x-1/2 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[10px] text-white" style={{ left: hover.x }}>
            {fmtClock(hover.ms)}
            {nearestEvent(manifest, hover.ms, dur) ?? ""}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-x-3 border-t border-line px-2.5 py-1 font-mono text-[10px] text-muted">
        <Swatch color="var(--accent)">Frames</Swatch>
        <Swatch color="var(--bad)">Dropped</Swatch>
        <Swatch color="var(--info)">IMU °/s</Swatch>
        <Swatch color={heatColor(0.7)}>Pressure</Swatch>
      </div>
    </Panel>
  );
}

function Swatch({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-block size-2" style={{ background: color }} />
      {children}
    </span>
  );
}

function nearestEvent(m: EpisodeManifest, ms: number, dur: number): string | null {
  const tol = dur / 150;
  const e = m.events.find((x) => Math.abs(x.tMs - ms) < tol);
  return e ? ` · ${e.event}` : null;
}
