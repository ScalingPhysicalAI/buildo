// GloveLink: BLE setup and the Wi-Fi handoff to one haptic glove, per
// PROTOCOL.md. Two physical gloves exist (left/right), told apart by BLE
// name ("Glove-L"/"Glove-R") and by `side` in hello/info -- each GloveLink
// instance owns exactly one side, constructed with it. The command channel
// (TCP 5010) and the data channel (TCP 5008) are both ports shared across
// every board -- see shared-command-port.ts's and shared-glove-data-port.ts's
// own comments for why those have to be single shared listeners rather than
// each link binding its own server (a second glove would otherwise either
// double-bind the data port outright, or silently steal the command port's
// single "glove" registration out from under the first one).
import TcpSocket from "react-native-tcp-socket";
import { Buffer } from "buffer";

import { withScanLock } from "../ble/scan-lock";
import { pingBurst } from "../clock-sync";
import { NordicUartLink, type Device } from "../ble/nordic-uart-link";
import { acquireHotspot, releaseHotspot } from "../shared-hotspot";
import { sharedCommandPort, type CommandDeviceKind } from "../shared-command-port";
import { sharedGloveDataPort } from "../shared-glove-data-port";
import { type LocalHotspotReservation } from "../glasses/hotspot";
import {
  buildCommandLine,
  GLOVE_WIRE_FRAME_SIZE,
  isGloveWifiEvent,
  logicalImu,
  parseCommandLine,
  parseWireHandPacket,
  readUInt64LE,
  WIRE_HAND_PACKET_SIZE,
  type AckMessage,
  type CommandChannelMessage,
  type EpisodeMessage,
  type GloveCommand,
  type GloveSide,
  type HelloMessage,
  type StatusMessage,
  type WireHandPacket,
} from "./protocol";

// Bytes 16-317 are AES-CTR ciphertext + a 16-byte HMAC tag (DATA_ENCRYPTION.md)
// -- this app has no key, so a "packet" is just the readable 16-byte header
// plus the raw, undecoded frame, mirroring glasses' RawRtpPacket.
export interface RawGlovePacket {
  bootId: number;
  seq: number;
  assembledAtMs: number;
  frame: Buffer;
}

// "Glove-L" / "Glove-R" -- see gloveBleName()/commandKind() below for how
// a GloveLink's own `side` maps to its exact BLE name and shared-port
// routing key.
export function gloveBleName(side: GloveSide): string {
  return side === "left" ? "Glove-L" : "Glove-R";
}
function commandKind(side: GloveSide): CommandDeviceKind {
  return side === "left" ? "glove-left" : "glove-right";
}

type TcpSocketInstance = InstanceType<typeof TcpSocket.Socket>;
type Listener<T> = (payload: T) => void;

class TinyEmitter<Events extends object> {
  private listeners = new Map<keyof Events, Set<Listener<Events[keyof Events]>>>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    const set = (this.listeners.get(event) as Set<Listener<Events[K]>> | undefined) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set as Set<Listener<Events[keyof Events]>>);
    return () => set.delete(listener);
  }

  protected emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    (this.listeners.get(event) as Set<Listener<Events[K]>> | undefined)?.forEach((listener) => listener(payload));
  }
}

interface GloveLinkEvents {
  log: { line: string };
  bleWifiEvent: { event: "down" | "status" | "up"; ssid: string | null };
  hello: HelloMessage;
  status: StatusMessage;
  commandMessage: CommandChannelMessage;
  rawPacket: RawGlovePacket;
  // Live, fully-decoded WireHandPacket -- only ever fires during an active
  // Test session, when data-channel frames are plain 302 bytes instead of
  // the normal encrypted 318 (see DATA_ENCRYPTION.md / testActive below).
  // Never saved or forwarded anywhere, purely for a live preview.
  testPacket: WireHandPacket;
  // The same test frame's raw 302 plain bytes (wire order, a private copy):
  // what the Preview screen's recorder saves for upload.
  testFrame: Uint8Array;
  episodeEvent: EpisodeMessage;
  connectionStateChange: { connected: boolean };
  bleDisconnected: Record<string, never>;
}

