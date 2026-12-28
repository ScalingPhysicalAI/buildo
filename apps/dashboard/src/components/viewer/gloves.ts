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
  cal: Calibration;
  scale: FsrScale;
  span: Span;
  durationMs: number;
  /** Sample index showing at video time `ms` (-1 = none). */
  indexAt: (videoMs: number) => number;
  /** Video time of a glove sample time. */
  toVideo: (gloveMs: number) => number;
}

export type GloveSides = Partial<Record<Side, GloveSide>>;

/** `value`, once it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function useGloveSides(p: EpisodePlayer): GloveSides {
  const { manifest, gloves } = p;
  // Dragging the glove offset slider would otherwise redo the pressure
  // estimate, the robot's arm solve and the timeline on every step.
  const offsetMs = useSettled(p.offsetMs, 250);
  // Calibration and filled-in IMUs only when the tracks change.
  const calibrated = useMemo(() => {
    const out: Partial<Record<Side, { track: GloveTrack; cal: Calibration }>> = {};
    for (const side of ["left", "right"] as Side[]) {
      const sent = gloves[side];
      if (!sent || !manifest) continue;
      const saved = manifest.gloves[side];
      const cal = appCalibration(sent, saved.calibration, saved.bootId) ?? calibrate(sent);
      out[side] = IMU_ESTIMATE ? fillMissingImus(sent, cal) : { track: sent, cal };
    }
    return out;
  }, [gloves, manifest]);
  // Reviewed contacts are on the video clock, so the estimate follows the glove offset.
  const base = useMemo(() => {
    const out: Partial<Record<Side, Pick<GloveSide, "track" | "cal" | "scale">>> = {};
    for (const side of ["left", "right"] as Side[]) {
      const c = calibrated[side];
      if (!c || !manifest) continue;
      const { track, cal } = c;
      const saved = manifest.gloves[side];
      if (TACTILE_ESTIMATE) {
        out[side] = estimateTactile(track, side, cal, manifest.id, (g) => videoTimeOf(g, saved.video, saved.durationMs ?? 0, offsetMs));
      } else out[side] = { track, cal, scale: fsrScale(track, cal.fsrBaseline) };
    }
    return out;
  }, [calibrated, manifest, offsetMs]);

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
