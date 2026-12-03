// Wire format for the glasses system (master Nicla + cable-linked slave),
// per PROTOCOL_GLASSES.md and EPISODES.md (firmware team spec). Pure types
// + (de)serializers only -- no I/O here, so this can be exercised without a
// socket or any hardware.

// -- Shared shapes --------------------------------------------------------

export interface WifiStatus {
  state?: "connected" | "connecting" | string;
  status?: string;
  ssid: string | null;
  ip?: string | null;
  rssi: number | null;
  drops: number;
  connects: number;
  attempts: number;
  down_s: number | null;
  last_outage_s: number | null;
  connected?: boolean;
}

export interface SlaveStatus {
  ok: boolean;
  ip?: string;
  wifi: "no-credentials" | "connecting" | "connected" | "wrong-password" | "network-not-found" | "connect-failed" | "off" | string;
  wifi_up?: boolean;
  state: "idle" | "arming" | "ready" | "recording" | string;
  creds: "synced" | "pending" | "none" | string;
  fps?: number;
  playing?: boolean;
  paired?: number;
  unpaired?: number;
}

export interface BatterySide {
  pct: number | null;
  v: number | null;
  ma?: number | null;
  source: "usb" | "battery" | null;
  charging: "charging" | "precharge" | "topping_off" | "full" | "off" | "timer_fault" | "too_hot_or_cold" | "battery_overvoltage" | string | null;
  present: boolean;
  tte_min?: number | null;
  ttf_min?: number | null;
}

export interface BatteryInfo {
  left: BatterySide | null;
  right: BatterySide | null;
}

// -- Command channel (TCP 5010) -------------------------------------------

export interface HelloMessage {
  type: "hello";
  device: "glasses";
  role: "master";
  side: "left";
  fw: string;
  boot: number;
  ip: string;
  rtsp: string;
  video_transport: string;
  data_port: number;
  width: number;
  height: number;
  calib: "ok" | "none" | string;
  wifi: WifiStatus;
  reconnected: boolean;
  state: "idle" | "recording";
  episode: unknown;
  last_episode: unknown;
  slave: SlaveStatus;
  battery: BatteryInfo;
  t_us: number;
  // Present once the board has encryption on (enc_tool.py's record() prints
  // this). Exact shape not pinned down yet -- the firmware team's own
  // ENCRYPTION.md isn't in this repo -- so left loose rather than guessed.
  // Only ever read for a log line; nothing branches on its shape.
  enc?: unknown;
}

export interface StatusMessage {
  type: "status";
  t_us?: number;
  state: "idle" | "recording";
  episode: unknown;
  fps: number;
  // Live on the real device's status push (confirmed against an actual raw
  // dump), not just inside wifi.rssi -- the doc's own illustrative example
  // didn't show these, real firmware does.
  rssi?: number | null;
  heap?: number;
  wifi: WifiStatus;
  video?: { client: boolean; playing: boolean; on: boolean; every?: number; quality?: number };
  data: { sent: number; dropped: number; connected: boolean; queued_bytes: number };
  slave: SlaveStatus;
  battery: BatteryInfo;
  sync?: { offset_us: number; rtt_us: number; age_s: number };
}

export interface AckMessage {
  type: "ack";
  ref?: number;
  cmd?: string;
  ok: boolean;
  t_us?: number;
  episode?: unknown;
  summary?: unknown;
  status?: unknown;
  error?: string;
  detail?: string;
  repeated?: boolean;
  warnings?: string[];
  burst?: boolean;
  // Test session ack only: roughly how long the live session will run
  // (seconds) -- the authoritative end signal is still the unsolicited
  // episode "stop"/test_done message (see EpisodeEventMessage), not a
  // client-side timer built from this number.
  seconds?: number;
  [key: string]: unknown;
}

export interface PeerMessage {
  type: "peer";
  role: "slave";
  side: "right";
  rtsp: string | null;
  video_transport?: string;
  ok: boolean;
}

export interface EpisodeEventMessage {
  type: "episode";
  event: "start" | "slave_lost" | "slave_back" | "battery_low" | "stop";
  ep: string;
  reason?: string;
  // Present (true) on the unsolicited end-of-test push (reason:"test_done")
  // -- the authoritative "test session is over, switch back to normal
  // (encrypted) mode" signal, per the Test session spec.
  test?: boolean;
  [key: string]: unknown;
}

export interface PongMessage {
  type: "pong";
  id: number;
  t_us: number;
}

export type CommandChannelMessage =
  | HelloMessage
  | StatusMessage
  | AckMessage
  | PeerMessage
  | EpisodeEventMessage
  | PongMessage;

export function parseCommandLine(line: string): CommandChannelMessage | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const msg = parsed as Record<string, unknown>;
  switch (msg.type) {
    case "hello":
    case "status":
    case "ack":
    case "peer":
    case "episode":
    case "pong":
      return msg as unknown as CommandChannelMessage;
    default:
      return null;
  }
}

