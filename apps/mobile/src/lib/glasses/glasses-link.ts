// GlassesLink: BLE setup, the Wi-Fi handoff, and both TCP channels (command
// port 5010, data port 5005) to the capture glasses. Phone-hosted hotspot is
// the normal path; `setAppIp` is only for the fallback where phone and
// glasses join someone else's router instead.
import TcpSocket from "react-native-tcp-socket";

import { type LocalHotspotReservation } from "./hotspot";
import { NordicUartLink, type Device } from "../ble/nordic-uart-link";
import { withScanLock } from "../ble/scan-lock";
import { sharedCommandPort } from "../shared-command-port";
import { acquireHotspot, releaseHotspot } from "../shared-hotspot";
import {
  buildCommandLine,
  buildDataAckLine,
  parseCommandLine,
  parseDataLine,
  type AckMessage,
  type CommandChannelMessage,
  type EpisodeEventMessage,
  type FrameMessage,
  type GlassesCommand,
  type HelloMessage,
  type PeerMessage,
  type StatusMessage,
} from "./protocol";

export const GLASSES_BLE_DEVICE_NAME = "Glasses-L";
export const COMMAND_PORT = 5010;
export const DATA_PORT = 5005;

// Status doubles as a heartbeat -- no status in this long means disconnected.
const STATUS_TIMEOUT_MS = 6000;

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

export interface TimeSyncResult {
  offsetUs: number;
  rttUs: number;
}

interface GlassesLinkEvents {
  log: { line: string };
  bleWifiEvent: Record<string, unknown>;
  hello: HelloMessage;
  status: StatusMessage;
  commandMessage: CommandChannelMessage;
  dataHello: { boot: number; nextSeq: number; resendFrom: number };
  frame: FrameMessage;
  // Every non-hello, non-marker data-channel line, verbatim -- the one this
  // app actually stores now that frame content is encrypted and this app
  // has no key to look inside it. Still fires for legacy plaintext `frame`
  // lines too (both "frame" and this fire together in that case), so a
  // firmware with encryption off keeps working the same way it always did.
  rawDataLine: { line: string };
  peer: PeerMessage;
  episodeEvent: EpisodeEventMessage;
  connectionStateChange: { connected: boolean };
  bleDisconnected: Record<string, never>;
}

export class GlassesLink extends TinyEmitter<GlassesLinkEvents> {
  private ble = new NordicUartLink(undefined, (line) => this.log(line));
  private bleUnsub: (() => void) | null = null;
  private bleDisconnectUnsub: (() => void) | null = null;

  private unregisterCommandPort: (() => void) | null = null;
  private dataServer: InstanceType<typeof TcpSocket.Server> | null = null;
  private commandSocket: TcpSocketInstance | null = null;
  private dataSocket: TcpSocketInstance | null = null;
  private commandBuffer = "";
  private dataBuffer = "";

  private commandSeq = 0;
  private pendingAcks = new Map<number, { timer: ReturnType<typeof setTimeout>; resolve: (ack: AckMessage | null) => void }>();
  private pendingPongs = new Map<number, (message: { id: number; t_us: number }) => void>();

  private lastStatusAt = 0;
  private statusWatchdog: ReturnType<typeof setInterval> | null = null;
  private connected = false;

  private dataBoot: number | null = null;
  private highestDataSeq = -1;
  private dataAckTimer: ReturnType<typeof setInterval> | null = null;

  private hotspotActive = false;

  private log(line: string) {
    this.emit("log", { line });
  }

