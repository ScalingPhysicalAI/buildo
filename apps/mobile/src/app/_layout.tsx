import { BebasNeue_400Regular } from "@expo-google-fonts/bebas-neue";
import {
  Barlow_400Regular,
  Barlow_500Medium,
  Barlow_600SemiBold,
  Barlow_700Bold,
} from "@expo-google-fonts/barlow";
import { SpaceMono_400Regular } from "@expo-google-fonts/space-mono";
import { useFonts } from "expo-font";
import { router, Stack } from "expo-router";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AlertHost } from "../components/AlertHost";
import { AuthProvider } from "../lib/auth-context";
import { DeviceProvider } from "../lib/device-context";
import { SessionsProvider } from "../lib/sessions-context";
import { SkillsProvider } from "../lib/skills-context";
import { ThemeProvider, useTheme } from "../lib/theme-context";

SplashScreen.preventAutoHideAsync().catch(() => {});

// Tapping a dashboard notification ("new skills to train") opens the Train tab.
function useOpenTrainOnNotificationTap() {
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!response) return;
    const type = response.notification.request.content.data?.type;
    if (type === "skill" || type === "announcement") router.push("/(app)/train");
  }, [response]);
}

function AppStack() {
  const { colors, mode } = useTheme();
  useOpenTrainOnNotificationTap();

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
      </Stack>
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
                <AppStack />
              </SkillsProvider>
            </SessionsProvider>
          </DeviceProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
