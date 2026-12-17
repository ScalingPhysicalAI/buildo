import { BebasNeue_400Regular } from "@expo-google-fonts/bebas-neue";
import {
  Barlow_400Regular,
  Barlow_500Medium,
  Barlow_600SemiBold,
  Barlow_700Bold,
} from "@expo-google-fonts/barlow";
import { SpaceMono_400Regular } from "@expo-google-fonts/space-mono";
import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AlertHost } from "../components/AlertHost";
import { NotificationHost } from "../components/NotificationHost";
import { AuthProvider } from "../lib/auth-context";
import { DeviceProvider } from "../lib/device-context";
import { NotificationsProvider } from "../lib/notifications-context";
import { SessionsProvider } from "../lib/sessions-context";
import { SkillsProvider } from "../lib/skills-context";
import { ThemeProvider, useTheme } from "../lib/theme-context";

SplashScreen.preventAutoHideAsync().catch(() => {});

function AppStack() {
  const { colors, mode } = useTheme();

  return (
    <>
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="session/[id]" options={{ presentation: "modal" }} />
        <Stack.Screen name="skill/new" options={{ presentation: "modal" }} />
        <Stack.Screen name="skill/[slug]" options={{ presentation: "modal" }} />
        <Stack.Screen name="use-case/[key]" options={{ presentation: "modal" }} />
        {/* Open on top of whatever opened them (a tab or a skill); back returns there. */}
        <Stack.Screen name="glasses-stream" />
        <Stack.Screen name="hotspot-settings" />
        <Stack.Screen name="gadgets" />
        <Stack.Screen name="glasses-debug" />
        <Stack.Screen name="delete-account" />
      </Stack>
      <NotificationHost />
      <AlertHost />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    BebasNeue_400Regular,
    Barlow_400Regular,
    Barlow_500Medium,
    Barlow_600SemiBold,
    Barlow_700Bold,
    SpaceMono_400Regular,
  });

  useEffect(() => {
    if (fontsLoaded) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded]);

  if (!fontsLoaded) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <DeviceProvider>
            <SessionsProvider>
              <SkillsProvider>
                <NotificationsProvider>
                  <AppStack />
                </NotificationsProvider>
              </SkillsProvider>
            </SessionsProvider>
          </DeviceProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
