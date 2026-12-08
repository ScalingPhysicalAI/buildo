"use client";

import clsx from "clsx";
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

import type { Side } from "@/server/episode-views";

import { Controls } from "../player/Controls";
import { Timeline } from "../player/Timeline";
import type { EpisodePlayer } from "../player/useEpisodePlayer";
import { glovesReady } from "../player/useEpisodePlayer";
import { type Layout, VideoStage } from "../player/VideoStage";
import { AudioPanel } from "./AudioPanel";
import { ContrastivePanel } from "./ContrastivePanel";
import { FormatsPanel } from "./FormatsPanel";
import { type GloveSides } from "./gloves";
import { HandTrackingPanel } from "./HandTrackingPanel";
import { ImuPanel } from "./ImuPanel";
import { EmptyNote, Panel, PanelGroup, Seg } from "./Panel";
import { SensorTimelinePanel } from "./SensorTimelinePanel";
import { TactilePanel } from "./TactilePanel";

export interface ViewState {
  layout: Layout;
  setLayout: (l: Layout) => void;
  overlay: boolean;
  setOverlay: (v: boolean) => void;
  stepFrame: (dir: 1 | -1) => void;
  onFullscreen: () => void;
  watermark: string;
}

/** Scrubber + transport controls, on the dark player bar. */
export function PlayerBar({ p, v, extra }: { p: EpisodePlayer; v: ViewState; extra?: ReactNode }) {
  if (!p.manifest) return null;
  return (
    <div className="space-y-2 px-3 pt-2 pb-3">
      <Timeline clock={p.clock} bufferedMs={p.buffered} events={p.manifest.events} />
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Controls
            clock={p.clock}
            layout={v.layout}
            setLayout={v.setLayout}
            hasLeft={!!p.stores.left}
            hasRight={!!p.stores.right}
            overlay={v.overlay}
            setOverlay={v.setOverlay}
            stepFrame={v.stepFrame}
            onFullscreen={v.onFullscreen}
          />
        </div>
        {extra}
      </div>
    </div>
  );
}

function CamerasPanel({ n, p, v, className }: { n?: number; p: EpisodePlayer; v: ViewState; className?: string }) {
  const has = { left: !!p.stores.left, right: !!p.stores.right };
  const layout: Layout = v.layout === "both" && !(has.left && has.right) ? (has.left ? "left" : "right") : v.layout;
  return (
    <Panel
      id="cameras"
      n={n}
      title="Stereo cameras"
      hint="what the operator sees"
      className={className}
      bodyClassName="bg-black"
      actions={
        <>
          <Seg value={v.overlay ? "on" : "off"} onChange={(x) => v.setOverlay(x === "on")} options={[["on", "Tracker"], ["off", "Raw"]]} />
          <Seg
            value={layout}
            onChange={v.setLayout}
            options={[
              ["left", "L", !has.left],
              ["both", "L+R", !(has.left && has.right)],
              ["right", "R", !has.right],
            ]}
          />
        </>
      }
    >
      {has.left || has.right ? (
        <div className="absolute inset-0">
          <VideoStage clock={p.clock} stores={p.stores} layout={layout} overlay={v.overlay} detections={p.detections} watermark={v.watermark} fill />
        </div>
      ) : (
        <EmptyNote>This episode has no camera video.</EmptyNote>
      )}
    </Panel>
  );
}

function GloveLoading({ id, n, title, className }: { id: string; n: number; title: string; className?: string }) {
  return (
    <Panel id={id} n={n} title={title} className={className}>
      <EmptyNote>
        <Loader2 className="mr-2 size-4 animate-spin" /> Loading glove data…
      </EmptyNote>
    </Panel>
  );
}

/**
 * The full-screen viewer: every stream of the episode on one screen, like a
 * control-room wall. Two rows of panels over the player bar; any panel can be
 * expanded to fill the screen. Scrolls instead on small screens.
 */