// Commands the app may send on the command channel (TCP 5010). `seq` is
// optional here -- GlassesLink.sendCommand() injects one if omitted -- but
// ping (uses `id`), reconnect and sync_end never carry one, per
// PROTOCOL_GLASSES.md's command table.
export type GlassesCommand =
  | { cmd: "start"; episode: string; seq?: number; require_slave?: boolean }
  // episode is optional here specifically for the test-session cancel
  // button ({"cmd":"stop"} with nothing else, per the Test session spec) --
  // a real recording's stop still always passes it.
  | { cmd: "stop"; episode?: string; seq?: number }
  | { cmd: "video"; on: boolean; every?: number; quality?: number; seq?: number }
  | { cmd: "status"; seq?: number }
  | { cmd: "sync"; seq?: number }
  | { cmd: "ping"; id: number }
  | { cmd: "sync_end"; offset_us: number; rtt_us: number }
  | { cmd: "reconnect" }
  // Refused with {ok:false, error:"recording"} while an episode is active --
  // must come after `stop`. Ack first, then ~0.5s later the board closes
  // this TCP connection and Glasses-L starts advertising over BLE again.
  | { cmd: "forget_wifi"; seq?: number }
  // Live, unsaved sanity-check session (Test session spec): unlike `start`,
  // never produces a recording, refused with error:"busy" while a real
  // episode is active. Ack takes ~5s (camera warm-up) and can carry
  // `warnings` -- see AckMessage. Firmware before 0.10 doesn't know this
  // command at all and replies with the generic "unknown command" error.
  | { cmd: "test"; seq?: number };

export function buildCommandLine(command: GlassesCommand): string {
  return `${JSON.stringify(command)}\n`;
}

// -- Data channel (TCP 5005) -----------------------------------------------

export interface DataHelloMessage {
  type: "data_hello";
  src: "master";
  boot: number;
  next_seq: number;
  resend_from: number;
}

export interface CameraDetection {
  t_us: number;
  x: number;
  y: number;
  found: boolean;
  score: number;
  rtp_ts: number | null;
  dt_us: number;
  imu?: { a: [number, number, number]; g: [number, number, number] };
}

export interface FrameMessage {
  type: "frame";
  ep: string;
  N: number;
  t_us: number;
  left: CameraDetection;
  right: CameraDetection | null;
  skew_us: number;
  depth: { xyz_mm: [number, number, number]; gap_mm: number } | null;
  v: number;
  src: "master";
  seq: number;
  // Present (true) during a test session only -- this is the one case a
  // plaintext frame message is expected during otherwise-normal operation
  // (every other data-channel message is the encrypted envelope below).
  // Per the Test session spec: show it live, never save or upload it.
  test?: boolean;
}

export interface DataEpisodeMarker {
  type: "episode";
  event: "start" | "stop";
  ep: string;
  [key: string]: unknown;
}

// With encryption on, every per-frame data-channel message arrives as this
// instead of a plaintext FrameMessage -- enc_tool.py's decrypt_data() is the
// reference: v/sid/src/seq/t_us/tag stay visible (seq is still used for
// dedup/ACK below), the real content (type, N, left, right, depth, ...) is
// opaque inside `ct` and only the server's key can open it. data_hello
// stays plaintext (decrypt_data() skips it before checking for `ct`).
export interface EncryptedDataEnvelope {
  // Never actually present on the wire (there's no "type" field at all --
  // the real one is inside `ct`) -- declared as undefined so TypeScript can
  // still discriminate this union on `.type` the same way as every other
  // member, instead of erroring that the property doesn't exist here.
  type?: undefined;
  v: 3;
  sid: string; // hex session id, changes per `start`
  src: "master" | "slave";
  seq: number;
  t_us: number;
  ct: string; // base64 AES-CTR ciphertext of the real JSON message
  tag: string; // base64 HMAC-SHA256 (first 16 bytes)
}

export type DataChannelMessage = DataHelloMessage | FrameMessage | DataEpisodeMarker | EncryptedDataEnvelope;

export function parseDataLine(line: string): DataChannelMessage | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const msg = parsed as Record<string, unknown>;
  if (msg.type === "data_hello" || msg.type === "frame" || msg.type === "episode") {
    return msg as unknown as DataChannelMessage;
  }
  if (msg.v === 3 && typeof msg.ct === "string" && typeof msg.sid === "string" && typeof msg.seq === "number") {
    return msg as unknown as EncryptedDataEnvelope;
  }
  return null;
}

// The app's own ack line back to the board on the data channel -- not a
// `type`-tagged message, just `{"ack":<seq>}\n` per spec.
export function buildDataAckLine(highestSeq: number): string {
  return `${JSON.stringify({ ack: highestSeq })}\n`;
}
