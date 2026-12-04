"use client";

import clsx from "clsx";
import { Download, Mic, MicOff, Pencil, Plus, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { withBase } from "@/lib/base-path";
import { fmtClock } from "@/lib/format";

import { type PlayerClock, useClock } from "../player/clock";
import { Button } from "../ui/Button";

export interface Annotation {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  label: string | null;
  source: "MANUAL" | "BROWSER_SPEECH" | "PROVIDER";
  providerName: string | null;
  author: { id: string; name: string };
}

export interface ProviderOption {
  id: string;
  name: string;
  kind: string;
}

const GESTURES = ["reach", "grasp", "pinch", "lift", "place", "release", "twist", "push", "pull", "idle", "error"];
const LANGS = [
  ["en-US", "English (US)"],
  ["en-IN", "English (India)"],
  ["hi-IN", "Hindi"],
  ["en-GB", "English (UK)"],
  ["es-ES", "Spanish"],
  ["de-DE", "German"],
  ["fr-FR", "French"],
  ["ja-JP", "Japanese"],
];
const SOURCE_LABEL = { MANUAL: "typed", BROWSER_SPEECH: "voice · Chrome", PROVIDER: "voice" } as const;

// Minimal Web Speech API typings (Chrome ships it as webkitSpeechRecognition).
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SRCtor = new () => SpeechRecognitionLike;
const getSR = (): SRCtor | null =>
  typeof window === "undefined" ? null : ((window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: SRCtor }).webkitSpeechRecognition ?? null);

type Engine = "browser" | string; // "browser" or a provider id

