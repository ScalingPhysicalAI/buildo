"use client";

// Holds one camera's decrypted JPEG frames as compressed Blobs (a 3000-frame
// episode is ~60 MB compressed vs. ~3.6 GB if every frame were kept
// decoded) and decodes on demand into a small LRU of ImageBitmaps.
// Frames are only ever object data in this tab's memory: never cached by the
// browser (responses are no-store) and never written to disk.

const DECODED_CACHE = 48;

export class FrameStore {
  readonly blobs: (Blob | undefined)[];
  /** The frame the viewer is at (set by the loader); buffering is measured from here. */
  cursor = 0;
  private decoded = new Map<number, ImageBitmap>();
  private decoding = new Map<number, Promise<ImageBitmap | null>>();

  constructor(
    readonly timesMs: number[],
    readonly width: number,
    readonly height: number
  ) {
    this.blobs = new Array(timesMs.length);
  }

  get count() {
    return this.timesMs.length;
  }

  /** Index of the frame showing at `ms` (last frame with time <= ms). */
  indexAt(ms: number): number {
    const t = this.timesMs;
    if (!t.length) return -1;
    let lo = 0;
    let hi = t.length - 1;
    if (ms <= t[0]) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (t[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Furthest time playable from the cursor without a gap. */
  bufferedUntilMs(): number {
    let i = Math.max(0, Math.min(this.cursor, this.count));
    if (i < this.count && !this.blobs[i]) return this.timesMs[i] ?? 0;
    while (i < this.count && this.blobs[i]) i++;
    if (i >= this.count) return Infinity;
    return this.timesMs[i - 1];
  }

  put(index: number, blob: Blob) {
    this.blobs[index] = blob;
  }

  /** Forgets frames [from, to) (long episodes keep only a window around the viewer). */
  drop(from: number, to: number) {
    for (let i = Math.max(0, from); i < Math.min(to, this.count); i++) {
      this.blobs[i] = undefined;
      const b = this.decoded.get(i);
      if (b) {
        b.close();
        this.decoded.delete(i);
      }
    }
  }

  bitmap(index: number): ImageBitmap | null {
    const b = this.decoded.get(index);
    if (b) {
      this.decoded.delete(index);
      this.decoded.set(index, b);
    }
    return b ?? null;
  }

  /** Starts decoding a frame (no-op if cached/in flight). */
  request(index: number): Promise<ImageBitmap | null> {
    if (index < 0 || index >= this.count) return Promise.resolve(null);
    const hit = this.bitmap(index);
    if (hit) return Promise.resolve(hit);
    const pending = this.decoding.get(index);
    if (pending) return pending;
    const blob = this.blobs[index];
    if (!blob) return Promise.resolve(null);
    const p = createImageBitmap(blob)
      .then((bmp) => {
        this.decoded.set(index, bmp);
        while (this.decoded.size > DECODED_CACHE) {
          const oldest = this.decoded.keys().next().value!;
          this.decoded.get(oldest)?.close();
          this.decoded.delete(oldest);
        }
        return bmp;
      })
      .catch(() => null)
      .finally(() => this.decoding.delete(index));
    this.decoding.set(index, p);
    return p;
  }

  /** Nearest already-decoded frame at or before `index` (to avoid flashing blank). */
  nearestDecoded(index: number): ImageBitmap | null {
    for (let i = index; i >= Math.max(0, index - 30); i--) {
      const b = this.decoded.get(i);
      if (b) return b;
    }
    return null;
  }

  destroy() {
    for (const b of this.decoded.values()) b.close();
    this.decoded.clear();
  }
}
