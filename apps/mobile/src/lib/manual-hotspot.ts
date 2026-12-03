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
import { Platform } from "react-native";

import LocalHotspot from "../../modules/local-hotspot/src/LocalHotspotModule";
import type { LocalHotspotReservation } from "../../modules/local-hotspot/src/LocalHotspot.types";
import { getSavedManualHotspot } from "./hotspot-mode-store";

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
