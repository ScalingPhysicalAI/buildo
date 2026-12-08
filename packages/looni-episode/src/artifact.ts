// The decrypted-artifact format: what the backend pipeline (apps/portal)
// writes to private storage after decrypting an episode, and what the
// dashboard reads. No keys and nothing encrypted in here; the dashboard
// never sees a key, it only serves these artifacts to authorised staff.
//
// Layout (private Blob store, per collection):
//   decrypted/<collectionId>/manifest.json
//   decrypted/<collectionId>/video-<side>-<NNN>.bin   (FRAMES_PER_CHUNK frames each)
//   decrypted/<collectionId>/gloves-<side>.bin       (first GLOVE_SAMPLES_PER_FILE samples)
//   decrypted/<collectionId>/gloves-<side>-NNN.bin   (the rest, for long recordings)

import type { DecryptedEpisode, GloveCalibration, GloveSample } from "./decrypt";

// 2: left/right frame times on one shared timeline (see `timeline`); the
//    dashboard redoes older episodes once when they're opened.
export const ARTIFACT_VERSION = 2;
export const FRAMES_PER_CHUNK = 120;
export const GLOVE_STRIDE = 80; // floats per glove sample
/** Glove samples per artifact file (~9.6 MB); a long recording's gloves are split over several files. */
export const GLOVE_SAMPLES_PER_FILE = 30_000;

export type Side = "left" | "right";
export const SIDES: Side[] = ["left", "right"];

export interface VideoStats {
  packets: number;
  good: number;
  bad: number;
  frames: number;
  incomplete: number;
  width: number;
  height: number;
}

export interface ArtifactManifest {
  version: number;
  createdAt: string;
  /** "preview": recorded on the app's Preview screen, unencrypted (nothing was decrypted). */
  source?: "device" | "preview";
  episodeName: string | null;
  environment: string | null;
  durationSec: number | null;
  decrypt: {
    glassesPair: number | null;
    glovesPair: { left: number | null; right: number | null };
    warnings: string[];
    data: { good: number; bad: number; unencrypted: number; sessions: number };
    video: Record<Side, VideoStats>;
    gloves: Record<Side, { good: number; bad: number; present: boolean }>;
  };
  video: Record<Side, { count: number; width: number; height: number; timesMs: number[]; chunks: string[] }>;
  /** Hand detections from the glasses' on-board tracker: [frameIndex, x, y, score]. */
  detections: Record<Side, [number, number, number, number][]>;
  gloves: Record<
    Side,
    {
      count: number;
      durationMs: number;
      /** First (or only) glove file; kept for readers that predate `files`. */
      file: string | null;
      /** Every glove file in order; each is a complete LGV1 file, times relative to the first sample overall. */
      files?: string[];
      /** Glove boot id of the first sample; the app calibration only applies if it matches. */
      bootId?: number | null;
      /** The app's hand calibration at recording time, when the app saved one. */
      calibration?: GloveCalibration | null;
      /**
       * Where this glove's first and last samples fall on the video timeline
       * (ms), from the app's clock checks (see `gloveVideoSpan`). A player
       * maps video time v to glove time (relative to the first sample) as
       * (v - startMs) * durationMs / (endMs - startMs). Absent: no clock
       * checks (older app versions, Preview) -- line them up by hand.
       */
      video?: { startMs: number; endMs: number } | null;
    }
  >;
  /** Episode events on the video timeline (start/stop/slave_lost/...). */
  events: { tMs: number; event: string; detail?: string }[];
  /**
   * The glasses' microphone, when a recording has one: `file` is a 16-bit
   * mono PCM WAV ("audio-<side>.wav"), `startMs` its first sample on the
   * video timeline. Optional and not written by the pipeline yet (the app
   * doesn't record an audio track); players show "no microphone" without it.
   */
  audio?: Partial<Record<Side, { file: string; rate: number; startMs: number; durationMs: number }>>;
  boardSummary: unknown;
}

