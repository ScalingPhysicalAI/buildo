// Streaming, resumable episode processing: the same decrypt and the same
// artifacts as decryptEpisode() + artifactFiles(), byte for byte (checked by
// scripts/verify-stream.ts), but without ever holding a whole recording in
// memory, and able to stop part-way and continue later.
//
// Why: a one-hour recording is ~2 GB of video. The in-memory path needs the
// whole zip, every decrypted frame and every artifact in RAM at once, and a
// serverless function has a fixed time limit. Here:
//   - inputs are read in windows (RawSource.read), so memory stays flat;
//   - each 120-frame video chunk is written as soon as it is full;
//   - when `deadline` passes, the job stops right after a chunk/file was
//     written and returns its state (positions, SRTP replay state, frame
//     times...), which is plain JSON; calling again with that state carries
//     on exactly where it stopped.
//
// Stages: init (keys, data channel, glove keys) -> video left -> video right
// -> gloves left -> gloves right -> manifest (written last, so a reader that
// finds the manifest knows every file it names exists).

import {
  ARTIFACT_VERSION,
  frameTimesMs,
  clockSyncsOf,
  gloveVideoSpan,
  lastTime,
  FRAMES_PER_CHUNK,
  GLOVE_SAMPLES_PER_FILE,
  SIDES,
  encodeGloveFile,
  encodeVideoChunk,
  gloveFileName,
  timeline,
  videoChunkName,
  type ArtifactManifest,
  type Side,
  type VideoStats,
} from "./artifact";
import {
  GLOVE_WIRE_LEN,
  PLAIN_GLOVE_FRAME_BYTES,
  dataKeysFor,
  dataMacOk,
  decryptData,
  decryptGloveFrame,
  gloveKeys,
  gloveMac,
  parseCalibration,
  parseLines,
  parsePlainGloveFrame,
  videoMaster,
  type DataStats,
  type DeviceKey,
  type GloveCalibration,
  type GloveSample,
} from "./decrypt";
import { jpegSize, PREVIEW_FORMAT } from "./preview";
import { JpegDepacketizer, type DepacketizerState } from "./rtp-jpeg";
import { SrtpError, SrtpSession, type SrtpState } from "./srtp";
import { audioTimeUs, decryptAudio, previewAudio } from "./audio";

/** Random access to one raw file of an upload (a Blob URL with Range requests, a zip entry, a local file). */
export interface RawSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Buffer>;
}
export type RawSources = Partial<Record<string, RawSource>>;

/**
 * Where artifact files go (private Blob storage in production). Must
 * overwrite. write() may return before the file is stored (to upload several
 * at once); flush() must not return until everything written so far is
 * stored, and must throw if any write failed. The job flushes before it
 * saves a checkpoint and before it writes the manifest.
 */
export interface ArtifactSink {
  write(name: string, body: Buffer, contentType: string): Promise<void>;
  flush?(): Promise<void>;
}

const READ_WINDOW = 8 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const MAX_DATA_BYTES = 512 * 1024 * 1024;
const PREVIEW_FRAME_HEADER = 12;

interface VideoJob {
  done: boolean;
  /** Byte offset of the next unread record. */
  offset: number;
  /** Index of the next RTP packet (device) -- session boundaries are packet indices. */
  packet: number;
  /** Per decoded frame: time in seconds, RTP timestamp. */
  t: number[];
  rtpTs: number[];
  chunks: string[];
  firstTs: number | null;
  lastTs: number;
  unwrapped: number;
  stats: VideoStats;
  /** Packet index of the session boundary in force (device), and its SRTP/depacketizer state at the checkpoint. */
  session: number | null;
  srtp: SrtpState | null;
  depack: DepacketizerState | null;
  warnings: string[];
}

interface GloveJob {
  done: boolean;
  offset: number;
  count: number;
  files: string[];
  good: number;
  bad: number;
  t0: number | null;
  lastT: number | null;
  bootId: number | null;
  present: boolean;
  sid: string | null;
  pair: number | null;
  warnings: string[];
}

/** Everything needed to continue a job; plain JSON. */
export interface EpisodeJobState {
  version: 1;
  source: "device" | "preview";
  episode: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  glassesPair: number | null;
  /** Warnings found while setting up (glasses key, glove keys), in decryptEpisode's order. */
  warnings: string[];
  data: DataStats;
  calibration: Record<Side, GloveCalibration | null>;
  video: Record<Side, VideoJob>;
  gloves: Record<Side, GloveJob>;
}

