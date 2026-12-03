import { Redirect } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useAuth } from "../lib/auth-context";
import { useTheme } from "../lib/theme-context";
import type { Colors } from "../theme";

export default function Index() {
  const { user, isLoading } = useAuth();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  if (isLoading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.sandDark} size="large" />
      </View>
    );
  }

  return <Redirect href={user ? "/train" : "/signup"} />;
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    center: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.background,
    },
  });
