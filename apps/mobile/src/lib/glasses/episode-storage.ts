// Saves an episode's glasses AND both gloves' data to the phone's own
// storage as it's recorded, instead of discarding it after display -- one
// combined recorder/zip/upload for the whole debug session, not two (or
// three). Both are encrypted and this app has no key for either, so it
// saves exactly what came off each wire, undecoded:
//   video-left.rtp / video-right.rtp         4-byte-BE-length-prefixed RTP packets (glasses)
//   audio-left.rtp / audio-right.rtp         the glasses' microphone (only glasses that have one),
//                                            same format; sessions in meta.json's `audio`
//   data.jsonl                                every glasses data-channel line, as received
//   glove-left-data.bin / glove-right-data.bin  that glove's frames (318 bytes each), concatenated raw
//   meta.json                                 hello/data_hellos/summary/sessions/status/glove
// The glasses portion matches enc_tool.py's own `record` command layout
// exactly, so its decrypt/decrypt_video (server-side only, never in this
// app) work against a real phone capture unmodified; the glove-*-data.bin
// files are this app's own addition, decrypted server-side by porting
// glove_decrypt_tool.py (see apps/portal/scripts/decrypt-episode.ts) --
// each glove has its own BLE board and its own session id (sid), so its
// frames are kept in their own file rather than interleaved in one.
// episode.json is this app's own bookkeeping (environment/skill/timestamps)
// -- enc_tool.py doesn't know about those, so it's kept separate from meta.json.
import type { ClockSyncRecord } from "../clock-sync";
import { Buffer } from "buffer";

import { Directory, File, FileMode, Paths, type FileHandle } from "expo-file-system";
import { Zip, ZipPassThrough } from "fflate";

import { getSavedGloveCalibration, onGloveCalibrationChange, type StoredGloveCalibration } from "../gloves/glove-calibration-store";
import type { GloveSide } from "../gloves/protocol";

// Glove frames arrive in bursts -- glove-link.ts drains every complete
// frame buffered in a single TCP chunk synchronously, in a tight loop, so
// several saveGloveFrame() calls can fire back to back with zero gap
// between them (unlike video/data, which get one native write call per
// actual socket event, spread out over real time). One tiny 318-byte
// native writeBytes() call per single frame was observed to silently lose
// the vast majority of frames under that kind of burst: the in-memory
// "frames received" count reached the thousands while the file on disk
// had only a handful of frames' worth of bytes. Batching several frames
// into one larger native write call cuts how many of those calls happen
// without changing which bytes get written or when -- it's the same data,
// just handed to the native layer in fewer, bigger pieces.
const GLOVE_FLUSH_BATCH_SIZE = 16;

// How much of a file buildZip() reads at once.
const ZIP_CHUNK_BYTES = 1024 * 1024;

// Video arrives as thousands of small RTP packets a second per camera; one
// native write per packet (two, with its length prefix) is a lot of bridge
// traffic for an hour-long recording. Packets are collected per camera and
// written in pieces of about this size instead (same bytes, same order).
const VIDEO_FLUSH_BYTES = 256 * 1024;
// Microphone audio is ~33 KB/s per side; written in pieces of about this size.
const AUDIO_FLUSH_BYTES = 64 * 1024;

// How often a recording in progress saves meta.json (+ recording.json), so a
// crash, a killed app or a dead battery leaves a recording that can still be
// decrypted and uploaded instead of hours of unreadable files. The server
// needs meta.json's session ids/keys info to decrypt anything at all.
export const CHECKPOINT_INTERVAL_MS = 10_000;

/** Written while recording; its presence without episode.json means the recording was cut off. */
export const IN_PROGRESS_FILE = "recording.json";

// Recordings being written right now in this app process. A folder with
// recording.json but no episode.json that isn't in here was cut off (the
// app died mid-recording) and is recovered by listSavedRecordings().
const activeRecordings = new Set<string>();
export function markRecordingActive(name: string, active: boolean) {
  if (active) activeRecordings.add(name);
  else activeRecordings.delete(name);
}

export interface EpisodeMeta {
  episodeName: string;
  environment: string;
  skillSlug: string;
  skillName: string;
}

export interface EpisodeSummary {
  startedAt: string;
  stoppedAt: string;
  durationSec: number;
  packetCount: { left: number; right: number };
  dataLineCount: number;
  gloveFrameCount: { left: number; right: number };
}

