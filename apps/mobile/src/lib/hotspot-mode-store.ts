// Which hotspot implementation acquireHotspot()/releaseHotspot() (in
// shared-hotspot.ts) should use, plus the manually-entered credentials the
// "manual" mode needs -- Android gives no API to read a regular Hotspot's
// own SSID/password the way LocalOnlyHotspot hands them back, so the user
// types them in once (hotspot-settings.tsx) and they're kept here. Same
// plain-AsyncStorage pattern as every other local preference in this app
// (glove-calibration-store.ts, glasses/wifi-credential-store.ts) -- fine
// for a bench-testing tool, not a secure credential store.
import AsyncStorage from "@react-native-async-storage/async-storage";

export type HotspotMode = "local-only" | "manual";

const MODE_KEY = "buildo.hotspot.mode";
const SSID_KEY = "buildo.hotspot.manual.ssid";
const PASSWORD_KEY = "buildo.hotspot.manual.password";

export async function getHotspotMode(): Promise<HotspotMode> {
  const raw = await AsyncStorage.getItem(MODE_KEY);
  // The phone's own hotspot is the default; the app-made one is opt-in.
  return raw === "local-only" ? "local-only" : "manual";
}

export async function setHotspotMode(mode: HotspotMode): Promise<void> {
  await AsyncStorage.setItem(MODE_KEY, mode);
}

export interface SavedManualHotspot {
  ssid: string;
  password: string;
}

export async function getSavedManualHotspot(): Promise<SavedManualHotspot | null> {
  const [ssid, password] = await Promise.all([AsyncStorage.getItem(SSID_KEY), AsyncStorage.getItem(PASSWORD_KEY)]);
  if (!ssid || !password) return null;
  return { ssid, password };
}

export async function saveManualHotspot(ssid: string, password: string): Promise<void> {
  await Promise.all([AsyncStorage.setItem(SSID_KEY, ssid), AsyncStorage.setItem(PASSWORD_KEY, password)]);
}
