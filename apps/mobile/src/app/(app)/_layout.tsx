import { Glasses, GraduationCap, Settings as SettingsIcon } from "lucide-react-native";
import { Redirect, Tabs } from "expo-router";
import { ActivityIndicator, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppTour } from "../../components/AppTour";
import { useAuth } from "../../lib/auth-context";
import { useTheme } from "../../lib/theme-context";
import { fonts } from "../../theme";

export default function AppLayout() {
  const { user, isLoading } = useAuth();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  if (isLoading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.sandDark} size="large" />
      </View>
    );
  }

  if (!user) return <Redirect href="/login" />;

  return (
    <View style={{ flex: 1 }}>
      {/* Back (Android button or swipe) goes to the tab you were on before, not always to Skills.
          Screens opened from a tab (Preview, Hotspot, ...) live in the root stack, not here. */}
      <Tabs
        initialRouteName="train"
        backBehavior="history"
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarStyle: {
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
            height: 60 + insets.bottom,
            paddingTop: 8,
            paddingBottom: insets.bottom + 6,
          },
          tabBarLabelStyle: {
            fontFamily: fonts.bodyMedium,
            fontSize: 12,
          },
        }}
      >
        <Tabs.Screen
          name="train"
          options={{ title: "Skills", tabBarIcon: ({ color, size }) => <GraduationCap color={color} size={size} /> }}
        />
        <Tabs.Screen
          name="pair"
          options={{ title: "Gadgets", tabBarIcon: ({ color, size }) => <Glasses color={color} size={size} /> }}
        />
        <Tabs.Screen
          name="settings"
          options={{ title: "Settings", tabBarIcon: ({ color, size }) => <SettingsIcon color={color} size={size} /> }}
        />
      </Tabs>
      <AppTour />
    </View>
  );
}
