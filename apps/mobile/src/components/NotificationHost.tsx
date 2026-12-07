// The bell (top right of the main tabs), its panel, and the pop-up banner
// shown over any screen. See lib/notifications-context.tsx.
import { usePathname } from "expo-router";
import { Bell, CheckCircle2, Glasses, RefreshCcw, Upload, X, XCircle } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useNotifications, type AppNote } from "../lib/notifications-context";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";

// The bell only sits on the main tab screens; other screens have their own top-right controls.
const BELL_ROUTES = new Set(["/train", "/pair", "/settings", "/"]);

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

function NoteIcon({ n, colors }: { n: AppNote; colors: Colors }) {
  if (n.state === "done") return <CheckCircle2 size={18} color={colors.success} />;
  if (n.state === "error") return <XCircle size={18} color={colors.recording} />;
  if (n.kind === "upload") return <Upload size={18} color={colors.accent} />;
  if (n.kind === "device") return <Glasses size={18} color={colors.recording} />;
  return <RefreshCcw size={18} color={colors.sandDark} />;
}

function NoteRow({ n, styles, colors, onAction }: { n: AppNote; styles: ReturnType<typeof makeStyles>; colors: Colors; onAction?: () => void }) {
  return (
    <View style={styles.row}>
      <NoteIcon n={n} colors={colors} />
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{n.title}</Text>
        {n.body ? <Text style={styles.rowBody}>{n.body}</Text> : null}
        {n.state === "active" && typeof n.progress === "number" && (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(2, Math.round(n.progress * 100))}%` }]} />
          </View>
        )}
        <Text style={styles.rowTime}>
          {n.state === "active" && typeof n.progress === "number" ? `${Math.floor(n.progress * 100)}% · ` : ""}
          {ago(n.createdAt)}
        </Text>
      </View>
      {n.action && (
        <Pressable
          style={styles.action}
          onPress={() => {
            n.action!.run();
            onAction?.();
          }}
        >
          <Text style={styles.actionText}>{n.action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function NotificationHost() {
  const { notes, unread, banner, dismissBanner, markAllRead, clear } = useNotifications();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  const active = notes.filter((n) => n.state === "active").length;

  return (
    <>
      {BELL_ROUTES.has(pathname) && (
        <Pressable
          style={[styles.bell, { top: insets.top + spacing.sm }]}
          hitSlop={10}
          onPress={() => {
            setOpen(true);
            markAllRead();
          }}
        >
          <Bell size={20} color={colors.textPrimary} />
          {(unread > 0 || active > 0) && (
            <View style={[styles.badge, active > 0 && unread === 0 && { backgroundColor: colors.accent }]}>
              <Text style={styles.badgeText}>{unread || active}</Text>
            </View>
          )}
        </Pressable>
      )}

      {banner && !open && (
        <View style={[styles.banner, { top: insets.top + spacing.sm }]} pointerEvents="box-none">
          <View style={styles.bannerCard}>
            <View style={{ flex: 1 }}>
              <NoteRow n={banner} styles={styles} colors={colors} onAction={dismissBanner} />
            </View>
            <Pressable onPress={dismissBanner} hitSlop={10}>
              <X size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>
      )}

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.scrim} onPress={() => setOpen(false)}>
          <Pressable style={[styles.panel, { marginTop: insets.top + spacing.xl }]} onPress={() => undefined}>
            <View style={styles.panelHeader}>
              <Text style={styles.panelTitle}>Notifications</Text>
              <Pressable onPress={clear} hitSlop={8}>
                <Text style={styles.clear}>Clear</Text>
              </Pressable>
              <Pressable onPress={() => setOpen(false)} hitSlop={8}>
                <X size={18} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 460 }}>
              {notes.length === 0 ? (
                <Text style={styles.empty}>Nothing yet. Uploads, device alerts and review requests show up here.</Text>
              ) : (
                notes.map((n) => <NoteRow key={n.id} n={n} styles={styles} colors={colors} onAction={() => setOpen(false)} />)
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    bell: {
      position: "absolute",
      right: spacing.lg,
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      zIndex: 50,
    },
    badge: {
      position: "absolute",
      top: -4,
      right: -4,
      minWidth: 18,
      height: 18,
      borderRadius: 9,
      paddingHorizontal: 4,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.recording,
    },
    badgeText: { fontFamily: fonts.bodySemiBold, fontSize: 11, color: colors.white },
    banner: { position: "absolute", left: spacing.md, right: spacing.md, zIndex: 100 },
    bannerCard: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: spacing.sm,
      backgroundColor: colors.surface,
      borderRadius: radii.lg,
      borderWidth: 1,
      borderColor: colors.border,
      paddingRight: spacing.sm,
      paddingTop: spacing.sm,
      shadowColor: "#000",
      shadowOpacity: 0.2,
      shadowRadius: 12,
      elevation: 8,
    },
    scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", paddingHorizontal: spacing.md },
    panel: { backgroundColor: colors.background, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
    panelHeader: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
    panelTitle: { flex: 1, fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.textPrimary },
    clear: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.textMuted },
    empty: { padding: spacing.lg, fontFamily: fonts.body, fontSize: 14, color: colors.textMuted },
    row: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, padding: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    rowTitle: { fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.textPrimary },
    rowBody: { fontFamily: fonts.body, fontSize: 13, color: colors.textMuted, marginTop: 2 },
    rowTime: { fontFamily: fonts.technical, fontSize: 11, color: colors.textMuted, marginTop: 4 },
    track: { height: 6, borderRadius: 3, backgroundColor: colors.border, marginTop: 6, overflow: "hidden" },
    fill: { height: 6, borderRadius: 3, backgroundColor: colors.accent },
    action: { borderRadius: radii.pill, borderWidth: 1, borderColor: colors.accent, paddingVertical: 6, paddingHorizontal: spacing.sm, alignSelf: "center" },
    actionText: { fontFamily: fonts.bodySemiBold, fontSize: 12, color: colors.accent },
  });
