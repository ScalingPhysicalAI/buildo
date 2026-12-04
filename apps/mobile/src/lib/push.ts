// Push notifications from the Looni Dashboard (e.g. "new skills to train").
// After sign-in the app asks for notification permission once, gets this
// install's Expo push token and registers it with the portal; on sign-out it
// unregisters, so a shared phone stops getting the previous user's messages.
//
// Android delivery needs Firebase (google-services.json in this folder +
// the FCM key uploaded to EAS). Without it, getting a token fails; that's
// caught and logged, and nothing else in the app is affected.
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { request } from "./api";

let registeredToken: string | null = null;

// Show notifications as a banner even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function registerForPush(): Promise<void> {
  try {
    if (!Device.isDevice || (Platform.OS !== "android" && Platform.OS !== "ios")) return;
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "Looni",
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== "granted") return;

    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await request("/api/push/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    registeredToken = token;
  } catch (err) {
    console.warn("[push] registration skipped:", err);
  }
}

export async function unregisterPush(): Promise<void> {
  const token = registeredToken;
  registeredToken = null;
  if (!token) return;
  await request(`/api/push/register?token=${encodeURIComponent(token)}`, { method: "DELETE" }).catch(() => undefined);
}
