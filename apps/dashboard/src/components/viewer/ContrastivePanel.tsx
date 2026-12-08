"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { fmtClock } from "@/lib/format";
import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { contrastive, EMBED_DIM, FILTERS, K, POSE_DIM, T_STEPS, TACTILE_DIM, TAU } from "../player/contrastive";
import { FINGERS, heatColor } from "../player/glove-data";
import { type GloveSide, type GloveSides, useSampleIndex } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

/** Diverging ramp for similarity -1..1: blue, neutral grey midpoint, orange. */
function simColor(s: number): string {
  const t = Math.max(-1, Math.min(1, s));
  const mid = [46, 46, 50];
  const end = t >= 0 ? [236, 132, 58] : [74, 128, 214];
  const k = Math.abs(t);
  return `rgb(${mid.map((m, i) => Math.round(m + (end[i] - m) * k)).join(",")})`;
}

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
      title="Tactile ↔ pose contrastive"
      hint="similarity of normalised embeddings"
      className={className}
      bodyClassName="overflow-auto"
      actions={<Seg value={g?.side ?? side} onChange={setSide} options={[["left", "Left", !gloves.left], ["right", "Right", !gloves.right]]} />}
    >
      {!g ? <EmptyNote>No glove data in this episode.</EmptyNote> : <ContrastiveBody key={g.side} g={g} clock={clock} />}
    </Panel>
  );
}