interface VideoSessionBoundary {
  // Matches enc_tool.py's RawVideo.sessions: [firstPacketIndex, encHeader].
  // A session starts a new one whenever the PLAY response's X-Glasses-Enc
  // header changes (new SRTP keys) -- null means encryption was off.
  index: number;
  enc: string | null;
}

export const EPISODES_ROOT = "episodes";

// Recordings belong to the account that made them: a phone can be shared,
// and the next person to sign in must not see (or upload as their own) the
// previous person's recordings. owner.json is the app's own bookkeeping and
// is never uploaded.
const OWNER_FILE = "owner.json";
let currentOwner: string | null = null;

/** Called by the auth provider whenever the signed-in account changes. */
export function setRecordingOwner(userId: string | null) {
  currentOwner = userId;
}

/** Marks a new recording folder as the signed-in account's. */
export function claimRecording(dir: Directory) {
  if (currentOwner) new File(dir, OWNER_FILE).write(JSON.stringify({ userId: currentOwner }));
}

function bigEndianUint32(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n, false);
  return buf;
}

export class EpisodeRecorder {
  readonly directory: Directory;
  private packetCount = { left: 0, right: 0 };
  private sessions: { left: VideoSessionBoundary[]; right: VideoSessionBoundary[] } = { left: [], right: [] };
  private videoHandles: { left: FileHandle | null; right: FileHandle | null } = { left: null, right: null };
  private dataHandle: FileHandle | null = null;
  private dataLineCount = 0;
  private gloveHandles: { left: FileHandle | null; right: FileHandle | null } = { left: null, right: null };
  private gloveFrameCount = { left: 0, right: 0 };
  private glovePending: { left: Uint8Array[]; right: Uint8Array[] } = { left: [], right: [] };
  private readonly startedAtMs = Date.now();
  private videoPending: { left: Uint8Array[]; right: Uint8Array[] } = { left: [], right: [] };
  // The glasses' microphone (RTSP audio track), saved exactly like video:
  // still SRTP-encrypted, length-prefixed, with its session boundaries. The
  // file only exists once audio actually arrives (glasses without a
  // microphone leave the recording exactly as before).
  private audioCount = { left: 0, right: 0 };
  private audioSessions: { left: VideoSessionBoundary[]; right: VideoSessionBoundary[] } = { left: [], right: [] };
  private audioHandles: { left: FileHandle | null; right: FileHandle | null } = { left: null, right: null };
  private audioPending: { left: Uint8Array[]; right: Uint8Array[] } = { left: [], right: [] };
  private audioPendingBytes = { left: 0, right: 0 };
  private videoPendingBytes = { left: 0, right: 0 };
  private bytesWritten = 0;
  private lastAt = { videoLeft: 0, videoRight: 0, data: 0, gloveLeft: 0, gloveRight: 0 };
  private dataStartedAtMs: number | null = null;
  private checkpointTimer: ReturnType<typeof setInterval> | null = null;
  // Phone <-> device clock checks (start/end), saved in episode.json so the
  // server can put glove samples on the video's timeline (clock-sync.ts).
  private clockSyncs: ClockSyncRecord[] = [];
  private finished = false;

  private hello: unknown = null;
  private dataHellos: unknown[] = [];
  private summary: unknown = null;
  private lastStatus: unknown = null;
  private gloveHellos: { left: unknown; right: unknown } = { left: null, right: null };
  // The hand calibration the app is using (rest pose + per-sensor heading),
  // saved into meta.json so the dashboard can draw the hand exactly as the
  // app does. Loaded when recording starts; refreshed via
  // setGloveCalibration if the user recalibrates mid-recording.
  private gloveCalibrations: { left: StoredGloveCalibration | null; right: StoredGloveCalibration | null } = { left: null, right: null };
  private readonly stopCalibrationWatch: () => void;

