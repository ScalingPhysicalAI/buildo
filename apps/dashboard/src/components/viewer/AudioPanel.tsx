"use client";

import { Captions, Loader2, Mic, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";
import { fmtClock } from "@/lib/format";
import type { EpisodeManifest, Side } from "@/server/episode-views";

import { type PlayerClock, useClock } from "../player/clock";
import { EmptyNote, Panel, Seg } from "./Panel";

// The glasses' microphone, played in sync with the video: 16 kHz mono PCM
// (the format the glasses send on their RTSP audio track and the device
// team's laptop client records). Audio follows the player clock: play,
// pause, seek and speed all apply; it re-syncs if it drifts.
export function AudioPanel({ n, api, clock, manifest, className }: { n?: number; api: string; clock: PlayerClock; manifest: EpisodeManifest; className?: string }) {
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
      hint={info ? `${info.rate / 1000} kHz mono · speech to text` : "speech to text"}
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
        <AudioTrack key={side} api={api} episodeId={manifest.id} side={side} info={info} clock={clock} on={on} />
      )}
    </Panel>
  );
}

function AudioTrack({
  api,
  episodeId,
  side,
  info,
  clock,
  on,
}: {
  /** The episode's API base, e.g. /api/episodes/<id>. */
  api: string;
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
        const res = await fetch(withBase(`${api}/audio/${side}`), { cache: "no-store", signal: ac.signal });
        if (!res.ok) throw new Error(`Couldn't load the audio (${res.status})`);
        const ctx = (ctxRef.current ??= new AudioContext());
        const decoded = await ctx.decodeAudioData(await res.arrayBuffer());
        if (!ac.signal.aborted) setBuf(decoded);
      } catch (e) {
        if (!ac.signal.aborted) setErr((e as Error).message);
      }
    })();
    return () => ac.abort();
  }, [api, side]);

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
        className="h-14 w-full shrink-0 cursor-pointer"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          clock.seek(((e.clientX - r.left) / r.width) * dur);
        }}
        aria-label="Microphone waveform; click to seek"
      />
      <div className="mt-1 font-mono text-[10px] text-muted">
        {side} glasses mic · {buf.duration.toFixed(1)} s · starts at {(info.startMs / 1000).toFixed(2)} s on the video clock
      </div>
      <Transcript api={api} episodeId={episodeId} side={side} buf={buf} startMs={info.startMs} clock={clock} />
    </div>
  );
}

// ------------------------------------------------------------------ speech to text

type Chunk = { start: number; end: number | null; text: string };

const MODELS = [
  ["onnx-community/whisper-tiny", "Fast", "~40 MB"],
  ["onnx-community/whisper-base", "Balanced", "~75 MB"],
  ["onnx-community/whisper-small", "Accurate", "~250 MB"],
] as const;
const LANGUAGES: [string, string][] = [
  ["auto", "Auto-detect (mixed is fine)"],
  ["en", "English"],
  ["hi", "Hindi"],
  ["mr", "Marathi"],
  ["ta", "Tamil"],
  ["te", "Telugu"],
  ["bn", "Bengali"],
  ["gu", "Gujarati"],
  ["kn", "Kannada"],
  ["ur", "Urdu"],
];

/** 16 kHz mono samples (what Whisper expects) from any decoded audio. */
async function to16k(buf: AudioBuffer): Promise<Float32Array> {
  if (buf.sampleRate === 16000 && buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0).slice();
}

/**
 * Subtitles for the microphone: Whisper (open source) run in this browser,
 * free, with the audio never leaving the computer. Made once: staff save the
 * result on the server (one per recording, side and output type), so every
 * later opening, by anyone, on either dashboard or the public samples page,
 * shows it straight away. Also kept in this browser.
 */
