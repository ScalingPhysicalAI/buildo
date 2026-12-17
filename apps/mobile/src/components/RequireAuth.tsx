import { Redirect } from "expo-router";
import type { ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";

import { useAuth } from "../lib/auth-context";
import { useTheme } from "../lib/theme-context";

/**
 * For signed-in screens that open on top of the tabs (outside the (app)
 * group, whose layout does this check for the tabs).
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const { colors } = useTheme();
  if (isLoading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.sandDark} size="large" />
      </View>
    );
  }
  if (!user) return <Redirect href="/login" />;
  return <>{children}</>;
}
