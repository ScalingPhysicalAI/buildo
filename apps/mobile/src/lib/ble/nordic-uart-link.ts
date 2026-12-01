// Shared BLE transport for every Buildo capture board -- one JSON object +
// "\n" per message, in both directions, over the Nordic UART Service.
import { PermissionsAndroid, Platform } from "react-native";
import { BleError, BleManager, type Device, type Subscription } from "react-native-ble-plx";

export type { Device };

export const NORDIC_UART_SERVICE_UUID = "6E400001-B5A3-F393-E0A9-E50E24DCCA9E";
export const NORDIC_UART_RX_UUID = "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"; // app -> board
export const NORDIC_UART_TX_UUID = "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"; // board -> app

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Android's BLE stack (Samsung chipsets especially) can fail or time out a
// GATT connect attempted immediately after a scan stops -- the radio
// doesn't always finish releasing the scan session at the JS-visible
// moment stopDeviceScan() returns, even though the device was just found
// fine a moment earlier. This is the single most commonly reported cause
// of "scan finds the board, then connect() times out" for this library.
// A settling delay before the first attempt clears most of it; the
// retries below are the backstop for whatever that doesn't.
const CONNECT_SETTLE_DELAY_MS = 400;
// 4 attempts total, each attempt's own settling delay a bit longer than
// the last -- a single retry wasn't always enough in practice (a connect
// that fails once right after a scan can still be mid-teardown on the
// native side a second time too), and each attempt cancels whatever
// half-open connection the previous one left behind first so it isn't
// stacking a new attempt on top of a stuck one.
const CONNECT_RETRY_DELAYS_MS = [600, 1200, 2200];
// Passed explicitly rather than left unset: react-native-ble-plx's own
// connect() has no fixed default (it falls through to whatever the OS/BLE
// stack happens to do, which varies a lot by device), so an unset timeout
// means the length of a real failure -- and whether the user ever sees a
// "try again" at all -- was up to the phone, not us.
const CONNECT_TIMEOUT_MS = 15000;

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triplet = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    result += BASE64_CHARS[(triplet >> 18) & 0x3f];
    result += BASE64_CHARS[(triplet >> 12) & 0x3f];
    result += b1 !== undefined ? BASE64_CHARS[(triplet >> 6) & 0x3f] : "=";
    result += b2 !== undefined ? BASE64_CHARS[triplet & 0x3f] : "=";
  }
  return result;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/=+$/, "");
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const index = BASE64_CHARS.indexOf(char);
    if (index === -1) continue;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function base64ToUtf8(value: string): string {
  return new TextDecoder().decode(base64ToBytes(value));
}

export class BlePermissionDeniedError extends Error {
  constructor() {
    super("Bluetooth/location permissions are required to pair over BLE.");
    this.name = "BlePermissionDeniedError";
  }
}

export class DeviceNotFoundError extends Error {
  constructor(name: string) {
    super(`Timed out looking for "${name}" over Bluetooth.`);
    this.name = "DeviceNotFoundError";
  }
}

// Name starts with "Glasses-" -- covers both Glasses-L and Glasses-R.
export function isLikelyGlasses(device: Device): boolean {
  const name = device.name ?? device.localName ?? "";
  return name.startsWith("Glasses-");
}

// Same shape as glasses: "Glove-" covers both Glove-L and Glove-R.
export function isLikelyGlove(device: Device): boolean {
  const name = device.name ?? device.localName ?? "";
  return name.startsWith("Glove-");
}

// "Glove-L" -> "left", "Glove-R" -> "right", anything else -> null. Used to
// route a manually-picked scan result to the correct one of the two glove
// sessions instead of guessing.
export function gloveSideFromName(device: Device): "left" | "right" | null {
  const name = device.name ?? device.localName ?? "";
  if (name === "Glove-L") return "left";
  if (name === "Glove-R") return "right";
  return null;
}

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== "android") return true;

  const results = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
  ]);

  return Object.values(results).every((result) => result === PermissionsAndroid.RESULTS.GRANTED);
}