export function AnnotationsPanel({
  episodeId,
  clock,
  annotations,
  setAnnotations,
  canAnnotate,
  viewerId,
  superAdmin,
  providers,
  activeId,
}: {
  episodeId: string;
  clock: PlayerClock;
  annotations: Annotation[];
  setAnnotations: React.Dispatch<React.SetStateAction<Annotation[]>>;
  canAnnotate: boolean;
  viewerId: string;
  superAdmin: boolean;
  providers: ProviderOption[];
  activeId: string | null;
}) {
  const t = useClock(clock, (s) => s.timeMs);
  const [text, setText] = useState("");
  const [label, setLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [engine, setEngine] = useState<Engine>("browser");
  const [lang, setLang] = useState("en-US");
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [wholeVideo, setWholeVideo] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [srSupported, setSrSupported] = useState(true);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- feature-detect on the client only
    setSrSupported(!!getSR());
    if (!getSR() && providers[0]) setEngine(providers[0].id);
  }, [providers]);

  const save = useCallback(
    async (items: Omit<Annotation, "id" | "author">[]) => {
      if (!items.length) return;
      try {
        const created = await api<Annotation[]>(`/api/episodes/${episodeId}/annotations`, { body: { items } });
        setAnnotations((a) => [...a, ...created].sort((x, y) => x.startMs - y.startMs));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [episodeId, setAnnotations]
  );

  // ---- browser speech (Chrome Web Speech API): timestamps come straight from the player clock
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const activeRef = useRef(false);
  const uttStart = useRef<number | null>(null);

  const startBrowser = () => {
    const SR = getSR();
    if (!SR) return setError("This browser has no built-in speech recognition. Use Chrome, or pick a provider.");
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (uttStart.current === null) uttStart.current = Math.max(0, clock.state.timeMs - 600);
        if (r.isFinal) {
          const said = r[0].transcript.trim();
          if (said) void save([{ startMs: Math.round(uttStart.current), endMs: Math.round(clock.state.timeMs), text: said, label: null, source: "BROWSER_SPEECH", providerName: "Chrome" }]);
          uttStart.current = null;
        } else live += r[0].transcript;
      }
      setInterim(live);
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      setError(e.error === "not-allowed" ? "Microphone access was blocked. Allow it in the address bar." : `Speech recognition: ${e.error}`);
      activeRef.current = false;
    };
    // Chrome ends continuous sessions on its own every so often; keep going.
    rec.onend = () => {
      if (activeRef.current) {
        try {
          rec.start();
        } catch {
          /* already started */
        }
      } else {
        setListening(false);
        setInterim("");
      }
    };
    recRef.current = rec;
    activeRef.current = true;
    rec.start();
    setListening(true);
  };

  // ---- provider speech: record the mic, and a (audio time -> video time) map
  // sampled every 100 ms, so pauses, seeks and speed changes while narrating
  // still land every segment on the right moment of the video.
  const mediaRef = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[]; map: [number, number][]; timer: number; t0: number } | null>(null);

  const startProvider = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
      const rec = new MediaRecorder(stream, { mimeType: mime || undefined, audioBitsPerSecond: 32000 });
      const t0 = performance.now();
      const state = { rec, stream, chunks: [] as Blob[], map: [[0, clock.state.timeMs]] as [number, number][], timer: 0, t0 };
      state.timer = window.setInterval(() => state.map.push([performance.now() - t0, clock.state.timeMs]), 100);
      rec.ondataavailable = (e) => e.data.size && state.chunks.push(e.data);
      rec.start(1000);
      mediaRef.current = state;
      setListening(true);
    } catch {
      setError("Couldn't open the microphone. Allow it in the address bar.");
    }
  };

  const stopProvider = async () => {
    const m = mediaRef.current;
    if (!m) return;
    mediaRef.current = null;
    clearInterval(m.timer);
    m.map.push([performance.now() - m.t0, clock.state.timeMs]);
    await new Promise<void>((resolve) => {
      m.rec.onstop = () => resolve();
      m.rec.stop();
    });
    m.stream.getTracks().forEach((tr) => tr.stop());
    setListening(false);
    const blob = new Blob(m.chunks, { type: m.rec.mimeType || "audio/webm" });
    const toVideo = (audioMs: number) => {
      const map = m.map;
      let i = 0;
      while (i < map.length - 1 && map[i + 1][0] <= audioMs) i++;
      const [a0, v0] = map[i];
      const [a1, v1] = map[Math.min(i + 1, map.length - 1)];
      return a1 === a0 ? v0 : v0 + ((audioMs - a0) / (a1 - a0)) * (v1 - v0);
    };
    setTranscribing(true);
    try {
      const form = new FormData();
      form.set("audio", blob, "narration.webm");
      form.set("providerId", engine);
      form.set("collectionId", episodeId);
      form.set("videoStartMs", "0");
      form.set("rate", "1");
      form.set("language", lang.split("-")[0]);
      const res = await fetch(withBase("/api/stt/transcribe"), { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Transcription failed");
      const segs = (data.segments as { startMs: number; endMs: number; text: string }[]).map((s) => ({
        startMs: Math.round(toVideo(s.startMs)),
        endMs: Math.round(toVideo(s.endMs)),
        text: s.text,
        label: null,
        source: "PROVIDER" as const,
        providerName: data.provider as string,
      }));
      await save(segs);
      if (!segs.length) setError("The provider heard no speech in that recording.");
    } catch (e) {
      setError((e as Error).message);
    }
    setTranscribing(false);
  };

  const start = () => {
    setError(null);
    if (engine === "browser") startBrowser();
    else void startProvider();
  };
  const stop = () => {
    if (recRef.current) {
      activeRef.current = false;
      recRef.current.stop();
      recRef.current = null;
    }
    if (mediaRef.current) void stopProvider();
    setWholeVideo(false);
  };
  // Latest `stop` for effects/callbacks (it reads current engine/language).
  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  });

  // "Annotate whole video": play from the start while narrating; stop at the end.
  useEffect(() => {
    if (!wholeVideo) return;
    clock.setOnEnded(() => stopRef.current());
    return () => clock.setOnEnded(null);
  }, [wholeVideo, clock]);

  // Leaving the page: stop the microphone.
  useEffect(
    () => () => {
      activeRef.current = false;
      recRef.current?.abort();
      const m = mediaRef.current;
      if (m) {
        clearInterval(m.timer);
        m.rec.stop();
        m.stream.getTracks().forEach((tr) => tr.stop());
      }
    },
    []
  );

  // Keep the active annotation in view.
  useEffect(() => {
    if (!activeId) return;
    listRef.current?.querySelector(`[data-id="${activeId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeId]);

  const addManual = async () => {
    if (!text.trim() && !label) return;
    await save([{ startMs: Math.round(t), endMs: Math.round(t + 1000), text: text.trim() || label!, label, source: "MANUAL", providerName: null }]);
    setText("");
    setLabel(null);
  };

  const exportCsv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = [["start_ms", "end_ms", "label", "text", "source", "author"], ...annotations.map((a) => [a.startMs, a.endMs, a.label ?? "", a.text, a.source, a.author.name])];
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map((c) => esc(String(c))).join(",")).join("\n")], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `episode-${episodeId}-annotations.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col">
      {canAnnotate && (
        <div className="space-y-3 border-b border-line p-4">
          <div className="rounded-xl border border-line bg-bg-alt/50 p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <Mic className="size-4 text-accent" /> Speech-to-text
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select className="input h-9 py-0 text-sm" value={engine} onChange={(e) => setEngine(e.target.value)} disabled={listening} aria-label="Speech engine">
                <option value="browser" disabled={!srSupported}>
                  Chrome (built-in){srSupported ? "" : " – unavailable"}
                </option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select className="input h-9 py-0 text-sm" value={lang} onChange={(e) => setLang(e.target.value)} disabled={listening} aria-label="Language">
                {LANGS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-2 flex gap-2">
              {!listening ? (
                <>
                  <Button size="sm" variant="primary" className="flex-1" onClick={start} disabled={transcribing}>
                    <Mic className="size-3.5" /> Narrate
                  </Button>
                  <Button
                    size="sm"
                    className="flex-1"
                    disabled={transcribing}
                    onClick={() => {
                      clock.seek(0);
                      setWholeVideo(true);
                      start();
                      clock.play();
                    }}
                    title="Plays from the start at the current speed while you narrate; stops at the end"
                  >
                    <Wand2 className="size-3.5" /> Annotate whole video
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="danger" className="flex-1" onClick={stop}>
                  <MicOff className="size-3.5" /> Stop{wholeVideo ? " (whole-video pass)" : ""}
                </Button>
              )}
            </div>
            {listening && (
              <div className="mt-2 flex items-start gap-2 text-xs">
                <span className="pulse-dot mt-1 size-2 shrink-0 rounded-full bg-bad" />
                <span className="text-muted">{interim || (engine === "browser" ? "Listening… describe what the hands do." : "Recording… press Stop to transcribe.")}</span>
              </div>
            )}
            {transcribing && <div className="mt-2 text-xs text-muted">Transcribing with the provider…</div>}
            <p className="mt-2 text-[11px] leading-snug text-muted">
              Recordings have no audio track, so you narrate while it plays and each phrase is stamped at that moment of the video.
              {engine === "browser" && " Chrome sends your voice (not the video) to Google for recognition."}
              {superAdmin && " Add Whisper/Deepgram providers in Settings."}
            </p>
          </div>

          <div>
            <div className="mb-1.5 flex flex-wrap gap-1">
              {GESTURES.map((g) => (
                <button
                  key={g}
                  onClick={() => setLabel(label === g ? null : g)}
                  className={clsx("rounded-full border px-2 py-0.5 text-[11px] font-medium transition", label === g ? "border-accent bg-accent-soft text-ink" : "border-line text-muted hover:border-accent hover:text-ink")}
                >
                  {g}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                className="input h-9 py-0 text-sm"
                placeholder={`Note at ${fmtClock(t)}… (M)`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void addManual();
                }}
                data-annotation-input
              />
              <Button size="sm" variant="primary" className="h-9" onClick={addManual} disabled={!text.trim() && !label}>
                <Plus className="size-4" />
              </Button>
            </div>
          </div>
          {error && (
            <p className="rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad" onClick={() => setError(null)}>
              {error}
            </p>
          )}
        </div>
      )}

      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <span className="text-[11px] font-semibold tracking-wider text-muted uppercase">{annotations.length} annotations</span>
        {annotations.length > 0 && (
          <button className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" onClick={exportCsv}>
            <Download className="size-3" /> CSV
          </button>
        )}
      </div>
      <ul ref={listRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
        {annotations.map((a) => (
          <li
            key={a.id}
            data-id={a.id}
            className={clsx("group rounded-lg border px-2.5 py-2 transition", a.id === activeId ? "border-accent bg-accent-soft/60" : "border-transparent hover:bg-bg-alt/60")}
          >
            <div className="flex items-center gap-2">
              <button className="font-mono text-xs font-semibold text-accent hover:underline" onClick={() => clock.seek(a.startMs)}>
                {fmtClock(a.startMs)}
              </button>
              {a.label && <span className="rounded-full bg-bg-alt px-1.5 text-[10px] font-semibold">{a.label}</span>}
              <span className="ml-auto text-[10px] text-muted">
                {a.source === "PROVIDER" ? a.providerName : SOURCE_LABEL[a.source]} · {a.author.name}
              </span>
              {canAnnotate && (superAdmin || a.author.id === viewerId) && (
                <span className="flex gap-0.5 opacity-0 transition group-hover:opacity-100">
                  <button className="rounded p-1 text-muted hover:text-ink" title="Edit" onClick={() => setEditing(a.id)}>
                    <Pencil className="size-3" />
                  </button>
                  <button
                    className="rounded p-1 text-muted hover:text-bad"
                    title="Delete"
                    onClick={async () => {
                      await api(`/api/episodes/${episodeId}/annotations/${a.id}`, { method: "DELETE" }).catch((e) => setError(e.message));
                      setAnnotations((x) => x.filter((y) => y.id !== a.id));
                    }}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </span>
              )}
            </div>
            {editing === a.id ? (
              <EditBox
                annotation={a}
                currentMs={t}
                onCancel={() => setEditing(null)}
                onSave={async (patch) => {
                  try {
                    const u = await api<Annotation>(`/api/episodes/${episodeId}/annotations/${a.id}`, { method: "PATCH", body: patch });
                    setAnnotations((x) => x.map((y) => (y.id === a.id ? u : y)).sort((p, q) => p.startMs - q.startMs));
                    setEditing(null);
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              />
            ) : (
              <p className="mt-0.5 text-sm leading-snug">{a.text}</p>
            )}
          </li>
        ))}
        {!annotations.length && (
          <li className="px-3 py-8 text-center text-sm text-muted">
            <Sparkles className="mx-auto mb-2 size-5 text-accent" />
            No annotations yet. Narrate while it plays, or type a note at the current time.
          </li>
        )}
      </ul>
    </div>
  );
}

function EditBox({
  annotation,
  currentMs,
  onSave,
  onCancel,
}: {
  annotation: Annotation;
  currentMs: number;
  onSave: (p: { text: string; startMs: number; endMs: number }) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(annotation.text);
  const [start, setStart] = useState(annotation.startMs);
  const [end, setEnd] = useState(annotation.endMs);
  return (
    <div className="mt-1.5 space-y-1.5" onKeyDown={(e) => e.stopPropagation()}>
      <textarea className="input min-h-16 text-sm" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <button className="rounded border border-line px-1.5 py-0.5 hover:border-accent" onClick={() => setStart(Math.round(currentMs))}>
          start = {fmtClock(start)} ⟵ now
        </button>
        <button className="rounded border border-line px-1.5 py-0.5 hover:border-accent" onClick={() => setEnd(Math.round(currentMs))}>
          end = {fmtClock(end)} ⟵ now
        </button>
        <span className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" onClick={() => onSave({ text, startMs: start, endMs: Math.max(start, end) })} disabled={!text.trim()}>
            Save
          </Button>
        </span>
      </div>
    </div>
  );
}