  // A call on an already-torn-down native socket throws an uncatchable
  // "IllegalArgumentException: No socket with id N" that crashes the app --
  // this keeps that from taking the app down with it.
  private safeSocketOp(label: string, fn: () => void) {
    try {
      fn();
    } catch (err) {
      this.log(`TCP ${label}: ignored (socket already gone) -- ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // -- Phone-hosted hotspot (the normal case) -------------------------------
  // Goes through shared-hotspot.ts's reference-counted acquire/release
  // rather than calling the native module directly -- Android only allows
  // one LocalOnlyHotspot reservation system-wide, and the glove may need
  // to share this exact reservation now too. Used alone (glasses is still
  // the only caller in a given recording), this behaves identically to
  // calling the native module directly: first acquire actually starts it,
  // the matching release actually stops it.

  async startHotspot(): Promise<LocalHotspotReservation> {
    this.log("Hotspot: starting…");
    const reservation = await acquireHotspot();
    this.hotspotActive = true;
    this.log(`Hotspot: up, ssid="${reservation.ssid}" gateway=${reservation.gatewayIp}`);
    return reservation;
  }

  async stopHotspot(): Promise<void> {
    if (!this.hotspotActive) return;
    await releaseHotspot();
    this.hotspotActive = false;
    this.log("Hotspot: stopped");
  }

  // -- BLE setup (Nordic UART, "Glasses-L") --------------------------------

  // withScanLock() serializes this against any other device link sharing
  // the one native BLE manager (currently just the glove) -- see
  // scan-lock.ts's comment for why running two scans at once is unsafe.
  // With nothing else ever scanning, this behaves exactly as before: the
  // lock is uncontended and adds no real delay.
  async connectBle(timeoutMs = 10000): Promise<void> {
    this.log(`BLE: scanning for "${GLASSES_BLE_DEVICE_NAME}"…`);
    await withScanLock(() => this.ble.connectByName(GLASSES_BLE_DEVICE_NAME, timeoutMs));
    this.log("BLE: connected");
    this.wireBleWifiEvents();
  }

  // Unfiltered scan, for when connectBle() can't find the board by name.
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
  }

  // See GloveLink's identical field/comment -- throttles this specific
  // repeating line (the board pushes it continuously while BLE stays
  // connected) without touching the bleWifiEvent emit every push still gets.
  private lastLoggedWifiEvent: string | null = null;

  private wireBleWifiEvents() {
    this.bleUnsub?.();
    this.bleUnsub = this.ble.onMessage((message) => {
      if (message.type === "wifi") {
        const key = `${message.event}:${message.status ?? ""}`;
        if (key !== this.lastLoggedWifiEvent) {
          this.lastLoggedWifiEvent = key;
          this.log(`BLE: wifi event=${message.event} status=${message.status ?? ""}`);
        }
        this.emit("bleWifiEvent", message);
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
  // can't reach the board with no socket to write to, but forget_wifi is
  // also available over BLE (PROTOCOL_GLASSES.md: "send forget_wifi over
  // TCP, or over BLE if still connected") and BLE is still connected in
  // exactly this case (the board only stops advertising once ITS Wi-Fi
  // join *succeeds*, which it never did here). Without this, a failed join
  // leaves the board holding credentials it was just given and nothing
  // ever tells it to stop retrying them. Mirrors GloveLink's own
  // forgetWifiBle(), added there for the identical reason.
  async forgetWifiBle(): Promise<void> {
    this.log("BLE: sending forget_wifi");
    await this.sendBleCommand({ cmd: "forget_wifi" });
  }

  // Fallback path only -- omitting `app_ip` tells the glasses to use the
  // hotspot gateway (the phone itself).
  async setAppIp(ip: string): Promise<void> {
    this.log(`BLE: sending app_ip=${ip}`);
    await this.sendBleCommand({ cmd: "app_ip", ip });
  }

  private sendBleCommand(command: Record<string, unknown>, timeoutMs = 5000): Promise<AckMessage> {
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

  // -- TCP: command channel (5010) + data channel (5005) -------------------
  // Both must be listening before the glasses' Wi-Fi comes up -- the board
  // is always the client here and dials out on its own as soon as it joins.

  startTcp() {
    // Guards against ever double-binding the command/data ports.
    if (this.unregisterCommandPort || this.dataServer) {
      this.log("TCP: startTcp() called again while already listening -- ignoring");
      return;
    }
    // Command port (5010) is shared with the glove -- PROTOCOL_GLOVE.md
    // hardcodes the exact same port, not configurable from the app side.
    // See shared-command-port.ts's comment for why this has to be one
    // listener routing by the board's own `hello.device` field, not a
    // second server bound to the same port. Used alone (glasses is the
    // only device ever registering), this is exactly the same listen()
    // call, same port, same reuseAddress, just relocated to one place.
    this.unregisterCommandPort = sharedCommandPort.register(
      "glasses",
      (socket, initialData) => this.handleCommandConnection(socket, initialData),
      (line) => this.log(line)
    );

    this.dataServer = TcpSocket.createServer((socket) => this.handleDataConnection(socket));
    this.dataServer.listen({ port: DATA_PORT, host: "0.0.0.0", reuseAddress: true });

    this.statusWatchdog = setInterval(() => {
      if (this.connected && Date.now() - this.lastStatusAt > STATUS_TIMEOUT_MS) {
        this.connected = false;
        this.log("⚠ no status in 6s -- treating glasses as disconnected");
        this.emit("connectionStateChange", { connected: false });
      }
    }, 1000);

    this.log(`TCP: registered on shared command port + listening on ${DATA_PORT} (data)`);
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
    this.dataServer?.close();
    this.dataServer = null;
    this.commandSocket = null;
    this.dataSocket = null;

    for (const { timer, resolve } of this.pendingAcks.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pendingAcks.clear();
    this.pendingPongs.clear();

    this.connected = false;
    this.dataBoot = null;
    this.highestDataSeq = -1;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  // Distinct from isConnected: that's a liveness *heuristic* (no status for
  // STATUS_TIMEOUT_MS -- see the watchdog below), which can read false
  // while the TCP command socket is still physically open (a status
  // message just happened to be late/dropped, e.g. right as the board is
  // winding down two video streams at the end of an episode). Whether
  // there's an actual socket to write to is a separate, simpler fact --
  // used by GlassesSession.returnToBleReady() to decide whether it's even
  // worth trying forget_wifi, rather than trusting the heartbeat to gate a
  // one-shot command it only gets to send once per stop. Mirrors
  // GloveLink's own hasCommandSocket, added there for the exact same
  // reason -- gating this on isConnected was observed silently skipping
  // forget_wifi whenever the heartbeat happened to be stale right when
  // Stop was pressed, which then left the board to fall back to BLE on its
  // own detection instead of a clean, acked handoff, and the very next
  // automatic reconnect attempt in returnToBleReady() would sometimes race
  // that fallback and time out.
  get hasCommandSocket(): boolean {
    return this.commandSocket !== null;
  }

  // `initialData` is whatever the shared command port already buffered
  // from this socket while identifying it as glasses (at minimum, the
  // `hello` line it read to make that call) -- must be processed exactly
  // like any other received chunk, not dropped.
  private handleCommandConnection(socket: TcpSocketInstance, initialData: string) {
    const previous = this.commandSocket;
    this.commandSocket = socket;
    if (previous) this.safeSocketOp("command", () => previous.destroy());
    // See GloveLink.handleCommandConnection's identical comment -- gives
    // this new connection a fresh STATUS_TIMEOUT_MS window from now,
    // instead of leaving the watchdog judge it against a stale timestamp
    // from whatever connection came before it.
    this.lastStatusAt = Date.now();
    this.commandBuffer = "";
    socket.setEncoding("utf8");
    this.log("TCP command: glasses connected");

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
    // Separate from "close" so a silently-failed write surfaces as an error, not silence.
    socket.on("error", (err: unknown) => onClose(`error: ${err}`));
  }

  private consumeCommandChunk(chunk: string) {
    // Used to log every raw chunk here unconditionally, to prove data was
    // really hitting the socket during an earlier investigation -- removed
    // now that that's settled (confirmed by handleCommandLine's own event
    // logs below, which fire correctly). It was actively misleading: a
    // single status/episode JSON message (800B-1600B) routinely arrives
    // split across multiple TCP reads, so each one showed up as its own
    // log line looking like a truncated/broken message, when the real,
    // reassembled line it belonged to parsed just fine.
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
        this.log(`hello: fw=${message.fw} ip=${message.ip} state=${message.state} reconnected=${message.reconnected}`);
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
        this.log(`ack cmd=${message.cmd ?? "?"} ok=${message.ok}${message.error ? ` error=${message.error}` : ""}`);
        break;
      case "pong": {
        const resolve = this.pendingPongs.get(message.id);
        if (resolve) {
          resolve(message);
          this.pendingPongs.delete(message.id);
        }
        break;
      }
      case "peer":
        this.log(`peer: side=${message.side} ok=${message.ok} rtsp=${message.rtsp ?? "none"}`);
        this.emit("peer", message);
        break;
      case "episode":
        this.log(`episode event=${message.event} ep=${message.ep}`);
        this.emit("episodeEvent", message);
        break;
    }
  }

  // Sends a command and resolves with its ack. `reconnect`/`sync_end`/`ping`
  // don't carry a seq-matched ack per spec, so those are fire-and-forget.
  sendCommand(command: GlassesCommand, timeoutMs = 5000): Promise<AckMessage | null> {
    return new Promise((resolve) => {
      if (!this.commandSocket) {
        this.log(`sendCommand(${command.cmd}): no command connection`);
        resolve(null);
        return;
      }

      if (command.cmd === "reconnect" || command.cmd === "sync_end" || command.cmd === "ping") {
        this.safeSocketOp("command", () => this.commandSocket!.write(buildCommandLine(command)));
        resolve(null);
        return;
      }

      const seq = command.seq ?? this.commandSeq++;
      const line = buildCommandLine({ ...command, seq } as GlassesCommand);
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
      }, 2000);
      this.pendingPongs.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.safeSocketOp("command", () => this.commandSocket!.write(buildCommandLine({ cmd: "ping", id })));
    });
  }

  // One sync ack, one burst of pings, keep the smallest-RTT sample, send
  // sync_end -- the mechanics from EPISODES.md §6. Doesn't check the result
  // against any threshold; runTimeSync() below does that.
  private async runTimeSyncOnce(pingCount: number): Promise<TimeSyncResult | null> {
    const syncAck = await this.sendCommand({ cmd: "sync" });
    if (!syncAck?.ok) {
      this.log("time sync: sync command not acked");
      return null;
    }

    let best: { rtt: number; offset: number } | null = null;
    for (let i = 0; i < pingCount; i++) {
      const t0 = Date.now() * 1000; // µs; Date.now() ms resolution is the best clock RN JS exposes here
      const pong = await this.sendPing(i);
      const t1 = Date.now() * 1000;
      if (!pong) continue;
      const rtt = t1 - t0;
      if (!best || rtt < best.rtt) {
        best = { rtt, offset: pong.t_us - (t0 + t1) / 2 };
      }
    }

    if (!best) {
      this.log("time sync: no pongs received");
      return null;
    }

    await this.sendCommand({ cmd: "sync_end", offset_us: best.offset, rtt_us: best.rtt });
    this.log(`time sync: offset=${Math.round(best.offset)}µs rtt=${Math.round(best.rtt)}µs`);
    return { offsetUs: best.offset, rttUs: best.rtt };
  }

  // EPISODES.md §3 step 2: burst of 30 pings, best RTT <= 20ms, retry up to
  // 3 times, refuse if it never gets there.
  private static readonly SYNC_RTT_THRESHOLD_US = 20_000;

  async runTimeSync(pingCount = 30, attempts = 3): Promise<TimeSyncResult | null> {
    let lastResult: TimeSyncResult | null = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const result = await this.runTimeSyncOnce(pingCount);
      if (result && result.rttUs <= GlassesLink.SYNC_RTT_THRESHOLD_US) return result;
      lastResult = result;
      if (result) {
        this.log(
          `time sync: attempt ${attempt}/${attempts} rtt=${Math.round(result.rttUs)}µs over the ${GlassesLink.SYNC_RTT_THRESHOLD_US / 1000}ms threshold`
        );
      }
    }
    if (!lastResult) return null;
    this.log(`time sync: never reached a best RTT ≤ ${GlassesLink.SYNC_RTT_THRESHOLD_US / 1000}ms after ${attempts} tries -- Wi-Fi too slow for good timing`);
    return null;
  }

  // -- Data channel (5005) --------------------------------------------------

  private handleDataConnection(socket: TcpSocketInstance) {
    const previous = this.dataSocket;
    this.dataSocket = socket;
    if (previous) this.safeSocketOp("data", () => previous.destroy());
    this.dataBuffer = "";
    socket.setEncoding("utf8");
    this.log("TCP data: glasses connected");

    if (this.dataAckTimer) clearInterval(this.dataAckTimer);
    this.dataAckTimer = setInterval(() => {
      if (this.highestDataSeq >= 0 && this.dataSocket) {
        this.safeSocketOp("data", () => this.dataSocket!.write(buildDataAckLine(this.highestDataSeq)));
      }
    }, 300);

    socket.on("data", (data) => {
      this.dataBuffer += typeof data === "string" ? data : data.toString("utf8");
      let newlineIndex: number;
      while ((newlineIndex = this.dataBuffer.indexOf("\n")) !== -1) {
        const line = this.dataBuffer.slice(0, newlineIndex);
        this.dataBuffer = this.dataBuffer.slice(newlineIndex + 1);
        this.handleDataLine(line);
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

  private handleDataLine(line: string) {
    const message = parseDataLine(line);
    if (!message) return;

    // Every recognized line, unconditionally, including data_hello and
    // episode markers -- matches enc_tool.py's App._data_conn, which writes
    // data.jsonl before it even looks at the line's type.
    this.emit("rawDataLine", { line });

    if (message.type === "data_hello") {
      if (this.dataBoot !== message.boot) {
        this.dataBoot = message.boot; // new boot -- seq restarts from 0
        this.highestDataSeq = -1;
      }
      this.log(`data_hello: boot=${message.boot} next_seq=${message.next_seq} resend_from=${message.resend_from}`);
      this.emit("dataHello", { boot: message.boot, nextSeq: message.next_seq, resendFrom: message.resend_from });
      return;
    }

    if (message.type === "episode") {
      this.log(`data episode marker: ${message.event} ep=${message.ep}`);
      return;
    }

    // frame (plaintext, unencrypted firmware) or the encrypted envelope --
    // either way: skip anything already seen (duplicate/replay), and ACK
    // via the visible `seq` (still readable on an encrypted envelope --
    // only the real content inside `ct` is opaque to this app).
    if (message.seq <= this.highestDataSeq) return;
    this.highestDataSeq = message.seq;
    if (message.type === "frame") this.emit("frame", message);
  }

  destroy() {
    this.stopTcp();
    this.ble.destroy();
    this.stopHotspot().catch(() => undefined);
  }
}
