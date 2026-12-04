import { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";

type Variant = "primary" | "secondary" | "danger" | "ghost" | "cream";

export function Button({
  label,
  onPress,
  variant = "primary",
  disabled,
  loading,
  icon,
  style,
}: {
  label: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const variantStyles = useMemo(() => makeVariantStyles(colors), [colors]);
  const labelStyles = useMemo(() => makeLabelStyles(colors), [colors]);
  const isDisabled = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.base,
        variantStyles[variant],
        isDisabled && styles.disabled,
        pressed && !isDisabled && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === "primary" || variant === "danger" ? colors.black : colors.sandDark} />
      ) : (
        <>
          {icon}
          <Text style={[styles.label, labelStyles[variant], icon ? { marginLeft: spacing.sm } : null]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    base: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      paddingVertical: 16,
      paddingHorizontal: spacing.lg,
      borderRadius: radii.pill,
      minHeight: 54,
    },
    pressed: {
      transform: [{ scale: 0.98 }],
      opacity: 0.9,
    },
    disabled: {
      opacity: 0.5,
    },
    label: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 16,
      letterSpacing: 0.2,
      textAlign: "center",
    },
  });

// Primary CTAs use the brand gold accent (dark text on it reads clean in
// both themes, unlike the old flat colors.black fill which went invisible
// once dark mode made "ink" colors light).
const makeVariantStyles = (colors: Colors) =>
  StyleSheet.create({
    primary: {
      backgroundColor: colors.accent,
    },
    secondary: {
      backgroundColor: colors.surface,
      borderWidth: 1.5,
      borderColor: colors.borderStrong,
    },
    danger: {
      backgroundColor: colors.error,
    },
    ghost: {
      backgroundColor: "transparent",
    },
    cream: {
      backgroundColor: colors.skin,
      borderWidth: 1,
      borderColor: colors.skinBorder,
    },
  });

const makeLabelStyles = (colors: Colors) =>
  StyleSheet.create({
    primary: { color: colors.black },
    secondary: { color: colors.textPrimary },
    danger: { color: colors.white },
    ghost: { color: colors.sandDark },
    cream: { color: colors.black },
  });
