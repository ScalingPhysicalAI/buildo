"use client";

import { useEffect, useRef } from "react";

import type { Side } from "@/server/episode-views";

import type { PlayerClock } from "./clock";
import type { FrameStore } from "./frames";

export type Layout = "left" | "right" | "both";

interface Props {
  clock: PlayerClock;
  stores: Partial<Record<Side, FrameStore>>;
  layout: Layout;
  overlay: boolean;
  detections: Record<Side, Map<number, [number, number, number]>>;
  watermark: string;
  /** Focus (full-screen) view: shorter, so the glove view fits underneath. */
  compact?: boolean;
  /** Fill the parent's height (viewer grid panels); frames are letterboxed. */
  fill?: boolean;
}

// Draws the current frame of each visible camera on a canvas, every clock
// tick. Frames decode lazily (see FrameStore); upcoming frames are
// prefetched in proportion to the playback rate so 5x stays smooth.
export function VideoStage({ clock, stores, layout, overlay, detections, watermark, compact = false, fill = false }: Props) {
  const sides: Side[] = layout === "both" ? ["left", "right"] : [layout];
  return (
    <div className={`grid gap-1 bg-black ${sides.length === 2 ? "grid-cols-2" : "grid-cols-1"} ${fill ? "h-full" : ""}`}>
      {sides.map((side) => (
        <SideCanvas key={side} side={side} clock={clock} store={stores[side]} overlay={overlay} detections={detections[side]} watermark={watermark} compact={compact} fill={fill} />
      ))}
    </div>
  );
}

function SideCanvas({
  side,
  clock,
  store,
  overlay,
  detections,
  watermark,
  compact,
  fill,
}: {
  side: Side;
  clock: PlayerClock;
  store?: FrameStore;
  overlay: boolean;
  detections: Map<number, [number, number, number]>;
  watermark: string;
  compact: boolean;
  fill: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const aspect = store && store.width && store.height ? store.width / store.height : 4 / 3;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    let lastDrawn = -2;
    let lastW = 0;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      lastDrawn = -2;
      draw();
    };

    const draw = () => {
      const W = canvas.width;
      const H = canvas.height;
      if (!W || !H) return;
      const { timeMs, rate, playing } = clock.state;
      if (!store || !store.count) {
        ctx.fillStyle = "#0d0c0a";
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = "rgba(255,255,255,.45)";
        ctx.font = `${Math.round(H / 22)}px system-ui`;
        ctx.textAlign = "center";
        ctx.fillText(`No ${side} camera video in this episode`, W / 2, H / 2);
        return;
      }
      const idx = store.indexAt(timeMs);
      // Prefetch ahead: more frames at higher speeds.
      const ahead = playing ? Math.ceil(2 + rate * 2) : 1;
      for (let k = 1; k <= ahead; k++) void store.request(idx + k);
      let bmp = store.bitmap(idx);
      if (!bmp) {
        // Redraw only once a bitmap actually decoded; if the frame's bytes
        // haven't streamed in yet, the next clock tick / load progress redraws.
        void store.request(idx).then((b) => {
          if (!b) return;
          lastDrawn = -2;
          draw();
        });
        bmp = store.nearestDecoded(idx);
      }
      if (idx === lastDrawn && W === lastW && bmp) return;
      lastDrawn = bmp ? idx : -2;
      lastW = W;

      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, H);
      // Letterbox ("contain") so any camera resolution keeps its aspect.
      const fa = store.width && store.height ? store.width / store.height : W / H;
      const dw = Math.min(W, H * fa);
      const dh = dw / fa;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;
      if (bmp) ctx.drawImage(bmp, dx, dy, dw, dh);
      else {
        ctx.fillStyle = "rgba(255,255,255,.5)";
        ctx.font = `${Math.round(H / 24)}px system-ui`;
        ctx.textAlign = "center";
        ctx.fillText("Loading frames…", W / 2, H / 2);
      }

      // On-board hand tracker overlay.
      const det = detections.get(idx);
      if (overlay && det) {
        const [x, y, score] = det;
        const normalized = x <= 1 && y <= 1;
        const px = dx + (normalized ? x * dw : (x / store.width) * dw);
        const py = dy + (normalized ? y * dh : (y / store.height) * dh);
        const r = Math.max(10, dw / 28);
        ctx.lineWidth = Math.max(2, W / 320);
        ctx.strokeStyle = "rgba(226,192,68,.95)";
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - r * 1.5, py);
        ctx.lineTo(px - r * 0.5, py);
        ctx.moveTo(px + r * 0.5, py);
        ctx.lineTo(px + r * 1.5, py);
        ctx.moveTo(px, py - r * 1.5);
        ctx.lineTo(px, py - r * 0.5);
        ctx.moveTo(px, py + r * 0.5);
        ctx.lineTo(px, py + r * 1.5);
        ctx.stroke();
        ctx.font = `600 ${Math.round(H / 34)}px system-ui`;
        ctx.fillStyle = "rgba(226,192,68,.95)";
        ctx.textAlign = "left";
        ctx.fillText(`hand ${Math.round(score * 100)}%`, px + r + 4, py - r);
      }

      // Viewer watermark: deters screen-recording leaks (traceable to a person).
      ctx.save();
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = "#fff";
      ctx.font = `600 ${Math.round(H / 26)}px system-ui`;
      ctx.translate(W / 2, H / 2);
      ctx.rotate(-0.42);
      ctx.textAlign = "center";
      for (let row = -2; row <= 2; row++) ctx.fillText(watermark, 0, row * (H / 3.2));
      ctx.restore();

      // Camera label + frame counter.
      ctx.font = `600 ${Math.round(H / 32)}px ui-monospace, monospace`;
      ctx.textAlign = "left";
      ctx.fillStyle = "rgba(0,0,0,.55)";
      const label = `${side.toUpperCase()}  #${idx + 1}/${store.count}`;
      const tw = ctx.measureText(label).width;
      ctx.fillRect(8, 8, tw + 16, H / 32 + 12);
      ctx.fillStyle = "#fff";
      ctx.fillText(label, 16, 8 + H / 32 + 2);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    const unsub = clock.subscribe(draw);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [clock, store, overlay, detections, watermark, side]);

  return (
    <canvas
      ref={ref}
      className={`block w-full select-none ${fill ? "h-full min-h-0" : compact ? "max-h-[50vh]" : "max-h-[62vh]"}`}
      style={fill ? undefined : { aspectRatio: aspect }}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`${side} camera`}
    />
  );
}