export function DenseViewer({ p, v, gloves, header, barExtra }: { p: EpisodePlayer; v: ViewState; gloves: GloveSides; header?: ReactNode; barExtra?: ReactNode }) {
  const ready = glovesReady(p);
  const cell = "min-h-[300px] lg:min-h-0";
  return (
    <PanelGroup>
      <div className="flex h-full min-h-0 flex-col bg-bg">
        {header}
        <div className="grid min-h-0 flex-1 gap-2 overflow-y-auto p-2 lg:grid-cols-12 lg:grid-rows-[minmax(0,1.1fr)_minmax(0,1fr)] lg:overflow-hidden">
          <CamerasPanel n={1} p={p} v={v} className={clsx(cell, "lg:col-span-5")} />
          {ready ? <HandTrackingPanel n={2} clock={p.clock} gloves={gloves} className={clsx(cell, "lg:col-span-4")} /> : <GloveLoading id="hands" n={2} title="Hand tracking" className={clsx(cell, "lg:col-span-4")} />}
          {ready ? <ImuPanel n={3} clock={p.clock} gloves={gloves} className={clsx(cell, "lg:col-span-3")} /> : <GloveLoading id="imu" n={3} title="IMU" className={clsx(cell, "lg:col-span-3")} />}
          {p.manifest && <SensorTimelinePanel n={4} clock={p.clock} manifest={p.manifest} gloves={gloves} className={clsx(cell, "lg:col-span-3")} />}
          {ready ? <TactilePanel n={5} clock={p.clock} gloves={gloves} className={clsx(cell, "lg:col-span-3")} /> : <GloveLoading id="tactile" n={5} title="Tactile pressure" className={clsx(cell, "lg:col-span-3")} />}
          {ready ? <ContrastivePanel n={6} clock={p.clock} gloves={gloves} className={clsx(cell, "lg:col-span-3")} /> : <GloveLoading id="contrastive" n={6} title="Contrastive similarity matrix" className={clsx(cell, "lg:col-span-3")} />}
          <div className="flex min-h-0 flex-col gap-2 lg:col-span-3">
            {p.manifest && <AudioPanel n={7} clock={p.clock} manifest={p.manifest} className="min-h-[150px] shrink-0 lg:h-[36%] lg:min-h-0" />}
            {p.manifest && <FormatsPanel n={8} clock={p.clock} manifest={p.manifest} gloves={gloves} className="min-h-[260px] flex-1 lg:min-h-0" />}
          </div>
        </div>
        <div className="shrink-0 border-t border-line bg-[#0d0c0a]">
          <PlayerBar p={p} v={v} extra={barExtra} />
        </div>
      </div>
    </PanelGroup>
  );
}

/** The same panels under the video on the episode page (everything on one page, no full screen needed). */
export function SensorPanels({ p, gloves }: { p: EpisodePlayer; gloves: GloveSides }) {
  const ready = glovesReady(p);
  if (!p.manifest) return null;
  const m = p.manifest;
  const anyGlove = (["left", "right"] as Side[]).some((s) => m.gloves[s].count);
  return (
    <PanelGroup>
      <div className="grid gap-3 md:grid-cols-12">
        {ready || !anyGlove ? (
          <>
            <HandTrackingPanel n={2} clock={p.clock} gloves={gloves} className="h-[380px] md:col-span-7" />
            <ImuPanel n={3} clock={p.clock} gloves={gloves} className="h-[380px] md:col-span-5" />
            <TactilePanel n={5} clock={p.clock} gloves={gloves} className="h-[360px] md:col-span-6" />
          </>
        ) : (
          <>
            <GloveLoading id="hands" n={2} title="Hand tracking" className="h-[380px] md:col-span-7" />
            <GloveLoading id="imu" n={3} title="IMU" className="h-[380px] md:col-span-5" />
            <GloveLoading id="tactile" n={5} title="Tactile pressure" className="h-[360px] md:col-span-6" />
          </>
        )}
        <SensorTimelinePanel n={4} clock={p.clock} manifest={m} gloves={gloves} className="h-[360px] md:col-span-6" />
        <AudioPanel n={7} clock={p.clock} manifest={m} className="h-[260px] md:col-span-4" />
        <FormatsPanel n={8} clock={p.clock} manifest={m} gloves={gloves} className="h-[260px] md:col-span-8" />
        {ready || !anyGlove ? (
          <ContrastivePanel n={6} clock={p.clock} gloves={gloves} className="h-[600px] md:col-span-12" />
        ) : (
          <GloveLoading id="contrastive" n={6} title="Contrastive similarity matrix" className="h-[560px] md:col-span-12" />
        )}
      </div>
    </PanelGroup>
  );
}