  constructor(private readonly meta: EpisodeMeta) {
    this.directory = new Directory(Paths.document, EPISODES_ROOT, meta.episodeName);
    this.directory.create({ intermediates: true, idempotent: true });
    claimRecording(this.directory);
    this.stopCalibrationWatch = onGloveCalibrationChange((side, c) => this.setGloveCalibration(side, c));
    for (const side of ["left", "right"] as const) {
      getSavedGloveCalibration(side)
        .then((c) => {
          if (c && !this.gloveCalibrations[side]) this.gloveCalibrations[side] = c;
        })
        .catch(() => undefined);
    }

    const dataFile = new File(this.directory, "data.jsonl");
    dataFile.create({ overwrite: true });
    this.dataHandle = dataFile.open(FileMode.Append);

    // Every file below is created up front, even if that side never gets a
    // single packet/frame this episode (e.g. no slave camera, or only one
    // glove connected) -- meta.json always lists both sides for both
    // devices, and the server's decrypt step opens every file it names
    // there unconditionally. A missing file would be a crash on the server
    // side instead of just "0 packets/frames" for that side.
    this.videoHandles.left = this.openVideoFile("left");
    this.videoHandles.right = this.openVideoFile("right");
    this.gloveHandles.left = this.openGloveFile("left");
    this.gloveHandles.right = this.openGloveFile("right");

    markRecordingActive(meta.episodeName, true);
    this.checkpoint();
    this.checkpointTimer = setInterval(() => {
      try {
        this.checkpoint();
      } catch (err) {
        console.warn("[recorder] checkpoint failed:", err);
      }
    }, CHECKPOINT_INTERVAL_MS);
  }

  /**
   * Marks when every required stream was confirmed flowing; the recording's
   * reported duration counts from here (not from when the devices were still
   * joining Wi-Fi).
   */
  markDataStarted() {
    this.dataStartedAtMs ??= Date.now();
  }

  /** Counters for the live status display; counts include data not yet flushed to disk. */
  liveStats() {
    return {
      packets: { ...this.packetCount },
      dataLines: this.dataLineCount,
      gloveFrames: { left: this.gloveFrameCount.left + this.glovePending.left.length, right: this.gloveFrameCount.right + this.glovePending.right.length },
      bytes: this.bytesWritten + this.videoPendingBytes.left + this.videoPendingBytes.right,
      lastAt: { ...this.lastAt },
    };
  }

  addClockSync(sync: ClockSyncRecord) {
    if (!this.finished) this.clockSyncs.push(sync);
  }

  /** Flushes what's buffered and saves meta.json + recording.json (see CHECKPOINT_INTERVAL_MS). */
  checkpoint() {
    if (this.finished) return;
    this.flushVideo("left");
    this.flushVideo("right");
    this.flushAudio("left");
    this.flushAudio("right");
    this.flushGloveBuffer("left");
    this.flushGloveBuffer("right");
    this.writeMeta();
    const now = Date.now();
    new File(this.directory, IN_PROGRESS_FILE).write(
      JSON.stringify({
        name: this.meta.episodeName,
        ...this.meta,
        startedAt: new Date(this.dataStartedAtMs ?? this.startedAtMs).toISOString(),
        checkpointAt: new Date(now).toISOString(),
        clockSyncs: this.clockSyncs,
        durationSec: Math.max(0, Math.round((now - (this.dataStartedAtMs ?? this.startedAtMs)) / 1000)),
        packetCount: { ...this.packetCount },
        dataLineCount: this.dataLineCount,
        gloveFrameCount: { ...this.gloveFrameCount },
      })
    );
  }

  private flushVideo(side: "left" | "right") {
    const pending = this.videoPending[side];
    if (!pending.length) return;
    const out = new Uint8Array(this.videoPendingBytes[side]);
    let o = 0;
    for (const p of pending) {
      out.set(p, o);
      o += p.length;
    }
    this.videoPending[side] = [];
    this.videoPendingBytes[side] = 0;
    this.videoHandle(side).writeBytes(out);
    this.bytesWritten += out.length;
  }

  private openVideoFile(side: "left" | "right"): FileHandle {
    const file = new File(this.directory, `video-${side}.rtp`);
    file.create({ overwrite: true });
    return file.open(FileMode.Append);
  }

  private videoHandle(side: "left" | "right"): FileHandle {
    let handle = this.videoHandles[side];
    if (!handle) {
      // Shouldn't happen -- the constructor opens both up front -- but
      // falling back here (and remembering it) is cheap insurance against
      // a write arriving after finish() already closed everything.
      handle = this.openVideoFile(side);
      this.videoHandles[side] = handle;
    }
    return handle;
  }