function ContrastiveBody({ g, clock }: { g: GloveSide; clock: PlayerClock }) {
  const out = useMemo(() => contrastive(g.track, g.cal, g.scale), [g.track, g.cal, g.scale]);
  const idx = useSampleIndex(clock, g, 8);
  if (!out.ok)
    return (
      <div className="p-3">
        <EncoderDiagram />
        <EmptyNote>{out.reason}</EmptyNote>
      </div>
    );
  const r = out.r;
  // The matrix row of the window under the playhead.
  const cur = idx < 0 ? -1 : r.idx.findIndex((w) => idx >= r.windows[w].from && idx < r.windows[w].to);
  const win = cur >= 0 ? r.windows[r.idx[cur]] : null;
  return (
    <div className="grid gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="w-full max-w-[560px] min-w-0 space-y-2">
        <Matrix S={r.S} cur={cur} onPick={(i) => clock.seek(g.toVideo(r.windows[r.idx[i]].centerMs))} labelOf={(i) => fmtClock(g.toVideo(r.windows[r.idx[i]].centerMs))} />
        <Metrics r={r} />
      </div>
      <div className="min-w-0 space-y-3">
        <EncoderDiagram />
        {win?.tactile ? <Activations a={win.tactile} /> : <div className="text-xs text-muted">Move the playhead into the glove recording to see the encoder at work.</div>}
        {cur >= 0 && <Embeddings u={r.u[cur]} p={r.p[cur]} />}
      </div>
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
    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = c.getBoundingClientRect().width;
      if (!w) return;
      c.width = Math.round(w * dpr);
      c.height = Math.round(w * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cell = w / N;
      for (let i = 0; i < N; i++)
        for (let j = 0; j < N; j++) {
          ctx.fillStyle = simColor(S[i][j]);
          ctx.fillRect(j * cell, i * cell, cell + 0.5, cell + 0.5);
        }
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
        <span>{N} synchronized windows</span>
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

function Item({ k, v, title }: { k: string; v: string; title: string }) {
  return (
    <div className="rounded-md bg-bg-alt px-2 py-1.5" title={title}>
      <div className="text-[9.5px] tracking-wide text-muted uppercase">{k}</div>
      <div className="font-mono text-sm">{v}</div>
    </div>
  );
}

function Metrics({ r }: { r: { heldOut: { top1: number; diag: number; off: number; infoNce: number; n: number }; corr: number[] } }) {
  const h = r.heldOut;
  return (
    <div>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <Item k="Top-1 match" v={`${Math.round(h.top1 * 100)}%`} title={`Held-out windows whose own pose is the best match for their touch (chance: ${Math.round(100 / Math.max(1, h.n))}%)`} />
        <Item k="Diagonal" v={h.diag.toFixed(2)} title="Mean similarity of matching (same-time) pairs, held-out" />
        <Item k="Off-diagonal" v={h.off.toFixed(2)} title="Mean similarity of mismatched pairs, held-out" />
        <Item k={`InfoNCE τ=${TAU}`} v={h.infoNce.toFixed(2)} title={`Contrastive loss on held-out windows (chance: ln ${h.n} = ${Math.log(Math.max(1, h.n)).toFixed(2)})`} />
      </div>
      <p className="mt-1.5 text-[10px] leading-snug text-muted">
        Conv filters are fixed (seeded); the projection heads are fitted on this recording (CCA, even windows) and scored on the odd, held-out windows. Not a trained model: a sharp
        diagonal means touch and hand motion change together, and are in sync. Canonical correlations: {r.corr.map((c) => c.toFixed(2)).join(", ")}.
      </p>
    </div>
  );
}

function Box({ title, sub, tone = "base" }: { title: string; sub: string; tone?: "base" | "accent" | "info" }) {
  const cls = tone === "accent" ? "border-accent/60 text-accent" : tone === "info" ? "border-info/60 text-info" : "border-line-strong text-ink";
  return (
    <div className={`rounded-md border bg-surface-2 px-1.5 py-1 text-center ${cls}`}>
      <div className="text-[10.5px] font-semibold whitespace-nowrap">{title}</div>
      <div className="font-mono text-[9px] whitespace-nowrap text-muted">{sub}</div>
    </div>
  );
}
const Arrow = () => <span className="text-muted">→</span>;

function EncoderDiagram() {
  return (
    <div className="space-y-1.5 text-[10px]">
      <div className="flex flex-wrap items-center gap-1">
        <Box title="FSR window" sub={`${FINGERS.length}×6×${T_STEPS}`} />
        <Arrow />
        <Box title="Conv2D" sub={`${K}×${K}, ${FILTERS} filters`} tone="accent" />
        <Arrow />
        <Box title="ReLU" sub={`${FINGERS.length}×6×${FILTERS}`} tone="accent" />
        <Arrow />
        <Box title="MaxPool" sub={`2×2 → 2×3×${FILTERS}`} tone="accent" />
        <Arrow />
        <Box title="Linear + L2" sub={`${TACTILE_DIM} → ${EMBED_DIM}`} />
        <Arrow />
        <Box title="uᵢ" sub="tactile" tone="accent" />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Box title="IMU window" sub="12 × quat" />
        <Arrow />
        <Box title="Rot. vector + speed" sub={`12×4 = ${POSE_DIM}`} tone="info" />
        <Arrow />
        <Box title="Linear + L2" sub={`${POSE_DIM} → ${EMBED_DIM}`} />
        <Arrow />
        <Box title="pᵢ" sub="hand pose" tone="info" />
        <span className="ml-1 text-muted">
          S<sub>ij</sub> = uᵢ · pⱼ
        </span>
      </div>
    </div>
  );
}

function Mini({ m, max, w }: { m: number[][]; max: number; w: number }) {
  return (
    <div className="grid gap-px" style={{ gridTemplateColumns: `repeat(${m[0].length}, ${w}px)` }}>
      {m.flatMap((row, y) => row.map((v, x) => <div key={`${y}-${x}`} style={{ width: w, height: w, background: heatColor(max > 0 ? v / max : 0) }} />))}
    </div>
  );
}

function Activations({ a }: { a: { input: number[][][]; relu: number[][][]; pooled: number[][][] } }) {
  const mean = a.input[0].map((row, y) => row.map((_, x) => a.input.reduce((s, t) => s + t[y][x], 0) / a.input.length));
  const reluMax = Math.max(1e-6, ...a.relu.flat(2));
  const poolMax = Math.max(1e-6, ...a.pooled.flat(2));
  return (
    <div className="space-y-1.5 text-[10px] text-muted">
      <div className="flex items-start gap-3">
        <div>
          <div className="mb-0.5">Input (mean of {T_STEPS} steps)</div>
          <Mini m={mean} max={1} w={9} />
        </div>
        <div className="min-w-0">
          <div className="mb-0.5">Conv2D + ReLU · {FILTERS} feature maps</div>
          <div className="flex flex-wrap gap-1.5">
            {a.relu.map((m, f) => (
              <Mini key={f} m={m} max={reluMax} w={5} />
            ))}
          </div>
        </div>
      </div>
      <div>
        <div className="mb-0.5">MaxPool 2×2 · {FILTERS} × 2×3 → {TACTILE_DIM} features</div>
        <div className="flex flex-wrap gap-1.5">
          {a.pooled.map((m, f) => (
            <Mini key={f} m={m} max={poolMax} w={8} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Bars({ v, color, label }: { v: number[]; color: string; label: string }) {
  return (
    <div>
      <div className="mb-0.5 text-[10px] text-muted">{label}</div>
      <div className="flex h-12 items-center gap-0.5">
        {v.map((x, i) => (
          <div key={i} className="relative h-full flex-1" title={`dim ${i}: ${x.toFixed(3)}`}>
            <div className="absolute inset-x-0 top-1/2 h-px bg-line-strong" />
            <div className="absolute inset-x-0" style={{ background: color, top: x >= 0 ? `${50 - Math.abs(x) * 50}%` : "50%", height: `${Math.abs(x) * 50}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Embeddings({ u, p }: { u: number[]; p: number[] }) {
  const cos = u.reduce((s, v, i) => s + v * p[i], 0);
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-3">
        <Bars v={u} color="#ec843a" label={`uᵢ tactile embedding (${EMBED_DIM}-d, ‖u‖ = 1)`} />
        <Bars v={p} color="#4a80d6" label={`pᵢ pose embedding (${EMBED_DIM}-d, ‖p‖ = 1)`} />
      </div>
      <div className="text-[10.5px]">
        This window: <span className="font-mono">uᵢ · pᵢ = {cos.toFixed(3)}</span>
      </div>
    </div>
  );
}
