import { useMemo } from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { useTheme } from "../lib/theme-context";
import { fonts, type Colors } from "../theme";

const mark = require("../../assets/brand/looni-mark.png");

export function Logo({ tag = "trainer", size = 22 }: { tag?: string; size?: number }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  return (
    <View style={styles.row}>
      <Image source={mark} style={{ width: size * 1.3, height: size }} resizeMode="contain" />
      <Text style={[styles.wordmark, { fontSize: size }]}>LOONI</Text>
      <Text style={styles.tag}>/{tag}</Text>
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    wordmark: {
      fontFamily: fonts.display,
      color: colors.textPrimary,
      letterSpacing: 0.5,
    },
    tag: {
      fontFamily: fonts.technical,
      fontSize: 11,
      color: colors.sandDark,
    },
  });