  private openGloveFile(side: GloveSide): FileHandle {
    const file = new File(this.directory, `glove-${side}-data.bin`);
    file.create({ overwrite: true });
    return file.open(FileMode.Append);
  }

  private gloveHandle(side: GloveSide): FileHandle {
    let handle = this.gloveHandles[side];
    if (!handle) {
      handle = this.openGloveFile(side);
      this.gloveHandles[side] = handle;
    }
    return handle;
  }

  setHello(hello: unknown) {
    this.hello = hello;
  }

  setGloveHello(side: GloveSide, hello: unknown) {
    this.gloveHellos[side] = hello;
  }

  setGloveCalibration(side: GloveSide, calibration: StoredGloveCalibration | null) {
    this.gloveCalibrations[side] = calibration;
  }

  addDataHello(message: unknown) {
    this.dataHellos.push(message);
  }

  setStatus(status: unknown) {
    this.lastStatus = status;
  }

  setSummary(summary: unknown) {
    this.summary = summary;
  }

  // Raw RTP packet, still SRTP-encrypted, never decoded -- see
  // rtsp-client.ts's RawRtpPacket. Length-prefixed so the server's own
  // reader (struct.unpack(">I", ...) in enc_tool.py) can split them back
  // apart; UDP itself has no message framing once packets are concatenated.
  saveVideoPacket(side: "left" | "right", packet: Uint8Array, encHeader: string | null) {
    const sessions = this.sessions[side];
    const index = this.packetCount[side];
    if (sessions.length === 0 || sessions[sessions.length - 1].enc !== encHeader) {
      sessions.push({ index, enc: encHeader });
    }
    if (this.finished) return;
    this.videoPending[side].push(bigEndianUint32(packet.length), packet.slice());
    this.videoPendingBytes[side] += 4 + packet.length;
    if (this.videoPendingBytes[side] >= VIDEO_FLUSH_BYTES) this.flushVideo(side);
    this.packetCount[side] = index + 1;
    this.lastAt[side === "left" ? "videoLeft" : "videoRight"] = Date.now();
  }

  /** One microphone RTP packet, exactly as received (encrypted). Same bookkeeping as saveVideoPacket. */
  saveAudioPacket(side: "left" | "right", packet: Uint8Array, encHeader: string | null) {
    if (this.finished) return;
    const sessions = this.audioSessions[side];
    const index = this.audioCount[side];
    if (sessions.length === 0 || sessions[sessions.length - 1].enc !== encHeader) sessions.push({ index, enc: encHeader });
    this.audioPending[side].push(bigEndianUint32(packet.length), packet.slice());
    this.audioPendingBytes[side] += 4 + packet.length;
    if (this.audioPendingBytes[side] >= AUDIO_FLUSH_BYTES) this.flushAudio(side);
    this.audioCount[side] = index + 1;
  }

  private flushAudio(side: "left" | "right") {
    const pending = this.audioPending[side];
    if (!pending.length) return;
    const out = new Uint8Array(this.audioPendingBytes[side]);
    let o = 0;
    for (const p of pending) {
      out.set(p, o);
      o += p.length;
    }
    this.audioPending[side] = [];
    this.audioPendingBytes[side] = 0;
    let handle = this.audioHandles[side];
    if (!handle) {
      const file = new File(this.directory, `audio-${side}.rtp`);
      if (!file.exists) file.create();
      handle = file.open(FileMode.Append);
      this.audioHandles[side] = handle;
    }
    handle.writeBytes(out);
    this.bytesWritten += out.length;
  }

  // Raw data-channel line, exactly as received -- data_hello is still
  // plaintext; everything else is now an opaque encrypted envelope (no
  // "type"/"N"/"left" fields visible on the wire at all anymore).
  appendRawDataLine(line: string) {
    if (this.finished) return;
    const bytes = utf8Bytes(`${line}\n`);
    this.dataHandle?.writeBytes(bytes);
    this.bytesWritten += bytes.length;
    this.dataLineCount++;
    this.lastAt.data = Date.now();
  }

