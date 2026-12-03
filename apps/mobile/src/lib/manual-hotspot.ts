// Alternative to glasses/hotspot.ts's LocalOnlyHotspot path: instead of the
// app silently standing up its own ephemeral AP, the user turns on their
// phone's own regular Hotspot/tethering by hand (outside this app's
// control -- no third-party app can start it programmatically) and types
// its SSID/password in once on hotspot-settings.tsx. Picked up by
// shared-hotspot.ts's acquireHotspot()/releaseHotspot() when
// hotspot-mode-store.ts's mode is "manual" -- everything downstream
// (glasses-link.ts, glove-link.ts, the sessions) only ever consumes the
// same LocalHotspotReservation shape either path produces, so nothing else
// needs to know which one is active.
import { Linking, Platform } from "react-native";

import LocalHotspot from "../../modules/local-hotspot/src/LocalHotspotModule";
import type { LocalHotspotReservation } from "../../modules/local-hotspot/src/LocalHotspot.types";
import { getSavedManualHotspot } from "./hotspot-mode-store";

// Deep-links to a system settings screen that gets the user to Hotspot &
// tethering -- same Linking.sendIntent idea as openBluetoothSettings()/
// openLocationSettings() in ble/radio-status.ts, but WIFI_TETHER_SETTINGS
// specifically isn't resolvable on every OEM: confirmed on a real device
// 2026-12-03, Linking.sendIntent() rejects with "Could not launch Intent
// with action android.settings.WIFI_TETHER_SETTINGS" there, and that
// rejection was going completely uncaught -- it must be, since this is
// only ever fired from a fire-and-forget Alert button press with nothing
// to await it. Falls back through progressively more general, more
// universally-resolvable screens instead of just failing once: the main
// wireless settings screen (has its own link to Hotspot & tethering on
// stock Android and most OEMs), then the Settings app's root, which is
// guaranteed to exist. Auto-filling the SSID/password themselves still
// isn't possible regardless of which screen opens: unlike LocalOnlyHotspot
// (which hands the app its own generated credentials), there's no public
// API for a third-party app to read the regular Hotspot's configured
// SSID/password -- that's the OS boundary this whole feature exists
// around, not a gap in this app.
export async function openHotspotSettings(): Promise<void> {
  if (Platform.OS !== "android") return;
  const actions = ["android.settings.WIFI_TETHER_SETTINGS", "android.settings.WIRELESS_SETTINGS", "android.settings.SETTINGS"];
  for (const action of actions) {
    try {
      await Linking.sendIntent(action);
      return;
    } catch {
      // try the next, more general one
    }
  }
}

export class ManualHotspotUnsupportedError extends Error {
  constructor() {
    super("Manual hotspot mode is only supported on Android.");
    this.name = "ManualHotspotUnsupportedError";
  }
}

export class ManualHotspotNotConfiguredError extends Error {
  constructor() {
    super('No hotspot SSID/password saved yet -- enter your phone\'s Hotspot details in "Hotspot settings" first.');
    this.name = "ManualHotspotNotConfiguredError";
  }
}

export class ManualHotspotNotDetectedError extends Error {
  constructor() {
    super("Couldn't find your phone's Hotspot network -- turn it on in Settings > Hotspot & tethering, then try again.");
    this.name = "ManualHotspotNotDetectedError";
  }
}

export async function startManualHotspot(): Promise<LocalHotspotReservation> {
  if (Platform.OS !== "android") {
    throw new ManualHotspotUnsupportedError();
  }

  const saved = await getSavedManualHotspot();
  if (!saved) {
    throw new ManualHotspotNotConfiguredError();
  }

  const gatewayIp = await LocalHotspot.detectApGatewayIp();
  if (!gatewayIp) {
    throw new ManualHotspotNotDetectedError();
  }

  return { ssid: saved.ssid, password: saved.password, gatewayIp };
}

// No-op on purpose: the user's own Hotspot must keep running independent
// of this app's sessions -- unlike LocalOnlyHotspot, nothing here should
// ever turn it off.
export async function stopManualHotspot(): Promise<void> {}
