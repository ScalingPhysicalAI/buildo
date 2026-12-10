// First-launch app tour: whether it has been seen, a way to start it again
// from Settings, and the on-screen elements it points at. A screen tags an
// element with ref={tourTarget("scan")}; the tour measures it to spotlight it.
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { View } from "react-native";

const DONE_KEY = "buildo.tour.done.v1";
const listeners = new Set<() => void>();

export type TourTargetName = "gadgets" | "scan" | "hotspot" | "preview" | "skills";
export interface TourRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export async function isTourDone(): Promise<boolean> {
  return (await AsyncStorage.getItem(DONE_KEY)) === "1";
}

export async function markTourDone(): Promise<void> {
  await AsyncStorage.setItem(DONE_KEY, "1");
}

/** Shows the tour again (Settings > App tour). */
export function restartTour(): void {
  listeners.forEach((l) => l());
}

export function onTourRestart(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const views = new Map<TourTargetName, View>();
const refs = new Map<TourTargetName, (v: View | null) => void>();

/** Stable ref callback that registers an element for the tour. */
export function tourTarget(name: TourTargetName): (v: View | null) => void {
  let ref = refs.get(name);
  if (!ref) {
    ref = (v) => {
      if (v) views.set(name, v);
      else views.delete(name);
    };
    refs.set(name, ref);
  }
  return ref;
}

function measureOnce(name: TourTargetName): Promise<TourRect | null> {
  const v = views.get(name);
  if (!v) return Promise.resolve(null);
  return new Promise((resolve) => v.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : null)));
}

/** Where the element is on screen, once its screen has opened and laid out (null after ~2.5 s). */
export async function measureTourTarget(name: TourTargetName): Promise<TourRect | null> {
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const rect = await measureOnce(name);
    // Wait for the tab switch to settle: two equal readings in a row.
    if (rect) {
      await new Promise((r) => setTimeout(r, 120));
      const again = await measureOnce(name);
      if (again && Math.abs(again.x - rect.x) < 1 && Math.abs(again.y - rect.y) < 1) return again;
    }
  }
  return null;
}