  // Raw 318-byte glove frame, still encrypted, never decoded -- see
  // glove-link.ts's RawGlovePacket. Fixed size, so no length prefix is
  // needed (unlike video-*.rtp's variable-length RTP packets) -- the server
  // just reads 318 bytes at a time. Each glove writes into its own file
  // (see openGloveFile) -- their frames are never interleaved into one.
  // Buffered, not written immediately -- see GLOVE_FLUSH_BATCH_SIZE's own
  // comment. gloveFrameCount only advances once a batch's write actually
  // happens (flushGloveBuffer), so it never claims a frame is saved before
  // it really is.
  saveGloveFrame(side: GloveSide, frame: Uint8Array) {
    if (this.finished) return;
    this.glovePending[side].push(frame);
    this.lastAt[side === "left" ? "gloveLeft" : "gloveRight"] = Date.now();
    if (this.glovePending[side].length >= GLOVE_FLUSH_BATCH_SIZE) this.flushGloveBuffer(side);
  }

  private flushGloveBuffer(side: GloveSide) {
    const pending = this.glovePending[side];
    if (pending.length === 0) return;
    this.glovePending[side] = [];
    const out = Buffer.concat(pending.map((f) => Buffer.from(f)));
    this.gloveHandle(side).writeBytes(out);
    this.bytesWritten += out.length;
    this.gloveFrameCount[side] += pending.length;
  }

  packetCountFor(side: "left" | "right") {
    return this.packetCount[side];
  }

  // meta.json -- the glasses portion matches enc_tool.py's record() shape
  // exactly, so its decrypt/decrypt_video (server-side) read a phone
  // capture unmodified; `glove` is this app's own addition, read by
  // apps/portal/scripts/decrypt-episode.ts's glove decrypt port instead
  // -- one entry per side, each with its own hello (and so its own sid
  // to decrypt with) and its own frame count. Rewritten at every
  // checkpoint and at the end.
  private writeMeta() {
    const meta = {
      hello: this.hello,
      data_hellos: this.dataHellos,
      summary: this.summary,
      video: {
        left: { packets: this.packetCount.left, sessions: this.sessions.left.map((s) => [s.index, s.enc]) },
        right: { packets: this.packetCount.right, sessions: this.sessions.right.map((s) => [s.index, s.enc]) },
      },
      ...(this.audioCount.left || this.audioCount.right
        ? {
            audio: {
              left: { packets: this.audioCount.left, sessions: this.audioSessions.left.map((s) => [s.index, s.enc]) },
              right: { packets: this.audioCount.right, sessions: this.audioSessions.right.map((s) => [s.index, s.enc]) },
            },
          }
        : {}),
      status: this.lastStatus,
      glove: {
        left: { hello: this.gloveHellos.left, frameCount: this.gloveFrameCount.left, calibration: this.gloveCalibrations.left },
        right: { hello: this.gloveHellos.right, frameCount: this.gloveFrameCount.right, calibration: this.gloveCalibrations.right },
      },
    };
    new File(this.directory, "meta.json").write(JSON.stringify(meta, null, 1));
  }

  finish(extra: Record<string, unknown> = {}): EpisodeSummary {
    this.stopCalibrationWatch();
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    this.checkpointTimer = null;
    // Must happen before the close() calls below -- a write after close()
    // would throw, and anything still sitting in glovePending at this
    // point is the tail of the episode, not a partial/incomplete frame.
    this.flushVideo("left");
    this.flushVideo("right");
    this.flushAudio("left");
    this.flushAudio("right");
    this.flushGloveBuffer("left");
    this.flushGloveBuffer("right");
    this.finished = true;

    this.videoHandles.left?.close();
    this.videoHandles.right?.close();
    this.audioHandles.left?.close();
    this.audioHandles.right?.close();
    this.audioHandles = { left: null, right: null };
    this.dataHandle?.close();
    this.gloveHandles.left?.close();
    this.gloveHandles.right?.close();
    this.videoHandles = { left: null, right: null };
    this.dataHandle = null;
    this.gloveHandles = { left: null, right: null };

    const stoppedAtMs = Date.now();
    // Counted from when data was confirmed flowing (see markDataStarted).
    const from = this.dataStartedAtMs ?? this.startedAtMs;
    const summary: EpisodeSummary = {
      startedAt: new Date(from).toISOString(),
      stoppedAt: new Date(stoppedAtMs).toISOString(),
      durationSec: Math.round((stoppedAtMs - from) / 1000),
      packetCount: { ...this.packetCount },
      dataLineCount: this.dataLineCount,
      gloveFrameCount: { ...this.gloveFrameCount },
    };

    this.writeMeta();

    // episode.json -- this app's own bookkeeping (environment/skill/name),
    // which enc_tool.py has no concept of and doesn't need to read.
    new File(this.directory, "episode.json").write(
      JSON.stringify({ name: this.meta.episodeName, ...this.meta, ...summary, clockSyncs: this.clockSyncs, ...extra }, null, 2)
    );
    const inProgress = new File(this.directory, IN_PROGRESS_FILE);
    if (inProgress.exists) inProgress.delete();
    markRecordingActive(this.meta.episodeName, false);
    return summary;
  }

