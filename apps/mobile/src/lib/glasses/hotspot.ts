// App-level wrapper around the native LocalHotspot module: owns the runtime
// permission prompts startLocalOnlyHotspot() needs and the Android-only
// platform guard, so callers just get a clean typed promise.
//
// Two different permissions gate this depending on target SDK, and this app
// targets API 33+ (Expo SDK 57): apps targeting Android 13+ must hold
// NEARBY_WIFI_DEVICES for startLocalOnlyHotspot() -- ACCESS_FINE_LOCATION
// alone, even fully granted, is no longer enough and throws a
// SecurityException from the native call that looks identical to a missing
// permission. Both are requested here; FINE_LOCATION still matters on
// pre-13 devices and is already needed elsewhere (BLE scanning, SSID read).
import { PermissionsAndroid, Platform } from "react-native";

import LocalHotspot from "../../../modules/local-hotspot/src/LocalHotspotModule";
import type { LocalHotspotReservation } from "../../../modules/local-hotspot/src/LocalHotspot.types";

export type { LocalHotspotReservation };

export class HotspotUnsupportedError extends Error {
  constructor() {
    super("Local hotspot is only supported on Android.");
    this.name = "HotspotUnsupportedError";
  }
}

export class HotspotPermissionDeniedError extends Error {
  constructor(missing: string[]) {
    super(`${missing.join(" and ")} permission${missing.length > 1 ? "s are" : " is"} required to start the hotspot.`);
    this.name = "HotspotPermissionDeniedError";
  }
}

// Android requires system Location Services to be ON (not just the app's
// ACCESS_FINE_LOCATION permission granted) before startLocalOnlyHotspot()
// will succeed -- this is the actual cause behind most "permission" errors
// once the app permission has already been granted.
export class HotspotLocationServicesDisabledError extends Error {
  constructor() {
    super("Turn on Location in your phone's system settings -- Android requires it to be on to create a hotspot.");
    this.name = "HotspotLocationServicesDisabledError";
  }
}

// Android's own WifiManager.LocalOnlyHotspotCallback.onFailed(reason) --
// reason=3 is ERROR_INCOMPATIBLE_MODE: the Wi-Fi radio is currently in a
// mode this phone can't also run a local-only hotspot in. In practice
// that's almost always one of: the phone's own Personal Hotspot/tethering
// is on, Wi-Fi Direct is active (Quick Share, Smart View, a wireless
// display, etc.), or (on a phone that doesn't support concurrent STA+AP)
// it's currently joined to a Wi-Fi network. None of those are things this
// app did -- they're the phone's own Wi-Fi state -- so there's nothing to
// retry here; just surface it with something actionable instead of a bare
// "reason=3". reason=1 (ERROR_NO_CHANNEL) and reason=4
// (ERROR_TETHERING_DISALLOWED, usually an MDM/parental-control restriction)
// get the same treatment; reason=2 (ERROR_GENERIC) has no more specific
// cause to name.
export class HotspotStartFailedError extends Error {
  constructor(reason: number) {
    super(
      reason === 3
        ? "The phone's Wi-Fi is busy in a mode that can't also run this hotspot (ERROR_INCOMPATIBLE_MODE) -- " +
            "turn off the phone's own Personal Hotspot/tethering and any Wi-Fi Direct feature (Quick Share, Smart " +
            "View, a wireless display), or disconnect from Wi-Fi if this phone doesn't support staying connected " +
            "while also hosting this hotspot, then try again."
        : reason === 1
          ? "No Wi-Fi channel is available for the hotspot right now (ERROR_NO_CHANNEL) -- try again in a moment."
          : reason === 4
            ? "A device policy (MDM or parental controls) is blocking tethering/hotspots on this phone (ERROR_TETHERING_DISALLOWED)."
            : `startLocalOnlyHotspot failed for an unspecified reason (reason=${reason}) -- try again, or restart Wi-Fi.`
    );
    this.name = "HotspotStartFailedError";
  }
}

function hotspotFailedReason(error: unknown): number | undefined {
  const message = (error as { message?: string } | null)?.message;
  const match = message?.match(/reason=(\d+)/);
  return match ? Number(match[1]) : undefined;
}

async function requestHotspotPermissions(): Promise<void> {
  const results = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    // Only exists from API 33 (Android 13) -- requesting it on older devices
    // is a no-op that resolves granted, since the OS has no such permission
    // to withhold.
    PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES,
  ]);

  const missing = Object.entries(results)
    .filter(([, result]) => result !== PermissionsAndroid.RESULTS.GRANTED)
    .map(([permission]) => (permission.endsWith("NEARBY_WIFI_DEVICES") ? "Nearby devices" : "Location"));
  if (missing.length > 0) {
    throw new HotspotPermissionDeniedError(missing);
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

export async function startHotspot(): Promise<LocalHotspotReservation> {
  if (Platform.OS !== "android") {
    throw new HotspotUnsupportedError();
  }

  // Call the native side first and only prompt for permissions if IT says
  // one's missing, instead of gating on our own `requestMultiple()` result
  // beforehand. Android's permission state for a just-toggled-in-Settings
  // permission has been observed not to apply to an already-running process
  // until something re-checks it natively -- `requestMultiple()` can report
  // "granted" or "denied" from a stale view in that window, which previously
  // blocked this function even though the real `startLocalOnlyHotspot()`
  // call underneath would have been the accurate source of truth either way.
  try {
    return await LocalHotspot.startHotspot();
  } catch (error) {
    const code = errorCode(error);
    if (code === "ERR_LOCATION_SERVICES_DISABLED") {
      throw new HotspotLocationServicesDisabledError();
    }
    if (code === "ERR_HOTSPOT_FAILED") {
      const reason = hotspotFailedReason(error);
      if (reason !== undefined) throw new HotspotStartFailedError(reason);
    }
    if (code !== "ERR_PERMISSION") throw error;
  }

  await requestHotspotPermissions();

  // Permissions are confirmed granted now -- retry once. If this still
  // throws ERR_PERMISSION, something beyond a simple runtime-permission
  // grant is wrong (e.g. the installed build predates the manifest change
  // and needs `expo prebuild --clean` + a fresh install, not just a reload).
  try {
    return await LocalHotspot.startHotspot();
  } catch (error) {
    const code = errorCode(error);
    if (code === "ERR_LOCATION_SERVICES_DISABLED") {
      throw new HotspotLocationServicesDisabledError();
    }
    if (code === "ERR_PERMISSION") {
      throw new Error(
        "Still rejected after permissions were confirmed granted -- fully close and reopen the app (not just background it), " +
          "or reinstall if you changed app.json's permissions since the last native build."
      );
    }
    if (code === "ERR_HOTSPOT_FAILED") {
      const reason = hotspotFailedReason(error);
      if (reason !== undefined) throw new HotspotStartFailedError(reason);
    }
    throw error;
  }
}

export async function stopHotspot(): Promise<void> {
  if (Platform.OS !== "android") return;
  await LocalHotspot.stopHotspot();
}
