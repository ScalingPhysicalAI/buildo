import "server-only";

import type { DecryptedEpisode } from "./crypto/episode";

// Shapes a decrypted episode for the browser. The manifest is small JSON
// (timing, detections, stats); frames and glove samples go out as compact
// binary, in ranges, so a long episode streams progressively and no single
// response has to hold the whole thing.

export type Side = "left" | "right";
export const SIDES: Side[] = ["left", "right"];

export interface EpisodeManifest {
  id: string;
  collector: { id: string; name: string; email: string };
  skill: { slug: string; name: string; category: string };
  environment: string | null;
  episodeName: string | null;
  createdAt: string;
  durationSec: number | null;
  sizeBytes: number | null;
  decrypt: {
    glassesPair: number | null;
    glovesPair: { left: number | null; right: number | null };
    warnings: string[];
    data: DecryptedEpisode["data"]["stats"];
    video: Record<Side, DecryptedEpisode["video"]["left"]["stats"]>;
    gloves: Record<Side, { good: number; bad: number; present: boolean }>;
  };
  video: Record<Side, { count: number; width: number; height: number; timesMs: number[] }>;
  /** Hand detections from the glasses' on-board tracker: [frameIndex, x, y, score]. */
  detections: Record<Side, [number, number, number, number][]>;
  gloves: Record<Side, { count: number; durationMs: number }>;
  /** Episode events on the video timeline (start/stop/slave_lost/...). */
  events: { tMs: number; event: string; detail?: string }[];
  boardSummary: unknown;
}

interface Base {
  id: string;
  user: { id: string; name: string; email: string };
  skill: { slug: string; name: string; category: string };
  createdAt: Date;
  durationSec: number | null;
  sizeBytes: number | null;
}

type CamObj = { rtp_ts?: number | null; x?: number; y?: number; found?: boolean; score?: number } | null | undefined;

export function buildManifest(base: Base, ep: DecryptedEpisode): EpisodeManifest {
  const video = {} as EpisodeManifest["video"];
  const detections = { left: [], right: [] } as EpisodeManifest["detections"];
  const rtpIndex = {} as Record<Side, Map<number, number>>;
  for (const side of SIDES) {
    const v = ep.video[side];
    video[side] = {
      count: v.frames.length,
      width: v.stats.width,
      height: v.stats.height,
      timesMs: v.frames.map((f) => Math.round(f.t * 1000)),
    };
    rtpIndex[side] = new Map(v.frames.map((f) => [f.rtpTs, f.index]));
  }

  // Glasses clock (t_us) -> video timeline: learn the offset from frames
  // whose rtp_ts matches a decoded video frame on the left (else right) camera.
  const offsets: number[] = [];
  for (const m of ep.data.messages) {
    if (m.type !== "frame") continue;
    for (const side of SIDES) {
      const cam = m[side] as CamObj;
      if (!cam || cam.rtp_ts == null) continue;
      const idx = rtpIndex[side].get(cam.rtp_ts);
      if (idx === undefined) continue;
      if (side === "left" || offsets.length < 50) offsets.push(ep.video[side].frames[idx].t * 1000 - Number(m.t_us) / 1000);
      if (cam.found && typeof cam.x === "number" && typeof cam.y === "number" && cam.x >= 0) {
        detections[side].push([idx, cam.x, cam.y, Number(cam.score ?? 0)]);
      }
    }
  }
  offsets.sort((a, b) => a - b);
  const offset = offsets.length ? offsets[Math.floor(offsets.length / 2)] : null;

  const events: EpisodeManifest["events"] = [];
  for (const m of ep.data.messages) {
    if (m.type !== "episode") continue;
    const tMs = offset !== null && typeof m.t_us === "number" ? Math.max(0, Math.round(m.t_us / 1000 + offset)) : 0;
    events.push({ tMs, event: String(m.event), detail: typeof m.reason === "string" ? m.reason : undefined });
  }

  const gloves = {} as EpisodeManifest["gloves"];
  for (const side of SIDES) {
    const s = ep.gloves[side].samples;
    gloves[side] = { count: s.length, durationMs: s.length ? s[s.length - 1].tMs - s[0].tMs : 0 };
  }

  return {
    id: base.id,
    collector: base.user,
    skill: base.skill,
    environment: (ep.episode?.environment as string) ?? null,
    episodeName: (ep.episode?.episodeName as string) ?? (ep.episode?.name as string) ?? null,
    createdAt: base.createdAt.toISOString(),
    durationSec: base.durationSec ?? (ep.episode?.durationSec as number) ?? null,
    sizeBytes: base.sizeBytes,
    decrypt: {
      glassesPair: ep.glassesPair,
      glovesPair: ep.glovesPair,
      warnings: ep.warnings,
      data: ep.data.stats,
      video: { left: ep.video.left.stats, right: ep.video.right.stats },
      gloves: {
        left: { good: ep.gloves.left.good, bad: ep.gloves.left.bad, present: ep.gloves.left.present },
        right: { good: ep.gloves.right.good, bad: ep.gloves.right.bad, present: ep.gloves.right.present },
      },
    },
    video,
    detections,
    gloves,
    events,
    boardSummary: ep.meta?.summary ?? null,
  };
}

/**
 * "LVF1" | u32 n | n x (u32 index, u32 tMs, u32 byteLength) | JPEG bytes...
 * Streamed, so the response isn't buffered whole.
 */
export function videoRangeStream(ep: DecryptedEpisode, side: Side, from: number, count: number): ReadableStream<Uint8Array> {
  const frames = ep.video[side].frames.slice(from, from + count);
  const header = Buffer.alloc(8 + frames.length * 12);
  header.write("LVF1", 0, "ascii");
  header.writeUInt32LE(frames.length, 4);
  frames.forEach((f, i) => {
    header.writeUInt32LE(f.index, 8 + i * 12);
    header.writeUInt32LE(Math.round(f.t * 1000), 12 + i * 12);
    header.writeUInt32LE(f.jpeg.length, 16 + i * 12);
  });
  let i = -1;
  return new ReadableStream({
    pull(controller) {
      if (i === -1) controller.enqueue(new Uint8Array(header));
      else if (i < frames.length) controller.enqueue(new Uint8Array(frames[i].jpeg));
      else controller.close();
      i++;
    },
  });
}

export const GLOVE_STRIDE = 80; // floats per sample

/** "LGV1" | u32 n | Float32 n x [tMs (relative), 12 x quat wxyz (NaN = absent), 5 x 6 fsr (NaN = absent), seq]. */
export function gloveBinary(ep: DecryptedEpisode, side: Side): Buffer {
  const s = ep.gloves[side].samples;
  const out = Buffer.alloc(8 + s.length * GLOVE_STRIDE * 4);
  out.write("LGV1", 0, "ascii");
  out.writeUInt32LE(s.length, 4);
  const f = new Float32Array(out.buffer, out.byteOffset + 8, s.length * GLOVE_STRIDE);
  const t0 = s.length ? s[0].tMs : 0;
  s.forEach((x, i) => {
    const o = i * GLOVE_STRIDE;
    f[o] = x.tMs - t0;
    x.imu.forEach((q, j) => {
      for (let k = 0; k < 4; k++) f[o + 1 + j * 4 + k] = q ? q[k] : NaN;
    });
    x.fsr.forEach((ch, j) => {
      for (let k = 0; k < 6; k++) f[o + 49 + j * 6 + k] = ch ? ch[k] : NaN;
    });
    f[o + 79] = x.seq;
  });
  return out;
}
