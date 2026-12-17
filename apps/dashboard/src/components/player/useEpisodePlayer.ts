"use client";

import { useEffect, useMemo, useState } from "react";

import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { PlayerClock } from "./clock";
import { FrameStore } from "./frames";
import { type GloveTrack, loadGloves, loadVideo, signInAgainIf401 } from "./loader";

export interface Preparing {
  status: string;
  error: string | null;
  progress?: number | null;
}

export interface EpisodePlayer {
  /** Where this episode's data comes from: /api/episodes/<id> (staff) or /api/samples/<id> (public samples). */
  api: string;
  clock: PlayerClock;
  manifest: EpisodeManifest | null;
  stores: Partial<Record<Side, FrameStore>>;
  /** undefined = still loading; null = that side has no glove data. */
  gloves: Partial<Record<Side, GloveTrack | null>>;
  buffered: number;
  error: string | null;
  preparing: Preparing | null;
  reload: () => void;
  /** Glove fine-tune offset (ms), kept per episode in this browser. */
  offsetMs: number;
  setOffsetMs: (v: number) => void;
  /** On-board hand tracker detections per camera: frame index -> [x, y, score]. */
  detections: Record<Side, Map<number, [number, number, number]>>;
}

/**
 * Loads one episode for playback: the pipeline's manifest, then both
 * cameras' frames (streamed around the playhead) and the glove tracks.
 * Shared by the episode page, the full-screen viewer and the public samples
 * (which pass `api` = /api/samples/<id>).
 */
export function useEpisodePlayer(episodeId: string, startAtMs?: number, api = `/api/episodes/${episodeId}`): EpisodePlayer {
  const clock = useMemo(() => new PlayerClock(), []);
  const [manifest, setManifest] = useState<EpisodeManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<Preparing | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [stores, setStores] = useState<Partial<Record<Side, FrameStore>>>({});
  const [gloves, setGloves] = useState<Partial<Record<Side, GloveTrack | null>>>({});
  const [buffered, setBuffered] = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);

  // Persist the glove offset per episode in this browser.
  const offsetKey = `${BRAND.storage}-offset-${episodeId}`;
  useEffect(() => {
    const v = Number(localStorage.getItem(offsetKey));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore a saved preference once
    if (Number.isFinite(v) && v) setOffsetMs(v);
  }, [offsetKey]);
  useEffect(() => {
    localStorage.setItem(offsetKey, String(offsetMs));
  }, [offsetMs, offsetKey]);

  useEffect(() => {
    const ac = new AbortController();
    let made: FrameStore[] = [];
    (async () => {
      try {
        const res = await fetch(withBase(`${api}/manifest`), { cache: "no-store", signal: ac.signal });
        if (res.status === 409) {
          // The backend pipeline hasn't finished decrypting this one yet.
          const info = (await res.json()) as Preparing;
          setPreparing(info);
          if (info.status === "PENDING" || info.status === "PROCESSING") setTimeout(() => !ac.signal.aborted && setReloadKey((k) => k + 1), 5000);
          return;
        }
        signInAgainIf401(res);
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Couldn't load (${res.status})`);
        const m = (await res.json()) as EpisodeManifest;
        if (ac.signal.aborted) return;
        setPreparing(null);
        setManifest(m);
        const s: Partial<Record<Side, FrameStore>> = {};
        for (const side of ["left", "right"] as Side[]) {
          const v = m.video[side];
          if (v.count) s[side] = new FrameStore(v.timesMs, v.width, v.height);
        }
        made = Object.values(s);
        setStores(s);
        const end = (side: Side) => {
          const t = m.video[side].timesMs;
          return t.length ? t[t.length - 1] + (t.length > 1 ? (t[t.length - 1] - t[0]) / (t.length - 1) : 0) : 0;
        };
        // A glove with a place on the video timeline ends at its endMs; otherwise its own length.
        const gloveEnd = Math.max(...(["left", "right"] as Side[]).map((g) => m.gloves[g].video?.endMs ?? m.gloves[g].durationMs));
        clock.setDuration(Math.max(end("left"), end("right"), gloveEnd, 1000));
        if (startAtMs && startAtMs > 0) clock.seek(startAtMs);
        // Playback waits for the slowest visible camera.
        clock.setBufferSource(() => Math.min(...Object.values(s).map((st) => st.bufferedUntilMs()), Infinity));
        const progress = () => {
          setBuffered(Math.min(...Object.values(s).map((st) => st.bufferedUntilMs()), clock.state.durationMs));
          clock.poke();
        };
        const prio = (st: FrameStore) => () => st.indexAt(clock.state.timeMs);
        await Promise.all([
          ...Object.entries(s).map(([side, st]) => loadVideo(api, side as Side, st, prio(st), progress, ac.signal)),
          (async () => {
            const [l, r] = await Promise.all([
              m.gloves.left.count ? loadGloves(api, "left", ac.signal, m.gloves.left.parts) : null,
              m.gloves.right.count ? loadGloves(api, "right", ac.signal, m.gloves.right.parts) : null,
            ]);
            if (!ac.signal.aborted) setGloves({ left: l, right: r });
          })(),
        ]);
        if (!Object.keys(s).length) setBuffered(clock.state.durationMs);
      } catch (e) {
        if (!ac.signal.aborted) setError((e as Error).message);
      }
    })();
    return () => {
      ac.abort();
      clock.pause();
      made.forEach((st) => st.destroy());
    };
    // startAtMs only applies to the first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeId, api, clock, reloadKey]);

  // Stop the clock's animation loop when the page goes away.
  useEffect(() => () => clock.destroy(), [clock]);

  const detections = useMemo(() => {
    const out = { left: new Map<number, [number, number, number]>(), right: new Map<number, [number, number, number]>() };
    if (manifest) for (const side of ["left", "right"] as Side[]) for (const [i, x, y, s] of manifest.detections[side]) out[side].set(i, [x, y, s]);
    return out;
  }, [manifest]);

  return {
    api,
    clock,
    manifest,
    stores,
    gloves,
    buffered,
    error,
    preparing,
    reload: () => setReloadKey((k) => k + 1),
    offsetMs,
    setOffsetMs,
    detections,
  };
}

/** True once every glove the manifest promises has loaded (or there are none). */
export function glovesReady(p: Pick<EpisodePlayer, "manifest" | "gloves">): boolean {
  if (!p.manifest) return false;
  const want = (["left", "right"] as Side[]).filter((s) => p.manifest!.gloves[s].count);
  return want.every((s) => p.gloves[s] !== undefined);
}
