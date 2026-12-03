import { NativeModule, requireNativeModule } from "expo";

import type { LocalHotspotReservation } from "./LocalHotspot.types";

declare class LocalHotspotModule extends NativeModule<{}> {
  startHotspot(): Promise<LocalHotspotReservation>;
  stopHotspot(): Promise<void>;
  isSupported(): boolean;
  isLocationEnabled(): boolean;
  // null means no AP-looking interface is currently up -- see the native
  // side's own comment (manual-hotspot.ts's "not detected yet" case).
  detectApGatewayIp(): Promise<string | null>;
}

export default requireNativeModule<LocalHotspotModule>("LocalHotspot");
