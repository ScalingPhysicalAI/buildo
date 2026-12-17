// Switches glasses/gloves Wi-Fi between the app's own auto-generated
// LocalOnlyHotspot and the user's phone's regular Hotspot/tethering --
// see shared-hotspot.ts for why: Android's LocalOnlyHotspot API has shown
// real connectivity problems (TCP sends stalling multi-seconds under it)
// that the same hardware doesn't hit on a regular AP. No third-party app
// can turn the regular Hotspot on or read its SSID/password, so this
// screen is just where the user enters those by hand, once.
import { useCallback, useMemo, useState } from "react";
import { useFocusEffect } from "expo-router";
import { Check, ChevronLeft, Eye, EyeOff } from "lucide-react-native";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { TextField } from "../components/TextField";
import LocalHotspot from "../../modules/local-hotspot/src/LocalHotspotModule";
import { Alert } from "../lib/alert";
import { getHotspotMode, getSavedManualHotspot, saveManualHotspot, setHotspotMode, type HotspotMode } from "../lib/hotspot-mode-store";
import { openHotspotSettings } from "../lib/manual-hotspot";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";
import { RequireAuth } from "../components/RequireAuth";
import { goBack } from "../lib/navigation";

type DetectState = "idle" | "checking" | "found" | "not-found";

function HotspotSettingsScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [mode, setMode] = useState<HotspotMode>("manual");
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [saved, setSaved] = useState(false);
  const [detectState, setDetectState] = useState<DetectState>("idle");

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        const [savedMode, savedCreds] = await Promise.all([getHotspotMode(), getSavedManualHotspot()]);
        if (cancelled) return;
        setMode(savedMode);
        if (savedCreds) {
          setSsid(savedCreds.ssid);
          setPassword(savedCreds.password);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [])
  );

  async function onToggleMode(useManual: boolean) {
    const next: HotspotMode = useManual ? "manual" : "local-only";
    setMode(next);
    await setHotspotMode(next);
    if (useManual) {
      // Guide right away rather than silently flipping the setting and
      // leaving the user to discover later (at session-start time) that
      // nothing's actually joined yet. Can't auto-fill the SSID/password
      // here -- see openHotspotSettings()'s own comment for why -- so
      // this is the achievable half: get them straight to the one screen
      // they need, and remind them the fields below still need typing.
      Alert.alert(
        "Turn on your hotspot",
        "Then enter its name and password here.",
        [
          { text: "Not now", style: "cancel" },
          { text: "Open Settings", onPress: openHotspotSettings },
        ]
      );
    }
  }

  async function onSave() {
    await saveManualHotspot(ssid.trim(), password);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  async function onCheckNow() {
    setDetectState("checking");
    try {
      const ip = await LocalHotspot.detectApGatewayIp();
      setDetectState(ip ? "found" : "not-found");
    } catch {
      setDetectState("not-found");
    }
  }

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}>
      <Pressable onPress={() => goBack("/settings")} style={styles.backBtn} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
        <ChevronLeft size={22} color={colors.textPrimary} />
      </Pressable>
      <Text style={styles.title}>Hotspot</Text>
      <Text style={styles.subtitle}>Your gadgets connect to your phone through its hotspot.</Text>

      <Card style={styles.section}>
        <View style={styles.toggleRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.toggleLabel}>Use phone&apos;s hotspot</Text>
            <Text style={styles.toggleDetail}>{mode === "manual" ? "Recommended" : "Off: the app makes its own hotspot"}</Text>
          </View>
          <Switch
            value={mode === "manual"}
            onValueChange={onToggleMode}
            trackColor={{ true: colors.sandDark, false: colors.border }}
          />
        </View>
      </Card>

      {mode === "manual" ? (
        <Card style={styles.section}>
          <Text style={styles.sectionTitle}>Hotspot details</Text>
          <Text style={styles.helpText}>Same name and password as in your phone&apos;s settings.</Text>

          <TextField label="Hotspot name" value={ssid} onChangeText={setSsid} autoCapitalize="none" autoCorrect={false} placeholder="e.g. Pixel_1234" />
          <TextField
            label="Password"
            value={password}
            onChangeText={setPassword}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!passwordVisible}
            placeholder="Hotspot password"
            rightElement={
              <Pressable onPress={() => setPasswordVisible((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityLabel={passwordVisible ? "Hide password" : "Show password"}>
                {passwordVisible ? (
                  <EyeOff size={18} color={colors.textMuted} />
                ) : (
                  <Eye size={18} color={colors.textMuted} />
                )}
              </Pressable>
            }
          />

          <Button label={saved ? "Saved" : "Save"} onPress={onSave} disabled={ssid.trim().length === 0 || password.length === 0} />
        </Card>
      ) : null}

      <Card style={styles.section}>
        <Text style={styles.sectionTitle}>Is it on?</Text>
        <Button
          label={detectState === "checking" ? "Checking…" : "Check"}
          variant="secondary"
          loading={detectState === "checking"}
          onPress={onCheckNow}
        />
        {detectState === "found" ? <View style={styles.detectRow}>
            <Check size={16} color={colors.success} />
            <Text style={styles.detectFound}>Hotspot is on</Text>
          </View> : null}
        {detectState === "not-found" ? (
          <>
            <Text style={styles.detectNotFound}>Hotspot is off. Please turn it on.</Text>
            <Button label="Open settings" variant="secondary" onPress={openHotspotSettings} style={styles.openSettingsBtn} />
          </>
        ) : null}
      </Card>
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  backBtn: {
    alignSelf: "flex-start",
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    marginBottom: spacing.md,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 28,
    color: colors.textPrimary,
  },
  subtitle: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textMuted,
    marginTop: spacing.xs,
    marginBottom: spacing.lg,
    lineHeight: 18,
  },
  section: {
    marginBottom: spacing.md,
  },
  sectionTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 15,
    color: colors.textPrimary,
    marginBottom: 4,
  },
  helpText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    marginBottom: spacing.md,
    lineHeight: 16,
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  toggleLabel: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 14,
    color: colors.textPrimary,
  },
  toggleDetail: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 2,
    lineHeight: 16,
  },
  detectRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: spacing.sm,
  },
  detectFound: {
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    color: colors.success,
  },
  detectNotFound: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.error,
    marginTop: spacing.sm,
  },
  openSettingsBtn: {
    marginTop: spacing.sm,
  },
});

// Opens on top of whatever screen opened it (root stack, not a tab), so back
// returns there: Settings, a skill, ...
export default function HotspotSettingsScreenRoute() {
  return (
    <RequireAuth>
      <HotspotSettingsScreen />
    </RequireAuth>
  );
}
