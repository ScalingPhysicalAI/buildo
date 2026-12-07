// RTP/JPEG (RFC 2435) depacketizer -- line-for-line port of the hardware
// team's reference (apps/mobile/rtp_jpeg.py JpegDepacketizer +
// make_jpeg_header), so the JPEGs it produces are byte-identical to the
// frames extract_glasses_frames.py writes.

// Standard JPEG Huffman tables (ITU T.81 annex K.3) as one DHT segment payload.
const STD_DHT = Buffer.from(
  "0000010501010101010100000000000000000102030405060708090a0b01000301010101010101010100000000000001" +
    "02030405060708090a0b100002010303020403050504040000017d010203000411051221314106135161072271143281" +
    "91a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a53545556" +
    "5758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3" +
    "b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa110002" +
    "0102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f01562" +
    "72d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a" +
    "737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5" +
    "c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa",
  "hex"
);

// prettier-ignore
const LUMA_Q = [16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
  26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
  95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99];
const CHROMA_Q = [17, 18, 18, 24, 21, 24, 47, 26, 26, 47, 99, 66, 56, 66, 99, 99, ...new Array(48).fill(99)];

function makeQtables(q: number): Buffer {
  const f = Math.max(1, Math.min(q, 99));
  const s = f < 50 ? Math.floor(5000 / f) : 200 - 2 * f;
  return Buffer.from([...LUMA_Q, ...CHROMA_Q].map((v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100)))));
}

function makeJpegHeader(typ: number, width: number, height: number, qt: Buffer, dri: number): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  const dqt = Buffer.alloc(4);
  dqt.writeUInt16BE(0xffdb, 0);
  dqt.writeUInt16BE(2 + 2 * 65, 2);
  parts.push(dqt, Buffer.from([0]), qt.subarray(0, 64), Buffer.from([1]), qt.subarray(64, 128));
  if (dri) {
    const d = Buffer.from([0xff, 0xdd, 0x00, 0x04, 0, 0]);
    d.writeUInt16BE(dri, 4);
    parts.push(d);
  }
  const lumaSamp = (typ & 63) === 0 ? 0x21 : 0x22;
  const sof = Buffer.alloc(10);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof.writeUInt8(8, 4);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof.writeUInt8(3, 9);
  parts.push(sof, Buffer.from([1, lumaSamp, 0, 2, 0x11, 1, 3, 0x11, 1]));
  const dht = Buffer.alloc(4);
  dht.writeUInt16BE(0xffc4, 0);
  dht.writeUInt16BE(2 + STD_DHT.length, 2);
  parts.push(dht, STD_DHT);
  parts.push(Buffer.from([0xff, 0xda, 0x00, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]));
  return Buffer.concat(parts);
}

export interface JpegFrame {
  rtpTs: number;
  jpeg: Buffer;
  width: number;
  height: number;
}

/** JSON-safe snapshot of a JpegDepacketizer (see exportState). */
export interface DepacketizerState {
  ts: number | null;
  frags: [number, string][];
  info: { typ: number; q: number; w: number; h: number; dri: number } | null;
  qtables: string | null;
  frames: number;
  incomplete: number;
}

export class JpegDepacketizer {
  private ts: number | null = null;
  private frags = new Map<number, Buffer>();
  private info: { typ: number; q: number; w: number; h: number; dri: number } | null = null;
  private qtables: Buffer | null = null;
  frames = 0;
  incomplete = 0;

  /** Everything feed() depends on, so a long decrypt can stop and later continue exactly where it was. */
  exportState(): DepacketizerState {
    return {
      ts: this.ts,
      frags: [...this.frags].map(([o, b]) => [o, b.toString("base64")]),
      info: this.info ? { ...this.info } : null,
      qtables: this.qtables ? this.qtables.toString("base64") : null,
      frames: this.frames,
      incomplete: this.incomplete,
    };
  }

  importState(s: DepacketizerState) {
    this.ts = s.ts;
    this.frags = new Map(s.frags.map(([o, b]) => [o, Buffer.from(b, "base64")]));
    this.info = s.info ? { ...s.info } : null;
    this.qtables = s.qtables ? Buffer.from(s.qtables, "base64") : null;
    this.frames = s.frames;
    this.incomplete = s.incomplete;
  }

  feed(input: Buffer): JpegFrame | null {
    let pkt = input;
    if (pkt.length < 12 || pkt[0] >> 6 !== 2) return null;
    const cc = pkt[0] & 15;
    let p = 12 + 4 * cc;
    if (pkt[0] & 0x10) p += 4 + 4 * pkt.readUInt16BE(p + 2);
    const marker = pkt[1] & 0x80;
    const ts = pkt.readUInt32BE(4);
    if (pkt[0] & 0x20) pkt = pkt.subarray(0, pkt.length - pkt[pkt.length - 1]);
    if (ts !== this.ts) {
      if (this.frags.size) this.incomplete++;
      this.ts = ts;
      this.frags = new Map();
      this.info = null;
    }
    if (pkt.length < p + 8) return null;
    const off = (pkt[p + 1] << 16) | (pkt[p + 2] << 8) | pkt[p + 3];
    const typ = pkt[p + 4];
    const q = pkt[p + 5];
    const w8 = pkt[p + 6];
    const h8 = pkt[p + 7];
    p += 8;
    let dri = 0;
    if (typ >= 64) {
      dri = pkt.readUInt16BE(p);
      p += 4;
    }
    if (q >= 128 && off === 0) {
      const qlen = pkt.readUInt16BE(p + 2);
      p += 4;
      if (qlen) this.qtables = Buffer.from(pkt.subarray(p, p + qlen));
      p += qlen;
    }
    if (off === 0) this.info = { typ, q, w: w8 * 8, h: h8 * 8, dri };
    this.frags.set(off, Buffer.from(pkt.subarray(p)));
    if (!marker) return null;

    const frags = this.frags;
    this.frags = new Map();
    const chunks: Buffer[] = [];
    let pos = 0;
    for (const o of [...frags.keys()].sort((a, b) => a - b)) {
      if (o !== pos) {
        this.incomplete++;
        return null;
      }
      const f = frags.get(o)!;
      chunks.push(f);
      pos += f.length;
    }
    if (!this.info) {
      this.incomplete++;
      return null;
    }
    const data = Buffer.concat(chunks);
    const { typ: t, q: qq, w, h, dri: r } = this.info;
    this.frames++;
    if (data[0] === 0xff && data[1] === 0xd8) return { rtpTs: ts, jpeg: data, width: w, height: h };
    const qt = qq >= 128 ? this.qtables : makeQtables(qq);
    if (!qt) {
      this.incomplete++;
      return null;
    }
    const tail = data.length >= 2 && data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9 ? Buffer.alloc(0) : Buffer.from([0xff, 0xd9]);
    return { rtpTs: ts, jpeg: Buffer.concat([makeJpegHeader(t, w, h, qt, r), data, tail]), width: w, height: h };
  }
}