type CamObj = { rtp_ts?: number | null; t_us?: number; x?: number; y?: number; found?: boolean; score?: number } | null | undefined;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * Hand detections and episode events on the video timeline, from the
 * decrypted data-channel messages. `t` = each side's frame times in seconds
 * (from that camera's own RTP clock, 0 = its first frame), `rtpIndex` = RTP
 * timestamp -> frame index.
 *
 * `shiftMs` puts both cameras on one timeline. Each Nicla has its own RTP
 * clock and its first frame reaches the phone at a different moment, so the
 * two "0"s differ (by 0.2-2.5 s in real captures). The glasses' per-frame
 * messages give, for each camera, its capture time on the master's clock
 * (t_us) next to its rtp_ts: the median of (video time - capture time) per
 * side lines them up -- frame N of the left and frame N of the right then
 * play at the same moment, like the device team's laptop client pairs them.
 * Frame times are `t * 1000 + shiftMs[side]`; both shifts are chosen so the
 * earliest frame is at 0.
 */
export function timeline(
  messages: Record<string, unknown>[],
  t: Record<Side, number[]>,
  rtpIndex: Record<Side, Map<number, number>>
): {
  detections: ArtifactManifest["detections"];
  events: ArtifactManifest["events"];
  shiftMs: Record<Side, number>;
  /** Glasses clock -> video timeline: video ms = t_us / 1000 + clockMs (null: no frame matched). */
  clockMs: number | null;
} {
  const detections = { left: [], right: [] } as ArtifactManifest["detections"];
  // Per side: video time (ms) - capture time on the glasses' clock (ms).
  const offsets: Record<Side, number[]> = { left: [], right: [] };
  for (const m of messages) {
    if (m.type !== "frame") continue;
    for (const side of SIDES) {
      const cam = m[side] as CamObj;
      if (!cam || cam.rtp_ts == null) continue;
      const idx = rtpIndex[side].get(cam.rtp_ts);
      if (idx === undefined) continue;
      const tUs = typeof cam.t_us === "number" ? cam.t_us : Number(m.t_us);
      if (Number.isFinite(tUs)) offsets[side].push(t[side][idx] * 1000 - tUs / 1000);
      if (cam.found && typeof cam.x === "number" && typeof cam.y === "number" && cam.x >= 0) {
        detections[side].push([idx, cam.x, cam.y, Number(cam.score ?? 0)]);
      }
    }
  }
  const off = { left: median(offsets.left), right: median(offsets.right) };
  // Glasses clock -> video timeline: from the left (master) camera, else the right.
  const ref = off.left ?? off.right;
  // Raw shift that moves each side onto the reference side's timeline.
  const raw: Record<Side, number> = {
    left: off.left !== null && ref !== null ? ref - off.left : 0,
    right: off.right !== null && ref !== null ? ref - off.right : 0,
  };
  const firsts = SIDES.filter((s) => t[s].length).map((s) => t[s][0] * 1000 + raw[s]);
  const base = firsts.length ? Math.min(...firsts) : 0;
  const shiftMs = { left: Math.round(raw.left - base), right: Math.round(raw.right - base) };

  const events: ArtifactManifest["events"] = [];
  for (const m of messages) {
    if (m.type !== "episode") continue;
    const tMs = ref !== null && typeof m.t_us === "number" ? Math.max(0, Math.round(m.t_us / 1000 + ref - base)) : 0;
    events.push({ tMs, event: String(m.event), detail: typeof m.reason === "string" ? m.reason : undefined });
  }
  return { detections, events, shiftMs, clockMs: ref !== null ? ref - base : null };
}

/** A phone <-> device clock check from the app (episode.json "clockSyncs"; mobile lib/clock-sync.ts). */
export interface ClockSync {
  device: string;
  tag?: string;
  /** Phone time, ms. */
  atMs: number;
  /** Device clock - phone clock, µs. */
  offsetUs: number;
  rttUs?: number;
  boot?: number | null;
}

export function clockSyncsOf(episode: Record<string, unknown> | null | undefined): ClockSync[] {
  const list = episode?.clockSyncs;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is ClockSync =>
      !!x && typeof x === "object" && typeof x.device === "string" && Number.isFinite(x.atMs) && Number.isFinite(x.offsetUs)
  );
}

