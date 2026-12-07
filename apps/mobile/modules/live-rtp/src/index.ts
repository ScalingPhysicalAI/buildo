// Native live video for the glasses (Android): UDP receive, RTP/JPEG
// rebuild and drawing happen off the JS thread. Optional: a build without
// this module (or iOS) gets `null` and the app uses its JS path instead.
import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import type { ViewProps } from "react-native";

type EventSubscription = { remove: () => void };

type Events = {
  onPackets: (e: { port: number; data: string; count: number }) => void;
  onFrame: (e: { port: number; jpeg: string; rtpTimestamp: number; receivedAt: number }) => void;
  onStats: (e: { port: number; packets: number; frames: number; incomplete: number }) => void;
  onError: (e: { port: number; message: string }) => void;
};

interface LiveRtpNative {
  open(port: number, emitRaw: boolean, emitFrames: boolean): void;
  setSetupSsrc(port: number, ssrc: number | null): void;
  close(port: number): void;
  addListener<K extends keyof Events>(event: K, listener: Events[K]): EventSubscription;
}

export const LiveRtp = requireOptionalNativeModule<LiveRtpNative>("LiveRtp");

let view: ComponentType<ViewProps & { port: number }> | null = null;
/** The native view drawing a port's live frames (null without the module). */
export function liveVideoView(): ComponentType<ViewProps & { port: number }> | null {
  if (!LiveRtp) return null;
  view ??= requireNativeView<ViewProps & { port: number }>("LiveRtp");
  return view;
}
