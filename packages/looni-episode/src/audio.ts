// The glasses' microphone: RTP L16 (16-bit big-endian PCM), 16 kHz, mono, on
// the RTSP audio track of glasses that have one. Same rules as the hardware
// team's tools/audio_rec.py:
//   - samples are placed by RTP timestamp, so a lost packet becomes silence
//     of the same length, never a shift of everything after it;
//   - the RTP timestamp is on the device clock: t_us = rtp_ts * 1000 / 16
//     (32-bit, wraps every 74.5 h), the same clock as the data channel's t_us.
// During an episode the packets are SRTP-encrypted with the video's session
// (one SRTP context per PLAY, a stream per SSRC); Preview recordings save the
// plain test-mode packets.
//
// Files written by the app:
//   audio-<side>.rtp            4-byte big-endian length | RTP packet (as received, encrypted)
//                               sessions in meta.json: audio.<side>.sessions = [[firstPacketIndex, X-Glasses-Enc], ...]
//   preview-audio-<side>.bin    u32le payloadLength | u32le rtpTimestamp | u32le msSinceRecordingStart | payload (L16 BE)

import { SrtpError, SrtpSession } from "./srtp";

export const AUDIO_RATE = 16000;
const WRAP = 2 ** 32;
/** A jump longer than this is a new stream, not a gap: don't write minutes of silence. */
const MAX_GAP_SAMPLES = AUDIO_RATE * 60;

/** RTP header -> payload of one plain RTP packet (null if it isn't RTP v2). */
export function rtpPayload(pkt: Buffer): { seq: number; ts: number; payload: Buffer } | null {
  if (pkt.length < 12 || pkt[0] >> 6 !== 2) return null;
  let hl = 12 + 4 * (pkt[0] & 15);
  if (pkt[0] & 0x10) {
    if (pkt.length < hl + 4) return null;
    hl += 4 + 4 * pkt.readUInt16BE(hl + 2);
  }
  const end = pkt.length - (pkt[0] & 0x20 ? pkt[pkt.length - 1] : 0);
  if (end < hl) return null;
  return { seq: pkt.readUInt16BE(2), ts: pkt.readUInt32BE(4), payload: pkt.subarray(hl, end) };
}

/**
 * Builds a continuous 16-bit track from packets placed by RTP timestamp. The
 * whole file is available, so packets are collected first and laid out in
 * timestamp order: one that arrived late (Wi-Fi reorders) still lands in its
 * place instead of being dropped.
 */
export class AudioAssembler {
  private parts: { at: number; pcm: Buffer }[] = [];
  private built: { data: Buffer; samples: number; lost: number; late: number; firstTs: number | null } | null = null;
  packets = 0;
  private lastTs: number | null = null;
  private wraps = 0;
  private firstSeen: number | null = null;

  /** One packet's payload (big-endian 16-bit PCM). */
  feed(ts: number, pcmBE: Buffer) {
    if (this.lastTs !== null && ts < this.lastTs && this.lastTs - ts > WRAP / 2) this.wraps++;
    else if (this.lastTs !== null && ts > this.lastTs && ts - this.lastTs > WRAP / 2 && this.wraps > 0) {
      // a late packet from before the last wrap
      this.parts.push({ at: ts + (this.wraps - 1) * WRAP, pcm: pcmBE });
      this.packets++;
      this.built = null;
      return;
    }
    this.lastTs = ts;
    const tsu = ts + this.wraps * WRAP;
    if (this.firstSeen === null) this.firstSeen = tsu;
    this.parts.push({ at: tsu, pcm: pcmBE });
    this.packets++;
    this.built = null;
  }

  private build() {
    if (this.built) return this.built;
    const parts = [...this.parts].sort((a, b) => a.at - b.at);
    const chunks: Buffer[] = [];
    let samples = 0;
    let lost = 0;
    let late = 0;
    let first: number | null = parts.length ? parts[0].at : null;
    for (const { at, pcm } of parts) {
      let pos = at - first!;
      let n = pcm.length >> 1;
      let from = 0;
      if (pos + n <= samples) {
        late++; // a duplicate
        continue;
      }
      if (pos < samples) {
        from = samples - pos;
        n -= from;
        pos = samples;
      }
      if (pos > samples) {
        const gap = pos - samples;
        if (gap > MAX_GAP_SAMPLES) first! += gap; // a new stream: carry on without the silence
        else {
          chunks.push(Buffer.alloc(gap * 2));
          lost += gap;
          samples += gap;
        }
      }
      const le = Buffer.alloc(n * 2);
      for (let i = 0; i < n; i++) le.writeInt16LE(pcm.readInt16BE((from + i) * 2), i * 2);
      chunks.push(le);
      samples += n;
    }
    this.built = { data: Buffer.concat(chunks), samples, lost, late, firstTs: parts.length ? parts[0].at : null };
    return this.built;
  }