// One board's BLE connection: scan, connect, and a simple send()/onMessage()
// pair over the JSON-lines protocol. No per-board command knowledge here.
export class NordicUartLink {
  // Every live NordicUartLink in the app (glasses, left glove, right glove)
  // -- tracked so resetSharedBleStack() below can (a) refuse to run while
  // any of them is actually connected, since they all share the one native
  // BLE client (see scan-lock.ts's comment: BleManager is a true
  // singleton), and (b) hand every one of them the fresh client it creates,
  // not just the instance that happened to call it.
  private static instances = new Set<NordicUartLink>();

  private manager: BleManager;
  private device: Device | null = null;
  private notifySub: Subscription | null = null;
  private rxBuffer = "";
  private messageListeners = new Set<(message: Record<string, unknown>) => void>();
  private disconnectListeners = new Set<() => void>();
  private intentionalDisconnect = false;
  // Optional, for GlassesLink/GloveLink to surface each individual connect
  // attempt (and why it failed) in their own existing log -- without this,
  // a user only ever sees the final, least-informative error.
  private onLog: (line: string) => void;

  constructor(manager?: BleManager, onLog?: (line: string) => void) {
    this.manager = manager ?? new BleManager();
    this.onLog = onLog ?? (() => undefined);
    NordicUartLink.instances.add(this);
  }

  // Last-resort recovery for the well-documented Android BLE failure mode
  // where the OS Bluetooth stack gets stuck refusing every connect attempt
  // with a timeout even though a scan can still see the board fine.
  // Recreating just our own native client (destroying the shared
  // BleManager and constructing a fresh one) clears whatever state our
  // app's own client was holding -- e.g. a leaked GATT client handle from
  // a connect attempt that timed out without a clean cancelConnection(),
  // which is the single most common cause of "connected fine once, every
  // reconnect since has failed" within the same app session.
  //
  // This does NOT help a stuck registration living in Android's SYSTEM
  // Bluetooth process (e.g. left behind by this app getting killed without
  // a clean disconnect) -- that needs an actual adapter power-cycle, and
  // on Android 12+ (API 31+) apps can no longer do that themselves:
  // BluetoothAdapter.disable()/enable() were locked to privileged system
  // apps only (see the "no longer supported" warning react-native-ble-plx
  // itself logs on these versions -- confirmed on this phone; an earlier
  // version of this function called them anyway and the calls silently
  // did nothing both times it was tested). The only thing left that we
  // CAN automate is opening the system Bluetooth settings screen so the
  // user can do the actual toggle in one tap instead of hunting for it --
  // see radio-status.ts's openBluetoothSettings(), offered by callers as a
  // second step when this alone doesn't fix it.
  //
  // Refuses to run while ANY tracked link (this one or another board's) is
  // actually connected, since every link shares this one native client --
  // callers should check that themselves first to give the user a clear
  // reason instead of this generic error.
  static async resetSharedBleStack(): Promise<void> {
    for (const instance of NordicUartLink.instances) {
      if (instance.device !== null) {
        throw new Error("Can't reset Bluetooth while a device is still connected -- disconnect everything first.");
      }
    }
    const first = [...NordicUartLink.instances][0];
    if (!first) return;
    const manager = first.manager;

    first.onLog("BLE: resetting the Bluetooth client…");
    await manager.destroy().catch(() => undefined);
    // BleManager's constructor returns the existing shared instance if one
    // is still set, so this only actually constructs a new one because
    // destroy() above just cleared it (see BleManager.js: `sharedInstance`).
    const fresh = new BleManager();
    for (const instance of NordicUartLink.instances) {
      instance.manager = fresh;
    }
    first.onLog("BLE: Bluetooth client reset -- try connecting again");
  }

  // Unfiltered scan, lists every nearby device. Calls `onDevice` per
  // advertisement (dedup by `id` is the caller's job); stopScan() ends it.
  async startScan(onDevice: (device: Device) => void): Promise<void> {
    const granted = await requestBlePermissions();
    if (!granted) throw new BlePermissionDeniedError();
    this.manager.startDeviceScan(null, null, (error, device) => {
      if (error || !device) return;
      onDevice(device);
    });
  }

  stopScan(): void {
    this.manager.stopDeviceScan();
  }

