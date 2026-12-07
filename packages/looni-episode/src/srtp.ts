// SRTP receiver (RFC 3711), AES_CM_128_HMAC_SHA1_80 only -- the profile the
// glasses use (pylibsrtp's default Policy profile, which is what the hardware
// team's enc_tool.py decrypts with). Pure node:crypto, so the dashboard can
// decrypt video in-process with no Python/libsrtp on the server.
//
// Mirrors libsrtp's receive-side behaviour closely enough to produce the same
// accepted/rejected packets on a real capture:
//   - one crypto context per SSRC, created on first sight (ssrc_any_inbound)
//   - ROC estimation per RFC 3711 Appendix A
//   - 128-packet replay window, checked before auth, updated after it
//   - auth tag = HMAC-SHA1(k_a, packet || ROC)[:10]
// Verified byte-for-byte against pylibsrtp output by scripts/verify-decrypt.ts.
import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from "node:crypto";

const AUTH_TAG_LEN = 10;
const REPLAY_WINDOW = BigInt(128);

function prf(masterKey: Buffer, masterSalt: Buffer, label: number, length: number): Buffer {
  // RFC 3711 §4.3.1 with key_derivation_rate = 0: x = label<<48 XOR salt,
  // keystream = AES-CM(master_key, x * 2^16).
  const iv = Buffer.alloc(16);
  masterSalt.copy(iv, 0, 0, 14);
  iv[7] ^= label;
  const c = createCipheriv("aes-128-ctr", masterKey, iv);
  return Buffer.concat([c.update(Buffer.alloc(length)), c.final()]);
}

interface StreamState {
  roc: number;
  sl: number; // highest sequence number seen (s_l)
  highest: bigint; // highest authenticated packet index
  window: bigint; // bitmask: bit i set = (highest - i) seen
  initialized: boolean;
}

export class SrtpError extends Error {}

/** JSON-safe snapshot of a session's per-SSRC receive state (see SrtpSession.exportState). */
export type SrtpState = [number, { roc: number; sl: number; highest: string; window: string; initialized: boolean }][];

export class SrtpSession {
  private readonly encKey: Buffer;
  private readonly authKey: Buffer;
  private readonly salt: Buffer;
  private readonly streams = new Map<number, StreamState>();

  /** `master` = 16-byte master key || 14-byte master salt (30 bytes). */
  constructor(master: Buffer) {
    if (master.length !== 30) throw new Error(`SRTP master key+salt must be 30 bytes, got ${master.length}`);
    const key = master.subarray(0, 16);
    const salt = master.subarray(16, 30);
    this.encKey = prf(key, salt, 0x00, 16);
    this.authKey = prf(key, salt, 0x01, 20);
    this.salt = prf(key, salt, 0x02, 14);
  }

  /** The replay/ROC state, so a long decrypt can stop and later continue exactly where it was. */
  exportState(): SrtpState {
    return [...this.streams].map(([ssrc, st]) => [ssrc, { roc: st.roc, sl: st.sl, highest: st.highest.toString(), window: st.window.toString(), initialized: st.initialized }]);
  }

  importState(state: SrtpState) {
    this.streams.clear();
    for (const [ssrc, st] of state) {
      this.streams.set(ssrc, { roc: st.roc, sl: st.sl, highest: BigInt(st.highest), window: BigInt(st.window), initialized: st.initialized });
    }
  }

  /** Returns the decrypted RTP packet (tag stripped) or throws SrtpError. */
  unprotect(packet: Buffer): Buffer {
    if (packet.length < 12 + AUTH_TAG_LEN) throw new SrtpError("too short");
    if (packet[0] >> 6 !== 2) throw new SrtpError("not RTP v2");
    const cc = packet[0] & 0x0f;
    let headerLen = 12 + 4 * cc;
    if (packet[0] & 0x10) {
      if (packet.length < headerLen + 4) throw new SrtpError("bad extension");
      headerLen += 4 + 4 * packet.readUInt16BE(headerLen + 2);
    }
    const authEnd = packet.length - AUTH_TAG_LEN;
    if (headerLen > authEnd) throw new SrtpError("header overruns packet");

    const seq = packet.readUInt16BE(2);
    const ssrc = packet.readUInt32BE(8);

    let st = this.streams.get(ssrc);
    if (!st) {
      st = { roc: 0, sl: seq, highest: BigInt(0), window: BigInt(0), initialized: false };
      this.streams.set(ssrc, st);
    }

    // RFC 3711 Appendix A: guess the ROC for this packet.
    let v = st.roc;
    if (st.initialized) {
      if (st.sl < 32768) {
        if (seq - st.sl > 32768) v = st.roc - 1;
      } else if (st.sl - 32768 > seq) {
        v = st.roc + 1;
      }
    }
    if (v < 0) throw new SrtpError("index underflow");
    const index = (BigInt(v) << BigInt(16)) | BigInt(seq);

    // Replay check (before auth, like libsrtp).
    if (st.initialized) {
      const delta = index - st.highest;
      if (delta <= BigInt(0)) {
        if (-delta >= REPLAY_WINDOW) throw new SrtpError("replay: too old");
        if ((st.window >> -delta) & BigInt(1)) throw new SrtpError("replay: duplicate");
      }
    }

    // Authenticate: HMAC-SHA1 over the authenticated portion || ROC.
    const roc = Buffer.alloc(4);
    roc.writeUInt32BE(v >>> 0);
    const mac = createHmac("sha1", this.authKey).update(packet.subarray(0, authEnd)).update(roc).digest().subarray(0, AUTH_TAG_LEN);
    const tag = packet.subarray(authEnd);
    if (!timingSafeEqual(mac, tag)) throw new SrtpError("auth failed");

    // Decrypt: IV = salt<<16 XOR ssrc<<64 XOR index<<16.
    const iv = Buffer.alloc(16);
    this.salt.copy(iv, 0);
    iv[4] ^= (ssrc >>> 24) & 0xff;
    iv[5] ^= (ssrc >>> 16) & 0xff;
    iv[6] ^= (ssrc >>> 8) & 0xff;
    iv[7] ^= ssrc & 0xff;
    for (let i = 0; i < 6; i++) iv[13 - i] ^= Number((index >> BigInt(8 * i)) & BigInt(0xff));
    const d = createDecipheriv("aes-128-ctr", this.encKey, iv);
    const payload = Buffer.concat([d.update(packet.subarray(headerLen, authEnd)), d.final()]);

    // Commit replay/ROC state only after a successful auth.
    if (!st.initialized) {
      st.initialized = true;
      st.highest = index;
      st.window = BigInt(1);
      st.sl = seq;
    } else {
      const delta = index - st.highest;
      if (delta > BigInt(0)) {
        st.window = delta >= REPLAY_WINDOW ? BigInt(1) : ((st.window << delta) | BigInt(1)) & ((BigInt(1) << REPLAY_WINDOW) - BigInt(1));
        st.highest = index;
      } else {
        st.window |= BigInt(1) << -delta;
      }
      if (v === st.roc && seq > st.sl) st.sl = seq;
      else if (v === st.roc + 1) {
        st.roc = v;
        st.sl = seq;
      }
    }

    return Buffer.concat([packet.subarray(0, headerLen), payload]);
  }
}
