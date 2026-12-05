// Preview recordings: captured on the app's Preview screen while the glasses
// and gloves run in their unencrypted test mode. Nothing in them is
// encrypted, so nothing is decrypted: this turns the plain files into the
// same DecryptedEpisode shape decryptEpisode() produces, and the normal
// artifact writer (artifact.ts) makes the dashboard files from it.
//
// Zip layout written by the app (apps/mobile/src/lib/glasses/preview-recorder.ts):
//   episode.json                    { format: "looni-preview-v1", episodeName, skillSlug,
//                                     environment, durationSec, startedAt, stoppedAt,
//                                     glove: { left|right: { calibration } } }
//   preview-video-<side>.bin        per frame: u32le jpegLength | u32le rtpTimestamp |
//                                   u32le msSinceRecordingStart | JPEG bytes
//   preview-glove-<side>.bin        plain 302-byte glove frames, concatenated

import { parseCalibration, parsePlainGloveFrame, PLAIN_GLOVE_FRAME_BYTES, type DecryptedEpisode, type GloveSample, type RawEpisodeFiles, type VideoFrame } from "./decrypt";

export const PREVIEW_FORMAT = "looni-preview-v1";

const SIDES = ["left", "right"] as const;
const FRAME_HEADER_BYTES = 12;

function buf(files: RawEpisodeFiles, name: string): Buffer | null {
  const f = files[name];
  return f ? Buffer.from(f.buffer, f.byteOffset, f.byteLength) : null;
}

function episodeJson(files: RawEpisodeFiles): Record<string, unknown> | null {
  const b = buf(files, "episode.json");
  if (!b) return null;
  try {
    return JSON.parse(b.toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** True for a recording made on the app's Preview screen (plain, unencrypted). */
export function isPreviewRecording(files: RawEpisodeFiles): boolean {
  return episodeJson(files)?.format === PREVIEW_FORMAT;
}

/** Width and height from a JPEG's start-of-frame marker, or 0x0 if absent. */
export function jpegSize(jpeg: Buffer): { width: number; height: number } {
  let o = 2; // after SOI
  while (o + 9 < jpeg.length) {
    if (jpeg[o] !== 0xff) {
      o++;
      continue;
    }
    const marker = jpeg[o + 1];
    // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(o + 5), width: jpeg.readUInt16BE(o + 7) };
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      o += 2;
      continue;
    }
    o += 2 + jpeg.readUInt16BE(o + 2);
  }
  return { width: 0, height: 0 };
}

function readFrames(raw: Buffer | null, warnings: string[], side: string): VideoFrame[] {
  const frames: VideoFrame[] = [];
  if (!raw) return frames;
  let o = 0;
  while (o + FRAME_HEADER_BYTES <= raw.length) {
    const len = raw.readUInt32LE(o);
    const rtpTs = raw.readUInt32LE(o + 4);
    const tMs = raw.readUInt32LE(o + 8);
    const start = o + FRAME_HEADER_BYTES;
    if (start + len > raw.length) {
      warnings.push(`${side} video: last frame was cut off (recording stopped mid-write); skipped it.`);
      break;
    }
    frames.push({ index: frames.length, rtpTs, t: tMs / 1000, jpeg: raw.subarray(start, start + len) });
    o = start + len;
  }
  return frames;
}

/** Builds the episode from a preview recording's plain files. No keys involved. */
export function previewEpisode(files: RawEpisodeFiles): DecryptedEpisode {
  const warnings: string[] = [];
  const episode = episodeJson(files);
  const gloveMeta = (episode?.glove ?? {}) as Partial<Record<(typeof SIDES)[number], { calibration?: unknown }>>;

  const video = {} as DecryptedEpisode["video"];
  const gloves = {} as DecryptedEpisode["gloves"];
  for (const side of SIDES) {
    const frames = readFrames(buf(files, `preview-video-${side}.bin`), warnings, side);
    const size = frames.length ? jpegSize(frames[0].jpeg) : { width: 0, height: 0 };
    video[side] = {
      frames,
      stats: { packets: 0, good: frames.length, bad: 0, frames: frames.length, incomplete: 0, width: size.width, height: size.height },
    };

    const raw = buf(files, `preview-glove-${side}.bin`);
    const samples: GloveSample[] = [];
    let bad = 0;
    if (raw) {
      if (raw.length % PLAIN_GLOVE_FRAME_BYTES) warnings.push(`${side} glove: trailing partial frame ignored.`);
      for (let o = 0; o + PLAIN_GLOVE_FRAME_BYTES <= raw.length; o += PLAIN_GLOVE_FRAME_BYTES) {
        try {
          samples.push(parsePlainGloveFrame(raw.subarray(o, o + PLAIN_GLOVE_FRAME_BYTES)));
        } catch {
          bad++;
        }
      }
    }
    gloves[side] = {
      samples,
      good: samples.length,
      bad,
      sid: null,
      present: samples.length > 0,
      calibration: parseCalibration(gloveMeta[side]?.calibration),
    };
  }

  return {
    episode,
    meta: null,
    glassesPair: null,
    glovesPair: { left: null, right: null },
    data: { messages: [], stats: { good: 0, bad: 0, unencrypted: 0, sessions: 0 } },
    video,
    gloves,
    warnings,
    source: "preview",
  };
}