  // See CONNECT_RETRY_DELAYS_MS's own comment. Logs each individual
  // attempt's own failure (not just the last one) through whatever log
  // sink the caller gave us, so a real, persistent failure is actually
  // diagnosable from the app's own log panel instead of only showing the
  // least-informative final error.
  private async connectWithRetries(device: Device): Promise<Device> {
    const delays = [CONNECT_SETTLE_DELAY_MS, ...CONNECT_RETRY_DELAYS_MS];
    let lastErr: unknown;
    for (let attempt = 0; attempt < delays.length; attempt++) {
      // Unconditional, including the very first attempt: after the app
      // process was killed (crash, dev-client reload, swipe-away) without
      // ever calling disconnect()/cancelConnection(), Android's Bluetooth
      // stack -- which lives outside the app process -- can go right on
      // believing this device is still GATT-connected, since nothing ever
      // told it otherwise. A fresh BleManager in the new process has no
      // memory of that, so without this, attempt 0 walks straight into the
      // same stale handle every retry here was meant to clear. Best-effort:
      // the device may not even be in a state that accepts this.
      await device.cancelConnection().catch(() => undefined);
      // Re-swept on every attempt, not just once before the loop (see
      // connectToDevice's own call) -- a stale OS-level connection has been
      // observed clearing only partway through these retries, not
      // instantly, so an attempt that ran before it cleared should still
      // get a clean shot once it does.
      await this.clearStaleConnections();
      await sleep(delays[attempt]);
      try {
        return await device.connect({ timeout: CONNECT_TIMEOUT_MS });
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        this.onLog(`BLE: connect attempt ${attempt + 1}/${delays.length} failed (${message})`);
      }
    }
    // Guaranteed cleanup before giving up, not just before each retry: a
    // connect() that times out can still leave a half-open GATT client
    // behind on the OS side. Without this, that leftover sat there until
    // the NEXT connect attempt's own clearStaleConnections() happened to
    // notice it -- which is also why a manual Disconnect button press right
    // after a failed connect used to visibly do nothing (this.device was
    // never set, so disconnect() had nothing of its own to act on).
    await device.cancelConnection().catch(() => undefined);
    throw lastErr;
  }

  // Disconnects any device Android's Bluetooth stack currently believes is
  // GATT-connected over our service, before we try to connect to anything.
  // That belief can be stale and outlive the app process that created
  // it -- the stack runs in its own system process, so killing/reloading
  // the JS app (no clean disconnect() call ever made) leaves it still
  // thinking a board is connected, sometimes for a lot longer than the
  // board itself takes to notice its physical link is gone. A plain scan
  // + connectByName() has no way to discover that on its own: the board
  // may not even be advertising (same reasoning as PROTOCOL_GLASSES.md's
  // "only one BLE connection at a time"), so the next connect attempt from
  // a fresh process just times out against a phantom. Best-effort and
  // cheap: a device the stack doesn't actually think is connected costs
  // nothing to ask about here.
  //
  // Every board (glasses, Glove-L, Glove-R) advertises the exact same
  // Nordic UART Service UUID -- it's a generic service, not one scoped per
  // device -- so connectedDevices([NORDIC_UART_SERVICE_UUID]) returns ALL
  // of them that happen to be connected right now, not just phantoms left
  // behind by a dead process. Without excluding whichever devices every
  // OTHER live NordicUartLink (a different board's own link, tracked via
  // `instances` -- see resetSharedBleStack's comment) currently considers
  // genuinely connected, connecting any second board here force-disconnected
  // whichever board connected first: exactly the "connect glasses, then try
  // the glove, and glasses drops" bug this caused.
  private async clearStaleConnections(): Promise<void> {
    try {
      const liveIds = new Set<string>();
      for (const instance of NordicUartLink.instances) {
        if (instance.device) liveIds.add(instance.device.id);
      }
      const stale = await this.manager.connectedDevices([NORDIC_UART_SERVICE_UUID]);
      await Promise.all(stale.filter((d) => !liveIds.has(d.id)).map((d) => d.cancelConnection().catch(() => undefined)));
    } catch {
      // Best-effort -- proceed to the real connect attempt regardless.
    }
  }

