"use client";

import { useSyncExternalStore } from "react";

// Playback clock, driven by requestAnimationFrame. Kept outside React state
// so 60 fps ticks don't re-render the whole workspace: canvases subscribe
// imperatively, and small readouts use useClock() (useSyncExternalStore).

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;
export const MIN_RATE = 0.1;
export const MAX_RATE = 5;

export interface ClockState {
  timeMs: number;
  playing: boolean;
  rate: number;
  durationMs: number;
  /** Playback is waiting for frames to arrive. */
  stalled: boolean;
  loopRange: [number, number] | null;
}

type Listener = () => void;

export class PlayerClock {
  private s: ClockState = { timeMs: 0, playing: false, rate: 1, durationMs: 0, stalled: false, loopRange: null };
  private listeners = new Set<Listener>();
  private raf = 0;
  private last = 0;
  /** Returns the furthest time (ms) that can be shown without waiting. */
  private bufferedUntil: () => number = () => Infinity;
  private onEnded: (() => void) | null = null;

  setBufferSource(fn: () => number) {
    this.bufferedUntil = fn;
  }

  setOnEnded(fn: (() => void) | null) {
    this.onEnded = fn;
  }

  get state(): ClockState {
    return this.s;
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<ClockState>) {
    this.s = { ...this.s, ...patch };
    for (const l of this.listeners) l();
  }

  /** Notify listeners without a state change (e.g. new frames arrived). */
  poke() {
    for (const l of this.listeners) l();
  }

  setDuration(ms: number) {
    this.set({ durationMs: ms });
  }

  play() {
    if (this.s.playing) return;
    if (this.s.timeMs >= this.s.durationMs - 1) this.set({ timeMs: this.s.loopRange?.[0] ?? 0 });
    this.set({ playing: true });
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    cancelAnimationFrame(this.raf);
    this.set({ playing: false, stalled: false });
  }

  toggle() {
    if (this.s.playing) this.pause();
    else this.play();
  }

  seek(ms: number) {
    this.set({ timeMs: Math.min(Math.max(0, ms), this.s.durationMs) });
  }

  setRate(rate: number) {
    this.set({ rate: Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round(rate * 100) / 100)) });
  }

  setLoop(range: [number, number] | null) {
    this.set({ loopRange: range });
  }

  private tick = (now: number) => {
    const dt = Math.min(250, now - this.last); // a backgrounded tab shouldn't jump ahead
    this.last = now;
    let t = this.s.timeMs + dt * this.s.rate;
    const buffered = this.bufferedUntil();
    const stalled = t > buffered;
    if (stalled) t = Math.max(this.s.timeMs, buffered);
    const loop = this.s.loopRange;
    if (loop && t >= loop[1]) t = loop[0];
    if (t >= this.s.durationMs) {
      this.set({ timeMs: this.s.durationMs, playing: false, stalled: false });
      this.onEnded?.();
      return;
    }
    this.set({ timeMs: t, stalled });
    this.raf = requestAnimationFrame(this.tick);
  };

  destroy() {
    cancelAnimationFrame(this.raf);
    this.listeners.clear();
  }
}

export function useClock<T>(clock: PlayerClock, select: (s: ClockState) => T): T {
  return useSyncExternalStore(
    clock.subscribe,
    () => select(clock.state),
    () => select(clock.state)
  );
}