  get samples() {
    return this.build().samples;
  }
  get lostSamples() {
    return this.build().lost;
  }
  get latePackets() {
    return this.build().late;
  }
  /** Unwrapped RTP timestamp of sample 0. */
  get firstTs() {
    return this.build().firstTs;
  }

  /** A 16-bit mono PCM WAV file of everything fed so far. */
  wav(): Buffer {
    const data = this.build().data;
    const head = Buffer.alloc(44);
    head.write("RIFF", 0);
    head.writeUInt32LE(36 + data.length, 4);
    head.write("WAVE", 8);
    head.write("fmt ", 12);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20); // PCM
    head.writeUInt16LE(1, 22); // mono
    head.writeUInt32LE(AUDIO_RATE, 24);
    head.writeUInt32LE(AUDIO_RATE * 2, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write("data", 36);
    head.writeUInt32LE(data.length, 40);
    return Buffer.concat([head, data]);
  }

  get durationMs() {
    return (this.samples / AUDIO_RATE) * 1000;
  }
}

export interface AudioStats {
  packets: number;
  good: number;
  bad: number;
  lostMs: number;
}

function* lengthPrefixed(blob: Buffer): Generator<Buffer> {
  let pos = 0;
  while (pos + 4 <= blob.length) {
    const n = blob.readUInt32BE(pos);
    if (pos + 4 + n > blob.length) return;
    yield blob.subarray(pos + 4, pos + 4 + n);
    pos += 4 + n;
  }
}

/**
 * An episode's audio-<side>.rtp: SRTP-decrypted with the video's session keys
 * (`masterFor(enc)` = that session's 30-byte SRTP master, or null), placed by
 * timestamp. Packets that fail authentication are skipped (they become silence).
 */
export function decryptAudio(blob: Buffer, sessions: [number, string | null][], masterFor: (enc: string | null) => Buffer | null): { track: AudioAssembler; stats: AudioStats } {
  const starts = new Map(sessions.map(([i, e]) => [i, e]));
  const track = new AudioAssembler();
  const stats: AudioStats = { packets: 0, good: 0, bad: 0, lostMs: 0 };
  let session: SrtpSession | null = null;
  let plain = false;
  let index = 0;
  for (const pkt of lengthPrefixed(blob)) {
    if (starts.has(index)) {
      const enc = starts.get(index) ?? null;
      const master = enc ? masterFor(enc) : null;
      session = master ? new SrtpSession(master) : null;
      plain = !enc; // no X-Glasses-Enc: the stream wasn't encrypted
    }
    index++;
    stats.packets++;
    let p: Buffer;
    try {
      if (plain) p = pkt;
      else if (!session) throw new SrtpError("no session");
      else p = session.unprotect(pkt);
    } catch {
      stats.bad++;
      continue;
    }
    const r = rtpPayload(p);
    if (!r) {
      stats.bad++;
      continue;
    }
    stats.good++;
    track.feed(r.ts, r.payload);
  }
  stats.lostMs = Math.round((track.lostSamples / AUDIO_RATE) * 1000);
  return { track, stats };
}

/** A Preview recording's preview-audio-<side>.bin (plain), and when its first sample was (ms since the recording started). */
export function previewAudio(raw: Buffer): { track: AudioAssembler; firstMs: number | null; truncated: boolean } {
  const track = new AudioAssembler();
  let firstMs: number | null = null;
  let o = 0;
  let truncated = false;
  while (o + 12 <= raw.length) {
    const len = raw.readUInt32LE(o);
    const ts = raw.readUInt32LE(o + 4);
    const ms = raw.readUInt32LE(o + 8);
    if (o + 12 + len > raw.length) {
      truncated = true;
      break;
    }
    if (firstMs === null) firstMs = ms;
    track.feed(ts, raw.subarray(o + 12, o + 12 + len));
    o += 12 + len;
  }
  return { track, firstMs, truncated };
}

/**
 * Device clock time (µs) of an audio RTP timestamp, unwrapped to the epoch
 * nearest `refUs` (a data-channel t_us from the same recording): the 32-bit
 * 16 kHz timestamp wraps every 74.5 h of device uptime.
 */
export function audioTimeUs(rtpTs: number, refUs: number | null): number {
  const period = WRAP * (1e6 / AUDIO_RATE);
  const t = rtpTs * (1e6 / AUDIO_RATE);
  if (refUs === null) return t;
  return t + Math.round((refUs - t) / period) * period;
}