  // Connects to an already-discovered Device and subscribes to its TX
  // characteristic. Throws if it doesn't expose the Nordic UART Service.
  async connectToDevice(device: Device): Promise<void> {
    await this.clearStaleConnections();
    let connected = await this.connectWithRetries(device);
    await connected.discoverAllServicesAndCharacteristics();

    // 247 is Nordic's recommended MTU, Android-only -- iOS negotiates its own.
    try {
      connected = await connected.requestMTU(247);
    } catch {
      // iOS, or the board doesn't support a larger MTU -- send() falls
      // back to chunking at the default.
    }
    this.device = connected;
    this.intentionalDisconnect = false;

    // Fires for ANY disconnect -- intentionalDisconnect distinguishes ours.
    connected.onDisconnected(() => {
      this.device = null;
      this.notifySub?.remove();
      this.notifySub = null;
      if (!this.intentionalDisconnect) {
        this.disconnectListeners.forEach((listener) => listener());
      }
      this.intentionalDisconnect = false;
    });

    this.notifySub = connected.monitorCharacteristicForService(
      NORDIC_UART_SERVICE_UUID,
      NORDIC_UART_TX_UUID,
      (error, characteristic) => {
        if (error || !characteristic?.value) return;
        this.rxBuffer += base64ToUtf8(characteristic.value);
        this.drainBuffer();
      }
    );
  }

  async connectByName(name: string, timeoutMs = 10000): Promise<void> {
    const granted = await requestBlePermissions();
    if (!granted) throw new BlePermissionDeniedError();

    const found = await this.scanForName(name, timeoutMs);
    await this.connectToDevice(found);
  }

  private scanForName(name: string, timeoutMs: number): Promise<Device> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        this.manager.stopDeviceScan();
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => finish(() => reject(new DeviceNotFoundError(name))), timeoutMs);

      // Unfiltered scan, matched by name in code, not by service UUID.
      this.manager.startDeviceScan(null, null, (error, device) => {
        if (error) {
          finish(() => reject(error));
          return;
        }
        if (device && (device.name === name || device.localName === name)) {
          finish(() => resolve(device));
        }
      });
    });
  }

  private drainBuffer() {
    let newlineIndex: number;
    while ((newlineIndex = this.rxBuffer.indexOf("\n")) !== -1) {
      const line = this.rxBuffer.slice(0, newlineIndex);
      this.rxBuffer = this.rxBuffer.slice(newlineIndex + 1);
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        this.messageListeners.forEach((listener) => listener(message));
      } catch {
        // Per both specs: a line that doesn't parse is silently dropped,
        // not a fatal error -- the board may be mid-chunk or sending noise.
      }
    }
  }

  onMessage(listener: (message: Record<string, unknown>) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  // Fires only for a disconnect this side didn't ask for -- see the
  // intentionalDisconnect flag in connectToDevice()/disconnect().
  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  // Chunks to the negotiated MTU (default 23 is too small for a `wifi`
  // command) at the raw byte level, never mid-UTF8-character.
  async send(payload: Record<string, unknown>): Promise<void> {
    if (!this.device) throw new Error("NordicUartLink: not connected");
    const bytes = new TextEncoder().encode(`${JSON.stringify(payload)}\n`);
    const chunkSize = Math.max(20, (this.device.mtu || 23) - 3);

    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.slice(i, i + chunkSize);
      await this.device.writeCharacteristicWithResponseForService(
        NORDIC_UART_SERVICE_UUID,
        NORDIC_UART_RX_UUID,
        bytesToBase64(chunk)
      );
    }
  }

  get isConnected(): boolean {
    return this.device !== null;
  }

  async disconnect(): Promise<void> {
    this.intentionalDisconnect = true;
    this.notifySub?.remove();
    this.notifySub = null;
    await this.device?.cancelConnection().catch(() => undefined);
    this.device = null;
    this.rxBuffer = "";
  }

  destroy() {
    NordicUartLink.instances.delete(this);
    this.notifySub?.remove();
    this.manager.destroy();
  }
}

export { BleError };
