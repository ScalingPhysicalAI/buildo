"use client";

import { useEffect, useMemo, useState } from "react";

import type { Side } from "@/server/episode-views";

import { type FsrScale, fsrScale, gloveTimeAt, type Span, videoTimeOf } from "../player/glove-data";
import { appCalibration, calibrate, type Calibration } from "../player/hand";
import { gloveIndexAt, type GloveTrack } from "../player/loader";
import type { PlayerClock } from "../player/clock";
import { fillMissingImus, IMU_ESTIMATE } from "../player/imu-estimate";
import { estimateTactile, TACTILE_ESTIMATE } from "../player/tactile-estimate";
import type { EpisodePlayer } from "../player/useEpisodePlayer";

/** Everything the panels need about one glove, derived once per track. */
export interface GloveSide {
  side: Side;
  track: GloveTrack;
  /** The track exactly as the glove sent it (track may have estimated IMUs and pressure filled in). */
  sensorTrack: GloveTrack;
  cal: Calibration;
  scale: FsrScale;
  /** Where the pressure readings come from: the glove's FSRs, or the estimate (reviewed = from a video review). */
  tactile: "sensor" | "estimated" | "reviewed";
  span: Span;
  durationMs: number;
  /** Sample index showing at video time `ms` (-1 = none). */
  indexAt: (videoMs: number) => number;
  /** Video time of a glove sample time. */
  toVideo: (gloveMs: number) => number;
}

export type GloveSides = Partial<Record<Side, GloveSide>>;

export function useGloveSides(p: EpisodePlayer): GloveSides {
  const { manifest, gloves, offsetMs } = p;
  // Heavy per-track work (calibration, pressure range) only when tracks change.
  const base = useMemo(() => {
    const out: Partial<Record<Side, Pick<GloveSide, "track" | "sensorTrack" | "cal" | "scale" | "tactile">>> = {};
    for (const side of ["left", "right"] as Side[]) {
      const sensorTrack = gloves[side];
      if (!sensorTrack || !manifest) continue;
      const saved = manifest.gloves[side];
      let track = sensorTrack;
      let cal = appCalibration(track, saved.calibration, saved.bootId) ?? calibrate(track);
      if (IMU_ESTIMATE) ({ track, cal } = fillMissingImus(track, cal));
      if (TACTILE_ESTIMATE) {
        const e = estimateTactile(track, side, cal, manifest.id, (g) => videoTimeOf(g, saved.video, saved.durationMs ?? 0, 0));
        out[side] = { track: e.track, sensorTrack, cal: e.cal, scale: e.scale, tactile: e.reviewed ? "reviewed" : "estimated" };
      } else out[side] = { track, sensorTrack, cal, scale: fsrScale(track, cal.fsrBaseline), tactile: "sensor" };
    }
    return out;
  }, [gloves, manifest]);

  return useMemo(() => {
    const out: GloveSides = {};
    for (const side of ["left", "right"] as Side[]) {
      const b = base[side];
      if (!b || !manifest) continue;
      const span = manifest.gloves[side].video;
      const durationMs = manifest.gloves[side].durationMs ?? 0;
      out[side] = {
        side,
        ...b,
        span,
        durationMs,
        indexAt: (ms) => gloveIndexAt(b.track, gloveTimeAt(ms, span, durationMs, offsetMs)),
        toVideo: (g) => videoTimeOf(g, span, durationMs, offsetMs),
      };
    }
    return out;
  }, [base, manifest, offsetMs]);
}

/** The gloves that have data, left first. */
export function sidesList(g: GloveSides): GloveSide[] {
  return (["left", "right"] as Side[]).map((s) => g[s]).filter((x): x is GloveSide => !!x);
}

/**
 * The glove sample showing now, as React state: re-renders only when it
 * changes, at most `hz` times a second (tables don't need 60 fps).
 */
export function useSampleIndex(clock: PlayerClock, g: GloveSide | undefined, hz = 12): number {
  const [idx, setIdx] = useState(-1);
  useEffect(() => {
    if (!g) return;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      last = performance.now();
      timer = null;
      setIdx(g.indexAt(clock.state.timeMs));
    };
    update();
    const unsub = clock.subscribe(() => {
      if (timer) return;
      const wait = 1000 / hz - (performance.now() - last);
      if (wait <= 0) update();
      else timer = setTimeout(update, wait);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [clock, g, hz]);
  return g ? idx : -1;
}
