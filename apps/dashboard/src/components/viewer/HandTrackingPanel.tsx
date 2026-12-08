"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { fsrLevels, heatColor, IMU_SLOTS, rawQuat } from "../player/glove-data";
import { drawHand, presentCounts, rotations, type View, VIEW0, VIEW_PALM } from "../player/hand";
import { type Facing, Hand3D } from "../player/hand3d";
import { type GloveSide, type GloveSides } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

type Which = "both" | "left" | "right";

// 3D hand per glove (rigged mesh + wireframe, WebGL), posed by its 12 IMUs,
// with the 30 FSR taxels (5 fingers x 6 channels) on the palm side coloured by
// pressure and every IMU marked (cyan = sending now, grey = absent).
export function HandTrackingPanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const [which, setWhich] = useState<Which>("both");
  const [facing, setFacing] = useState<Facing>("back");
  const [taxels, setTaxels] = useState(true);
  const [resetKey, setResetKey] = useState(0);
  const [mode, setMode] = useState<"3d" | "classic">("3d");
  const has = { left: !!gloves.left, right: !!gloves.right };
  const sides = (["left", "right"] as Side[]).filter((s) => has[s] && (which === "both" || which === s));
  const shown = sides.length ? sides : (["left", "right"] as Side[]).filter((s) => has[s]);

  return (
    <Panel
      id="hands"
      n={n}
      title="Hand tracking"
      hint="3D pose + pressure"
      className={className}
      actions={
        <>
          <Seg value={mode} onChange={setMode} options={[["3d", "3D"], ["classic", "Classic"]]} />
          <Seg value={facing} onChange={setFacing} options={[["back", "Back"], ["palm", "Palm"], ["side", "Side"]]} />
          <Seg value={taxels ? "on" : "off"} onChange={(v) => setTaxels(v === "on")} options={[["on", "Taxels"], ["off", "Off"]]} />
          <Seg value={which} onChange={setWhich} options={[["both", "Both", !(has.left && has.right)], ["left", "L", !has.left], ["right", "R", !has.right]]} />
          <button className="rounded-md p-1 text-muted hover:bg-bg-alt hover:text-ink" title="Reset the view" onClick={() => setResetKey((k) => k + 1)}>
            <RotateCcw className="size-3.5" />
          </button>
        </>
      }
      bodyClassName="flex flex-col"
    >
      {!shown.length ? (
        <EmptyNote>No glove data in this episode.</EmptyNote>
      ) : (
        <>
          <div className={`grid min-h-0 flex-1 ${shown.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
            {shown.map((s) => (
              mode === "3d" ? (
                <HandCanvas key={s} g={gloves[s]!} clock={clock} facing={facing} resetKey={resetKey} taxels={taxels} />
              ) : (
                <ClassicHand key={`${s}-${facing}-${resetKey}`} g={gloves[s]!} clock={clock} facing={facing} taxels={taxels} />
              )
            ))}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-1.5 text-[10px] text-muted">
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-14 rounded-full" style={{ background: `linear-gradient(90deg, ${heatColor(0.08)}, ${heatColor(0.5)}, ${heatColor(1)})` }} />
              Tactile taxels (pressure)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block size-2 rounded-[2px] bg-[#22d3ee]" /> IMU sending
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block size-2 rounded-[2px] bg-[#4b5057]" /> IMU absent
            </span>
            <span className="ml-auto">drag to orbit · right-drag to pan · scroll to zoom</span>
          </div>
        </>
      )}
    </Panel>
  );
}

function HandCanvas({ g, clock, facing, resetKey, taxels }: { g: GloveSide; clock: PlayerClock; facing: Facing; resetKey: number; taxels: boolean }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const handRef = useRef<Hand3D | null>(null);
  const [status, setStatus] = useState<{ idx: number; imu: number; fsr: number }>({ idx: -1, imu: 0, fsr: 0 });
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const facingRef = useRef(facing);
  const taxelsRef = useRef(taxels);
  useEffect(() => {
    facingRef.current = facing;
    taxelsRef.current = taxels;
  });

  // Build the WebGL hand once per glove.
  useEffect(() => {
    let cancelled = false;
    let hand: Hand3D | null = null;
    const css = () => {
      const st = getComputedStyle(document.documentElement);
      return { stage: st.getPropertyValue("--stage").trim(), grid: st.getPropertyValue("--stage-grid").trim() };
    };
    // A canvas of its own per instance: a WebGL context released by a previous
    // instance (e.g. React's dev double-mount) can't be reused.
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 block h-full w-full cursor-grab touch-none active:cursor-grabbing";
    canvas.setAttribute("aria-label", `${g.side} hand pose`);
    wrapRef.current!.prepend(canvas);
    Hand3D.create(canvas, g.side, css())
      .then((h) => {
        if (cancelled) return h.dispose();
        hand = h;
        handRef.current = h;
        h.setFacing(facingRef.current);
        const r = wrapRef.current!.getBoundingClientRect();
        h.resize(r.width, r.height);
        setReady(true);
      })
      .catch((e: unknown) => !cancelled && setErr(e instanceof Error ? e.message : String(e)));
    const ro = new ResizeObserver(() => {
      const r = wrapRef.current?.getBoundingClientRect();
      if (r) handRef.current?.resize(r.width, r.height);
    });
    ro.observe(wrapRef.current!);
    const mo = new MutationObserver(() => handRef.current?.setColors(css()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      cancelled = true;
      ro.disconnect();
      mo.disconnect();
      hand?.dispose();
      canvas.remove();
      handRef.current = null;
      setReady(false);
    };
  }, [g.side]);

  useEffect(() => {
    if (ready) handRef.current?.setFacing(facing);
  }, [facing, resetKey, ready]);

  // Pose on every clock tick where the glove sample changes.
  useEffect(() => {
    if (!ready) return;
    let last = -2;
    let lastUi = 0;
    const update = (force = false) => {
      const hand = handRef.current;
      if (!hand) return;
      const i = g.indexAt(clock.state.timeMs);
      if (!force && i === last) return;
      last = i;
      const present = IMU_SLOTS.map((_, s) => i >= 0 && !!rawQuat(g.track, i, s));
      hand.pose(i >= 0 ? rotations(g.track, i, g.cal) : new Array(12).fill(null), taxels && i >= 0 ? fsrLevels(g.track, i, g.scale) : null, present);
      const now = performance.now();
      if (force || now - lastUi > 120) {
        lastUi = now;
        const c = i >= 0 ? presentCounts(g.track, i) : { imu: 0, fsr: 0 };
        setStatus({ idx: i, ...c });
      }
    };
    update(true);
    const unsub = clock.subscribe(() => update());
    return () => {
      unsub();
    };
  }, [clock, g, taxels, ready]);

  return (
    <div ref={wrapRef} className="relative min-h-40 min-w-0">
      <div className="pointer-events-none absolute top-2 left-2.5 font-mono text-[10px] leading-snug text-white/75">
        <div className="font-semibold tracking-wider">{g.side === "left" ? "LEFT" : "RIGHT"} HAND</div>
        {status.idx >= 0 ? (
          <div>
            #{status.idx + 1}/{g.track.count} · {status.imu}/12 IMU · {status.fsr}/5 FSR
          </div>
        ) : (
          <div>no sample at this time</div>
        )}
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2.5 font-mono text-[10px] text-white/55">{g.cal.fromApp ? "app calibration" : "auto calibration"}</div>
      {(err || !ready) && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-muted">{err ? `3D view unavailable: ${err}` : "Loading 3D hand…"}</div>
      )}
    </div>
  );
}

/** The original 2D-canvas hand (same pose maths), kept as an alternative view. */
function ClassicHand({ g, clock, facing, taxels }: { g: GloveSide; clock: PlayerClock; facing: Facing; taxels: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ ...(facing === "palm" ? VIEW_PALM : facing === "side" ? { ...VIEW0, yaw: 1.57, pitch: 0.15 } : VIEW0) });
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const renderRef = useRef<(force?: boolean) => void>(() => {});
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const st = getComputedStyle(document.documentElement);
    const stage = st.getPropertyValue("--stage").trim() || "#171512";
    const grid = st.getPropertyValue("--stage-grid").trim() || "#26231d";
    let last = -2;
    const render = (force = false) => {
      const i = g.indexAt(clock.state.timeMs);
      if (!force && i === last) return;
      last = i;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawHand(ctx, r.width, r.height, { track: g.track, index: i, cal: g.cal, handedness: g.side, view: viewRef.current, stage, grid, taxels: taxels && i >= 0 ? fsrLevels(g.track, i, g.scale) : null });
      ctx.font = "600 10px ui-monospace, monospace";
      ctx.fillStyle = "rgba(255,255,255,.75)";
      ctx.fillText(`${g.side === "left" ? "LEFT" : "RIGHT"} HAND${i >= 0 ? ` · #${i + 1}/${g.track.count}` : ""}`, 10, 18);
    };
    renderRef.current = render;
    const ro = new ResizeObserver(() => render(true));
    ro.observe(canvas);
    const unsub = clock.subscribe(() => render());
    render(true);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [clock, g, taxels]);
  return (
    <canvas
      ref={ref}
      className="block h-full min-h-40 w-full cursor-grab touch-none active:cursor-grabbing"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, yaw: viewRef.current.yaw, pitch: viewRef.current.pitch };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        viewRef.current = {
          ...viewRef.current,
          yaw: drag.current.yaw - (e.clientX - drag.current.x) * 0.01,
          pitch: Math.min(1.45, Math.max(-1.45, drag.current.pitch + (e.clientY - drag.current.y) * 0.01)),
        };
        renderRef.current(true);
      }}
      onPointerUp={() => (drag.current = null)}
      onWheel={(e) => {
        viewRef.current = { ...viewRef.current, dist: Math.min(110, Math.max(18, viewRef.current.dist + e.deltaY * 0.03)) };
        renderRef.current(true);
      }}
      aria-label={`${g.side} hand pose (classic)`}
    />
  );
}