export type EpisodeJobResult =
  | { status: "NO_KEY"; warnings: string[] }
  | { status: "YIELD"; state: EpisodeJobState; progress: number }
  | { status: "READY"; manifest: ArtifactManifest; frames: number; gloveSamples: number; glassesPair: number | null; warnings: string[] };

export interface EpisodeJobOptions {
  sources: RawSources;
  keyRing: DeviceKey[];
  sink: ArtifactSink;
  /** null to start; a YIELD result's state to continue. */
  state: EpisodeJobState | null;
  /** Epoch ms. The job stops at the first safe point after this. */
  deadline: number;
  /** Override for tests. */
  glovesPerFile?: number;
}

// ------------------------------------------------------------------ helpers

async function readAll(src: RawSource | undefined, cap: number, name: string): Promise<Buffer | null> {
  if (!src) return null;
  if (src.size > cap) throw new Error(`${name} is ${src.size} bytes, more than the ${cap}-byte limit`);
  return src.size ? src.read(0, src.size) : Buffer.alloc(0);
}

async function readJson(src: RawSource | undefined, name: string): Promise<Record<string, unknown> | null> {
  const b = await readAll(src, MAX_JSON_BYTES, name);
  if (!b) return null;
  try {
    return JSON.parse(b.toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Length-prefixed records (u32 length at `lenAt` inside a `header`-byte
 * header, then the body), read in windows. Stops (without calling `each`)
 * at a record that runs past the end of the file. `each` returns false to
 * stop early; `pos` is the offset just after the record.
 */
async function forEachRecord(
  src: RawSource,
  start: number,
  header: number,
  bodyLength: (h: Buffer) => number,
  each: (head: Buffer, body: Buffer, end: number) => boolean | Promise<boolean>
): Promise<{ stoppedEarly: boolean; truncatedAt: number | null }> {
  let offset = start;
  let want = READ_WINDOW;
  while (offset + header <= src.size) {
    const buf = await src.read(offset, Math.min(Math.max(want, READ_WINDOW), src.size - offset));
    want = READ_WINDOW;
    let pos = 0;
    while (pos + header <= buf.length) {
      const n = bodyLength(buf.subarray(pos, pos + header));
      if (offset + pos + header + n > src.size) return { stoppedEarly: false, truncatedAt: offset + pos };
      if (pos + header + n > buf.length) {
        if (pos === 0) want = header + n; // one record bigger than the window
        break;
      }
      const end = pos + header + n;
      const keepGoing = await each(buf.subarray(pos, pos + header), buf.subarray(pos + header, end), offset + end);
      pos = end;
      if (!keepGoing) return { stoppedEarly: true, truncatedAt: null };
    }
    offset += pos;
  }
  return { stoppedEarly: false, truncatedAt: null };
}

const rtpLength = (h: Buffer) => h.readUInt32BE(0);

function emptyStats(): VideoStats {
  return { packets: 0, good: 0, bad: 0, frames: 0, incomplete: 0, width: 0, height: 0 };
}

function newVideoJob(): VideoJob {
  return { done: false, offset: 0, packet: 0, t: [], rtpTs: [], chunks: [], firstTs: null, lastTs: 0, unwrapped: 0, stats: emptyStats(), session: null, srtp: null, depack: null, warnings: [] };
}

function newGloveJob(): GloveJob {
  return { done: false, offset: 0, count: 0, files: [], good: 0, bad: 0, t0: null, lastT: null, bootId: null, present: false, sid: null, pair: null, warnings: [] };
}

type VideoMeta = { packets?: number; sessions?: [number, string | null][] };

function videoSessions(state: EpisodeJobState, side: Side): [number, string | null][] {
  const vm = (state.meta?.video ?? {}) as Partial<Record<Side, VideoMeta>>;
  return vm[side]?.sessions ?? [];
}

function gloveSource(sources: RawSources, side: Side): RawSource | undefined {
  // Older captures (single glove, pre per-side files) used glove-data.bin.
  return sources[`glove-${side}-data.bin`] ?? (side === "left" ? sources["glove-data.bin"] : undefined);
}

function glassesKeyFor(state: EpisodeJobState, keyRing: DeviceKey[]): Buffer {
  const k = keyRing.find((x) => x.pairNumber === state.glassesPair && x.glasses);
  if (!k?.glasses) throw new Error(`The glasses key for pair ${state.glassesPair} is no longer configured`);
  return k.glasses;
}

async function firstVideoPacketDecrypts(src: RawSource, sessions: [number, string | null][], key: Buffer): Promise<boolean> {
  const first = sessions.find(([, e]) => e);
  if (!first) return false;
  const master = videoMaster(key, first[1]);
  if (!master) return false;
  let i = 0;
  let ok = false;
  await forEachRecord(src, 0, 4, rtpLength, (_h, pkt) => {
    if (i++ < first[0]) return true;
    try {
      new SrtpSession(master).unprotect(pkt);
      ok = true;
    } catch {
      ok = false;
    }
    return false;
  });
  return ok;
}

// ------------------------------------------------------------------ init

async function init(sources: RawSources, keyRing: DeviceKey[]): Promise<EpisodeJobState> {
  const episode = await readJson(sources["episode.json"], "episode.json");
  const preview = episode?.format === PREVIEW_FORMAT;
  const state: EpisodeJobState = {
    version: 1,
    source: preview ? "preview" : "device",
    episode,
    meta: null,
    glassesPair: null,
    warnings: [],
    data: { good: 0, bad: 0, unencrypted: 0, sessions: 0 },
    calibration: { left: null, right: null },
    video: { left: newVideoJob(), right: newVideoJob() },
    gloves: { left: newGloveJob(), right: newGloveJob() },
  };

  if (preview) {
    const gm = (episode?.glove ?? {}) as Partial<Record<Side, { calibration?: unknown }>>;
    for (const side of SIDES) state.calibration[side] = parseCalibration(gm[side]?.calibration);
    return state;
  }

  const meta = await readJson(sources["meta.json"], "meta.json");
  state.meta = meta;

  // ---- identify the glasses key (same order as decryptEpisode)
  const dataText = (await readAll(sources["data.jsonl"], MAX_DATA_BYTES, "data.jsonl"))?.toString("utf8") ?? "";
  const parsed = parseLines(dataText);
  let glassesKey: DeviceKey | null = null;
  if (parsed.enc.length) {
    const probe = parsed.enc[0];
    glassesKey = keyRing.find((k) => k.glasses && dataMacOk(probe, dataKeysFor(k.glasses, probe.sid))) ?? null;
  }
  if (!glassesKey) {
    for (const side of SIDES) {
      const src = sources[`video-${side}.rtp`];
      const sessions = videoSessions(state, side);
      if (!src?.size || !sessions.length) continue;
      for (const k of keyRing) {
        if (k.glasses && (await firstVideoPacketDecrypts(src, sessions, k.glasses))) {
          glassesKey = k;
          break;
        }
      }
      if (glassesKey) break;
    }
  }
  const hasGlassesData = parsed.enc.length > 0 || SIDES.some((s) => (sources[`video-${s}.rtp`]?.size ?? 0) > 0);
  if (hasGlassesData && !glassesKey) state.warnings.push("No registered device key matches this episode's glasses -- add its pair under Devices.");
  state.glassesPair = glassesKey?.pairNumber ?? null;

  state.data.unencrypted = parsed.plain.filter((m) => m.type !== "data_hello").length;
  if (glassesKey?.glasses && parsed.enc.length) {
    const r = decryptData(parsed.enc, glassesKey.glasses);
    Object.assign(state.data, { good: r.good, bad: r.bad, sessions: r.sessions });
  }
  for (const side of SIDES) {
    const src = sources[`video-${side}.rtp`];
    if (!src?.size || !glassesKey?.glasses) state.video[side].done = true;
  }

  // ---- gloves: each side has its own sid (from its hello) and maybe its own key
  const gloveMeta = (meta?.glove ?? {}) as Partial<Record<Side, { hello?: { sid?: string } | null; calibration?: unknown }>>;
  for (const side of SIDES) {
    state.calibration[side] = parseCalibration(gloveMeta[side]?.calibration);
    const g = state.gloves[side];
    const src = gloveSource(sources, side);
    const sid = gloveMeta[side]?.hello?.sid ?? (side === "left" ? ((meta?.glove as { hello?: { sid?: string } })?.hello?.sid ?? null) : null);
    g.sid = sid ?? null;
    g.done = true;
    if (!src || src.size < GLOVE_WIRE_LEN) continue;
    g.present = true;
    if (!sid) {
      state.warnings.push(`${side} glove: frames present but no session id in meta.json -- can't decrypt.`);
      continue;
    }
    const sidBuf = Buffer.from(sid, "hex");
    const probe = await src.read(0, GLOVE_WIRE_LEN);
    const match = keyRing.find((k) => k.gloves && gloveMac(gloveKeys(k.gloves, sidBuf).hmacKey, sidBuf, probe));
    if (!match?.gloves) {
      state.warnings.push(`${side} glove: no registered device key matches -- add its pair under Devices.`);
      continue;
    }
    g.pair = match.pairNumber;
    g.done = false;
  }
  return state;
}

// ------------------------------------------------------------------ video

async function flushChunk(sink: ArtifactSink, side: Side, job: VideoJob, pending: { index: number; t: number; jpeg: Buffer }[]) {
  const name = videoChunkName(side, job.chunks.length);
  await sink.write(name, encodeVideoChunk(pending), "application/octet-stream");
  job.chunks.push(name);
  pending.length = 0;
}

/** Returns true when the side is finished, false when it stopped at the deadline. */
async function deviceVideo(state: EpisodeJobState, side: Side, src: RawSource, key: Buffer, sink: ArtifactSink, deadline: number): Promise<boolean> {
  const job = state.video[side];
  const starts = new Map(videoSessions(state, side).map(([i, e]) => [i, e]));
  const depack = new JpegDepacketizer();
  if (job.depack) depack.importState(job.depack);
  let session: SrtpSession | null = null;
  if (job.session !== null) {
    const master = videoMaster(key, starts.get(job.session) ?? null);
    session = master ? new SrtpSession(master) : null;
    if (session && job.srtp) session.importState(job.srtp);
  }
  const pending: { index: number; t: number; jpeg: Buffer }[] = [];
  let stopped = false;

  await forEachRecord(src, job.offset, 4, rtpLength, async (_h, pkt, end) => {
    const index = job.packet;
    if (starts.has(index)) {
      const master = videoMaster(key, starts.get(index) ?? null);
      session = master ? new SrtpSession(master) : null;
      job.session = index;
    }
    job.packet = index + 1;
    job.stats.packets++;
    let plain: Buffer;
    try {
      if (!session) throw new SrtpError("no session");
      plain = session.unprotect(pkt);
    } catch {
      job.stats.bad++;
      return true;
    }
    job.stats.good++;
    const f = depack.feed(plain);
    if (!f) return true;
    if (job.firstTs === null) {
      job.firstTs = f.rtpTs;
      job.lastTs = f.rtpTs;
    }
    // Unwrap the 32-bit RTP timestamp so t stays monotonic across a wrap.
    let delta = (f.rtpTs - job.lastTs) | 0;
    if (job.t.length === 0) delta = 0;
    job.unwrapped += delta;
    job.lastTs = f.rtpTs;
    job.stats.width = f.width;
    job.stats.height = f.height;
    const t = job.unwrapped / 90000;
    pending.push({ index: job.t.length, t, jpeg: f.jpeg });
    job.t.push(t);
    job.rtpTs.push(f.rtpTs);
    if (pending.length < FRAMES_PER_CHUNK) return true;
    await flushChunk(sink, side, job, pending);
    if (Date.now() < deadline) return true;
    // Checkpoint: right after a chunk, so nothing decoded is lost.
    job.offset = end;
    job.srtp = session ? (session as SrtpSession).exportState() : null;
    job.depack = depack.exportState();
    stopped = true;
    return false;
  });
  if (stopped) return false;

  if (pending.length) await flushChunk(sink, side, job, pending);
  job.stats.frames = job.t.length;
  job.stats.incomplete = depack.incomplete;
  job.srtp = null;
  job.depack = null;
  job.done = true;
  return true;
}

async function previewVideo(state: EpisodeJobState, side: Side, src: RawSource | undefined, sink: ArtifactSink, deadline: number): Promise<boolean> {
  const job = state.video[side];
  if (!src) {
    job.done = true;
    return true;
  }
  const pending: { index: number; t: number; jpeg: Buffer }[] = [];
  let stopped = false;
  const r = await forEachRecord(src, job.offset, PREVIEW_FRAME_HEADER, (h) => h.readUInt32LE(0), async (h, jpeg, end) => {
    const t = h.readUInt32LE(8) / 1000;
    if (job.t.length === 0) {
      const size = jpegSize(jpeg);
      job.stats.width = size.width;
      job.stats.height = size.height;
    }
    pending.push({ index: job.t.length, t, jpeg });
    job.t.push(t);
    job.rtpTs.push(h.readUInt32LE(4));
    if (pending.length < FRAMES_PER_CHUNK) return true;
    await flushChunk(sink, side, job, pending);
    if (Date.now() < deadline) return true;
    job.offset = end;
    stopped = true;
    return false;
  });
  if (stopped) return false;
  if (r.truncatedAt !== null) job.warnings.push(`${side} video: last frame was cut off (recording stopped mid-write); skipped it.`);
  if (pending.length) await flushChunk(sink, side, job, pending);
  job.stats.good = job.t.length;
  job.stats.frames = job.t.length;
  job.done = true;
  return true;
}

// ------------------------------------------------------------------ gloves

async function gloveStage(
  state: EpisodeJobState,
  side: Side,
  src: RawSource,
  frameBytes: number,
  decode: (frame: Buffer) => GloveSample | null,
  sink: ArtifactSink,
  deadline: number,
  perFile: number
): Promise<boolean> {
  const g = state.gloves[side];
  const pending: GloveSample[] = [];
  const flush = async () => {
    const name = gloveFileName(side, g.files.length);
    await sink.write(name, encodeGloveFile(pending, g.t0 ?? 0), "application/octet-stream");
    g.files.push(name);
    pending.length = 0;
  };
  const end = src.size - (src.size % frameBytes);
  let offset = g.offset;
  while (offset < end) {
    const len = Math.min(end - offset, Math.floor(READ_WINDOW / frameBytes) * frameBytes);
    const buf = await src.read(offset, len);
    for (let o = 0; o + frameBytes <= buf.length; o += frameBytes) {
      const s = decode(buf.subarray(o, o + frameBytes));
      if (!s) {
        g.bad++;
        continue;
      }
      g.good++;
      if (g.t0 === null) {
        g.t0 = s.tMs;
        g.bootId = s.bootId;
      }
      g.lastT = s.tMs;
      g.count++;
      pending.push(s);
      if (pending.length < perFile) continue;
      await flush();
      if (Date.now() >= deadline) {
        g.offset = offset + o + frameBytes;
        return false;
      }
    }
    offset += len;
  }
  if (pending.length) await flush();
  g.offset = end;
  g.done = true;
  return true;
}

// ------------------------------------------------------------------ manifest

const MAX_AUDIO_BYTES = 512 * 1024 * 1024;

/**
 * The glasses' microphone, if the recording has it: decrypted (device) or as
 * recorded (preview), placed on the video timeline, written as
 * audio-<side>.wav. Never fails the episode: a problem only adds a warning.
 */
async function audioStage(
  state: EpisodeJobState,
  sources: RawSources,
  keyRing: DeviceKey[],
  sink: ArtifactSink,
  messages: Record<string, unknown>[],
  clockMs: number | null,
  shiftMs: Record<Side, number>,
  warnings: string[]
): Promise<ArtifactManifest["audio"]> {
  const out: NonNullable<ArtifactManifest["audio"]> = {};
  const refUs = (messages.find((m) => typeof m.t_us === "number")?.t_us as number | undefined) ?? null;
  for (const side of SIDES) {
    try {
      if (state.source === "preview") {
        const raw = await readAll(sources[`preview-audio-${side}.bin`], MAX_AUDIO_BYTES, `preview-audio-${side}.bin`);
        if (!raw?.length) continue;
        const { track, firstMs, truncated } = previewAudio(raw);
        if (truncated) warnings.push(`${side} audio: last packet was cut off (recording stopped mid-write); skipped it.`);
        if (!track.samples || firstMs === null) continue;
        // Preview video time = ms since the recording started, moved by the same shift as the frames.
        const shift = state.video.left.t.length ? shiftMs.left : shiftMs.right;
        await sink.write(`audio-${side}.wav`, track.wav(), "audio/wav");
        out[side] = { file: `audio-${side}.wav`, rate: 16000, startMs: Math.round(firstMs + shift), durationMs: Math.round(track.durationMs) };
      } else {
        const raw = await readAll(sources[`audio-${side}.rtp`], MAX_AUDIO_BYTES, `audio-${side}.rtp`);
        if (!raw?.length) continue;
        if (state.glassesPair === null) {
          warnings.push(`${side} audio: no glasses key, so it couldn't be decrypted.`);
          continue;
        }
        const key = glassesKeyFor(state, keyRing);
        const am = ((state.meta?.audio ?? {}) as Partial<Record<Side, { sessions?: [number, string | null][] }>>)[side];
        const { track, stats } = decryptAudio(raw, am?.sessions ?? [], (enc) => videoMaster(key, enc));
        if (stats.bad) warnings.push(`${side} audio: ${stats.bad} of ${stats.packets} packets failed authentication.`);
        if (!track.samples || track.firstTs === null) continue;
        let startMs = 0;
        if (clockMs !== null) startMs = Math.round(audioTimeUs(track.firstTs % 2 ** 32, refUs) / 1000 + clockMs);
        else warnings.push(`${side} audio: no frame timing to line it up with the video; it starts at 0.`);
        await sink.write(`audio-${side}.wav`, track.wav(), "audio/wav");
        out[side] = { file: `audio-${side}.wav`, rate: 16000, startMs, durationMs: Math.round(track.durationMs) };
      }
    } catch (e) {
      warnings.push(`${side} audio: skipped (${(e as Error).message}).`);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

async function finish(state: EpisodeJobState, sources: RawSources, keyRing: DeviceKey[], sink: ArtifactSink): Promise<EpisodeJobResult> {
  let messages: Record<string, unknown>[] = [];
  if (state.source === "device" && state.glassesPair !== null) {
    const text = (await readAll(sources["data.jsonl"], MAX_DATA_BYTES, "data.jsonl"))?.toString("utf8") ?? "";
    const parsed = parseLines(text);
    if (parsed.enc.length) messages = decryptData(parsed.enc, glassesKeyFor(state, keyRing)).messages;
  }

  const rtpIndex = {} as Record<Side, Map<number, number>>;
  for (const side of SIDES) rtpIndex[side] = new Map(state.video[side].rtpTs.map((ts, i) => [ts, i]));
  const { detections, events, shiftMs, clockMs } = timeline(messages, { left: state.video.left.t, right: state.video.right.t }, rtpIndex);

  const warnings = [...state.warnings];
  if (state.source === "preview") {
    for (const side of SIDES) warnings.push(...state.video[side].warnings, ...state.gloves[side].warnings);
  } else {
    for (const side of SIDES) {
      const s = state.video[side].stats;
      if (s.bad > 0) warnings.push(`video ${side}: ${s.bad} of ${s.packets} packets failed authentication.`);
    }
    if (state.data.bad > 0) warnings.push(`data: ${state.data.bad} messages failed authentication.`);
  }

  const video = {} as ArtifactManifest["video"];
  for (const side of SIDES) {
    const v = state.video[side];
    video[side] = { count: v.t.length, width: v.stats.width, height: v.stats.height, timesMs: frameTimesMs(v.t, shiftMs[side]), chunks: v.chunks };
  }
  const gloves = {} as ArtifactManifest["gloves"];
  for (const side of SIDES) {
    const g = state.gloves[side];
    gloves[side] = {
      count: g.count,
      durationMs: g.count ? (g.lastT ?? 0) - (g.t0 ?? 0) : 0,
      file: g.files[0] ?? null,
      bootId: g.count ? g.bootId : null,
      calibration: state.calibration[side],
      video: g.count ? gloveVideoSpan(clockSyncsOf(state.episode), side, g.bootId, g.t0, g.lastT, clockMs, lastTime(video)) : null,
    };
    if (g.files.length) gloves[side].files = g.files;
  }
  const audio = await audioStage(state, sources, keyRing, sink, messages, clockMs, shiftMs, warnings);
  const ep = state.episode;
  const manifest: ArtifactManifest = {
    version: ARTIFACT_VERSION,
    createdAt: new Date().toISOString(),
    source: state.source,
    episodeName: (ep?.episodeName as string) ?? (ep?.name as string) ?? null,
    environment: (ep?.environment as string) ?? null,
    durationSec: (ep?.durationSec as number) ?? null,
    decrypt: {
      glassesPair: state.glassesPair,
      glovesPair: { left: state.gloves.left.pair, right: state.gloves.right.pair },
      warnings,
      data: state.data,
      video: { left: state.video.left.stats, right: state.video.right.stats },
      gloves: {
        left: { good: state.gloves.left.good, bad: state.gloves.left.bad, present: state.gloves.left.present },
        right: { good: state.gloves.right.good, bad: state.gloves.right.bad, present: state.gloves.right.present },
      },
    },
    video,
    detections,
    gloves,
    events,
    ...(audio ? { audio } : {}),
    boardSummary: state.meta?.summary ?? null,
  };
  await sink.flush?.();
  await sink.write("manifest.json", Buffer.from(JSON.stringify(manifest)), "application/json");
  await sink.flush?.();
  return {
    status: "READY",
    manifest,
    frames: video.left.count + video.right.count,
    gloveSamples: gloves.left.count + gloves.right.count,
    glassesPair: state.glassesPair,
    warnings,
  };
}

/** Rough share of the work done, 0..1, by bytes of input consumed. */
function progressOf(state: EpisodeJobState, sources: RawSources): number {
  let total = 0;
  let done = 0;
  for (const side of SIDES) {
    const v = sources[state.source === "preview" ? `preview-video-${side}.bin` : `video-${side}.rtp`]?.size ?? 0;
    total += v;
    done += state.video[side].done ? v : state.video[side].offset;
    const g = (state.source === "preview" ? sources[`preview-glove-${side}.bin`] : gloveSource(sources, side))?.size ?? 0;
    total += g;
    done += state.gloves[side].done ? g : state.gloves[side].offset;
  }
  return total ? Math.min(1, done / total) : 1;
}

// ------------------------------------------------------------------ entry point

export async function runEpisodeJob(opts: EpisodeJobOptions): Promise<EpisodeJobResult> {
  const { sources, keyRing, sink, deadline } = opts;
  const perFile = opts.glovesPerFile ?? GLOVE_SAMPLES_PER_FILE;
  let state = opts.state;
  if (!state) {
    state = await init(sources, keyRing);
    const anyKey = state.glassesPair !== null || state.gloves.left.pair !== null || state.gloves.right.pair !== null;
    if (state.source === "device" && !anyKey && state.warnings.some((w) => /no registered device key/i.test(w))) {
      return { status: "NO_KEY", warnings: state.warnings };
    }
  }
  if (state.version !== 1) throw new Error(`Unknown job state version ${String(state.version)}`);
  const yieldNow = async (): Promise<EpisodeJobResult> => {
    await sink.flush?.();
    return { status: "YIELD", state: state!, progress: progressOf(state!, sources) };
  };

  for (const side of SIDES) {
    if (state.video[side].done) continue;
    const finished =
      state.source === "preview"
        ? await previewVideo(state, side, sources[`preview-video-${side}.bin`], sink, deadline)
        : await deviceVideo(state, side, sources[`video-${side}.rtp`]!, glassesKeyFor(state, keyRing), sink, deadline);
    if (!finished) return yieldNow();
  }

  for (const side of SIDES) {
    const g = state.gloves[side];
    if (g.done) continue;
    let finished: boolean;
    if (state.source === "preview") {
      const src = sources[`preview-glove-${side}.bin`];
      if (!src) {
        g.done = true;
        continue;
      }
      if (g.offset === 0 && src.size % PLAIN_GLOVE_FRAME_BYTES) g.warnings.push(`${side} glove: trailing partial frame ignored.`);
      const decode = (frame: Buffer): GloveSample | null => {
        try {
          return parsePlainGloveFrame(frame);
        } catch {
          return null;
        }
      };
      finished = await gloveStage(state, side, src, PLAIN_GLOVE_FRAME_BYTES, decode, sink, deadline, perFile);
      if (finished) g.present = g.count > 0;
    } else {
      const key = keyRing.find((k) => k.pairNumber === g.pair && k.gloves)?.gloves;
      if (!key) throw new Error(`The ${side} glove key for pair ${g.pair} is no longer configured`);
      const sid = Buffer.from(g.sid ?? "", "hex");
      const keys = gloveKeys(key, sid);
      const decode = (frame: Buffer): GloveSample | null => {
        const plain = decryptGloveFrame(frame, keys, sid);
        return plain ? parsePlainGloveFrame(plain) : null;
      };
      finished = await gloveStage(state, side, gloveSource(sources, side)!, GLOVE_WIRE_LEN, decode, sink, deadline, perFile);
    }
    if (!finished) return yieldNow();
  }

  return finish(state, sources, keyRing, sink);
}

/** A RawSource over bytes already in memory (legacy zip uploads, tests). */
export function memorySource(bytes: Uint8Array): RawSource {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { size: b.length, read: async (offset, length) => b.subarray(offset, offset + length) };
}
