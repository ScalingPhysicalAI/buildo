// Persists a glove's two-step hand calibration (rest pose + each IMU's own
// mounting heading) locally, keyed by side -- same local-preference pattern
// as wifi-credential-store.ts, loaded back in on the next mount so the
// ~15s two-step dance doesn't have to be repeated on every new Start test.
// Exact same lifetime as the reference dashboard's own calibration storage
// (dashboard.html's store.get/set("glove3d.calib.<side>.v1")): valid across
// BLE reconnects and app restarts as long as the physical glove hasn't
// actually rebooted since -- GloveHandView's rotations() compares the
// `boot` saved here against the live packet's own bootId and requires a
// fresh calibration the moment they differ, same as the dashboard.
import AsyncStorage from "@react-native-async-storage/async-storage";

import type { GloveSide } from "./protocol";

const KEY_PREFIX = "buildo.glove.calibration.";

// Mirrors GloveHandView's own (private) Calibration shape exactly,
// including `boot` -- see this file's header comment for why that's kept,
// not dropped.
export interface StoredGloveCalibration {
  boot: number;
  rest: ([number, number, number, number] | null)[]; // length 12, [w,x,y,z]
  yaw: (number | null)[]; // length 12, radians
  fsrBaseline: [number, number, number, number, number, number][]; // length 5, full 6-channel reading per finger
}

export async function getSavedGloveCalibration(side: GloveSide): Promise<StoredGloveCalibration | null> {
  const raw = await AsyncStorage.getItem(KEY_PREFIX + side);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredGloveCalibration;
    if (typeof parsed.boot !== "number" || !Array.isArray(parsed.rest) || !Array.isArray(parsed.yaw) || !Array.isArray(parsed.fsrBaseline)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function saveGloveCalibration(side: GloveSide, calibration: StoredGloveCalibration): Promise<void> {
  await AsyncStorage.setItem(KEY_PREFIX + side, JSON.stringify(calibration));
}

export async function clearGloveCalibration(side: GloveSide): Promise<void> {
  await AsyncStorage.removeItem(KEY_PREFIX + side);
}
