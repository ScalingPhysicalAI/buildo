// Records what the Preview screen shows: the glasses' and gloves' test-mode
// streams, which are NOT encrypted. Saved as plain files in the same
// episodes/ folder as normal recordings, so it gets the same upload, retry
// and "not uploaded yet" handling (see listSavedRecordings). The server
// detects the format from episode.json and skips decryption
// (packages/looni-episode/src/preview.ts reads exactly this layout):
//
//   episode.json               format, skill, timings, glove calibration
//   preview-video-<side>.bin   per frame: u32le jpegLength | u32le rtpTimestamp |
//                              u32le msSinceRecordingStart | JPEG bytes
//   preview-glove-<side>.bin   plain 302-byte glove frames, concatenated
//   preview-audio-<side>.bin   the glasses' microphone (only glasses that have one), per RTP
//                              packet: u32le payloadLength | u32le rtpTimestamp |
//                              u32le msSinceRecordingStart | payload (L16 big-endian, 16 kHz mono)
import { Directory, File, FileMode, Paths, type FileHandle } from "expo-file-system";

import { getSavedGloveCalibration, type StoredGloveCalibration } from "../gloves/glove-calibration-store";
import { CHECKPOINT_INTERVAL_MS, claimRecording, EPISODES_ROOT, IN_PROGRESS_FILE, markRecordingActive } from "./episode-storage";

export const PREVIEW_FORMAT = "looni-preview-v1";

type Side = "left" | "right";
const SIDES: Side[] = ["left", "right"];

// Glove frames arrive in bursts; one native write per 302-byte frame was
// seen to lose frames (see episode-storage.ts), so they're written in batches.
const GLOVE_BATCH = 16;

export interface PreviewRecordingMeta {
  skillSlug: string;
  skillName: string;
  environment: string;
}

export interface PreviewRecordingSummary {
  episodeName: string;
  durationSec: number;
  frames: Record<Side, number>;
  gloveFrames: Record<Side, number>;
}

