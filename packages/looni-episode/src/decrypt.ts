// Turns one uploaded episode (the raw, still-encrypted files from the phone's
// zip) into decrypted, typed data -- entirely in memory, never written to
// disk. Same algorithms as apps/portal/scripts/decrypt-episode.ts (data +
// gloves) and enc_tool.py/extract_glasses_frames.py (video), all in Node.
//
// Keys are never passed in by the caller per device: the caller hands over
// the candidate key ring (every registered device pair) and this module
// finds the right one by checking each key's MAC against the first
// encrypted record. A wrong key can't produce a valid HMAC, so the match is
// unambiguous, and the caller never needs a board-id -> pair mapping table.
import { createDecipheriv, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { JpegDepacketizer } from "./rtp-jpeg";
import { SrtpError, SrtpSession } from "./srtp";

export interface DeviceKey {
  pairNumber: number;
  glasses: Buffer | null;
  gloves: Buffer | null;
}

export interface RawEpisodeFiles {
  [path: string]: Uint8Array;
}

export function hkdf(ikm: Buffer, salt: Buffer, info: string, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info), length));
}

// ---------------------------------------------------------------- glasses data

export interface EncLine {
  v: number;
  src: string;
  seq: number;
  t_us: number;
  sid: string;
  ct: string;
  tag: string;
}

export function dataMacOk(line: EncLine, keys: Buffer): boolean {
  const seqT = Buffer.alloc(16);
  seqT.writeBigUInt64BE(BigInt(line.seq), 0);
  seqT.writeBigInt64BE(BigInt(line.t_us), 8);
  const ct = Buffer.from(line.ct, "base64");
  const mac = createHmac("sha256", keys.subarray(16, 48))
    .update(Buffer.from("glasses-data-v1\0"))
    .update(Buffer.from(line.sid, "hex"))
    .update(Buffer.from(String(line.src)))
    .update(Buffer.from([0]))
    .update(seqT)
    .update(ct)
    .digest()
    .subarray(0, 16);
  const tag = Buffer.from(line.tag, "base64");
  return tag.length === 16 && timingSafeEqual(mac, tag);
}

export function dataKeysFor(key: Buffer, sid: string) {
  return hkdf(key, Buffer.from(sid, "hex"), "glasses data v1", 48);
}

export function parseLines(text: string): { enc: EncLine[]; plain: Record<string, unknown>[]; bad: number } {
  const enc: EncLine[] = [];
  const plain: Record<string, unknown>[] = [];
  let bad = 0;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const m = JSON.parse(raw);
      if (m.v === 3 && typeof m.ct === "string" && typeof m.sid === "string") enc.push(m);
      else plain.push(m);
    } catch {
      bad++;
    }
  }
  return { enc, plain, bad };
}

export interface DataStats {
  good: number;
  bad: number;
  unencrypted: number;
  sessions: number;
}

export function decryptData(lines: EncLine[], key: Buffer): { messages: Record<string, unknown>[]; good: number; bad: number; sessions: number } {
  const bySid = new Map<string, Buffer>();
  const messages: Record<string, unknown>[] = [];
  let good = 0;
  let bad = 0;
  for (const m of lines) {
    let keys = bySid.get(m.sid);
    if (!keys) {
      keys = dataKeysFor(key, m.sid);
      bySid.set(m.sid, keys);
    }
    if (!dataMacOk(m, keys)) {
      bad++;
      continue;
    }
    const iv = Buffer.alloc(16);
    iv.writeBigUInt64BE(BigInt(m.seq), 6);
    const d = createDecipheriv("aes-128-ctr", keys.subarray(0, 16), iv);
    const plain = Buffer.concat([d.update(Buffer.from(m.ct, "base64")), d.final()]);
    try {
      const obj = JSON.parse(plain.toString("utf8"));
      if (obj.seq !== m.seq || obj.t_us !== m.t_us) {
        bad++;
        continue;
      }
      good++;
      messages.push(obj);
    } catch {
      bad++;
    }
  }
  return { messages, good, bad, sessions: bySid.size };
}

