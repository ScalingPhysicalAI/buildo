// Checks the streaming, resumable processor (src/stream.ts) against the
// in-memory one (decryptEpisode + artifactFiles, itself verified against
// the hardware team's tools by verify-decrypt.ts), on every reference
// capture, three ways:
//   1. in one go;
//   2. forced to stop after EVERY chunk / glove file, with the saved state
//      round-tripped through JSON between runs (what production does between
//      function invocations);
//   3. like 2, with gloves split into many small files: the concatenated
//      rows must equal the single-file output.
// Every video chunk, glove file and the manifest (except createdAt) must be
// byte-identical. Also runs a Preview-format recording through both paths.
//
//   pnpm --filter @looni/episode verify:stream [episodes-dir] [server_keys.json]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { artifactFiles, GLOVE_STRIDE } from "../src/artifact";
import { decryptEpisode, type DeviceKey, type RawEpisodeFiles } from "../src/decrypt";
import { previewEpisode } from "../src/preview";
import { memorySource, runEpisodeJob, type EpisodeJobState, type RawSources } from "../src/stream";

const root = process.argv[2] ?? join(__dirname, "..", "..", "..", "apps", "portal", ".decrypted-episodes");
const keysPath = process.argv[3] ?? join(__dirname, "..", "..", "..", "apps", "portal", "keys", "server_keys.json");