// Was 6000 (the same heartbeat window glasses uses). Raised after directly
// measuring, via this session's own device-side serial captures, that the
// gloves' ESP32-C5 radio can legitimately stall a TCP send for 6.7-7.0s at
// a stretch under its own (still-unresolved, firmware-side) Wi-Fi
// power-save/coexistence issue -- confirmed with the board's own logs
// ("TCP send blocked for 6686 ms", "... 6999 ms") on a run that otherwise
// recovered fine a moment later. At 6000ms, THIS watchdog was racing that
// exact stall by less than a second: whichever happened to run a little
// longer that particular time decided whether the whole session got torn
// down (forget_wifi -> hotspot released -> back to BLE) over a hiccup the
// board was already recovering from on its own -- matching exactly the
// "sometimes a clean 5 minutes, sometimes ~30s" pattern reported, on both
// the app's own LocalOnlyHotspot and a phone's real Hotspot alike (ruling
// out the hotspot type as the cause -- this watchdog doesn't know or care
// which one is in use). A dashboard-style client with no comparably
// strict liveness watchdog simply never notices the same stall and never
// tears anything down over it. 15000 gives real margin past the worst
// stall actually measured, same reasoning as rtsp-client.ts's own OPTIONS
// timeout bump earlier this session.
const STATUS_TIMEOUT_MS = 15000;

export class GloveLink extends TinyEmitter<GloveLinkEvents> {
  readonly side: GloveSide;
  private ble = new NordicUartLink(undefined, (line) => this.log(line));
  private bleUnsub: (() => void) | null = null;
  private bleDisconnectUnsub: (() => void) | null = null;

  private unregisterCommandPort: (() => void) | null = null;
  private unregisterDataPort: (() => void) | null = null;
  private commandSocket: TcpSocketInstance | null = null;
  private dataSocket: TcpSocketInstance | null = null;
  private commandBuffer = "";
  private dataBuffer: Buffer = Buffer.alloc(0);
  // Test session only: data-channel frames are plain WireHandPackets (302
  // bytes), not the normal encrypted ones (318) -- see DATA_ENCRYPTION.md's
  // "firmware itself has no 'encryption disabled' mode" note, which is why
  // this has to be tracked explicitly rather than inferred per-packet the
  // way glasses' SSRC tagging allows.
  private testActive = false;

  private commandSeq = 0;
  private pendingAcks = new Map<number, { timer: ReturnType<typeof setTimeout>; resolve: (ack: AckMessage | null) => void }>();
  private pendingPongs = new Map<number, (message: { id: number; t_us: number }) => void>();

  private lastStatusAt = 0;
  private statusWatchdog: ReturnType<typeof setInterval> | null = null;
  private connected = false;

  private highestDataSeq = -1;
  private dataBootId: number | null = null;
  private dataAckTimer: ReturnType<typeof setInterval> | null = null;
  private dataAckWarned = false;
  // Diagnostic counters for handleFrameBytes's throttled replay-rate log.
  private diagReplayCount = 0;
  private diagReplayLoggedAt = 0;

  private hotspotAcquired = false;

  constructor(side: GloveSide) {
    super();
    this.side = side;
  }

  private log(line: string) {
    this.emit("log", { line });
  }