  /** Zips this episode; see zipEpisodeDirectory. */
  buildZip(): { file: File; sizeBytes: number } {
    return zipEpisodeDirectory(this.directory, this.meta.episodeName);
  }

  delete() {
    this.stopCalibrationWatch();
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    this.checkpointTimer = null;
    this.finished = true;
    markRecordingActive(this.meta.episodeName, false);
    this.videoHandles.left?.close();
    this.videoHandles.right?.close();
    this.audioHandles.left?.close();
    this.audioHandles.right?.close();
    this.dataHandle?.close();
    this.gloveHandles.left?.close();
    this.gloveHandles.right?.close();
    if (this.directory.exists) this.directory.delete();
  }
}

function utf8Bytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function deleteLocalFile(file: File) {
  if (file.exists) file.delete();
}

/**
 * Writes an episode folder to one zip in the cache, streaming: each file is
 * read and written in ZIP_CHUNK_BYTES pieces, so memory use stays flat
 * however long the recording is. (The old version read every file into
 * memory at once and compressed it, which failed on multi-minute
 * recordings.) Entries are stored uncompressed: the video and glove files
 * are encrypted, so compressing them gains nothing and only costs time.
 */
export function zipEpisodeDirectory(directory: Directory, episodeName: string): { file: File; sizeBytes: number } {
  const zipFile = new File(Paths.cache, `${episodeName}.zip`);
  zipFile.create({ overwrite: true });
  const out = zipFile.open(FileMode.Truncate);
  let sizeBytes = 0;
  let failure: Error | null = null;
  try {
    // fflate calls ondata synchronously from push()/end() here, so every
    // chunk is on disk before the next one is read.
    const zip = new Zip((err, chunk) => {
      if (err) {
        failure = err;
        return;
      }
      out.writeBytes(chunk);
      sizeBytes += chunk.length;
    });
    const walk = (dir: Directory) => {
      for (const entry of dir.list()) {
        if (entry instanceof Directory) {
          walk(entry);
          continue;
        }
        // Our own upload bookkeeping, not part of the recording.
        if (entry.name === UPLOAD_STATE_FILE || entry.name === IN_PROGRESS_FILE || entry.name === OWNER_FILE) continue;
        const stream = new ZipPassThrough(Paths.relative(directory, entry));
        zip.add(stream);
        const handle = entry.open(FileMode.ReadOnly);
        try {
          const total = handle.size ?? 0;
          let read = 0;
          while (read < total) {
            const piece = handle.readBytes(Math.min(ZIP_CHUNK_BYTES, total - read));
            if (!piece.length) break;
            read += piece.length;
            stream.push(piece, false);
          }
        } finally {
          handle.close();
        }
        stream.push(new Uint8Array(0), true);
      }
    };
    walk(directory);
    zip.end();
  } finally {
    out.close();
  }
  if (failure) throw failure;
  return { file: zipFile, sizeBytes };
}

// ---------------------------------------------------------------------------
// Recordings saved on the phone that haven't been uploaded yet. A recording
// folder is deleted only after its upload succeeds, so every finished
// folder still on disk is one that still needs uploading -- even after the
// user left the screen or restarted the app.
// ---------------------------------------------------------------------------

const UPLOAD_STATE_FILE = "upload.json";

export interface SavedRecording {
  episodeName: string;
  skillSlug: string;
  skillName: string;
  environment: string;
  durationSec: number;
  recordedAt: string;
  /** The server record created by an earlier upload attempt, reused on retry. */
  collectionId: string | null;
  directory: Directory;
}

