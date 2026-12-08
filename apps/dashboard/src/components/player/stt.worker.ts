// Speech-to-text in a Web Worker: OpenAI's open-source Whisper model run in
// the browser by transformers.js (Apache-2.0). Free, no API key, and the audio
// never leaves this computer. The model files are downloaded once from
// Hugging Face and cached by the browser; the ONNX Runtime comes from this app
// (public/ort, see scripts/copy-ort.mjs).
//
// In:  { type: "run", audio: Float32Array (16 kHz mono), language: "auto" | "en" | "hi" | ..., model, ortBase }
// Out: { type: "progress", file, loaded, total } | { type: "status", text }
//      { type: "done", chunks: { start: number; end: number | null; text: string }[] } | { type: "error", message }

import { env, pipeline } from "@huggingface/transformers";

type Asr = (audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }>;

let asr: Promise<Asr> | null = null;
let loaded = "";

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data as { type: "run"; audio: Float32Array; language: string; model: string; ortBase: string };
  if (msg.type !== "run") return;
  try {
    env.allowLocalModels = false;
    env.useWasmCache = false; // load the runtime straight from our own URL (no blob: script)
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmPaths = { mjs: `${msg.ortBase}ort-wasm-simd-threaded.asyncify.mjs`, wasm: `${msg.ortBase}ort-wasm-simd-threaded.asyncify.wasm` };
    wasm.numThreads = 1; // threads need cross-origin isolation, which this app doesn't enable
    if (!asr || loaded !== msg.model) {
      loaded = msg.model;
      self.postMessage({ type: "status", text: "Loading the speech model…" });
      asr = pipeline("automatic-speech-recognition", msg.model, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status === "progress") self.postMessage({ type: "progress", file: p.file, loaded: p.loaded, total: p.total });
        },
      }) as unknown as Promise<Asr>;
    }
    const run = await asr;
    self.postMessage({ type: "status", text: "Transcribing…" });
    const out = await run(msg.audio, {
      ...(msg.language === "auto" ? {} : { language: msg.language }),
      task: "transcribe",
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: true,
    });
    const chunks = (out.chunks?.length ? out.chunks : [{ timestamp: [0, null] as [number, number | null], text: out.text }]).map((c) => ({
      start: c.timestamp[0] ?? 0,
      end: c.timestamp[1],
      text: c.text.trim(),
    }));
    self.postMessage({ type: "done", chunks: chunks.filter((c) => c.text) });
  } catch (err) {
    asr = null;
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
