"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { fmtClock } from "@/lib/format";
import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { contrastive } from "../player/contrastive";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

/** Diverging ramp for similarity -1..1: blue, neutral grey midpoint, orange. */
function simRgb(s: number): [number, number, number] {
  const t = Math.max(-1, Math.min(1, s));
  const mid = [46, 46, 50];
  const end = t >= 0 ? [236, 132, 58] : [74, 128, 214];
  const k = Math.abs(t);
  return mid.map((m, i) => Math.round(m + (end[i] - m) * k)) as [number, number, number];
}
const simColor = (s: number) => `rgb(${simRgb(s).join(",")})`;

// Contrastive similarity between tactile embeddings u_i (FSR -> Conv2D ->
// ReLU -> MaxPool -> projection -> L2) and hand-pose embeddings p_i (IMU
// rotations -> projection -> L2) over synchronized windows of one glove.
export function ContrastivePanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const first: Side = gloves.right ? "right" : "left";
  const [side, setSide] = useState<Side>(first);
  const g = gloves[side] ?? gloves[first];
  return (
    <Panel
      id="contrastive"
      n={n}
      title="Contrastive similarity matrix"
      hint="tactile embeddings vs hand-pose embeddings"
      className={className}
      bodyClassName="overflow-auto flex items-start"
      actions={<Seg value={g?.side ?? side} onChange={setSide} options={[["left", "Left", !gloves.left], ["right", "Right", !gloves.right]]} />}
    >
      {!g ? <EmptyNote>No glove data in this episode.</EmptyNote> : <ContrastiveBody key={g.side} g={g} clock={clock} />}
    </Panel>
  );
}

function ContrastiveBody({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const out = useMemo(() => contrastive(g.track, g.cal, g.scale), [g.track, g.cal, g.scale]);
  const idx = useSampleIndex(clock, g, 8);
  if (!out.ok) return <EmptyNote>{out.reason}</EmptyNote>;
  const r = out.r;
  // The matrix row of the window under the playhead.
  let cur = -1;
  if (idx >= 0) {
    let best = Infinity;
    r.idx.forEach((w, k) => {
      const d = Math.abs((r.windows[w].from + r.windows[w].to) / 2 - idx);
      if (d < best) [best, cur] = [d, k];
    });
  }
  return (
    <div className="mx-auto w-full max-w-[560px] p-3">
      <Matrix S={r.S} cur={cur} onPick={(i) => clock.seek(g.toVideo(r.windows[r.idx[i]].centerMs))} labelOf={(i) => fmtClock(g.toVideo(r.windows[r.idx[i]].centerMs))} />
    </div>
  );
}

function Matrix({ S, cur, onPick, labelOf }: { S: number[][]; cur: number; onPick: (i: number) => void; labelOf: (i: number) => string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ i: number; j: number; x: number; y: number } | null>(null);
  const N = S.length;
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    // One pixel per cell, scaled up when drawn.
    const image = document.createElement("canvas");
    image.width = N;
    image.height = N;
    const ictx = image.getContext("2d")!;
    const px = ictx.createImageData(N, N);
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) {
        const [cr, cg, cb] = simRgb(S[i][j]);
        const o = (i * N + j) * 4;
        px.data[o] = cr;
        px.data[o + 1] = cg;
        px.data[o + 2] = cb;
        px.data[o + 3] = 255;
      }
    ictx.putImageData(px, 0, 0);
    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = c.getBoundingClientRect().width;
      if (!w) return;
      c.width = Math.round(w * dpr);
      c.height = Math.round(w * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cell = w / N;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0, w, w);
      if (cur >= 0) {
        ctx.strokeStyle = "rgba(255,255,255,.9)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(0.75, cur * cell + 0.75, w - 1.5, cell - 1.5);
        ctx.strokeRect(cur * cell + 0.75, 0.75, cell - 1.5, w - 1.5);
      }
    };
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    draw();
    return () => ro.disconnect();
  }, [S, N, cur]);
  const at = (e: React.PointerEvent) => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const j = Math.min(N - 1, Math.max(0, Math.floor(((e.clientX - b.left) / b.width) * N)));
    const i = Math.min(N - 1, Math.max(0, Math.floor(((e.clientY - b.top) / b.height) * N)));
    return { i, j, x: e.clientX - b.left, y: e.clientY - b.top };
  };
  return (
    <div>
      <div className="mb-1 flex items-end justify-between text-[10px] text-muted">
        <span>
          rows: tactile <b className="text-ink">uᵢ</b> · cols: pose <b className="text-ink">pⱼ</b> · S<sub>ij</sub> = uᵢ·pⱼ
        </span>
        <span>{N} × {N} · synchronized windows</span>
      </div>
      <div className="relative">
        <canvas
          ref={ref}
          className="block aspect-square w-full cursor-crosshair rounded-sm"
          onPointerMove={(e) => setHover(at(e))}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(e) => onPick(at(e).i)}
          aria-label="Contrastive similarity matrix; click a row to jump to that window"
        />
        {hover && (
          <div className="pointer-events-none absolute z-10 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-white" style={{ left: Math.min(hover.x + 10, 9999), top: hover.y + 10 }}>
            u{hover.i} ({labelOf(hover.i)}) · p{hover.j} ({labelOf(hover.j)}): {S[hover.i][hover.j].toFixed(2)}
          </div>
        )}
      </div>
      <div className="mt-1 flex items-center gap-2 text-[10px] text-muted">
        <span>−1</span>
        <span className="h-2 flex-1 rounded-full" style={{ background: `linear-gradient(90deg, ${simColor(-1)}, ${simColor(0)}, ${simColor(1)})` }} />
        <span>+1</span>
        <span className="ml-2">cosine similarity · white lines = playhead window</span>
      </div>
    </div>
  );
}