function readJson(file: File): Record<string, unknown> | null {
  try {
    return file.exists ? (JSON.parse(file.textSync()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Finished recordings still on the phone, newest first; optionally for one skill. */
export function listSavedRecordings(skillSlug?: string): SavedRecording[] {
  const root = new Directory(Paths.document, EPISODES_ROOT);
  if (!root.exists) return [];
  const out: SavedRecording[] = [];
  for (const entry of root.list()) {
    if (!(entry instanceof Directory)) continue;
    // episode.json is written when a recording finishes; a folder without it
    // is one still being recorded, or one cut off mid-recording (recovered here).
    if (!new File(entry, "episode.json").exists) recoverInterrupted(entry);
    const ep = readJson(new File(entry, "episode.json"));
    if (!ep || typeof ep.skillSlug !== "string") continue;
    // Only the signed-in account's recordings. One made before recordings had
    // owners goes to whoever is signed in when it is first listed.
    const owner = readJson(new File(entry, OWNER_FILE));
    if (!owner) claimRecording(entry);
    else if (owner.userId !== currentOwner) continue;
    if (!currentOwner) continue;
    if (skillSlug && ep.skillSlug !== skillSlug) continue;
    const state = readJson(new File(entry, UPLOAD_STATE_FILE));
    out.push({
      episodeName: String(ep.episodeName ?? ep.name ?? entry.name),
      skillSlug: ep.skillSlug,
      skillName: String(ep.skillName ?? ep.skillSlug),
      environment: String(ep.environment ?? "general"),
      durationSec: Number(ep.durationSec ?? 0),
      recordedAt: String(ep.stoppedAt ?? ep.startedAt ?? ""),
      collectionId: typeof state?.collectionId === "string" ? state.collectionId : null,
      directory: entry,
    });
  }
  return out.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

/**
 * A recording the app never finished (crash, force-stop, dead battery): its
 * files are complete up to the last checkpoint, and meta.json from that
 * checkpoint lets the server decrypt them. Finishes it the way finish()
 * would, marked `recovered`, so it can be uploaded like any other.
 */
function recoverInterrupted(dir: Directory) {
  if (activeRecordings.has(dir.name)) return;
  const progress = readJson(new File(dir, IN_PROGRESS_FILE));
  if (!progress || typeof progress.skillSlug !== "string") return;
  try {
    new File(dir, "episode.json").write(
      JSON.stringify({ ...progress, stoppedAt: progress.checkpointAt ?? progress.startedAt, recovered: true }, null, 2)
    );
    new File(dir, IN_PROGRESS_FILE).delete();
  } catch (err) {
    console.warn(`[recordings] couldn't recover ${dir.name}:`, err);
  }
}

/** Free space on the phone, in bytes (null if the platform won't say). */
export function freeDiskBytes(): number | null {
  try {
    const n = Paths.availableDiskSpace;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Every file of a saved recording that gets uploaded (not the app's own bookkeeping), with sizes. */
export function recordingFiles(rec: SavedRecording): { name: string; file: File; size: number }[] {
  const out: { name: string; file: File; size: number }[] = [];
  for (const entry of rec.directory.list()) {
    if (!(entry instanceof File)) continue;
    if (entry.name === UPLOAD_STATE_FILE || entry.name === IN_PROGRESS_FILE) continue;
    out.push({ name: entry.name, file: entry, size: entry.size ?? 0 });
  }
  return out;
}

/** The app's upload progress for a recording (see recording-upload.ts). */
export function readUploadState(rec: SavedRecording): Record<string, unknown> | null {
  return readJson(new File(rec.directory, UPLOAD_STATE_FILE));
}

export function writeUploadState(rec: SavedRecording, state: Record<string, unknown>) {
  new File(rec.directory, UPLOAD_STATE_FILE).write(JSON.stringify(state));
}

/** Forgets the server record (it no longer exists), so the next upload creates a new one and sends every file again. */
export function forgetUploadRecord(rec: SavedRecording) {
  const f = new File(rec.directory, UPLOAD_STATE_FILE);
  if (f.exists) f.delete();
}

/** Remembers the server record for a recording, so a retry reuses it. */
export function rememberUploadRecord(rec: SavedRecording, collectionId: string) {
  const state = readJson(new File(rec.directory, UPLOAD_STATE_FILE)) ?? {};
  new File(rec.directory, UPLOAD_STATE_FILE).write(JSON.stringify({ ...state, collectionId }));
}

/** Deletes a saved recording from the phone (after upload, or when the user discards it). */
export function deleteSavedRecording(rec: SavedRecording) {
  if (rec.directory.exists) rec.directory.delete();
}
