import { router } from "expo-router";
import { ChevronRight, Compass, LogOut, Moon, Trash2, User as UserIcon, Video, Wifi } from "lucide-react-native";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Card } from "../../components/Card";
import { Alert } from "../../lib/alert";
import { restartTour, tourTarget } from "../../lib/app-tour";
import { useAuth } from "../../lib/auth-context";
import { listSavedRecordings } from "../../lib/glasses/episode-storage";
import { useTheme, type ThemePreference } from "../../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../../theme";

const THEME_OPTIONS: { pref: ThemePreference; label: string }[] = [
  { pref: "system", label: "System" },
  { pref: "light", label: "Light" },
  { pref: "dark", label: "Dark" },
];

/** Recordings not uploaded yet stay on the phone, but only this account will see them. */
function notUploadedWarning(): string | undefined {
  let n = 0;
  try {
    n = listSavedRecordings().length;
  } catch {
    return undefined;
  }
  if (!n) return undefined;
  return `${n} recording${n === 1 ? " hasn't" : "s haven't"} been uploaded yet. ${n === 1 ? "It stays" : "They stay"} on this phone, but only you can see and upload ${n === 1 ? "it" : "them"}, after you sign in again.`;
}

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

      <Card style={styles.group}>
        <Pressable ref={tourTarget("hotspot")} collapsable={false} onPress={() => router.push("/hotspot-settings")} style={styles.groupRow} accessibilityRole="button">
          <View style={styles.rowIconWrap}>
            <Wifi size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>Hotspot</Text>
          <ChevronRight size={18} color={colors.textMuted} />
        </Pressable>
        <View style={styles.divider} />
        <Pressable ref={tourTarget("preview")} collapsable={false} onPress={() => router.push("/glasses-stream")} style={styles.groupRow} accessibilityRole="button">
          <View style={styles.rowIconWrap}>
            <Video size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>Preview</Text>
          <ChevronRight size={18} color={colors.textMuted} />
        </Pressable>
        <View style={styles.divider} />
        <Pressable onPress={restartTour} style={styles.groupRow} accessibilityRole="button">
          <View style={styles.rowIconWrap}>
            <Compass size={18} color={colors.sandDark} />
          </View>
          <Text style={styles.rowLabel}>App tour</Text>
          <ChevronRight size={18} color={colors.textMuted} />
        </Pressable>
      </Card>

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
              <Pressable
                key={opt.pref}
                onPress={() => setPreference(opt.pref)}
                style={[styles.themeChip, active && styles.themeChipActive]}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.themeChipText, active && styles.themeChipTextActive]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Pressable
        accessibilityRole="button"
        onPress={() =>
          Alert.alert("Sign out?", notUploadedWarning(), [
            { text: "Cancel", style: "cancel" },
            { text: "Sign out", style: "destructive", onPress: logout },
          ])
        }
      >
        <Card style={styles.row}>
          <View style={styles.rowIconWrap}>
            <LogOut size={18} color={colors.error} />
          </View>
          <Text style={[styles.rowLabel, { color: colors.error }]}>Sign out</Text>
        </Card>
      </Pressable>

      <Pressable accessibilityRole="button" onPress={() => router.push("/delete-account")}>
        <Card style={styles.row}>
          <View style={styles.rowIconWrap}>
            <Trash2 size={18} color={colors.error} />
          </View>
          <Text style={[styles.rowLabel, { color: colors.error }]}>Delete account</Text>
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
      gap: 12,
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
    group: {
      padding: 0,
      overflow: "hidden",
    },
    groupRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      minHeight: 56,
      paddingHorizontal: spacing.md,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.borderStrong,
      marginLeft: spacing.md + 36 + spacing.sm,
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
      paddingVertical: 12,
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