function Transcript({ api, episodeId, side, buf, startMs, clock }: { api: string; episodeId: string; side: Side; buf: AudioBuffer; startMs: number; clock: PlayerClock }) {
  const [model, setModel] = useState<string>(MODELS[1][0]);
  const [language, setLanguage] = useState("auto");
  const [task, setTask] = useState<"translate" | "transcribe">("translate");
  const key = `${BRAND.storage}-transcript-v3-${episodeId}-${side}-${task}`;
  // Staff save transcripts for everyone; the public sample page only reads them.
  const canSave = api.startsWith("/api/episodes/");
  const [saved, setSaved] = useState<"server" | "browser" | null>(null);
  const [chunks, setChunks] = useState<Chunk[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // A saved transcript: this browser's copy at once, then the server's (it wins).
  useEffect(() => {
    let local: Chunk[] | null = null;
    try {
      const raw = localStorage.getItem(key);
      local = raw ? (JSON.parse(raw) as Chunk[]) : null;
    } catch {
      local = null;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore a saved transcript
    setChunks(local);
    setSaved(local ? "browser" : null);
    const ac = new AbortController();
    fetch(withBase(`${api}/transcript/${side}?task=${task}`), { cache: "no-store", signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { transcript: { chunks: Chunk[]; model: string; language: string } | null } | null) => {
        const t = d?.transcript;
        if (!t || ac.signal.aborted) return;
        setChunks(t.chunks);
        setModel(t.model);
        setLanguage(t.language);
        setSaved("server");
      })
      .catch(() => undefined);
    return () => ac.abort();
  }, [key, api, side, task]);
  useEffect(() => () => workerRef.current?.terminate(), []);

  const run = async () => {
    setError(null);
    setBusy("Preparing audio…");
    setProgress(null);
    try {
      const audio = await to16k(buf);
      workerRef.current?.terminate();
      const w = new Worker(new URL("../player/stt.worker.ts", import.meta.url), { type: "module" });
      workerRef.current = w;
      const files = new Map<string, [number, number]>();
      w.onmessage = (e: MessageEvent) => {
        const m = e.data as { type: string; text?: string; file?: string; loaded?: number; total?: number; chunks?: Chunk[]; message?: string };
        if (m.type === "status") setBusy(m.text ?? null);
        else if (m.type === "progress" && m.file && m.total) {
          files.set(m.file, [m.loaded ?? 0, m.total]);
          const [l, t] = [...files.values()].reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
          setProgress(t ? l / t : null);
        } else if (m.type === "done") {
          const made = m.chunks ?? [];
          setChunks(made);
          setBusy(null);
          setProgress(null);
          w.terminate();
          try {
            localStorage.setItem(key, JSON.stringify(made));
            setSaved("browser");
          } catch {
            // Browser storage full: the server copy below still saves it.
          }
          if (canSave) {
            fetch(withBase(`${api}/transcript/${side}`), {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ task, language, model, chunks: made }),
            })
              .then((r) => {
                if (r.ok) setSaved("server");
                else setError(`Made, but couldn't be saved for others (${r.status}); it's kept in this browser.`);
              })
              .catch(() => setError("Made, but couldn't be saved for others (no connection); it's kept in this browser."));
          }
        } else if (m.type === "error") {
          setError(m.message ?? "Transcription failed");
          setBusy(null);
          w.terminate();
        }
      };
      w.postMessage({ type: "run", audio, language, task, model, ortBase: `${window.location.origin}${withBase("/ort/")}` }, [audio.buffer]);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  // The line being spoken now (re-renders only when it changes).
  const cur = useClock(clock, (s) => {
    if (!chunks) return -1;
    const t = (s.timeMs - startMs) / 1000;
    return chunks.findIndex((c, i) => t >= c.start && t < (c.end ?? chunks[i + 1]?.start ?? c.start + 5));
  });
  useEffect(() => {
    if (cur < 0) return;
    listRef.current?.querySelector(`[data-i="${cur}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cur]);

  return (
    <div className="mt-2 flex min-h-0 flex-1 flex-col border-t border-line pt-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="font-semibold tracking-wider text-muted uppercase">Subtitles</span>
        <select className="rounded-md border border-line bg-bg-alt px-1 py-0.5" value={task} onChange={(e) => setTask(e.target.value as "translate" | "transcribe")} disabled={!!busy} aria-label="Output text">
          <option value="translate">English text</option>
          <option value="transcribe">As spoken</option>
        </select>
        <select className="rounded-md border border-line bg-bg-alt px-1 py-0.5" value={language} onChange={(e) => setLanguage(e.target.value)} disabled={!!busy} aria-label="Spoken language">
          {LANGUAGES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select className="rounded-md border border-line bg-bg-alt px-1 py-0.5" value={model} onChange={(e) => setModel(e.target.value)} disabled={!!busy} aria-label="Speech model">
          {MODELS.map(([v, l, size]) => (
            <option key={v} value={v}>
              {l} ({size}, once)
            </option>
          ))}
        </select>
        <button
          className="ml-auto inline-flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 font-semibold text-accent-ink disabled:opacity-50"
          onClick={run}
          disabled={!!busy}
          title="Free: OpenAI's open-source Whisper model runs in this browser. The audio never leaves this computer."
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Captions className="size-3.5" />} {chunks ? "Transcribe again" : "Transcribe"}
        </button>
      </div>
      {busy && (
        <div className="mt-1.5 text-[11px] text-muted">
          {busy}
          {progress !== null && ` ${Math.round(progress * 100)}%`}
          {progress !== null && (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-bg-alt">
              <div className="h-full bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      {error && <div className="mt-1.5 text-[11px] text-bad">{error}</div>}
      {chunks && !busy && saved && (
        <div className="mt-1 text-[11px] text-muted">
          {saved === "server" ? `Saved: opens instantly for everyone (${MODELS.find(([v]) => v === model)?.[1] ?? "custom"} model).` : "Saved in this browser."}
        </div>
      )}
      {chunks && (
        <>
          {/* The current line, like a subtitle. */}
          <div className="mt-2 flex min-h-12 items-center justify-center rounded-md bg-black/70 px-3 py-2 text-center text-[15px] leading-snug font-medium text-white">
            {cur >= 0 ? chunks[cur].text : <span className="text-white/40">…</span>}
          </div>
          <div ref={listRef} className="mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto text-[12px]">
            {!chunks.length && <div className="text-muted">No speech found.</div>}
            {chunks.map((c, i) => (
              <button
                key={i}
                data-i={i}
                onClick={() => clock.seek(startMs + c.start * 1000)}
                className={`flex w-full gap-2 rounded px-1.5 py-0.5 text-left ${i === cur ? "bg-accent-soft text-ink" : "text-muted hover:bg-bg-alt hover:text-ink"}`}
              >
                <span className="w-11 shrink-0 font-mono text-[10.5px]">{fmtClock(startMs + c.start * 1000)}</span>
                <span>{c.text}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {!chunks && !busy && (
        <p className="mt-1.5 text-[10.5px] text-muted">
          Converts the speech in this recording to subtitles with Whisper, free and open source, running in this browser: the audio never leaves this computer. The first run downloads the
          model.
        </p>
      )}
    </div>
  );
}