/** A device's offset (µs) at phone time `atMs`: straight line through its checks (drift), flat past the ends. */
function offsetAt(syncs: ClockSync[], atMs: number): number {
  if (syncs.length === 1) return syncs[0].offsetUs;
  const a = syncs[0];
  const b = syncs[syncs.length - 1];
  if (b.atMs === a.atMs) return a.offsetUs;
  const k = Math.min(1, Math.max(0, (atMs - a.atMs) / (b.atMs - a.atMs)));
  return a.offsetUs + k * (b.offsetUs - a.offsetUs);
}

/** The checks for one device, oldest first; for a glove only those from the boot its samples came from. */
function syncsFor(all: ClockSync[], device: string, boot: number | null | undefined): ClockSync[] {
  return all
    .filter((x) => x.device === device && (boot == null || x.boot == null || x.boot === boot))
    .sort((p, q) => p.atMs - q.atMs);
}

/**
 * Where a glove's samples [t0Ms, lastMs] (its own clock, ms since boot) fall
 * on the video timeline: glove clock -> phone clock (its checks) -> glasses
 * clock (theirs) -> video (`clockMs` from `timeline`). Null without the
 * checks or the glasses' frame timing.
 */
export function gloveVideoSpan(
  syncs: ClockSync[],
  side: Side,
  boot: number | null | undefined,
  t0Ms: number | null,
  lastMs: number | null,
  clockMs: number | null,
  videoEndMs: number
): { startMs: number; endMs: number } | null {
  const glove = syncsFor(syncs, `${side}-glove`, boot);
  const glasses = syncsFor(syncs, "glasses", undefined);
  if (!glove.length || !glasses.length || clockMs === null || t0Ms === null || lastMs === null) return null;
  const toVideo = (gloveMs: number) => {
    // Phone time of the sample: first guess with the first check, then once more at that time (drift).
    let phoneMs = gloveMs - glove[0].offsetUs / 1000;
    phoneMs = gloveMs - offsetAt(glove, phoneMs) / 1000;
    const glassesUs = phoneMs * 1000 + offsetAt(glasses, phoneMs);
    return glassesUs / 1000 + clockMs;
  };
  const startMs = Math.round(toVideo(t0Ms));
  const endMs = Math.round(toVideo(lastMs));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || (lastMs > t0Ms && endMs <= startMs)) return null;
  // Glove and video were recorded together: a result nowhere near the video
  // means a bad check (or a clock reset it didn't see) -- leave it to the slider.
  if (startMs > videoEndMs + 60_000 || endMs < -60_000) return null;
  return { startMs, endMs };
}

/** End of the video on the shared timeline (ms; 0 without video). */
export function lastTime(video: Record<Side, { timesMs: number[] }>): number {
  return Math.max(0, ...SIDES.map((s) => video[s].timesMs.at(-1) ?? 0));
}

/** Frame times on the shared timeline (see `timeline`). */
export function frameTimesMs(t: number[], shiftMs: number): number[] {
  return t.map((x) => Math.round(x * 1000 + shiftMs));
}

