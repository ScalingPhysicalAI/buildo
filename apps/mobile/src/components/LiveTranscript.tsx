// Live subtitles for the glasses' microphone on the Test (Preview) screen:
// OpenAI's open-source Whisper (base model, 8-bit), run by transformers.js
// in a hidden WebView -- the same model and library the dashboard's
// microphone panel uses. Free, no API key; the audio never leaves the phone
// (only the public model files are downloaded once, then cached).
//
// The audio is cut at pauses into pieces of 3-12 s; each piece's spoken
// language is detected the way Whisper does it (the library alone would
// assume English and garble Hindi), then it's transcribed, or translated to
// English (Hindi, English or mixed speech -> English text).
import { Buffer } from "buffer";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

export interface LiveTranscriptHandle {
  /** 16 kHz mono 16-bit little-endian samples. */
  push(pcmLE: Uint8Array): void;
}

export interface TranscriptLine {
  startSec: number;
  text: string;
  lang: string | null;
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module">
import { env, pipeline, Tensor } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
env.allowLocalModels = false;
const RATE = 16000, MIN_S = 3, MAX_S = 12, FRAME = 320;
const CODES = "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(" ");
const post = (m) => window.ReactNativeWebView.postMessage(JSON.stringify(m));
let asr = null, loading = null, task = "translate", buf = new Float32Array(0), offset = 0, busy = false, langs = [], sot = 0;
async function load() {
  if (asr) return asr;
  loading ??= pipeline("automatic-speech-recognition", "onnx-community/whisper-base", { device: "wasm", dtype: "q8",
    progress_callback: (p) => { if (p.status === "progress" && p.total) post({ type: "status", text: "Downloading the speech model " + Math.round((p.loaded / p.total) * 100) + "%" }); } });
  asr = await loading;
  const id = (t) => asr.tokenizer._tokenizer.token_to_id(t);
  langs = CODES.map((c) => [c, id("<|" + c + "|>")]).filter(([, i]) => i != null);
  sot = id("<|startoftranscript|>");
  post({ type: "status", text: "Listening" });
  return asr;
}
async function detect(piece) {
  const { input_features } = await asr.processor(piece);
  const out = await asr.model({ input_features, decoder_input_ids: new Tensor("int64", BigInt64Array.from([BigInt(sot)]), [1, 1]) });
  const V = out.logits.dims.at(-1), row = out.logits.data.subarray(out.logits.data.length - V);
  let best = "en", bv = -Infinity;
  for (const [c, i] of langs) if (row[i] > bv) [best, bv] = [c, row[i]];
  return best;
}
const level = (a, s, e) => { let x = 0; for (let k = s; k < e; k++) x += a[k] * a[k]; return Math.sqrt(x / Math.max(1, e - s)); };
function cut() {
  const n = buf.length;
  if (n < MIN_S * RATE) return 0;
  // first pause (>= 0.3 s quiet) after MIN_S, else the quietest point before MAX_S
  const quiet = 0.01; let run = 0;
  for (let f = Math.floor(MIN_S * RATE / FRAME); (f + 1) * FRAME <= Math.min(n, MAX_S * RATE); f++) {
    run = level(buf, f * FRAME, (f + 1) * FRAME) < quiet ? run + 1 : 0;
    if (run >= 15) return (f - 7) * FRAME;
  }
  if (n < MAX_S * RATE) return 0;
  let best = MAX_S * RATE, bl = Infinity;
  for (let f = Math.floor((MAX_S - 3) * RATE / FRAME); (f + 1) * FRAME <= MAX_S * RATE; f++) { const l = level(buf, f * FRAME, (f + 1) * FRAME); if (l < bl) [bl, best] = [l, (f + 1) * FRAME]; }
  return best;
}
async function tick() {
  if (busy || !asr) return;
  const n = cut();
  if (!n) return;
  const piece = buf.slice(0, n); buf = buf.slice(n); const start = offset; offset += n / RATE;
  if (level(piece, 0, piece.length) < 0.004) return;
  busy = true;
  try {
    const lang = await detect(piece);
    const out = await asr(piece, { language: lang, task });
    const text = (out.text || "").trim();
    if (text) post({ type: "text", startSec: start, text, lang });
  } catch (e) { post({ type: "status", text: "Error: " + (e && e.message ? e.message : e) }); }
  busy = false;
  if (buf.length > 60 * RATE) { const drop = buf.length - 30 * RATE; buf = buf.slice(drop); offset += drop / RATE; post({ type: "status", text: "This phone is behind: skipped some audio" }); }
}
setInterval(tick, 400);
function onMessage(e) {
  let m; try { m = JSON.parse(e.data); } catch { return; }
  if (m.type === "start") { task = m.task || task; post({ type: "status", text: "Loading the speech model…" }); load().catch((err) => post({ type: "status", text: "Couldn't load the model: " + err.message })); }
  else if (m.type === "task") task = m.task;
  else if (m.type === "audio") {
    const bin = atob(m.b64), n = bin.length >> 1, f = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v & 0x8000) v -= 0x10000; f[i] = v / 32768; }
    const nb = new Float32Array(buf.length + n); nb.set(buf); nb.set(f, buf.length); buf = nb;
  }
}
window.addEventListener("message", onMessage);
document.addEventListener("message", onMessage);
post({ type: "ready" });
</script></body></html>`;

/**
 * Hidden Whisper runner + the subtitle lines. Only loads (and downloads the
 * model) while `enabled`.
 */
export const LiveTranscript = forwardRef<LiveTranscriptHandle, { enabled: boolean; task: "translate" | "transcribe"; color: string; muted: string }>(
  function LiveTranscript({ enabled, task, color, muted }, ref) {
    const web = useRef<WebView>(null);
    const ready = useRef(false);
    const pending = useRef<Uint8Array[]>([]);
    const pendingBytes = useRef(0);
    const [status, setStatus] = useState<string>("Off");
    const [lines, setLines] = useState<TranscriptLine[]>([]);

    const send = useCallback((m: unknown) => web.current?.postMessage(JSON.stringify(m)), []);

    useImperativeHandle(
      ref,
      () => ({
        push(pcmLE: Uint8Array) {
          if (!enabled || !ready.current) return;
          pending.current.push(pcmLE);
          pendingBytes.current += pcmLE.length;
          // ~0.5 s per message to the WebView
          if (pendingBytes.current >= 16000) {
            const all = Buffer.concat(pending.current.map((p) => Buffer.from(p)));
            pending.current = [];
            pendingBytes.current = 0;
            send({ type: "audio", b64: all.toString("base64") });
          }
        },
      }),
      [enabled, send]
    );

    const onMessage = useCallback(
      (e: WebViewMessageEvent) => {
        let m: { type: string; text?: string; startSec?: number; lang?: string | null };
        try {
          m = JSON.parse(e.nativeEvent.data);
        } catch {
          return;
        }
        if (m.type === "ready") {
          ready.current = true;
          send({ type: "start", task });
        } else if (m.type === "status") setStatus(m.text ?? "");
        else if (m.type === "text") setLines((l) => [...l, { startSec: m.startSec ?? 0, text: m.text ?? "", lang: m.lang ?? null }].slice(-6));
      },
      [send, task]
    );

    // A change of output (translate / original) applies to the next pieces.
    useEffect(() => {
      if (ready.current) send({ type: "task", task });
    }, [task, send]);

    return (
      <View>
        {enabled && (
          <View style={styles.hidden} pointerEvents="none">
            <WebView
              ref={web}
              source={{ html: HTML, baseUrl: "https://localhost/" }}
              originWhitelist={["*"]}
              javaScriptEnabled
              onMessage={onMessage}
              onLoadStart={() => {
                ready.current = false;
              }}
            />
          </View>
        )}
        <Text style={[styles.status, { color: muted }]}>{enabled ? status : "Live subtitles are off"}</Text>
        {lines.map((l, i) => (
          <Text key={`${l.startSec}-${i}`} style={[styles.line, { color: i === lines.length - 1 ? color : muted }]}>
            {l.lang ? `[${l.lang}] ` : ""}
            {l.text}
          </Text>
        ))}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
  status: { fontSize: 12, marginTop: 6 },
  line: { fontSize: 15, lineHeight: 21, marginTop: 4 },
});
