// Copies the ONNX Runtime (WebAssembly) files that in-browser speech-to-text
// (Whisper via transformers.js) needs into public/ort, so they're served from
// this app instead of a third-party CDN (the CSP only allows our own scripts).
// Runs before `next dev` / `next build`; public/ort is not committed.
import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

// pnpm keeps a package's dependencies next to it: .../node_modules/{@huggingface/transformers, onnxruntime-web}
const transformers = realpathSync(join(import.meta.dirname, "..", "node_modules", "@huggingface", "transformers"));
const ort = join(dirname(dirname(transformers)), "onnxruntime-web", "dist");
const out = join(import.meta.dirname, "..", "public", "ort");
mkdirSync(out, { recursive: true });
for (const f of ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]) copyFileSync(join(ort, f), join(out, f));
console.log(`copy-ort: ONNX Runtime web files -> public/ort`);
