// Phone-level radio checks (Bluetooth adapter state, Android Location
// Services) -- separate from NordicUartLink, which is about one board's
// connection, not the phone's radios in general.
import { Linking, Platform } from "react-native";
import { BleManager, State } from "react-native-ble-plx";

import LocalHotspot from "../../../modules/local-hotspot/src/LocalHotspotModule";

const manager = new BleManager();

export { State as BleState };

export function getBleState(): Promise<State> {
  return manager.state();
}

export function onBleStateChange(listener: (state: State) => void): () => void {
  const subscription = manager.onStateChange(listener, true);
  return () => subscription.remove();
}

// Android only: pops the system "turn on Bluetooth?" dialog directly,
// no need to leave the app. No-op promise elsewhere.
//
// On Android 12+ (API 31+) this native call -- react-native-ble-plx's own
// BleModule.java, changeAdapterState() -- fires the system dialog via
// startActivityForResult() and then IMMEDIATELY rejects without waiting
// for the user's answer or the adapter's real state (confirmed by reading
// that file directly: `desiredAndInitialStateAreSame = true` is set right
// after starting the activity, which disposes its own state-change
// listener and reports failure on the spot). So this promise's outcome
// reflects nothing real on API 31+ -- resolving or rejecting both happen
// before the user has even seen the dialog. Callers must not trust it;
// use waitForBluetoothOn() afterward to check what actually happened.
export async function enableBluetooth(): Promise<void> {
  if (Platform.OS !== "android") return;
  await manager.enable();
}

// The actual "did it really turn on" check, since enableBluetooth()'s own
// promise can't tell you (see its comment). Subscribes to real adapter
// state changes rather than polling, and resolves true as soon as it
// sees PoweredOn, or false if that hasn't happened within timeoutMs --
// long enough to cover a user actually reading and tapping the system
// dialog, not so long a genuine "no" sits there forever.
export function waitForBluetoothOn(timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const unsubscribe = onBleStateChange((state) => {
      if (settled || state !== State.PoweredOn) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(true);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      resolve(false);
    }, timeoutMs);
  });
}

// Fire-and-forget Linking.sendIntent() left an unhandled promise rejection
// on any device where the given action isn't resolvable -- confirmed for
// a different action (WIFI_TETHER_SETTINGS) on a real device 2026-12-03;
// these two are far more standard/universal but not provably guaranteed
// on every OEM either, so the same catch-and-fall-back-to-the-Settings-
// root applies here too, cheap insurance against the same crash class.
async function openSettingsAction(action: string): Promise<void> {
  try {
    await Linking.sendIntent(action);
  } catch {
    await Linking.sendIntent("android.settings.SETTINGS").catch(() => undefined);
  }
}

export function openBluetoothSettings(): void {
  if (Platform.OS === "android") openSettingsAction("android.settings.BLUETOOTH_SETTINGS");
}

// Android only: startLocalOnlyHotspot() and BLE scanning both silently fail
// (or throw a permission-shaped error) when system Location is off, even
// with every runtime permission granted. True on every other platform.
export async function isLocationEnabled(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  return LocalHotspot.isLocationEnabled();
}

export function openLocationSettings(): void {
  if (Platform.OS === "android") openSettingsAction("android.settings.LOCATION_SOURCE_SETTINGS");
}
