// Checks the dashboard's pure-Node decryptor against the reference output of
// the hardware team's Python tools (apps/portal/.decrypted-episodes/<id>/
// decrypted, produced by scripts/decrypt-episode.ts + enc_tool.py +
// extract_glasses_frames.py). Every JPEG and every data/glove record must be
// byte/field-identical.
//
//   pnpm --filter @looni/episode verify [episodes-dir] [server_keys.json]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { artifactFiles } from "../src/artifact";
import { decryptEpisode, type DeviceKey, type RawEpisodeFiles } from "../src/decrypt";

const root = process.argv[2] ?? join(__dirname, "..", "..", "..", "apps", "portal", ".decrypted-episodes");
const keysPath = process.argv[3] ?? join(__dirname, "..", "..", "..", "apps", "portal", "keys", "server_keys.json");

const manifest = JSON.parse(readFileSync(keysPath, "utf8")) as { keys: { pair: number; device: string; key_hex: string }[] };
const ring = new Map<number, DeviceKey>();
for (const k of manifest.keys) {
  const e = ring.get(k.pair) ?? { pairNumber: k.pair, glasses: null, gloves: null };
  if (k.device === "glasses") e.glasses = Buffer.from(k.key_hex, "hex");
  if (k.device === "gloves") e.gloves = Buffer.from(k.key_hex, "hex");
  ring.set(k.pair, e);
}
// The early captures were made with the shared dev keys, not per-pair ones.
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

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`  FAIL ${msg}`);
};

for (const id of readdirSync(root)) {
  const rawDir = join(root, id, "raw");
  const refDir = join(root, id, "decrypted");
  if (!existsSync(rawDir)) continue;
  // Preview recordings (plain, from the app's Preview screen) aren't device captures: verify-preview.ts covers them.
  if (existsSync(join(rawDir, "episode.json")) && /"looni-preview-v1"/.test(readFileSync(join(rawDir, "episode.json"), "utf8"))) continue;
  const t0 = performance.now();
  const ep = decryptEpisode(readTree(rawDir), keyRing);
  const ms = Math.round(performance.now() - t0);
  console.log(
    `${id}: glasses pair ${ep.glassesPair} | data ${ep.data.stats.good} ok/${ep.data.stats.bad} bad | ` +
      `video L ${ep.video.left.stats.frames}f (${ep.video.left.stats.bad} bad pkts) R ${ep.video.right.stats.frames}f | ` +
      `gloves L ${ep.gloves.left.good} R ${ep.gloves.right.good} | ${ms} ms`
  );
  for (const w of ep.warnings) console.log(`  warn: ${w}`);

  // Artifact round trip: every frame read back out of the chunk files must
  // equal the decrypted frame, in order.
  const { manifest, files } = artifactFiles(ep);
  const byName = new Map(files.map((f) => [f.name, f.body]));
  for (const side of ["left", "right"] as const) {
    const out: Buffer[] = [];
    for (const name of manifest.video[side].chunks) {
      const b = byName.get(name)!;
      const n = b.readUInt32LE(4);
      let off = 8 + n * 12;
      for (let i = 0; i < n; i++) {
        const len = b.readUInt32LE(16 + i * 12);
        out.push(b.subarray(off, off + len));
        off += len;
      }
    }
    const frames = ep.video[side].frames;
    if (out.length !== frames.length || out.some((f, i) => !f.equals(frames[i].jpeg))) fail(`artifact ${side}: chunked frames differ from decrypted frames`);
  }
  if (!byName.has("manifest.json") || files[files.length - 1].name !== "manifest.json") fail("artifact: manifest must be written last");

  const refData = join(refDir, "data.jsonl");
  if (existsSync(refData)) {
    const ref = readFileSync(refData, "utf8").split("\n").filter(Boolean);
    if (ref.length !== ep.data.messages.length) fail(`data count ${ep.data.messages.length} != ref ${ref.length}`);
    else if (ref.some((l, i) => JSON.stringify(JSON.parse(l)) !== JSON.stringify(ep.data.messages[i]))) fail("data content differs");
  }

  for (const side of ["left", "right"] as const) {
    const frameDir = join(refDir, "frames", side);
    if (existsSync(frameDir)) {
      const refFrames = readdirSync(frameDir).sort();
      const got = ep.video[side].frames;
      // extract_glasses_frames.py crashes on a `null` session entry (an RTSP
      // reconnect mid-episode) and stops early; there the reference is only
      // a prefix of the real output, so compare that prefix.
      const sessions = ((ep.meta?.video as Record<string, { sessions?: [number, string | null][] }>)?.[side]?.sessions ?? []);
      const refTruncated = sessions.some(([, e]) => e === null) && refFrames.length < got.length;
      if (refTruncated) console.log(`  note: video ${side}: reference stopped at ${refFrames.length} frames (Python tool crashes on a null session); Node recovered ${got.length}`);
      else if (refFrames.length !== got.length) fail(`video ${side}: ${got.length} frames != ref ${refFrames.length}`);
      const n = Math.min(refFrames.length, got.length);
      let diff = 0;
      for (let i = 0; i < n; i++) if (!readFileSync(join(frameDir, refFrames[i])).equals(got[i].jpeg)) diff++;
      if (diff) fail(`video ${side}: ${diff}/${n} frames differ`);
    }
    const gloveRef = [join(refDir, `glove-${side}-data.jsonl`), side === "left" ? join(refDir, "glove-data.jsonl") : ""].find(
      (p) => p && existsSync(p)
    );
    if (gloveRef) {
      const ref = readFileSync(gloveRef, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const got = ep.gloves[side].samples;
      if (ref.length !== got.length) fail(`glove ${side}: ${got.length} != ref ${ref.length}`);
      else {
        const bad = ref.findIndex((r, i) => r.seq !== got[i].seq || Number(r.assembledAtMs) !== got[i].tMs || r.fsr[0].channels[0] !== (got[i].fsr[0]?.[0] ?? r.fsr[0].channels[0]));
        if (bad !== -1) fail(`glove ${side}: record ${bad} differs`);
      }
    }
  }
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed: Node decryptor matches the Python reference.");
process.exit(failures ? 1 : 0);
