import { router } from "expo-router";
import { ChevronRight, LogOut, Moon, User as UserIcon, Video, Wifi } from "lucide-react-native";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Card } from "../../components/Card";
import { useAuth } from "../../lib/auth-context";
import { useTheme, type ThemePreference } from "../../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../../theme";

const THEME_OPTIONS: { pref: ThemePreference; label: string }[] = [
  { pref: "system", label: "System" },
  { pref: "light", label: "Light" },
  { pref: "dark", label: "Dark" },
];

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { user, logout } = useAuth();
  const { colors, preference, setPreference } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}
    >
      <Text style={styles.title}>Settings</Text>

      <Card style={styles.accountCard}>
        <View style={styles.accountIconWrap}>
          <UserIcon size={22} color={colors.sandDark} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.accountName}>{user?.name ?? "—"}</Text>
          <Text style={styles.accountEmail}>{user?.email ?? "—"}</Text>
        </View>
      </Card>

      <Pressable onPress={() => router.push("/hotspot-settings")}>
        <Card style={styles.row}>
          <View style={styles.rowIconWrap}>
            <Wifi size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>Hotspot settings</Text>
          <ChevronRight size={18} color={colors.textMuted} />
        </Card>
      </Pressable>

      <Pressable onPress={() => router.push("/glasses-stream")}>
        <Card style={styles.row}>
          <View style={styles.rowIconWrap}>
            <Video size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>Preview</Text>
          <ChevronRight size={18} color={colors.textMuted} />
        </Card>
      </Pressable>

      <Card style={styles.themeCard}>
        <View style={styles.themeHeaderRow}>
          <View style={styles.rowIconWrap}>
            <Moon size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>Theme</Text>
        </View>
        <View style={styles.themeOptionsRow}>
          {THEME_OPTIONS.map((opt) => {
            const active = preference === opt.pref;
            return (
              <Pressable key={opt.pref} onPress={() => setPreference(opt.pref)} style={[styles.themeChip, active && styles.themeChipActive]}>
                <Text style={[styles.themeChipText, active && styles.themeChipTextActive]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Pressable onPress={logout}>
        <Card style={styles.row}>
          <View style={styles.rowIconWrap}>
            <LogOut size={18} color={colors.error} />
          </View>
          <Text style={[styles.rowLabel, { color: colors.error }]}>Sign out</Text>
        </Card>
      </Pressable>
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    scroll: {
      padding: spacing.lg,
      paddingBottom: spacing.xxl,
      gap: spacing.sm,
    },
    title: {
      fontFamily: fonts.display,
      fontSize: 30,
      color: colors.textPrimary,
      marginBottom: spacing.md,
    },
    accountCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    accountIconWrap: {
      width: 46,
      height: 46,
      borderRadius: radii.pill,
      backgroundColor: colors.sandSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    accountName: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 16,
      color: colors.textPrimary,
    },
    accountEmail: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.textMuted,
      marginTop: 1,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    rowIconWrap: {
      width: 36,
      height: 36,
      borderRadius: radii.md,
      backgroundColor: colors.sandSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    rowLabel: {
      flex: 1,
      fontFamily: fonts.bodySemiBold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    themeCard: {
      gap: spacing.sm,
    },
    themeHeaderRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    themeOptionsRow: {
      flexDirection: "row",
      gap: spacing.xs,
    },
    themeChip: {
      flex: 1,
      alignItems: "center",
      paddingVertical: spacing.sm,
      borderRadius: radii.md,
      backgroundColor: colors.backgroundAlt,
    },
    themeChipActive: {
      backgroundColor: colors.accent,
    },
    themeChipText: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 13,
      color: colors.textMuted,
    },
    themeChipTextActive: {
      color: colors.black,
    },
  });