export class PreviewRecorder {
  readonly episodeName: string;
  private readonly directory: Directory;
  private readonly startedAtMs = Date.now();
  private video: Record<Side, FileHandle | null> = { left: null, right: null };
  private gloves: Record<Side, FileHandle | null> = { left: null, right: null };
  // Opened on the first audio packet: glasses without a microphone leave no file.
  private audio: Record<Side, FileHandle | null> = { left: null, right: null };
  private audioPending: Record<Side, Uint8Array[]> = { left: [], right: [] };
  private audioPackets: Record<Side, number> = { left: 0, right: 0 };
  private pending: Record<Side, Uint8Array[]> = { left: [], right: [] };
  private frames: Record<Side, number> = { left: 0, right: 0 };
  private gloveFrames: Record<Side, number> = { left: 0, right: 0 };
  private calibration: Record<Side, StoredGloveCalibration | null> = { left: null, right: null };
  private finished = false;
  private checkpointTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly meta: PreviewRecordingMeta) {
    this.episodeName = `preview_${meta.skillSlug}_${this.startedAtMs}`;
    this.directory = new Directory(Paths.document, EPISODES_ROOT, this.episodeName);
    this.directory.create({ intermediates: true, idempotent: true });
    claimRecording(this.directory);
    for (const side of SIDES) {
      this.video[side] = this.open(`preview-video-${side}.bin`);
      this.gloves[side] = this.open(`preview-glove-${side}.bin`);
      getSavedGloveCalibration(side)
        .then((c) => {
          this.calibration[side] = c;
        })
        .catch(() => undefined);
    }
    // If the app dies mid-recording, recording.json lets the saved-recordings
    // list finish it (see recoverInterrupted in episode-storage.ts).
    markRecordingActive(this.episodeName, true);
    this.checkpoint();
    this.checkpointTimer = setInterval(() => {
      try {
        this.checkpoint();
      } catch (err) {
        console.warn("[preview-recorder] checkpoint failed:", err);
      }
    }, CHECKPOINT_INTERVAL_MS);
  }

  private episodeJson(stoppedAtMs: number) {
    return {
      format: PREVIEW_FORMAT,
      name: this.episodeName,
      episodeName: this.episodeName,
      ...this.meta,
      startedAt: new Date(this.startedAtMs).toISOString(),
      stoppedAt: new Date(stoppedAtMs).toISOString(),
      durationSec: Math.max(1, Math.round((stoppedAtMs - this.startedAtMs) / 1000)),
      frames: this.frames,
      gloveFrames: this.gloveFrames,
      ...(this.audioPackets.left || this.audioPackets.right ? { audioPackets: this.audioPackets } : {}),
      glove: { left: { calibration: this.calibration.left }, right: { calibration: this.calibration.right } },
    };
  }

  private checkpoint() {
    if (this.finished) return;
    for (const side of SIDES) {
      this.flushGloves(side);
      this.flushAudio(side);
    }
    const now = Date.now();
    new File(this.directory, IN_PROGRESS_FILE).write(JSON.stringify({ ...this.episodeJson(now), checkpointAt: new Date(now).toISOString() }));
  }

  private stopCheckpoints() {
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    this.checkpointTimer = null;
    markRecordingActive(this.episodeName, false);
  }

  private open(name: string): FileHandle {
    const f = new File(this.directory, name);
    f.create({ overwrite: true });
    return f.open(FileMode.Append);
  }

  /** One decoded camera frame, as the Preview screen shows it. */
  addVideoFrame(side: Side, jpeg: Uint8Array, rtpTimestamp: number) {
    const handle = this.video[side];
    if (!handle || this.finished) return;
    const out = new Uint8Array(12 + jpeg.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, jpeg.length, true);
    view.setUint32(4, rtpTimestamp >>> 0, true);
    view.setUint32(8, Math.max(0, Date.now() - this.startedAtMs), true);
    out.set(jpeg, 12);
    handle.writeBytes(out);
    this.frames[side]++;
  }

  /** One plain microphone RTP payload (L16 big-endian, 16 kHz mono) with its RTP timestamp. */
  addAudioPacket(side: Side, rtpTimestamp: number, payload: Uint8Array) {
    if (this.finished) return;
    const out = new Uint8Array(12 + payload.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, payload.length, true);
    view.setUint32(4, rtpTimestamp >>> 0, true);
    view.setUint32(8, Math.max(0, Date.now() - this.startedAtMs), true);
    out.set(payload, 12);
    this.audioPending[side].push(out);
    this.audioPackets[side]++;
    if (this.audioPending[side].length >= 25) this.flushAudio(side); // ~0.5 s of 20 ms packets
  }

  private flushAudio(side: Side) {
    const batch = this.audioPending[side];
    if (!batch.length) return;
    this.audioPending[side] = [];
    const out = new Uint8Array(batch.reduce((n, f) => n + f.length, 0));
    let o = 0;
    for (const f of batch) {
      out.set(f, o);
      o += f.length;
    }
    this.audio[side] ??= this.open(`preview-audio-${side}.bin`);
    this.audio[side]!.writeBytes(out);
  }

  /** One plain 302-byte glove test frame. */
  addGloveFrame(side: Side, frame: Uint8Array) {
    if (!this.gloves[side] || this.finished) return;
    this.pending[side].push(frame);
    this.gloveFrames[side]++;
    if (this.pending[side].length >= GLOVE_BATCH) this.flushGloves(side);
  }

  private flushGloves(side: Side) {
    const batch = this.pending[side];
    if (!batch.length) return;
    this.pending[side] = [];
    const out = new Uint8Array(batch.reduce((n, f) => n + f.length, 0));
    let o = 0;
    for (const f of batch) {
      out.set(f, o);
      o += f.length;
    }
    this.gloves[side]?.writeBytes(out);
  }

  get stats() {
    return { frames: { ...this.frames }, gloveFrames: { ...this.gloveFrames }, elapsedSec: Math.round((Date.now() - this.startedAtMs) / 1000) };
  }

  /** Closes the files and writes episode.json, which marks the recording finished (and uploadable). */
  finish(): PreviewRecordingSummary {
    if (!this.finished) {
      this.finished = true;
      for (const side of SIDES) {
        this.flushGloves(side);
        this.flushAudio(side);
        this.video[side]?.close();
        this.gloves[side]?.close();
        this.audio[side]?.close();
        this.video[side] = null;
        this.gloves[side] = null;
        this.audio[side] = null;
      }
    }
    const stoppedAtMs = Date.now();
    const episode = this.episodeJson(stoppedAtMs);
    const durationSec = episode.durationSec;
    new File(this.directory, "episode.json").write(JSON.stringify(episode, null, 2));
    const inProgress = new File(this.directory, IN_PROGRESS_FILE);
    if (inProgress.exists) inProgress.delete();
    this.stopCheckpoints();
    return { episodeName: this.episodeName, durationSec, frames: { ...this.frames }, gloveFrames: { ...this.gloveFrames } };
  }

  /** Throws the recording away (nothing was kept). */
  discard() {
    this.stopCheckpoints();
    if (!this.finished) {
      this.finished = true;
      for (const side of SIDES) {
        this.video[side]?.close();
        this.gloves[side]?.close();
        this.audio[side]?.close();
      }
    }
    if (this.directory.exists) this.directory.delete();
  }
}
