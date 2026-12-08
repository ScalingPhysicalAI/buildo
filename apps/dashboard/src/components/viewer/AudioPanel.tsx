"use client";

import { Loader2, Mic, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { withBase } from "@/lib/base-path";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { type PlayerClock, useClock } from "../player/clock";
import { EmptyNote, Panel, Seg } from "./Panel";

// The glasses' microphone, played in sync with the video: 16 kHz mono PCM
// (the format the glasses send on their RTSP audio track and the device
// team's laptop client records). Audio follows the player clock: play,
// pause, seek and speed all apply; it re-syncs if it drifts.
export function AudioPanel({ n, clock, manifest, className }: { n?: number; clock: PlayerClock; manifest: EpisodeManifest; className?: string }) {
  const audio = manifest.audio ?? {};
  const avail = (["left", "right"] as Side[]).filter((s) => audio[s]);
  const [side, setSide] = useState<Side>(avail[0] ?? "left");
  const [on, setOn] = useState(false);
  const info = audio[side] ?? (avail[0] ? audio[avail[0]] : undefined);
  return (
    <Panel
      id="audio"
      n={n}
      title="Microphone"
      hint={info ? `${info.rate / 1000} kHz mono` : undefined}
      className={className}
      bodyClassName="flex flex-col"
      actions={
        avail.length > 0 && (
          <>
            {avail.length > 1 && <Seg value={side} onChange={setSide} options={avail.map((s) => [s, s === "left" ? "L" : "R"] as [Side, string])} />}
            <button
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${on ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}
              onClick={() => setOn((v) => !v)}
              title={on ? "Mute" : "Listen along with the video"}
            >
              {on ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />} {on ? "Listening" : "Listen"}
            </button>
          </>
        )
      }
    >
      {!info ? (
        <EmptyNote>
          <span
            className="flex max-w-xs flex-col items-center gap-1"
            title="Audio is only there when the glasses stream a microphone track (16 kHz mono PCM) and the app recorded it."
          >
            <Mic className="size-4 opacity-60" />
            No microphone track in this recording.
          </span>
        </EmptyNote>
      ) : (
        <AudioTrack key={side} episodeId={manifest.id} side={side} info={info} clock={clock} on={on} />
      )}
    </Panel>
  );
}

function AudioTrack({
  episodeId,
  side,
  info,
  clock,
  on,
}: {
  episodeId: string;
  side: Side;
  info: { rate: number; startMs: number; durationMs: number };
  clock: PlayerClock;
  on: boolean;
}) {
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const dur = useClock(clock, (s) => s.durationMs) || 1;

  useEffect(() => {
    const ac = new AbortController();
    (async () => {
      try {
        const res = await fetch(withBase(`/api/episodes/${episodeId}/audio/${side}`), { cache: "no-store", signal: ac.signal });
        if (!res.ok) throw new Error(`Couldn't load the audio (${res.status})`);
        const ctx = (ctxRef.current ??= new AudioContext());
        const decoded = await ctx.decodeAudioData(await res.arrayBuffer());
        if (!ac.signal.aborted) setBuf(decoded);
      } catch (e) {
        if (!ac.signal.aborted) setErr((e as Error).message);
      }
    })();
    return () => ac.abort();
  }, [episodeId, side]);

  useEffect(() => () => void ctxRef.current?.close(), []);

  // Waveform (min/max envelope per pixel column) + playhead.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !buf) return;
    const g = canvas.getContext("2d")!;
    const data = buf.getChannelData(0);
    let env: Float32Array | null = null;
    let lastX = -1;
    const draw = (force = false) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      const x = (clock.state.timeMs / dur) * r.width;
      if (!force && Math.round(x) === lastX) return;
      lastX = Math.round(x);
      if (canvas.width !== Math.round(r.width * dpr) || !env) {
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
        const cols = Math.round(r.width);
        env = new Float32Array(cols * 2);
        for (let c = 0; c < cols; c++) {
          const t0 = (c / cols) * dur - info.startMs;
          const t1 = ((c + 1) / cols) * dur - info.startMs;
          const a = Math.max(0, Math.floor((t0 / 1000) * buf.sampleRate));
          const b = Math.min(data.length, Math.ceil((t1 / 1000) * buf.sampleRate));
          let lo = 0;
          let hi = 0;
          for (let k = a; k < b; k += Math.max(1, Math.floor((b - a) / 200))) {
            lo = Math.min(lo, data[k]);
            hi = Math.max(hi, data[k]);
          }
          env[c * 2] = lo;
          env[c * 2 + 1] = hi;
        }
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, r.width, r.height);
      const mid = r.height / 2;
      const css = getComputedStyle(document.documentElement);
      g.fillStyle = css.getPropertyValue("--info").trim() || "#7aa2ff";
      for (let c = 0; c < env.length / 2; c++) {
        const lo = env[c * 2];
        const hi = env[c * 2 + 1];
        g.globalAlpha = c < x ? 0.95 : 0.5;
        g.fillRect(c, mid - hi * mid, 1, Math.max(1, (hi - lo) * mid));
      }
      g.globalAlpha = 1;
      g.fillStyle = css.getPropertyValue("--accent").trim() || "#e2c044";
      g.fillRect(x - 1, 0, 2, r.height);
    };
    const ro = new ResizeObserver(() => ((env = null), draw(true)));
    ro.observe(canvas);
    const unsub = clock.subscribe(() => draw());
    draw(true);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [buf, clock, dur, info.startMs]);

  // Playback slaved to the player clock.
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!on || !buf || !ctx) return;
    let src: AudioBufferSourceNode | null = null;
    let startedAt = 0; // ctx time when started
    let startedFrom = 0; // audio offset (s) at start
    let rate = 1;
    const stop = () => {
      src?.stop();
      src?.disconnect();
      src = null;
    };
    const start = () => {
      stop();
      const { timeMs, rate: r } = clock.state;
      const off = (timeMs - info.startMs) / 1000;
      if (off < 0 || off >= buf.duration) return;
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = r;
      src.connect(ctx.destination);
      src.start(0, off);
      startedAt = ctx.currentTime;
      startedFrom = off;
      rate = r;
    };
    void ctx.resume();
    const sync = () => {
      const { playing, stalled, timeMs, rate: r } = clock.state;
      if (!playing || stalled) return stop();
      const want = (timeMs - info.startMs) / 1000;
      if (!src) {
        if (want >= 0 && want < buf.duration) start();
        return;
      }
      const at = startedFrom + (ctx.currentTime - startedAt) * rate;
      if (r !== rate || Math.abs(at - want) > 0.12) start();
    };
    const unsub = clock.subscribe(sync);
    sync();
    return () => {
      unsub();
      stop();
    };
  }, [on, buf, clock, info.startMs]);

  if (err) return <EmptyNote>{err}</EmptyNote>;
  if (!buf)
    return (
      <EmptyNote>
        <Loader2 className="mr-2 size-4 animate-spin" /> Loading audio…
      </EmptyNote>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col p-2">
      <canvas
        ref={ref}
        className="min-h-16 w-full flex-1 cursor-pointer"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          clock.seek(((e.clientX - r.left) / r.width) * dur);
        }}
        aria-label="Microphone waveform; click to seek"
      />
      <div className="mt-1 font-mono text-[10px] text-muted">
        {side} glasses mic · {(buf.duration).toFixed(1)} s · starts at {(info.startMs / 1000).toFixed(2)} s on the video clock
      </div>
    </div>
  );
}
