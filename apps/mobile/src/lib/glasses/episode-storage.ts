// Saves an episode's glasses AND both gloves' data to the phone's own
// storage as it's recorded, instead of discarding it after display -- one
// combined recorder/zip/upload for the whole debug session, not two (or
// three). Both are encrypted and this app has no key for either, so it
// saves exactly what came off each wire, undecoded:
//   video-left.rtp / video-right.rtp         4-byte-BE-length-prefixed RTP packets (glasses)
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
import { Buffer } from "buffer";

import { Directory, File, FileMode, Paths, type FileHandle } from "expo-file-system";
import { zipSync, type Zippable } from "fflate";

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

const EPISODES_ROOT = "episodes";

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
    const handle = this.videoHandle(side);
    handle.writeBytes(bigEndianUint32(packet.length));
    handle.writeBytes(packet);
    this.packetCount[side] = index + 1;
  }

  // Raw data-channel line, exactly as received -- data_hello is still
  // plaintext; everything else is now an opaque encrypted envelope (no
  // "type"/"N"/"left" fields visible on the wire at all anymore).
  appendRawDataLine(line: string) {
    this.dataHandle?.writeBytes(utf8Bytes(`${line}\n`));
    this.dataLineCount++;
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
    this.glovePending[side].push(frame);
    if (this.glovePending[side].length >= GLOVE_FLUSH_BATCH_SIZE) this.flushGloveBuffer(side);
  }

  private flushGloveBuffer(side: GloveSide) {
    const pending = this.glovePending[side];
    if (pending.length === 0) return;
    this.glovePending[side] = [];
    this.gloveHandle(side).writeBytes(Buffer.concat(pending.map((f) => Buffer.from(f))));
    this.gloveFrameCount[side] += pending.length;
  }

  packetCountFor(side: "left" | "right") {
    return this.packetCount[side];
  }

  finish(): EpisodeSummary {
    this.stopCalibrationWatch();
    // Must happen before the close() calls below -- a write after close()
    // would throw, and anything still sitting in glovePending at this
    // point is the tail of the episode, not a partial/incomplete frame.
    this.flushGloveBuffer("left");
    this.flushGloveBuffer("right");

    this.videoHandles.left?.close();
    this.videoHandles.right?.close();
    this.dataHandle?.close();
    this.gloveHandles.left?.close();
    this.gloveHandles.right?.close();
    this.videoHandles = { left: null, right: null };
    this.dataHandle = null;
    this.gloveHandles = { left: null, right: null };

    const stoppedAtMs = Date.now();
    const summary: EpisodeSummary = {
      startedAt: new Date(this.startedAtMs).toISOString(),
      stoppedAt: new Date(stoppedAtMs).toISOString(),
      durationSec: Math.round((stoppedAtMs - this.startedAtMs) / 1000),
      packetCount: { ...this.packetCount },
      dataLineCount: this.dataLineCount,
      gloveFrameCount: { ...this.gloveFrameCount },
    };

    // meta.json -- the glasses portion matches enc_tool.py's record() shape
    // exactly, so its decrypt/decrypt_video (server-side) read a phone
    // capture unmodified; `glove` is this app's own addition, read by
    // apps/portal/scripts/decrypt-episode.ts's glove decrypt port instead
    // -- one entry per side, each with its own hello (and so its own sid
    // to decrypt with) and its own frame count.
    const meta = {
      hello: this.hello,
      data_hellos: this.dataHellos,
      summary: this.summary,
      video: {
        left: { packets: this.packetCount.left, sessions: this.sessions.left.map((s) => [s.index, s.enc]) },
        right: { packets: this.packetCount.right, sessions: this.sessions.right.map((s) => [s.index, s.enc]) },
      },
      status: this.lastStatus,
      glove: {
        left: { hello: this.gloveHellos.left, frameCount: this.gloveFrameCount.left, calibration: this.gloveCalibrations.left },
        right: { hello: this.gloveHellos.right, frameCount: this.gloveFrameCount.right, calibration: this.gloveCalibrations.right },
      },
    };
    new File(this.directory, "meta.json").write(JSON.stringify(meta, null, 1));

    // episode.json -- this app's own bookkeeping (environment/skill/name),
    // which enc_tool.py has no concept of and doesn't need to read.
    new File(this.directory, "episode.json").write(
      JSON.stringify({ name: this.meta.episodeName, ...this.meta, ...summary }, null, 2)
    );
    return summary;
  }

  // Zips the whole episode directory in memory -- fine at the sizes a real
  // episode runs; no native zip module needed, which is what keeps this
  // shippable without a rebuild.
  buildZip(): { file: File; sizeBytes: number } {
    const data: Zippable = {};
    const walk = (dir: Directory) => {
      for (const entry of dir.list()) {
        const relativePath = Paths.relative(this.directory, entry);
        if (entry instanceof Directory) {
          walk(entry);
        } else {
          data[relativePath] = entry.bytesSync();
        }
      }
    };
    walk(this.directory);

    const zipped = zipSync(data, { level: 6 });
    const zipFile = new File(Paths.cache, `${this.meta.episodeName}.zip`);
    zipFile.write(zipped);
    return { file: zipFile, sizeBytes: zipped.length };
  }

  delete() {
    this.stopCalibrationWatch();
    this.videoHandles.left?.close();
    this.videoHandles.right?.close();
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