  // Same "native socket already torn down" hazard glasses-link.ts guards
  // against -- see that file's safeSocketOp comment for the exact failure.
  private safeSocketOp(label: string, fn: () => void) {
    try {
      fn();
    } catch (err) {
      this.log(`TCP ${label}: ignored (socket already gone) -- ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // -- Phone-hosted hotspot (shared with glasses) ---------------------------

  async startHotspot(): Promise<LocalHotspotReservation> {
    this.log("Hotspot: acquiring…");
    const reservation = await acquireHotspot();
    this.hotspotAcquired = true;
    this.log(`Hotspot: ready, ssid="${reservation.ssid}" gateway=${reservation.gatewayIp}`);
    return reservation;
  }

  async stopHotspot(): Promise<void> {
    if (!this.hotspotAcquired) return;
    await releaseHotspot();
    this.hotspotAcquired = false;
    this.log("Hotspot: released");
  }

  // -- BLE setup (Nordic UART, "Glove-L"/"Glove-R") -------------------------

  async connectBle(timeoutMs = 10000): Promise<void> {
    const name = gloveBleName(this.side);
    this.log(`BLE: scanning for "${name}"…`);
    await withScanLock(() => this.ble.connectByName(name, timeoutMs));
    this.log("BLE: connected");
    this.wireBleWifiEvents();
    await this.verifyConnectedSide();
  }

  async startBleScan(onDevice: (device: Device) => void): Promise<void> {
    this.log("BLE: scanning for all nearby devices…");
    await withScanLock(() => this.ble.startScan(onDevice));
  }

  stopBleScan(): void {
    this.ble.stopScan();
  }

  async connectBleToDevice(device: Device): Promise<void> {
    this.log(`BLE: connecting to "${device.name ?? device.localName ?? device.id}"…`);
    await withScanLock(() => this.ble.connectToDevice(device));
    this.log("BLE: connected");
    this.wireBleWifiEvents();
    await this.verifyConnectedSide();
  }

  // Belt-and-suspenders on top of scanning for the exact name: ask the
  // board itself which side it is and disconnect rather than silently
  // sending Wi-Fi credentials to the wrong physical glove if it ever
  // disagrees with the name it advertised (a stale/misconfigured board,
  // for instance). Doesn't throw on an older firmware that omits `side`
  // entirely -- nothing to check against in that case.
  private async verifyConnectedSide(): Promise<void> {
    const info = await this.getBleInfo().catch(() => null);
    const reportedSide = info?.side;
    if (reportedSide && reportedSide !== this.side) {
      await this.ble.disconnect().catch(() => undefined);
      throw new Error(`Connected to the wrong glove: expected "${this.side}", the board itself says "${reportedSide}".`);
    }
  }

  // Last logged "wifi event=..." line (not the last one EMITTED -- every
  // push still reaches bleWifiEvent listeners) -- the glove pushes this
  // periodically for as long as BLE stays connected, identical status
  // repeated over and over while nothing's actually changing, which was
  // burying the handful of log lines that actually matter (connect
  // attempts, errors) under a wall of repeats. Logged again the moment
  // either field actually changes.
  private lastLoggedWifiEvent: string | null = null;

  private wireBleWifiEvents() {
    this.bleUnsub?.();
    this.bleUnsub = this.ble.onMessage((message) => {
      if (isGloveWifiEvent(message)) {
        // ssid is only ever present on a "status" push, per
        // PROTOCOL_GLOVES_UPDATED.md §2.4 -- "down"/"up" carry none.
        const key = `${message.event}:${message.ssid ?? ""}`;
        if (key !== this.lastLoggedWifiEvent) {
          this.lastLoggedWifiEvent = key;
          this.log(`BLE: wifi event=${message.event} ssid=${message.ssid ?? ""}`);
        }
        this.emit("bleWifiEvent", { event: message.event, ssid: message.ssid ?? null });
      }
    });
    this.bleDisconnectUnsub?.();
    this.bleDisconnectUnsub = this.ble.onDisconnect(() => {
      this.log("BLE: disconnected unexpectedly");
      this.emit("bleDisconnected", {});
    });
  }

  async getBleInfo(): Promise<Record<string, unknown>> {
    const ack = await this.sendBleCommand({ cmd: "info" });
    return (ack.info as Record<string, unknown>) ?? {};
  }

  async setWifiCredentials(ssid: string, key: string): Promise<void> {
    this.log(`BLE: sending wifi credentials (ssid="${ssid}")`);
    await this.sendBleCommand({ cmd: "wifi", ssid, key });
  }

  // Fallback for when the TCP command channel never came up at all (e.g.
  // the Wi-Fi join itself timed out) -- sendCommand()'s own forget_wifi
  // can't reach the glove with no socket to write to, but forget_wifi is
  // also available over BLE (PROTOCOL.md §2.3) and BLE is still connected
  // in exactly this case (the glove only stops advertising once ITS Wi-Fi
  // join *succeeds*, which it never did here). Without this, a failed join
  // leaves the glove holding credentials it was just given and nothing
  // ever tells it to stop retrying them.
  async forgetWifiBle(): Promise<void> {
    this.log("BLE: sending forget_wifi");
    await this.sendBleCommand({ cmd: "forget_wifi" });
  }

  // Called with `ip` omitted (null) at the start of every normal hotspot
  // join (glove-session.ts), to defensively clear any sticky override --
  // see the comment there for why that can't just be assumed clear. Pass a
  // real `ip` only for the one case where this glove's receiver genuinely
  // isn't the gateway, e.g. a bench-test rig on a shared network.
  async setAppIp(ip?: string | null): Promise<void> {
    this.log(`BLE: sending app_ip=${ip ?? "(clear override)"}`);
    await this.sendBleCommand({ cmd: "app_ip", ip });
  }

  private sendBleCommand(command: GloveCommand, timeoutMs = 5000): Promise<AckMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`No BLE ack for "${command.cmd}" within ${timeoutMs}ms`));
      }, timeoutMs);
      const unsubscribe = this.ble.onMessage((message) => {
        if (message.type === "ack" && message.cmd === command.cmd) {
          clearTimeout(timer);
          unsubscribe();
          if (message.ok === false) reject(new Error(`${command.cmd} rejected by device`));
          else resolve(message as unknown as AckMessage);
        }
      });
      this.ble.send(command).catch((err) => {
        clearTimeout(timer);
        unsubscribe();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async disconnectBle(): Promise<void> {
    this.bleUnsub?.();
    this.bleUnsub = null;
    this.bleDisconnectUnsub?.();
    this.bleDisconnectUnsub = null;
    await this.ble.disconnect();
  }

  get isBleConnected(): boolean {
    return this.ble.isConnected;
  }

  // See NordicUartLink.resetSharedBleStack's own comment -- last-resort
  // recovery when a connect keeps timing out even though the board shows
  // up in a scan. Shared across every board link in the app (it's the one
  // native BLE client), so the caller is responsible for making sure
  // nothing else is actually connected first.
  async resetBle(): Promise<void> {
    await NordicUartLink.resetSharedBleStack();
  }

  // -- TCP: command channel (shared port 5010) + data channel (5008) -------

  startTcp() {
    if (this.unregisterCommandPort || this.unregisterDataPort) {
      this.log("TCP: startTcp() called again while already listening -- ignoring");
      return;
    }

    this.unregisterCommandPort = sharedCommandPort.register(
      commandKind(this.side),
      (socket, initialData) => this.handleCommandConnection(socket, initialData),
      (line) => this.log(line)
    );

    this.unregisterDataPort = sharedGloveDataPort.register(
      this.side,
      (socket) => this.handleDataConnection(socket),
      (line) => this.log(line)
    );

    this.statusWatchdog = setInterval(() => {
      if (this.connected && Date.now() - this.lastStatusAt > STATUS_TIMEOUT_MS) {
        this.connected = false;
        this.log("⚠ no status in 6s -- treating glove as disconnected");
        this.emit("connectionStateChange", { connected: false });
      }
    }, 1000);

    this.log(`TCP: registered on shared command + data ports (${this.side})`);
  }

  stopTcp() {
    if (this.statusWatchdog) clearInterval(this.statusWatchdog);
    this.statusWatchdog = null;
    if (this.dataAckTimer) clearInterval(this.dataAckTimer);
    this.dataAckTimer = null;

    if (this.commandSocket) this.safeSocketOp("command", () => this.commandSocket!.destroy());
    if (this.dataSocket) this.safeSocketOp("data", () => this.dataSocket!.destroy());
    this.unregisterCommandPort?.();
    this.unregisterCommandPort = null;
    this.unregisterDataPort?.();
    this.unregisterDataPort = null;
    this.commandSocket = null;
    this.dataSocket = null;

    for (const { timer, resolve } of this.pendingAcks.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pendingAcks.clear();
    this.pendingPongs.clear();

    this.connected = false;
    this.dataBootId = null;
    this.highestDataSeq = -1;
    this.dataBuffer = Buffer.alloc(0);
    this.testActive = false;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  // Distinct from isConnected: that's a liveness *heuristic* (no status
  // for STATUS_TIMEOUT_MS -- see the watchdog in startTcp()), which can
  // read false while the TCP socket is still physically open (a status
  // message just happened to be late/dropped). Whether there's an actual
  // socket to write to is a separate, simpler fact -- used by
  // GloveSession.returnToBleReady() to decide whether it's even worth
  // trying forget_wifi, rather than trusting the heartbeat to gate a
  // one-shot command it only gets to send once per stop.
  get hasCommandSocket(): boolean {
    return this.commandSocket !== null;
  }

  // Called by GloveSession once the test command's ack lands (true) and
  // again on test_done/stop (false) -- resets dataBuffer either way so a
  // partial frame accumulated under the OTHER frame size never gets
  // misread as the start of one under the new size.
  setTestActive(active: boolean) {
    this.testActive = active;
    this.dataBuffer = Buffer.alloc(0);
  }

  private handleCommandConnection(socket: TcpSocketInstance, initialData: string) {
    const previous = this.commandSocket;
    this.commandSocket = socket;
    if (previous) this.safeSocketOp("command", () => previous.destroy());
    // Gives this brand-new connection a fresh STATUS_TIMEOUT_MS window
    // starting now, instead of leaving the watchdog in startTcp() judging
    // it against whenever the OLD connection last said something. Without
    // this, a `connected` left stuck true from a previous connection whose
    // own close didn't fire cleanly (e.g. raced by a hotspot
    // acquire/release cycle) lets the watchdog fire "no status in 6s"
    // within moments of THIS connection's very first hello -- exactly the
    // "connects, says hello, instantly reported as dropped" failure mode,
    // even though the new connection is actually fine.
    this.lastStatusAt = Date.now();
    this.commandBuffer = "";
    this.log("TCP command: glove connected");

    this.consumeCommandChunk(initialData);

    socket.on("data", (data) => {
      const chunk = typeof data === "string" ? data : data.toString("utf8");
      this.consumeCommandChunk(chunk);
    });

    const onClose = (reason: string) => {
      if (this.commandSocket === socket) {
        this.commandSocket = null;
        if (this.connected) {
          this.connected = false;
          this.emit("connectionStateChange", { connected: false });
        }
        this.log(`TCP command: connection closed (${reason})`);
      }
    };
    socket.on("close", () => onClose("close"));
    socket.on("error", (err: unknown) => onClose(`error: ${err}`));
  }

  private consumeCommandChunk(chunk: string) {
    this.commandBuffer += chunk;
    let newlineIndex: number;
    while ((newlineIndex = this.commandBuffer.indexOf("\n")) !== -1) {
      const line = this.commandBuffer.slice(0, newlineIndex);
      this.commandBuffer = this.commandBuffer.slice(newlineIndex + 1);
      this.handleCommandLine(line);
    }
  }

  private markAlive() {
    this.lastStatusAt = Date.now();
    if (!this.connected) {
      this.connected = true;
      this.emit("connectionStateChange", { connected: true });
    }
  }

  private handleCommandLine(line: string) {
    const message = parseCommandLine(line);
    if (!message) {
      if (line.trim()) this.log(`TCP command: unparsed line: ${JSON.stringify(line).slice(0, 300)}`);
      return;
    }
    this.emit("commandMessage", message);

    switch (message.type) {
      case "hello":
        this.markAlive();
        this.log(`hello: fw=${message.fw} wifi.connected=${message.wifi.connected} reconnected=${message.reconnected}`);
        this.emit("hello", message);
        break;
      case "status":
        this.markAlive();
        this.emit("status", message);
        break;
      case "ack":
        if (typeof message.ref === "number") {
          const pending = this.pendingAcks.get(message.ref);
          if (pending) {
            clearTimeout(pending.timer);
            pending.resolve(message);
            this.pendingAcks.delete(message.ref);
          }
        }
        this.log(`ack cmd=${message.cmd ?? "?"} ok=${message.ok}`);
        break;
      case "pong": {
        const resolve = this.pendingPongs.get(message.id);
        if (resolve) {
          this.pendingPongs.delete(message.id);
          resolve(message);
        }
        break;
      }
      case "episode":
        this.log(`episode: ${message.episode} reason=${message.reason ?? "?"}`);
        // The link itself has to self-correct the frame size back to
        // normal here, not just rely on GloveSession also calling
        // setTestActive(false) -- the data channel would otherwise keep
        // reading 302-byte chunks against what's actually a resumed
        // 318-byte encrypted stream the instant this arrives.
        if (message.reason === "test_done") this.setTestActive(false);
        this.emit("episodeEvent", message);
        break;
    }
  }

  // `info` is BLE-only per PROTOCOL_GLOVE.md (getBleInfo() uses
  // sendBleCommand instead) -- excluded here since it carries no `seq`.
  sendCommand(command: Exclude<GloveCommand, { cmd: "info" }>, timeoutMs = 5000): Promise<AckMessage | null> {
    return new Promise((resolve) => {
      if (!this.commandSocket) {
        this.log(`sendCommand(${command.cmd}): no command connection`);
        resolve(null);
        return;
      }

      // data_ack/ping carry no seq-matched ack per spec -- fire-and-forget.
      if (command.cmd === "data_ack" || command.cmd === "ping") {
        this.safeSocketOp("command", () => this.commandSocket!.write(buildCommandLine(command)));
        resolve(null);
        return;
      }

      const seq = command.seq ?? this.commandSeq++;
      const line = buildCommandLine({ ...command, seq } as GloveCommand);
      const timer = setTimeout(() => {
        this.pendingAcks.delete(seq);
        this.log(`sendCommand(${command.cmd}, seq=${seq}): no ack within ${timeoutMs}ms`);
        resolve(null);
      }, timeoutMs);
      this.pendingAcks.set(seq, { timer, resolve });
      this.safeSocketOp("command", () => this.commandSocket!.write(line));
    });
  }

  private sendPing(id: number): Promise<{ id: number; t_us: number } | null> {
    return new Promise((resolve) => {
      if (!this.commandSocket) {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => {
        this.pendingPongs.delete(id);
        resolve(null);
      }, 1000);
      this.pendingPongs.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.safeSocketOp("command", () => this.commandSocket!.write(buildCommandLine({ cmd: "ping", id })));
    });
  }

  /**
   * §3.4 time sync: one ping burst, fastest round trip kept. Returns the
   * glove clock's offset from the phone's (see clock-sync.ts), or null.
   */
  async measureClock(pingCount = 20): Promise<{ offsetUs: number; rttUs: number; atMs: number } | null> {
    const ack = await this.sendCommand({ cmd: "sync" }, 2000);
    if (!ack?.ok) {
      this.log("time sync: sync command not acked");
      return null;
    }
    const best = await pingBurst((id) => this.sendPing(id), pingCount);
    if (!best) {
      this.log("time sync: no pongs received");
      return null;
    }
    this.sendCommand({ cmd: "sync_end", offset_us: Math.round(best.offsetUs), rtt_us: Math.round(best.rttUs) }, 2000).catch(() => undefined);
    this.log(`time sync: offset=${Math.round(best.offsetUs)}µs rtt=${Math.round(best.rttUs)}µs`);
    return best;
  }

  // -- Data channel (5008) -- fixed-size binary, no framing/delimiter ------

  private handleDataConnection(socket: TcpSocketInstance) {
    const previous = this.dataSocket;
    this.dataSocket = socket;
    if (previous) this.safeSocketOp("data", () => previous.destroy());
    this.dataBuffer = Buffer.alloc(0);
    // Deliberately no setEncoding() -- every byte here is binary (per
    // PROTOCOL_GLOVE.md §4), so the socket must keep emitting raw Buffers,
    // not have them decoded as UTF-8 text (which would corrupt them).
    this.log("TCP data: glove connected");

    if (this.dataAckTimer) clearInterval(this.dataAckTimer);
    this.dataAckWarned = false;
    this.dataAckTimer = setInterval(() => {
      if (this.highestDataSeq < 0) return;
      // The data channel (this socket) and the command channel are two
      // separate TCP connections -- one can die while the other keeps
      // running. Without this guard, a dead command channel turned this
      // into an infinite "no command connection" log line every 300ms
      // for as long as data kept arriving. Log the transition once, not
      // on every tick; sendCommand() itself is still the one deciding
      // whether to actually attempt the write.
      if (!this.commandSocket) {
        if (!this.dataAckWarned) {
          this.dataAckWarned = true;
          this.log("data_ack: command channel is down -- acks will resume once it reconnects (data keeps arriving meanwhile)");
        }
        return;
      }
      this.dataAckWarned = false;
      this.sendCommand({ cmd: "data_ack", data_seq: this.highestDataSeq });
    }, 300);

    socket.on("data", (data: string | Buffer) => {
      const chunk = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      this.dataBuffer = this.dataBuffer.length === 0 ? chunk : Buffer.concat([this.dataBuffer, chunk]);
      // Frame size depends on testActive -- see its own comment. Read
      // fresh each packet rather than cached at connection time, since a
      // test can start/end mid-connection without the socket itself
      // reconnecting.
      const frameSize = this.testActive ? WIRE_HAND_PACKET_SIZE : GLOVE_WIRE_FRAME_SIZE;
      while (this.dataBuffer.length >= frameSize) {
        const frame = this.dataBuffer.slice(0, frameSize);
        this.dataBuffer = this.dataBuffer.slice(frameSize);
        if (this.testActive) this.handleTestFrameBytes(frame);
        else this.handleFrameBytes(frame);
      }
    });

    const onClose = (reason: string) => {
      if (this.dataSocket === socket) {
        this.dataSocket = null;
        if (this.dataAckTimer) clearInterval(this.dataAckTimer);
        this.dataAckTimer = null;
        this.log(`TCP data: connection closed (${reason})`);
      }
    };
    socket.on("close", () => onClose("close"));
    socket.on("error", (err: unknown) => onClose(`error: ${err}`));
  }

  // Reads only the 16 plaintext header bytes (bootId/seq/assembledAtMs) --
  // bytes 16-317 are ciphertext + an HMAC tag this app has no key for (see
  // DATA_ENCRYPTION.md), so the raw `frame` is forwarded unchanged, same
  // "store/forward, never inspect past the header" job tools/glove_fake_app.py
  // demonstrates for the real app side.
  private handleFrameBytes(frame: Buffer) {
    // Liveness during an active stream should come from the stream itself,
    // not only the much-sparser status heartbeat (every 2s, vs. every data
    // packet here) -- see markAlive()'s other callers. A `status` push
    // getting delayed/dropped under radio congestion while the data channel
    // is still flowing fine used to look identical, to the watchdog, as the
    // glove actually going silent.
    this.markAlive();
    const bootId = frame.readUInt32LE(0);
    const seq = frame.readUInt32LE(4);
    const assembledAtMs = readUInt64LE(frame, 8);

    // §4.2: seq restarting from 0 with the SAME bootId is a replay after
    // reconnect (skip anything already seen); a DIFFERENT bootId means the
    // device rebooted (reset tracking, don't treat it as a gap).
    if (this.dataBootId !== bootId) {
      // Diagnostic: a bootId change mid-episode means the physical glove
      // itself rebooted (or the firmware's own bootId counter is flaky),
      // and resets dedup tracking to start fresh -- worth surfacing in the
      // debug log rather than only being inferable from a frame-count dip.
      if (this.dataBootId !== null) {
        this.log(`[diag] bootId changed ${this.dataBootId} -> ${bootId} (seq was ${this.highestDataSeq}, dropped frame count resets to 0)`);
      }
      this.dataBootId = bootId;
      this.highestDataSeq = -1;
    }
    if (seq <= this.highestDataSeq) {
      this.diagReplayCount++;
      const now = Date.now();
      if (now - this.diagReplayLoggedAt > 2000) {
        this.diagReplayLoggedAt = now;
        this.log(`[diag] ${this.diagReplayCount} frame(s) rejected as replay/duplicate in the last ~2s (seq=${seq} <= highest=${this.highestDataSeq})`);
        this.diagReplayCount = 0;
      }
      return;
    }
    this.highestDataSeq = seq;
    this.emit("rawPacket", { bootId, seq, assembledAtMs, frame });
  }

  // Test session only: these 302 bytes are plain, unencrypted WireHandPacket
  // -- fully decodable, unlike the normal path above. Dedup against the
  // same highestDataSeq/dataBootId tracking (a test session's seq counter
  // is the same underlying one, not a separate space) -- never saved.
  private handleTestFrameBytes(frame: Buffer) {
    // See handleFrameBytes()'s identical call -- same reasoning, test
    // frames are exactly as valid a liveness signal as real ones.
    this.markAlive();
    const parsed = parseWireHandPacket(frame);
    // parseWireHandPacket's imu is in PHYSICAL (wire/mux) order -- remap to
    // logical/anatomical order here, once, so every consumer of a
    // testPacket (GloveHandView included) can index it by slot (thumb mid,
    // thumb tip, ...) directly. Exact mirror of the reference pipeline's
    // own split: glove_data.py's decode() (physical) + laptop_client.py
    // calling logical_imu() immediately after, before anything renders it.
    const packet: WireHandPacket = { ...parsed, imu: logicalImu(parsed.imu) };
    if (this.dataBootId !== packet.bootId) {
      this.dataBootId = packet.bootId;
      this.highestDataSeq = -1;
    }
    if (packet.seq <= this.highestDataSeq) return;
    this.highestDataSeq = packet.seq;
    this.emit("testPacket", packet);
    this.emit("testFrame", Uint8Array.from(frame));
  }

  // Deliberately does NOT call `this.ble.destroy()`. NordicUartLink.destroy()
  // tears down the shared, singleton native BLE client used by every device
  // link in the app (see scan-lock.ts's comment) -- calling it here would
  // kill glasses' BLE too. Only GlassesSession.destroy() does that, tied to
  // the whole app's DeviceProvider unmounting; this only releases what's
  // actually this link's own (its GATT connection, its own sockets/listeners).
  destroy() {
    this.stopTcp();
    this.bleUnsub?.();
    this.bleUnsub = null;
    this.bleDisconnectUnsub?.();
    this.bleDisconnectUnsub = null;
    this.ble.disconnect().catch(() => undefined);
    this.stopHotspot().catch(() => undefined);
  }
}
