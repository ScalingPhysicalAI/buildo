// One clock measurement between the phone and a device (glasses or a glove),
// saved with each recording (episode.json "clockSyncs") so the server can
// put the gloves' samples on the same timeline as the video -- the same
// method as the device team's laptop client (sync at start and at end).
//
// offsetUs = device clock (µs) - phone clock (µs) at phone time atMs.
// The phone clock is Date.now() for every device, so two devices' clocks
// relate through it: device_a = device_b - offset_b + offset_a.
export type ClockDevice = "glasses" | "left-glove" | "right-glove";

export interface ClockSyncRecord {
  device: ClockDevice;
  tag: "start" | "end";
  /** Phone time (ms since epoch) of the measurement. */
  atMs: number;
  offsetUs: number;
  /** Round trip of the ping it came from: the measurement is good to about ±rtt/2. */
  rttUs: number;
  /** The device's boot id: its clock restarts on a reboot. */
  boot: number | null;
}

// Ping ids keep counting across bursts (and devices), so a pong that arrives
// after its ping timed out can't be taken for a newer ping with the same id
// (that would give a falsely short round trip and a wrong clock offset).
// Wraps below 2^16 in case firmware stores the id in 16 bits.
let nextPingId = 0;

/**
 * Ping burst: keeps the fastest round trip (`sendPing` resolves with the
 * device's pong, or null if none came). Returns null if no pong arrived.
 */
export async function pingBurst(
  sendPing: (id: number) => Promise<{ t_us: number } | null>,
  count: number
): Promise<{ offsetUs: number; rttUs: number; atMs: number } | null> {
  let best: { offsetUs: number; rttUs: number; atMs: number } | null = null;
  for (let i = 0; i < count; i++) {
    const t0 = Date.now() * 1000;
    const id = nextPingId;
    nextPingId = (nextPingId + 1) % 60_000;
    const pong = await sendPing(id);
    const t1 = Date.now() * 1000;
    if (!pong || typeof pong.t_us !== "number") continue;
    const rtt = t1 - t0;
    if (!best || rtt < best.rttUs) best = { rttUs: rtt, offsetUs: pong.t_us - (t0 + t1) / 2, atMs: (t0 + t1) / 2000 };
  }
  return best;
}

/** Resolves with `p`, or null after `ms` (a sync must never hold up start/stop for long). */
export function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}
