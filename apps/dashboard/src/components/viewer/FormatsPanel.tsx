"use client";

import { useMemo, useState } from "react";

import type { EpisodeManifest, Side } from "@/server/episode-views";

import type { PlayerClock } from "../player/clock";
import { FINGERS, IMU_SLOTS, rawFsr, rawQuat, sampleRateHz, sampleSeq, sampleTime } from "../player/glove-data";
import { type GloveSides, sidesList, useSampleIndex } from "./gloves";
import { Panel, Seg } from "./Panel";

type Tab = "formats" | "sample";

// What each stream is and how it's encoded, with what was actually measured
// in this recording, and the glove sample at the playhead as structured data.
export function FormatsPanel({ n, clock, manifest, gloves, className }: { n?: number; clock: PlayerClock; manifest: EpisodeManifest; gloves: GloveSides; className?: string }) {
  const [tab, setTab] = useState<Tab>("formats");
  return (
    <Panel
      id="formats"
      n={n}
      title="Data formats"
      className={className}
      bodyClassName="overflow-auto"
      actions={<Seg value={tab} onChange={setTab} options={[["formats", "Formats"], ["sample", "Live sample"]]} />}
    >
      {tab === "formats" ? <Formats manifest={manifest} gloves={gloves} /> : <LiveSample clock={clock} gloves={gloves} />}
    </Panel>
  );
}

function fps(t: number[]): string {
  if (t.length < 2) return "—";
  return ((1000 * (t.length - 1)) / (t[t.length - 1] - t[0])).toFixed(1);
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-2 border-b border-line/60 py-1">
      <div className="text-muted">{k}</div>
      <div className="min-w-0 font-mono text-[10.5px]">{v}</div>
    </div>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <div className="mt-3 mb-1 font-display text-[13px] tracking-wider text-accent uppercase first:mt-0">{children}</div>;
}

function Formats({ manifest: m, gloves }: { manifest: EpisodeManifest; gloves: GloveSides }) {
  const rates = useMemo(() => Object.fromEntries(sidesList(gloves).map((g) => [g.side, sampleRateHz(g.track)])), [gloves]);
  const vid = (s: Side) => m.video[s];
  const synced = (["left", "right"] as Side[]).some((s) => m.gloves[s].video);
  return (
    <div className="p-3 text-[11px]">
      <H>Glasses · stereo video</H>
      <Row k="Encoding" v="Motion-JPEG over RTP (RFC 2435), 90 kHz timestamps; SRTP AES-CM-128 + HMAC-SHA1-80 while recording" />
      {(["left", "right"] as Side[]).map((s) => (
        <Row
          key={s}
          k={`${s === "left" ? "Left" : "Right"} camera`}
          v={vid(s).count ? `${vid(s).width}×${vid(s).height} · ${vid(s).count} frames · ${fps(vid(s).timesMs)} fps measured` : "no video"}
        />
      ))}
      <Row k="Alignment" v="Both cameras on the master board's clock (per-frame capture time t_us), paired within ±10 ms" />
      <Row k="Hand tracker" v={`On-board detection per frame: [frame, x, y, score] · ${m.detections.left.length + m.detections.right.length} detections`} />

      <H>Glasses · microphone</H>
      <Row k="Format" v="L16 PCM, 16 kHz, mono (RTP audio track), stored as 16-bit WAV" />
      <Row k="This recording" v={m.audio && (m.audio.left || m.audio.right) ? "present" : "not recorded"} />

      <H>Gloves · wire frame</H>
      <Row k="Frame" v="318 bytes: 16-byte header (bootId u32, seq u32, assembledAtMs u64) + 286 bytes AES-128-CTR + 16-byte HMAC tag" />
      <Row k="IMU slot" v="18 bytes: present u8, w x y z float32 ×4, accuracy u8 (0–3)" />
      <Row k="FSR finger" v="14 bytes: present u8, buttons u8, 6 × int16 raw ADC" />
      {sidesList(gloves).map((g) => (
        <Row key={g.side} k={`${g.side === "left" ? "Left" : "Right"} glove`} v={`${g.track.count} samples · ${rates[g.side] ? `${rates[g.side]!.toFixed(1)} Hz` : "—"} · ${(m.gloves[g.side].durationMs / 1000).toFixed(1)} s`} />
      ))}
      <Row k="Glove ↔ video" v={synced ? "Automatic: clock checks (ping/pong) at start and end, drift corrected" : "No clock checks in this recording: lined up by hand"} />

      <H>IMU · orientation (quaternion)</H>
      <Row k="Value" v="Unit quaternion q = (w, x, y, z), |q| = 1; BNO08x game rotation vector (gyro + accel, no magnetometer: heading can drift)" />
      <Row k="Frame" v="Sensor frame, z up. Euler view: roll (x), pitch (y), yaw (z) in degrees, Z-Y-X order" />
      <Row k="Slots" v={IMU_SLOTS.map((s, i) => `${i} ${s}`).join(" · ")} />

      <H>FSR · tactile</H>
      <Row k="Layout" v={`5 fingers (${FINGERS.join(", ")}) × 6 channels = 30 taxels per hand`} />
      <Row k="Value" v="Raw 16-bit ADC counts per channel; pressure shown as counts above the at-rest baseline, scaled to each channel's range" />
      <Row k="Taxel placement" v="Drawn two per phalanx (ch 0–1 proximal, 2–3 middle, 4–5 distal): a display convention, not set by the firmware" />
    </div>
  );
}

function LiveSample({ clock, gloves }: { clock: PlayerClock; gloves: GloveSides }) {
  const list = sidesList(gloves);
  const [side, setSide] = useState<Side>(list[0]?.side ?? "left");
  const g = gloves[side] ?? list[0];
  const i = useSampleIndex(clock, g, 6);
  if (!g) return <div className="p-4 text-xs text-muted">No glove data in this episode.</div>;
  const json =
    i < 0
      ? "// no glove sample at this time"
      : JSON.stringify(
          {
            side: g.side,
            index: i,
            t_ms: +sampleTime(g.track, i).toFixed(1),
            seq: sampleSeq(g.track, i),
            imu: IMU_SLOTS.map((name, s) => {
              const q = rawQuat(g.track, i, s);
              return { slot: s, name, present: !!q, ...(q ? { w: +q[0].toFixed(4), x: +q[1].toFixed(4), y: +q[2].toFixed(4), z: +q[3].toFixed(4) } : {}) };
            }),
            fsr: FINGERS.map((f, k) => ({ finger: f, present: !!rawFsr(g.track, i, k), channels: rawFsr(g.track, i, k) })),
          },
          null,
          1
        )
          // keep each sensor on one line
          .replace(/\n\s+(?=[^[{\s])/g, " ")
          .replace(/\n\s+}/g, " }")
          .replace(/\[\s+(-?\d)/g, "[$1")
          .replace(/(\d)\s+]/g, "$1]");
  return (
    <div className="p-2">
      <div className="mb-1.5 flex items-center gap-2 text-[10px] text-muted">
        <span>Glove sample at the playhead, as decoded by the pipeline</span>
        <span className="ml-auto">
          <Seg value={g.side} onChange={setSide} options={[["left", "L", !gloves.left], ["right", "R", !gloves.right]]} />
        </span>
      </div>
      <pre className="overflow-x-auto rounded-md bg-bg-alt p-2 font-mono text-[10px] leading-snug whitespace-pre">{json}</pre>
    </div>
  );
}
