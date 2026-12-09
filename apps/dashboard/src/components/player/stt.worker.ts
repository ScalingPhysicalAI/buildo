// Speech-to-text in a Web Worker: OpenAI's open-source Whisper model run in
// the browser by transformers.js (Apache-2.0). Free, no API key, and the audio
// never leaves this computer. The model files are downloaded once from
// Hugging Face and cached by the browser; the ONNX Runtime comes from this app
// (public/ort, see scripts/copy-ort.mjs).
//
// Same method as the mobile app's live subtitles and the standalone
// speech-to-text page:
//   - the audio is cut at pauses (3-25 s pieces), so Hindi/English switches
//     land in different pieces (Whisper reads a piece in one language and
//     drops whatever follows a switch);
//   - each piece's language is detected the way Whisper does it, with the
//     small whisper-tiny model (the library alone assumes English, which
//     garbles Hindi);
//   - neighbouring same-language pieces are joined (up to ~28 s) and the
//     chosen model runs once per run, translating to English or keeping the
//     spoken language.
//
// In:  { type: "run", audio: Float32Array (16 kHz mono), language: "auto" | code, task: "translate" | "transcribe", model, ortBase }
// Out: { type: "progress", file, loaded, total } | { type: "status", text }
//      { type: "done", chunks: { start: number; end: number | null; text: string; language?: string }[] } | { type: "error", message }

import { env, pipeline, Tensor } from "@huggingface/transformers";

type Asr = ((audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }>) & {
  processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  model: (inputs: Record<string, unknown>) => Promise<{ logits: { dims: number[]; data: Float32Array } }>;
  tokenizer: { _tokenizer: { token_to_id: (t: string) => number | null } };
};

const RATE = 16000;
const MIN_S = 3;
const MAX_S = 25;
const SEARCH_S = 4;
const PAUSE_S = 0.35;
const GROUP_S = 28;
const FRAME = Math.round(0.02 * RATE);
const DETECTOR = "onnx-community/whisper-tiny";
const CODES =
  "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(" ");

const loaded = new Map<string, Promise<Asr>>();

function load(model: string, quiet = false): Promise<Asr> {
  let p = loaded.get(model);
  if (!p) {
    if (!quiet) self.postMessage({ type: "status", text: "Loading the speech model…" });
    p = pipeline("automatic-speech-recognition", model, {
      dtype: "q8",
      device: "wasm",
      progress_callback: (x: { status: string; file?: string; loaded?: number; total?: number }) => {
        if (x.status === "progress" && x.file) self.postMessage({ type: "progress", file: `${model}/${x.file}`, loaded: x.loaded, total: x.total });
      },
    }) as unknown as Promise<Asr>;
    p.catch(() => loaded.delete(model));
    loaded.set(model, p);
  }
  return p;
}

async function detectLanguage(asr: Asr, piece: Float32Array): Promise<string> {
  const id = (t: string) => asr.tokenizer._tokenizer.token_to_id(t);
  const sot = id("<|startoftranscript|>");
  const { input_features } = await asr.processor(piece);
  const out = await asr.model({ input_features, decoder_input_ids: new Tensor("int64", BigInt64Array.from([BigInt(sot ?? 0)]), [1, 1]) });
  const V = out.logits.dims[out.logits.dims.length - 1];
  const row = out.logits.data.subarray(out.logits.data.length - V);
  let best = "en";
  let bestV = -Infinity;
  for (const c of CODES) {
    const i = id(`<|${c}|>`);
    if (i != null && row[i] > bestV) [best, bestV] = [c, row[i]];
  }
  return best;
}

/** Pieces of speech (sample ranges) cut at pauses. */
function pieces(audio: Float32Array): [number, number][] {
  const n = Math.floor(audio.length / FRAME);
  const level = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    for (let k = f * FRAME; k < (f + 1) * FRAME; k++) e += audio[k] * audio[k];
    level[f] = Math.sqrt(e / FRAME);
  }
  const sorted = Float32Array.from(level).sort();
  const quiet = Math.max(0.004, (sorted[Math.floor(sorted.length * 0.15)] ?? 0) * 2.5);
  const pauseFrames = Math.round(PAUSE_S / 0.02);
  const out: [number, number][] = [];
  let start = 0;
  let run = 0;
  for (let f = 0; f < n; f++) {
    run = level[f] < quiet ? run + 1 : 0;
    const len = (f - start) * 0.02;
    if (len >= MIN_S && run === pauseFrames) {
      const cut = f - Math.floor(run / 2);
      out.push([start * FRAME, cut * FRAME]);
      start = cut;
    } else if (len >= MAX_S) {
      let cut = f;
      for (let g = f - Math.round(SEARCH_S / 0.02); g < f; g++) if (level[g] < level[cut]) cut = g;
      out.push([start * FRAME, cut * FRAME]);
      start = cut;
      run = 0;
    }
  }
  if (start * FRAME < audio.length) out.push([start * FRAME, audio.length]);
  return out;
}

const rms = (a: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, a.length / 4));
};
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data as { type: "run"; audio: Float32Array; language: string; task?: "translate" | "transcribe"; model: string; ortBase: string };
  if (msg.type !== "run") return;
  try {
    env.allowLocalModels = false;
    env.useWasmCache = false; // load the runtime straight from our own URL (no blob: script)
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmPaths = { mjs: `${msg.ortBase}ort-wasm-simd-threaded.asyncify.mjs`, wasm: `${msg.ortBase}ort-wasm-simd-threaded.asyncify.wasm` };
    wasm.numThreads = 1; // threads need cross-origin isolation, which this app doesn't enable
    const task = msg.task ?? "translate";
    const fixed = msg.language === "auto" ? null : msg.language;
    const asr = await load(msg.model);
    const detector = fixed ? null : msg.model === DETECTOR ? asr : await load(DETECTOR, true);
    const audio = msg.audio;
    const total = audio.length / RATE;
    const chunks: { start: number; end: number | null; text: string; language?: string }[] = [];

    const flush = async (g: { a: number; b: number; lang: string }) => {
      self.postMessage({ type: "status", text: `Transcribing ${clock(g.a / RATE)} / ${clock(total)}…` });
      const piece = audio.subarray(g.a, g.b);
      const offset = g.a / RATE;
      const out = await asr(piece, { language: g.lang, task, return_timestamps: true });
      const raw = out.chunks?.length ? out.chunks : [{ timestamp: [0, null] as [number, number | null], text: out.text }];
      for (const c of raw) {
        const text = (c.text ?? "").trim();
        if (!text) continue;
        chunks.push({ start: offset + (c.timestamp[0] ?? 0), end: c.timestamp[1] == null ? offset + piece.length / RATE : offset + c.timestamp[1], text, language: g.lang });
      }
    };

    self.postMessage({ type: "status", text: "Finding speech…" });
    let group: { a: number; b: number; lang: string } | null = null;
    for (const [a, b] of pieces(audio)) {
      const piece = audio.subarray(a, b);
      if (rms(piece) <= 0.003) {
        if (group && (b - group.a) / RATE <= GROUP_S) group.b = b;
        continue;
      }
      const lang = fixed ?? (await detectLanguage(detector!, piece));
      if (group && group.lang === lang && (b - group.a) / RATE <= GROUP_S) {
        group.b = b;
        continue;
      }
      if (group) await flush(group);
      group = { a, b, lang };
    }
    if (group) await flush(group);
    self.postMessage({ type: "done", chunks });
  } catch (err) {
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
