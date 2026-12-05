// Checks the Preview-screen recording path end to end, without a phone:
// builds a recording in exactly the layout the app writes
// (apps/mobile/src/lib/glasses/preview-recorder.ts), zips it the way the app
// does (streaming, stored entries), unzips it the way the portal does, and
// runs it through previewEpisode() and the artifact writer the dashboard
// reads. Uses real camera JPEGs from the decrypt verifier's reference data.
//
//   pnpm --filter @looni/episode verify:preview [episodesDir]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { unzipSync, Zip, ZipPassThrough } from "fflate";

import { artifactFiles, isPreviewRecording, jpegSize, previewEpisode, type RawEpisodeFiles } from "../src";

const root = process.argv[2] ?? join(__dirname, "..", "..", "..", "apps", "portal", ".decrypted-episodes");
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

// ---- real JPEGs from the first reference capture that has both cameras
function referenceFrames(): Record<"left" | "right", Buffer[]> {
  if (!existsSync(root)) throw new Error(`No reference captures at ${root}`);
  for (const id of readdirSync(root)) {
    const dir = (side: string) => join(root, id, "decrypted", "frames", side);
    if (!existsSync(dir("left")) || !existsSync(dir("right"))) continue;
    const read = (side: string) => readdirSync(dir(side)).sort().slice(0, 150).map((n) => readFileSync(join(dir(side), n)));
    const left = read("left");
    const right = read("right");
    if (left.length && right.length) return { left, right };
  }
  throw new Error("No reference capture with frames for both cameras");
}

// ---- the app's layouts
function videoFile(frames: Buffer[], fps: number, startMs: number): Buffer {
  return Buffer.concat(
    frames.map((jpeg, i) => {
      const h = Buffer.alloc(12);
      h.writeUInt32LE(jpeg.length, 0);
      h.writeUInt32LE((i * 3000) >>> 0, 4); // 90 kHz RTP, 30 fps
      h.writeUInt32LE(startMs + Math.round((i * 1000) / fps), 8);
      return Buffer.concat([h, jpeg]);
    })
  );
}

/** A plain 302-byte glove frame: bootId, seq, tMs, 12 IMU slots (flag + wxyz), 5 FSR fingers. */
function gloveFrame(seq: number): Buffer {
  const f = Buffer.alloc(302);
  f.writeUInt32LE(0xb007, 0);
  f.writeUInt32LE(seq, 4);
  f.writeBigUInt64LE(BigInt(10_000 + seq * 10), 8);
  for (let slot = 0; slot < 12; slot++) {
    const o = 16 + slot * 18;
    f.writeUInt8(1, o);
    [1, 0, 0, slot / 100].forEach((v, k) => f.writeFloatLE(v, o + 1 + k * 4));
  }
  for (let finger = 0; finger < 5; finger++) {
    const o = 16 + 12 * 18 + finger * 14;
    f.writeUInt8(1, o);
    for (let c = 0; c < 6; c++) f.writeInt16LE(finger * 100 + c, o + 2 + c * 2);
  }
  return f;
}

const calibration = {
  boot: 0xb007,
  rest: Array.from({ length: 12 }, (_, i) => [1, 0, 0, i / 10]),
  yaw: Array(12).fill(0.25),
  fsrBaseline: Array.from({ length: 5 }, () => [0, 0, 0, 0, 0, 0]),
};

const ref = referenceFrames();
const files: Record<string, Buffer> = {
  "episode.json": Buffer.from(
    JSON.stringify({
      format: "looni-preview-v1",
      episodeName: "preview_stack-boxes_1",
      skillSlug: "stack-boxes",
      environment: "warehouse",
      durationSec: 5,
      glove: { left: { calibration }, right: { calibration: null } },
    })
  ),
  "preview-video-left.bin": videoFile(ref.left, 30, 0),
  "preview-video-right.bin": videoFile(ref.right, 30, 40),
  "preview-glove-left.bin": Buffer.concat(Array.from({ length: 200 }, (_, i) => gloveFrame(i + 1))),
  "preview-glove-right.bin": Buffer.alloc(0),
  "upload.json": Buffer.from('{"collectionId":"x"}'), // app bookkeeping, must not matter
};

// ---- zip like the app (streamed, stored), unzip like the portal
const chunks: Uint8Array[] = [];
const zip = new Zip((err, c) => {
  if (err) throw err;
  chunks.push(c);
});
for (const [name, body] of Object.entries(files)) {
  const s = new ZipPassThrough(name);
  zip.add(s);
  for (let o = 0; o < body.length; o += 1 << 16) s.push(body.subarray(o, o + (1 << 16)), false);
  s.push(new Uint8Array(0), true);
}
zip.end();
const WANTED = /^(meta\.json|episode\.json|data\.jsonl|video-(left|right)\.rtp|glove(-(left|right))?-data\.bin|preview-(video|glove)-(left|right)\.bin)$/;
const raw: RawEpisodeFiles = unzipSync(Buffer.concat(chunks), { filter: (f) => WANTED.test(f.name) });

console.log("Preview recording path:");
check("detected as a preview recording", isPreviewRecording(raw));
const ep = previewEpisode(raw);
check("left frames all present", ep.video.left.frames.length === ref.left.length, `${ep.video.left.frames.length}/${ref.left.length}`);
check("right frames all present", ep.video.right.frames.length === ref.right.length, `${ep.video.right.frames.length}/${ref.right.length}`);
check("JPEG bytes identical", ep.video.left.frames.every((f, i) => f.jpeg.equals(ref.left[i])) && ep.video.right.frames.every((f, i) => f.jpeg.equals(ref.right[i])));
check("frame times from the recording clock", ep.video.right.frames[0].t === 0.04 && Math.abs(ep.video.left.frames[30].t - 1) < 0.001);
const size = jpegSize(ref.left[0]);
check("resolution read from the JPEG", size.width > 0 && ep.video.left.stats.width === size.width && ep.video.left.stats.height === size.height, `${size.width}x${size.height}`);
const g = ep.gloves.left.samples;
check("glove samples parsed", g.length === 200 && ep.gloves.left.present && !ep.gloves.right.present, `${g.length}`);
check("glove fields", g[0].bootId === 0xb007 && g[0].seq === 1 && g[0].tMs === 10_010 && g[199].seq === 200);
check("glove IMU and pressure values", g[0].imu.every((q) => q !== null && q[0] === 1) && g[0].fsr[4]?.[5] === 405);
check("app calibration carried", ep.gloves.left.calibration?.boot === 0xb007 && ep.gloves.right.calibration === null);

const { manifest, files: out } = artifactFiles(ep);
check("manifest marked as preview", manifest.source === "preview");
check("video chunks written", manifest.video.left.chunks.length === Math.ceil(ref.left.length / 120) && manifest.video.right.chunks.length > 0);
const first = out.find((f) => f.name === manifest.video.left.chunks[0])!.body;
const n = first.readUInt32LE(4);
const len0 = first.readUInt32LE(16);
check("dashboard chunk format (LVF1) holds the same JPEG", first.toString("ascii", 0, 4) === "LVF1" && first.subarray(8 + n * 12, 8 + n * 12 + len0).equals(ref.left[0]));
const glove = out.find((f) => f.name === "gloves-left.bin")!.body;
check("glove file (LGV1) for the dashboard", glove.toString("ascii", 0, 4) === "LGV1" && glove.readUInt32LE(4) === 200);
check("manifest written last", out[out.length - 1].name === "manifest.json");

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll preview checks passed.");
process.exit(failures ? 1 : 0);