// ---------------------------------------------------------------- gloves

const GLOVE_CLEAR_LEN = 16;
const GLOVE_PLAIN_LEN = 302;
export const GLOVE_WIRE_LEN = 318;
const IMU_SLOTS = 12;
const IMU_SLOT_SIZE = 18;
const FSR_FINGERS = 5;
const FSR_OFFSET = GLOVE_CLEAR_LEN + IMU_SLOTS * IMU_SLOT_SIZE;
const FSR_SIZE = 14;
const GLOVE_LABEL = Buffer.from("glove-data-v1\0");

/** Physical (wire) slot feeding each logical slot -- see mobile gloves/protocol.ts. */
export const IMU_PHYSICAL_FOR_LOGICAL = [3, 2, 5, 4, 7, 6, 9, 8, 11, 10, 1, 0] as const;

export interface GloveSample {
  bootId: number;
  seq: number;
  tMs: number; // assembledAtMs (glove clock, ms since its boot)
  /** 12 logical slots (thumb mid, thumb tip, ..., pinky tip, palm, forearm); null = not present. */
  imu: ([number, number, number, number] | null)[];
  /** 5 fingers x 6 channels; null = finger not present. */
  fsr: (number[] | null)[];
  buttons: number[];
}

export function gloveMac(hmacKey: Buffer, sid: Buffer, frame: Buffer): boolean {
  const mac = createHmac("sha256", hmacKey)
    .update(GLOVE_LABEL)
    .update(sid)
    .update(frame.subarray(0, GLOVE_CLEAR_LEN))
    .update(frame.subarray(GLOVE_CLEAR_LEN, GLOVE_PLAIN_LEN))
    .digest()
    .subarray(0, 16);
  return timingSafeEqual(mac, frame.subarray(GLOVE_PLAIN_LEN, GLOVE_WIRE_LEN));
}

/** Per-glove-session keys: AES key and HMAC key, from the device key and the hello's sid. */
export function gloveKeys(key: Buffer, sid: Buffer): { aesKey: Buffer; hmacKey: Buffer } {
  const okm = hkdf(key, sid, "glove data v1", 48);
  return { aesKey: okm.subarray(0, 16), hmacKey: okm.subarray(16, 48) };
}

/** One 318-byte wire frame -> its 302-byte plain frame, or null if it fails authentication. */
export function decryptGloveFrame(frame: Buffer, keys: { aesKey: Buffer; hmacKey: Buffer }, sid: Buffer): Buffer | null {
  if (!gloveMac(keys.hmacKey, sid, frame)) return null;
  const seq = frame.readUInt32LE(4);
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(seq), 6);
  const d = createDecipheriv("aes-128-ctr", keys.aesKey, iv);
  return Buffer.concat([frame.subarray(0, GLOVE_CLEAR_LEN), d.update(frame.subarray(GLOVE_CLEAR_LEN, GLOVE_PLAIN_LEN)), d.final()]);
}

function decryptGloves(raw: Buffer, key: Buffer, sidHex: string): { samples: GloveSample[]; good: number; bad: number } {
  const sid = Buffer.from(sidHex, "hex");
  const keys = gloveKeys(key, sid);
  const samples: GloveSample[] = [];
  let good = 0;
  let bad = 0;
  for (let off = 0; off + GLOVE_WIRE_LEN <= raw.length; off += GLOVE_WIRE_LEN) {
    const plain = decryptGloveFrame(raw.subarray(off, off + GLOVE_WIRE_LEN), keys, sid);
    if (!plain) {
      bad++;
      continue;
    }
    good++;
    samples.push(parsePlainGloveFrame(plain));
  }
  return { samples, good, bad };
}

/** Size of a plain (decrypted, or test-mode) glove frame. */
export const PLAIN_GLOVE_FRAME_BYTES = GLOVE_PLAIN_LEN;