const keyFile = JSON.parse(readFileSync(keysPath, "utf8")) as { keys: { pair: number; device: string; key_hex: string }[] };
const ring = new Map<number, DeviceKey>();
for (const k of keyFile.keys) {
  const e = ring.get(k.pair) ?? { pairNumber: k.pair, glasses: null, gloves: null };
  if (k.device === "glasses") e.glasses = Buffer.from(k.key_hex, "hex");
  if (k.device === "gloves") e.gloves = Buffer.from(k.key_hex, "hex");
  ring.set(k.pair, e);
}
for (const [name, file] of [
  ["glasses", "glasses_enc_key.bin"],
  ["gloves", "glove_enc_key.bin"],
] as const) {
  const p = join(__dirname, "..", "..", "..", "apps", "mobile", file);
  if (existsSync(p)) {
    const e = ring.get(0) ?? { pairNumber: 0, glasses: null, gloves: null };
    e[name] = readFileSync(p);
    ring.set(0, e);
  }
}
const keyRing = [...ring.values()];

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` (${detail})` : ""}`);
  }
};

function readTree(dir: string): RawEpisodeFiles {
  const out: RawEpisodeFiles = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

const sourcesOf = (raw: RawEpisodeFiles): RawSources => Object.fromEntries(Object.entries(raw).map(([n, b]) => [n, memorySource(b)]));

async function runStream(raw: RawEpisodeFiles, mode: "once" | "resume", glovesPerFile?: number) {
  const out = new Map<string, Buffer>();
  const sink = { write: async (name: string, body: Buffer) => void out.set(name, Buffer.from(body)) };
  let state: EpisodeJobState | null = null;
  for (let runs = 1; ; runs++) {
    const r = await runEpisodeJob({ sources: sourcesOf(raw), keyRing, sink, state, deadline: mode === "once" ? Infinity : 0, glovesPerFile });
    if (r.status === "YIELD") {
      state = JSON.parse(JSON.stringify(r.state)) as EpisodeJobState;
      if (runs > 100000) throw new Error("never finished");
      continue;
    }
    return { result: r, out, runs };
  }
}

function manifestWithoutDate(b: Buffer | undefined): string {
  const m = JSON.parse(b?.toString("utf8") ?? "{}");
  delete m.createdAt;
  return JSON.stringify(m);
}

/** Glove rows (all LGV1 files of a side concatenated), for comparing split vs single-file output. */
function gloveRows(out: Map<string, Buffer>, files: string[] | undefined): Buffer {
  return Buffer.concat((files ?? []).map((f) => out.get(f)!.subarray(8)));
}

async function compare(label: string, raw: RawEpisodeFiles, expected: ReturnType<typeof artifactFiles>, expectNoKey: boolean) {
  const want = new Map(expected.files.map((f) => [f.name, f.body]));
  for (const mode of ["once", "resume"] as const) {
    const { result, out, runs } = await runStream(raw, mode);
    if (expectNoKey) {
      check(`${label} [${mode}] NO_KEY`, result.status === "NO_KEY", result.status);
      continue;
    }
    check(`${label} [${mode}] READY`, result.status === "READY", result.status);
    check(`${label} [${mode}] same file set`, [...want.keys()].sort().join() === [...out.keys()].sort().join(), `${[...out.keys()].length} vs ${want.size}`);
    for (const [name, body] of want) {
      if (name === "manifest.json") continue;
      check(`${label} [${mode}] ${name} identical`, !!out.get(name)?.equals(body));
    }
    check(`${label} [${mode}] manifest identical`, manifestWithoutDate(out.get("manifest.json")) === manifestWithoutDate(want.get("manifest.json")));
    if (mode === "resume") console.log(`  ${label}: resumed ${runs - 1} times, ${want.size} files identical`);
  }
  if (expectNoKey) return;
  // Gloves split into many files.
  const { out } = await runStream(raw, "resume", 37);
  const m = JSON.parse(out.get("manifest.json")!.toString("utf8"));
  for (const side of ["left", "right"] as const) {
    const single = expected.manifest.gloves[side];
    if (!single.count) continue;
    const split = gloveRows(out, m.gloves[side].files);
    const whole = want.get(single.file!)!.subarray(8);
    const files = m.gloves[side].files as string[];
    check(`${label} gloves ${side} split rows identical`, split.equals(whole), `${files.length} files`);
    check(`${label} gloves ${side} split count`, m.gloves[side].count === single.count && split.length === single.count * GLOVE_STRIDE * 4);
    check(`${label} gloves ${side} file kept first part`, m.gloves[side].file === files[0]);
  }
}

async function main() {
  // Device captures only: Preview recordings are covered by verify-preview.ts (and the synthetic preview below).
  const isPreview = (id: string) => existsSync(join(root, id, "raw", "episode.json")) && /"looni-preview-v1"/.test(readFileSync(join(root, id, "raw", "episode.json"), "utf8"));
  const ids = readdirSync(root).filter((id) => existsSync(join(root, id, "raw")) && !isPreview(id));
  console.log(`Streaming processor vs in-memory, ${ids.length} reference captures:`);
  let lastJpegs: Buffer[] = [];
  for (const id of ids) {
    const raw = readTree(join(root, id, "raw"));
    const ep = decryptEpisode(raw, keyRing);
    const anyKey = ep.glassesPair !== null || ep.glovesPair.left !== null || ep.glovesPair.right !== null;
    const noKey = !anyKey && ep.warnings.some((w) => /no registered device key/i.test(w));
    await compare(id, raw, artifactFiles(ep), noKey);
    if (ep.video.left.frames.length > lastJpegs.length) lastJpegs = ep.video.left.frames.map((f) => f.jpeg);
  }

  // A Preview-format recording built from real JPEGs.
  const frames = lastJpegs.slice(0, 300);
  const video = (startMs: number) =>
    Buffer.concat(
      frames.map((jpeg, i) => {
        const h = Buffer.alloc(12);
        h.writeUInt32LE(jpeg.length, 0);
        h.writeUInt32LE((i * 3000) >>> 0, 4);
        h.writeUInt32LE(startMs + Math.round((i * 1000) / 30), 8);
        return Buffer.concat([h, jpeg]);
      })
    );
  const glove = Buffer.concat(
    Array.from({ length: 500 }, (_, i) => {
      const f = Buffer.alloc(302);
      f.writeUInt32LE(7, 0);
      f.writeUInt32LE(i + 1, 4);
      f.writeBigUInt64LE(BigInt(1000 + i * 10), 8);
      f.writeUInt8(1, 16);
      f.writeFloatLE(1, 17);
      return f;
    })
  );
  const preview: RawEpisodeFiles = {
    "episode.json": Buffer.from(JSON.stringify({ format: "looni-preview-v1", episodeName: "preview_x_1", environment: "home", durationSec: 10, glove: {} })),
    "preview-video-left.bin": video(0),
    // Last frame cut off, as when the app is killed mid-write.
    "preview-video-right.bin": video(33).subarray(0, video(33).length - 100),
    "preview-glove-left.bin": Buffer.concat([glove, Buffer.alloc(50)]),
  };
  await compare("preview", preview, artifactFiles(previewEpisode(preview)), false);

  console.log(failures ? `\n${failures} check(s) failed.` : "\nStreaming output is identical to the in-memory pipeline.");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
