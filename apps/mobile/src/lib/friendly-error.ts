// Turns device / hotspot / Bluetooth errors into one short sentence a
// collector can act on. The full technical message still goes to the logs.
import { BlePermissionDeniedError, DeviceNotFoundError } from "./ble/nordic-uart-link";
import { TestUnsupportedError } from "./glasses/glasses-session";
import { HotspotLocationServicesDisabledError, HotspotPermissionDeniedError, HotspotStartFailedError, HotspotUnsupportedError } from "./glasses/hotspot";
import { ManualHotspotNotConfiguredError, ManualHotspotNotDetectedError, ManualHotspotUnsupportedError } from "./manual-hotspot";

/** `device` names the gadget in the sentence, e.g. "glasses" or "left glove". */
export function friendlyError(err: unknown, device = "device"): string {
  if (err instanceof ManualHotspotNotDetectedError) return "Please turn on your phone's hotspot.";
  if (err instanceof ManualHotspotNotConfiguredError) return "Please add your hotspot name and password in Settings.";
  if (err instanceof HotspotLocationServicesDisabledError) return "Please turn on Location.";
  if (err instanceof HotspotPermissionDeniedError) return "Please allow Location and Nearby devices.";
  if (err instanceof BlePermissionDeniedError) return "Please allow Bluetooth access.";
  if (err instanceof HotspotStartFailedError) return "Couldn't start the hotspot. Please try again.";
  if (err instanceof HotspotUnsupportedError || err instanceof ManualHotspotUnsupportedError) return "This phone isn't supported.";
  if (err instanceof TestUnsupportedError) return "Please update the glasses to use Preview.";
  if (err instanceof DeviceNotFoundError) return `Couldn't find the ${device}. Bring it closer.`;

  const m = err instanceof Error ? err.message : String(err);
  if (/join wi-?fi|say hello/i.test(m)) return `The ${device} couldn't join your hotspot. Check its name and password.`;
  if (/clock sync/i.test(m)) return "Wi-Fi is too busy. Please try again.";
  if (/from state|ble_ready|not connected/i.test(m)) return `Please connect the ${device} first.`;
  if (/no (ble )?ack|timed out|timeout/i.test(m)) return `The ${device} isn't responding. Please reconnect it.`;
  if (/rejected|refused/i.test(m)) return `The ${device} couldn't start. Please try again.`;
  if (/bluetooth/i.test(m) && /off|powered/i.test(m)) return "Please turn on Bluetooth.";
  if (/cancel/i.test(m)) return "Cancelled.";
  return `Something went wrong with the ${device}. Please try again.`;
}