/**
 * One plain 302-byte glove frame (the WireHandPacket layout) -> a sample.
 * Used for decrypted frames and for test-mode (preview) frames, which the
 * glove sends unencrypted in exactly this layout.
 */
export function parsePlainGloveFrame(plain: Buffer): GloveSample {
  const seq = plain.readUInt32LE(4);
  const physical: ([number, number, number, number] | null)[] = [];
  for (let i = 0; i < IMU_SLOTS; i++) {
    const o = GLOVE_CLEAR_LEN + i * IMU_SLOT_SIZE;
    physical.push(
      plain.readUInt8(o) === 1 ? [plain.readFloatLE(o + 1), plain.readFloatLE(o + 5), plain.readFloatLE(o + 9), plain.readFloatLE(o + 13)] : null
    );
  }
  const fsr: (number[] | null)[] = [];
  const buttons: number[] = [];
  for (let i = 0; i < FSR_FINGERS; i++) {
    const o = FSR_OFFSET + i * FSR_SIZE;
    buttons.push(plain.readUInt8(o + 1));
    fsr.push(plain.readUInt8(o) === 1 ? [0, 1, 2, 3, 4, 5].map((c) => plain.readInt16LE(o + 2 + c * 2)) : null);
  }
  return {
    bootId: plain.readUInt32LE(0),
    seq,
    tMs: Number(plain.readBigUInt64LE(8)),
    imu: IMU_PHYSICAL_FOR_LOGICAL.map((p) => physical[p]),
    fsr,
    buttons,
  };
}

// ---------------------------------------------------------------- video

export interface VideoFrame {
  index: number;
  rtpTs: number;
  /** Seconds since the side's first frame (90 kHz RTP clock, wrap-safe). */
  t: number;
  jpeg: Buffer;
}

export interface VideoStats {
  packets: number;
  good: number;
  bad: number;
  frames: number;
  incomplete: number;
  width: number;
  height: number;
}

function* rtpPackets(blob: Buffer): Generator<Buffer> {
  let pos = 0;
  while (pos + 4 <= blob.length) {
    const n = blob.readUInt32BE(pos);
    if (pos + 4 + n > blob.length) return;
    yield blob.subarray(pos + 4, pos + 4 + n);
    pos += 4 + n;
  }
}

export function sessionFields(enc: string | null): Record<string, string> {
  if (!enc) return {};
  return Object.fromEntries(enc.split(";").map((p) => p.split("=", 2) as [string, string]));
}

export function videoMaster(key: Buffer, enc: string | null): Buffer | null {
  const session = sessionFields(enc).session;
  return session ? hkdf(key, Buffer.from(session, "hex"), "glasses video v1", 30) : null;
}

function decryptVideo(blob: Buffer, sessions: [number, string | null][], key: Buffer): { frames: VideoFrame[]; stats: VideoStats } {
  const starts = new Map(sessions.map(([i, e]) => [i, e]));
  const depack = new JpegDepacketizer();
  const frames: VideoFrame[] = [];
  const stats: VideoStats = { packets: 0, good: 0, bad: 0, frames: 0, incomplete: 0, width: 0, height: 0 };
  let session: SrtpSession | null = null;
  let index = 0;
  let firstTs: number | null = null;
  let unwrapped = 0;
  let lastTs = 0;
  for (const pkt of rtpPackets(blob)) {
    if (starts.has(index)) {
      const master = videoMaster(key, starts.get(index) ?? null);
      session = master ? new SrtpSession(master) : null;
    }
    index++;
    stats.packets++;
    let plain: Buffer;
    try {
      if (!session) throw new SrtpError("no session");
      plain = session.unprotect(pkt);
    } catch {
      stats.bad++;
      continue;
    }
    stats.good++;
    const f = depack.feed(plain);
    if (!f) continue;
    if (firstTs === null) {
      firstTs = f.rtpTs;
      lastTs = f.rtpTs;
    }
    // Unwrap the 32-bit RTP timestamp so t stays monotonic across a wrap.
    let delta = (f.rtpTs - lastTs) | 0;
    if (frames.length === 0) delta = 0;
    unwrapped += delta;
    lastTs = f.rtpTs;
    stats.width = f.width;
    stats.height = f.height;
    frames.push({ index: frames.length, rtpTs: f.rtpTs, t: unwrapped / 90000, jpeg: f.jpeg });
  }
  stats.frames = frames.length;
  stats.incomplete = depack.incomplete;
  return { frames, stats };
}

