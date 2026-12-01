// Section/Row used by the Debug screen's diagnostic panels, extracted out
// so the Skills recording screen can show the exact same "Live video"/"Live
// state" blocks -- not a re-typed copy that can drift, the same component.
import * as Clipboard from "expo-clipboard";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Card } from "./Card";
import type { SessionState } from "../lib/glasses/glasses-session";
import { colors, fonts, radii, spacing } from "../theme";

export const STATE_LABEL: Record<SessionState, string> = {
  idle: "Not started",
  connecting_ble: "Connecting over Bluetooth…",
  ble_ready: "Connected (Bluetooth only, idle)",
  ble_disconnected: "Disconnected (manual) -- press Connect BLE",
  starting_wifi: "Starting Wi-Fi…",
  recording: "Recording (Wi-Fi active)",
  testing: "Test session (live, unsaved)",
  stopping: "Stopping…",
};

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </Card>
  );
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text selectable style={styles.rowValue}>
        {value}
      </Text>
    </View>
  );
}

// Manually selecting a long, fast-scrolling log list to copy it (e.g. to
// paste into a bug report) was slow and error-prone enough on a phone that
// it produced visibly mangled/duplicated text more than once. `lines` is
// expected newest-first (how every screen's own log state already stores
// it, for the "slice(0, N)" cap on how many lines are kept) -- reversed
// here so the copied text reads oldest-to-newest, the order a human
// reading it back actually wants.
export function CopyLogsButton({ lines }: { lines: string[] }) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function onPress() {
    await Clipboard.setStringAsync([...lines].reverse().join("\n"));
    setCopied(true);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Pressable onPress={onPress} disabled={lines.length === 0} style={({ pressed }) => [styles.copyBtn, pressed && styles.copyBtnPressed, lines.length === 0 && styles.copyBtnDisabled]}>
      <Text style={styles.copyBtnText}>{copied ? "Copied!" : "Copy"}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: {
    marginBottom: spacing.md,
  },
  sectionTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 15,
    color: colors.textPrimary,
    marginBottom: 4,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  rowLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.textMuted,
  },
  rowValue: {
    flex: 1,
    textAlign: "right",
    fontFamily: fonts.technical,
    fontSize: 12,
    color: colors.textPrimary,
  },
  copyBtn: {
    alignSelf: "flex-end",
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radii.sm,
    backgroundColor: colors.backgroundAlt,
    marginBottom: spacing.sm,
  },
  copyBtnPressed: {
    opacity: 0.6,
  },
  copyBtnDisabled: {
    opacity: 0.4,
  },
  copyBtnText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.textPrimary,
  },
});