/** Builds the manifest; `chunks`/`file` names are filled in by the writer. */
export function buildManifest(ep: DecryptedEpisode): ArtifactManifest {
  const video = {} as ArtifactManifest["video"];
  const detections = { left: [], right: [] } as ArtifactManifest["detections"];
  const rtpIndex = {} as Record<Side, Map<number, number>>;
  for (const side of SIDES) {
    const v = ep.video[side];
    video[side] = { count: v.frames.length, width: v.stats.width, height: v.stats.height, timesMs: [], chunks: [] };
    rtpIndex[side] = new Map(v.frames.map((f) => [f.rtpTs, f.index]));
  }

  const t = { left: ep.video.left.frames.map((f) => f.t), right: ep.video.right.frames.map((f) => f.t) };
  const { detections: d, events, shiftMs, clockMs } = timeline(ep.data.messages, t, rtpIndex);
  Object.assign(detections, d);
  for (const side of SIDES) video[side].timesMs = frameTimesMs(t[side], shiftMs[side]);

  const gloves = {} as ArtifactManifest["gloves"];
  for (const side of SIDES) {
    const s = ep.gloves[side].samples;
    gloves[side] = {
      count: s.length,
      durationMs: s.length ? s[s.length - 1].tMs - s[0].tMs : 0,
      file: null,
      bootId: s.length ? s[0].bootId : null,
      calibration: ep.gloves[side].calibration,
      video: s.length ? gloveVideoSpan(clockSyncsOf(ep.episode), side, s[0].bootId, s[0].tMs, s[s.length - 1].tMs, clockMs, lastTime(video)) : null,
    };
  }

  return {
    version: ARTIFACT_VERSION,
    createdAt: new Date().toISOString(),
    source: ep.source ?? "device",
    episodeName: (ep.episode?.episodeName as string) ?? (ep.episode?.name as string) ?? null,
    environment: (ep.episode?.environment as string) ?? null,
    durationSec: (ep.episode?.durationSec as number) ?? null,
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

export function chunkCount(frames: number): number {
  return Math.ceil(frames / FRAMES_PER_CHUNK);
}

/** "LVF1" | u32 n | n x (u32 index, u32 tMs, u32 byteLength) | JPEG bytes... */
export function videoChunk(ep: DecryptedEpisode, side: Side, chunk: number): Buffer {
  return encodeVideoChunk(ep.video[side].frames.slice(chunk * FRAMES_PER_CHUNK, (chunk + 1) * FRAMES_PER_CHUNK));
}

/** "LGV1" | u32 n | Float32 n x [tMs (relative), 12 x quat wxyz (NaN = absent), 5 x 6 fsr (NaN = absent), seq]. */
export function gloveBinary(ep: DecryptedEpisode, side: Side): Buffer {
  const s = ep.gloves[side].samples;
  return encodeGloveFile(s, s.length ? s[0].tMs : 0);
}

/** One LGV1 file from some samples; times are relative to `t0` (the episode's first sample). */
export function encodeGloveFile(s: GloveSample[], t0: number): Buffer {
  const out = Buffer.alloc(8 + s.length * GLOVE_STRIDE * 4);
  out.write("LGV1", 0, "ascii");
  out.writeUInt32LE(s.length, 4);
  const f = new Float32Array(out.buffer, out.byteOffset + 8, s.length * GLOVE_STRIDE);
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

/** Name of a side's glove file number `part` (part 0 keeps the original single-file name). */
export function gloveFileName(side: Side, part: number): string {
  return part === 0 ? `gloves-${side}.bin` : `gloves-${side}-${String(part).padStart(3, "0")}.bin`;
}

/** Name of a side's video chunk `chunk`. */
export function videoChunkName(side: Side, chunk: number): string {
  return `video-${side}-${String(chunk).padStart(3, "0")}.bin`;
}

/** An LVF1 chunk from frames (index, time in seconds, JPEG). */
export function encodeVideoChunk(frames: { index: number; t: number; jpeg: Buffer }[]): Buffer {
  const header = Buffer.alloc(8 + frames.length * 12);
  header.write("LVF1", 0, "ascii");
  header.writeUInt32LE(frames.length, 4);
  frames.forEach((f, i) => {
    header.writeUInt32LE(f.index, 8 + i * 12);
    header.writeUInt32LE(Math.round(f.t * 1000), 12 + i * 12);
    header.writeUInt32LE(f.jpeg.length, 16 + i * 12);
  });
  return Buffer.concat([header, ...frames.map((f) => f.jpeg)]);
}

export interface ArtifactFile {
  name: string;
  body: Buffer;
  contentType: string;
}

/**
 * Every file of one episode's artifact set, manifest last (so a reader that
 * finds the manifest knows every file it references already exists).
 */
export function artifactFiles(ep: DecryptedEpisode): { manifest: ArtifactManifest; files: ArtifactFile[] } {
  const manifest = buildManifest(ep);
  const files: ArtifactFile[] = [];
  for (const side of SIDES) {
    for (let c = 0; c < chunkCount(manifest.video[side].count); c++) {
      const name = videoChunkName(side, c);
      files.push({ name, body: videoChunk(ep, side, c), contentType: "application/octet-stream" });
      manifest.video[side].chunks.push(name);
    }
    if (manifest.gloves[side].count) {
      const name = gloveFileName(side, 0);
      files.push({ name, body: gloveBinary(ep, side), contentType: "application/octet-stream" });
      manifest.gloves[side].file = name;
      manifest.gloves[side].files = [name];
    }
  }
  files.push({ name: "manifest.json", body: Buffer.from(JSON.stringify(manifest)), contentType: "application/json" });
  return { manifest, files };
}