function firstVideoPacketDecrypts(blob: Buffer, sessions: [number, string | null][], key: Buffer): boolean {
  const first = sessions.find(([, e]) => e);
  if (!first) return false;
  const master = videoMaster(key, first[1]);
  if (!master) return false;
  let i = 0;
  for (const pkt of rtpPackets(blob)) {
    if (i++ < first[0]) continue;
    try {
      new SrtpSession(master).unprotect(pkt);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

// ---------------------------------------------------------------- whole episode

/** The mobile app's saved hand calibration (rest quats already in view space). */
export interface GloveCalibration {
  boot: number;
  rest: ([number, number, number, number] | null)[];
  yaw: (number | null)[];
  fsrBaseline: number[][];
}

export function parseCalibration(v: unknown): GloveCalibration | null {
  const c = v as Partial<GloveCalibration> | null | undefined;
  if (!c || typeof c.boot !== "number" || !Array.isArray(c.rest) || !Array.isArray(c.yaw) || !Array.isArray(c.fsrBaseline)) return null;
  if (c.rest.length !== 12 || c.yaw.length !== 12) return null;
  return { boot: c.boot, rest: c.rest, yaw: c.yaw, fsrBaseline: c.fsrBaseline };
}

export interface DecryptedEpisode {
  episode: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
  glassesPair: number | null;
  glovesPair: { left: number | null; right: number | null };
  data: { messages: Record<string, unknown>[]; stats: DataStats };
  video: Record<"left" | "right", { frames: VideoFrame[]; stats: VideoStats }>;
  gloves: Record<"left" | "right", { samples: GloveSample[]; good: number; bad: number; sid: string | null; present: boolean; calibration: GloveCalibration | null }>;
  warnings: string[];
  /** "preview": recorded from the app's unencrypted test mode, nothing was decrypted. */
  source?: "device" | "preview";
}

const SIDES = ["left", "right"] as const;

function buf(files: RawEpisodeFiles, name: string): Buffer | null {
  const f = files[name];
  return f ? Buffer.from(f.buffer, f.byteOffset, f.byteLength) : null;
}

function json(files: RawEpisodeFiles, name: string): Record<string, unknown> | null {
  const b = buf(files, name);
  if (!b) return null;
  try {
    return JSON.parse(b.toString("utf8"));
  } catch {
    return null;
  }
}

type VideoMeta = { packets?: number; sessions?: [number, string | null][] };

export function decryptEpisode(files: RawEpisodeFiles, keyRing: DeviceKey[]): DecryptedEpisode {
  const warnings: string[] = [];
  const meta = json(files, "meta.json");
  const episode = json(files, "episode.json");
  const videoMeta = (meta?.video ?? {}) as Partial<Record<"left" | "right", VideoMeta>>;

  // ---- identify the glasses key
  const dataText = buf(files, "data.jsonl")?.toString("utf8") ?? "";
  const parsed = parseLines(dataText);
  let glassesKey: DeviceKey | null = null;
  if (parsed.enc.length) {
    const probe = parsed.enc[0];
    glassesKey = keyRing.find((k) => k.glasses && dataMacOk(probe, dataKeysFor(k.glasses, probe.sid))) ?? null;
  }
  if (!glassesKey) {
    for (const side of SIDES) {
      const blob = buf(files, `video-${side}.rtp`);
      const sessions = videoMeta[side]?.sessions ?? [];
      if (!blob?.length || !sessions.length) continue;
      glassesKey = keyRing.find((k) => k.glasses && firstVideoPacketDecrypts(blob, sessions, k.glasses)) ?? null;
      if (glassesKey) break;
    }
  }
  const hasGlassesData = parsed.enc.length > 0 || SIDES.some((s) => (buf(files, `video-${s}.rtp`)?.length ?? 0) > 0);
  if (hasGlassesData && !glassesKey) warnings.push("No registered device key matches this episode's glasses -- add its pair under Devices.");

  const dataStats: DataStats = { good: 0, bad: 0, unencrypted: parsed.plain.filter((m) => m.type !== "data_hello").length, sessions: 0 };
  let messages: Record<string, unknown>[] = [];
  if (glassesKey?.glasses && parsed.enc.length) {
    const r = decryptData(parsed.enc, glassesKey.glasses);
    messages = r.messages;
    Object.assign(dataStats, { good: r.good, bad: r.bad, sessions: r.sessions });
  }

  const emptyVideo = () => ({ frames: [] as VideoFrame[], stats: { packets: 0, good: 0, bad: 0, frames: 0, incomplete: 0, width: 0, height: 0 } });
  const video = { left: emptyVideo(), right: emptyVideo() };
  for (const side of SIDES) {
    const blob = buf(files, `video-${side}.rtp`);
    const sessions = videoMeta[side]?.sessions ?? [];
    if (blob?.length && glassesKey?.glasses) video[side] = decryptVideo(blob, sessions, glassesKey.glasses);
  }

  // ---- gloves: each side has its own sid (from its hello) and maybe its own key
  const gloveMeta = (meta?.glove ?? {}) as Partial<Record<"left" | "right", { hello?: { sid?: string } | null; frameCount?: number; calibration?: unknown }>>;
  const gloves = {
    left: { samples: [] as GloveSample[], good: 0, bad: 0, sid: null as string | null, present: false, calibration: parseCalibration(gloveMeta.left?.calibration) },
    right: { samples: [] as GloveSample[], good: 0, bad: 0, sid: null as string | null, present: false, calibration: parseCalibration(gloveMeta.right?.calibration) },
  };
  const glovesPair = { left: null as number | null, right: null as number | null };
  for (const side of SIDES) {
    // Older captures (single glove, pre per-side files) used glove-data.bin.
    const raw = buf(files, `glove-${side}-data.bin`) ?? (side === "left" ? buf(files, "glove-data.bin") : null);
    const sid = gloveMeta[side]?.hello?.sid ?? (side === "left" ? ((meta?.glove as { hello?: { sid?: string } })?.hello?.sid ?? null) : null);
    gloves[side].sid = sid ?? null;
    if (!raw || raw.length < GLOVE_WIRE_LEN) continue;
    gloves[side].present = true;
    if (!sid) {
      warnings.push(`${side} glove: frames present but no session id in meta.json -- can't decrypt.`);
      continue;
    }
    const sidBuf = Buffer.from(sid, "hex");
    const probe = raw.subarray(0, GLOVE_WIRE_LEN);
    const match = keyRing.find((k) => k.gloves && gloveMac(hkdf(k.gloves, sidBuf, "glove data v1", 48).subarray(16, 48), sidBuf, probe));
    if (!match?.gloves) {
      warnings.push(`${side} glove: no registered device key matches -- add its pair under Devices.`);
      continue;
    }
    glovesPair[side] = match.pairNumber;
    const r = decryptGloves(raw, match.gloves, sid);
    Object.assign(gloves[side], r);
  }

  for (const side of SIDES) {
    const s = video[side].stats;
    if (s.bad > 0) warnings.push(`video ${side}: ${s.bad} of ${s.packets} packets failed authentication.`);
  }
  if (dataStats.bad > 0) warnings.push(`data: ${dataStats.bad} messages failed authentication.`);

  return {
    episode,
    meta,
    glassesPair: glassesKey?.pairNumber ?? null,
    glovesPair,
    data: { messages, stats: dataStats },
    video,
    gloves,
    warnings,
  };
}
