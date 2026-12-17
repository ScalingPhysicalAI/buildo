import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { Bluetooth, ChevronDown, ChevronLeft, ChevronRight, Glasses, Hand, Battery, Plug, X } from "lucide-react-native";
import { ActivityIndicator, Animated, Easing, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "./Button";
import { Card } from "./Card";
import { StatusPill } from "./StatusPill";
import { Alert } from "../lib/alert";
import { gloveSideFromName, isLikelyGlasses, isLikelyGlove, type Device } from "../lib/ble/nordic-uart-link";
import {
  BleState,
  enableBluetooth,
  getBleState,
  isLocationEnabled,
  openBluetoothSettings,
  openLocationSettings,
  waitForBluetoothOn,
} from "../lib/ble/radio-status";
import { useDevices, type ConnectionStatus } from "../lib/device-context";
import { friendlyError } from "../lib/friendly-error";
import { tourTarget } from "../lib/app-tour";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";

const SCAN_DURATION_MS = 15000;

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connected: "Connected",
  connecting: "Connecting…",
  disconnected: "Not connected",
};

function PulsingIcon({ active, children }: { active: boolean; children: React.ReactNode }) {
  // Lazy useState initializer, not a ref read during render (react-hooks/refs).
  const [pulse] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!active) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.15, duration: 550, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 550, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [active, pulse]);

  return <Animated.View style={{ transform: [{ scale: pulse }] }}>{children}</Animated.View>;
}

function DeviceRow({
  icon,
  name,
  status,
  battery,
  error,
  onConnect,
  onDisconnect,
}: {
  icon: React.ReactNode;
  name: string;
  status: ConnectionStatus;
  battery?: number | null;
  error?: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const { colors, mode } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const confirmDisconnect = () =>
    Alert.alert(`Disconnect ${name}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect", style: "destructive", onPress: onDisconnect },
    ]);
  return (
    <Pressable
      onPress={status === "disconnected" ? onConnect : undefined}
      disabled={status !== "disconnected"}
      accessibilityRole="button"
      accessibilityLabel={status === "disconnected" ? `Connect ${name}` : name}
      accessibilityState={{ busy: status === "connecting" }}
    >
      <Card style={styles.deviceCard}>
        <View style={styles.deviceTop}>
          <View style={[styles.iconWrap, status === "connected" && styles.iconWrapConnected]}>
            <PulsingIcon active={status === "connecting"}>{icon}</PulsingIcon>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.deviceName} numberOfLines={2}>
              {name}
            </Text>
            <View style={styles.statusRow}>
              <StatusPill
                label={STATUS_LABEL[status]}
                tone={status === "connected" ? "success" : status === "connecting" ? "warning" : "neutral"}
              />
              {status === "connected" && battery != null ? (
                <View style={styles.batteryInline}>
                  <Battery size={12} color={colors.textMuted} />
                  <Text style={styles.batteryText}>{battery}%</Text>
                </View>
              ) : null}
            </View>
          </View>

          {status === "connected" ? (
            <Pressable onPress={confirmDisconnect} style={styles.disconnectBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Disconnect ${name}`}>
              <X size={16} color={colors.textMuted} />
            </Pressable>
          ) : (
            <Pressable
              onPress={onConnect}
              disabled={status === "connecting"}
              style={[
                styles.connectBtn,
                mode === "light" && styles.connectBtnLight,
                status === "connecting" && styles.connectBtnBusy,
              ]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Connect ${name}`}
            >
              {status === "connecting" ? (
                <ActivityIndicator size="small" color={colors.textMuted} />
              ) : (
                <Plug size={18} color={mode === "light" ? colors.sandDark : colors.black} />
              )}
            </Pressable>
          )}
        </View>

        {error ? <Text style={styles.connectErrorText}>{error}</Text> : null}
      </Card>
    </Pressable>
  );
}

/**
 * The Gadgets screen: the "Gadgets" tab, and the same screen opened on top of
 * another one (e.g. "Connect" on a skill, /gadgets) with `onBack`, which adds a
 * back button. Only the tab registers the app tour's targets: the tour points
 * at the tab, and a second copy unmounting would remove the tab's targets.
 */
export function GadgetsScreen({ onBack }: { onBack?: () => void } = {}) {
  const tab = !onBack;
  const devices = useDevices();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [scanOpen, setScanOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scannedDevices, setScannedDevices] = useState<Map<string, Device>>(new Map());
  const [bleConnecting, setBleConnecting] = useState<string | null>(null);
  const [bleScanError, setBleScanError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;

      async function checkRadios() {
        const bleState = await getBleState();
        if (cancelled) return;
        if (bleState !== BleState.PoweredOn) {
          Alert.alert("Turn on Bluetooth", "Needed to connect your gadgets.", [
            { text: "Not now", style: "cancel" },
            {
              text: Platform.OS === "android" ? "Turn on" : "Open Settings",
              onPress: () => {
                if (Platform.OS === "android") {
                  // enableBluetooth()'s own resolve/reject can't be trusted
                  // on Android 12+ -- see its comment in radio-status.ts.
                  // Swallow it and check what actually happened instead:
                  // waitForBluetoothOn() watches the real adapter state,
                  // so this reacts to what the user does in the system
                  // dialog that just popped, rather than to a promise that
                  // settles before they've even seen it. Only falls back
                  // to Settings if it's genuinely still off after waiting.
                  enableBluetooth().catch(() => undefined);
                  waitForBluetoothOn().then((turnedOn) => {
                    if (cancelled) return;
                    if (turnedOn) {
                      checkRadios(); // chain straight into the location check
                    } else {
                      openBluetoothSettings();
                    }
                  });
                } else {
                  Linking.openSettings().catch(() => undefined);
                }
              },
            },
          ]);
          return; // one prompt at a time -- location gets its turn next focus
        }

        const locationOn = await isLocationEnabled();
        if (cancelled || locationOn) return;
        Alert.alert(
          "Turn on Location",
          "Needed to find your gadgets.",
          [
            { text: "Not now", style: "cancel" },
            { text: "Open Settings", onPress: openLocationSettings },
          ]
        );
      }

      checkRadios();
      return () => {
        cancelled = true;
      };
    }, [])
  );

  function stopScanTimer() {
    if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    scanTimerRef.current = null;
  }

  function onStopScan() {
    stopScanTimer();
    devices.glassesSession.link.stopBleScan();
    setScanning(false);
  }

  async function onStartScan() {
    setSearched(true);
    setBleScanError(null);
    setScannedDevices(new Map());
    setScanning(true);
    try {
      await devices.glassesSession.link.startBleScan((device) => {
        setScannedDevices((prev) => {
          const existing = prev.get(device.id);
          if (existing && (existing.rssi ?? -999) >= (device.rssi ?? -999)) return prev;
          return new Map(prev).set(device.id, device);
        });
      });
    } catch (err) {
      setBleScanError(friendlyError(err));
      setScanning(false);
      return;
    }
    stopScanTimer();
    scanTimerRef.current = setTimeout(onStopScan, SCAN_DURATION_MS);
  }

  // The scan itself is unfiltered (startBleScan() above lists every nearby
  // BLE device, not just glasses/gloves) -- BLE doesn't care what kind of
  // peripheral it connects to, so without this the app used to always
  // connect whatever you picked as if it were the glasses, even a glove
  // selected from this exact list, silently "connecting" the wrong device
  // and leaving the real target untouched.
  async function onConnectScannedDevice(device: Device) {
    setBleScanError(null);
    onStopScan();
    setBleConnecting(device.id);
    try {
      if (isLikelyGlasses(device)) {
        await devices.glassesSession.connectBleToDeviceManually(device);
      } else {
        const side = gloveSideFromName(device);
        if (!side) {
          throw new Error("not a gadget");
        }
        await (side === "left" ? devices.leftGloveSession : devices.rightGloveSession).connectBleToDeviceManually(device);
      }
    } catch (err) {
      setBleScanError(err instanceof Error && err.message === "not a gadget" ? "That's not a Looni gadget." : friendlyError(err));
    } finally {
      setBleConnecting(null);
    }
  }

  useEffect(() => {
    return () => {
      stopScanTimer();
      devices.glassesSession.link.stopBleScan();
    };
  }, [devices.glassesSession]);

  const namedScannedDevices = [...scannedDevices.values()]
    .filter((device) => !!(device.name ?? device.localName))
    .sort((a, b) => {
      const aLikely = isLikelyGlasses(a) || isLikelyGlove(a) ? 1 : 0;
      const bLikely = isLikelyGlasses(b) || isLikelyGlove(b) ? 1 : 0;
      if (aLikely !== bLikely) return bLikely - aLikely;
      return (b.rssi ?? -999) - (a.rssi ?? -999);
    });

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}
    >
      {onBack ? (
        <Pressable onPress={onBack} style={styles.backBtn} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
          <ChevronLeft size={22} color={colors.textPrimary} />
        </Pressable>
      ) : null}
      <Text style={styles.title}>Gadgets</Text>
      <Text style={styles.subtitle}>Tap a gadget to connect.</Text>

      <View ref={tab ? tourTarget("gadgets") : undefined} collapsable={false}>
        <DeviceRow
          icon={<Glasses size={22} color={devices.glasses === "connected" ? colors.success : colors.sandDark} />}
          name="Stereo Vision Camera"
          status={devices.glasses}
          battery={devices.glasses_battery}
          error={devices.glasses_error}
          onConnect={devices.connectGlasses}
          onDisconnect={() => devices.disconnect("glasses")}
        />

        <DeviceRow
          icon={<Hand size={22} color={devices.leftGlove === "connected" ? colors.success : colors.sandDark} />}
          name="Creators Glove (left)"
          status={devices.leftGlove}
          error={devices.leftGlove_error}
          onConnect={() => devices.connectGlove("left")}
          onDisconnect={() => devices.disconnect("left-glove")}
        />

        <DeviceRow
          icon={<Hand size={22} color={devices.rightGlove === "connected" ? colors.success : colors.sandDark} />}
          name="Creators Glove (right)"
          status={devices.rightGlove}
          error={devices.rightGlove_error}
          onConnect={() => devices.connectGlove("right")}
          onDisconnect={() => devices.disconnect("right-glove")}
        />
      </View>

      <View ref={tab ? tourTarget("scan") : undefined} collapsable={false}>
        <Card style={styles.scanBanner}>
          <Pressable onPress={() => setScanOpen((v) => !v)} style={styles.scanBannerHeader} accessibilityRole="button" accessibilityState={{ expanded: scanOpen }}>
            <View style={styles.debugIconWrap}>
              <Bluetooth size={20} color={colors.sandDark} />
      </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.debugTitle}>Find nearby gadgets</Text>
            <Text style={styles.debugDetail}>Can&apos;t connect? Search and pick yours.</Text>
          </View>
          {scanOpen ? <ChevronDown size={18} color={colors.textMuted} /> : <ChevronRight size={18} color={colors.textMuted} />}
        </Pressable>

        {scanOpen ? (
          <View style={styles.scanPanel}>
            {!scanning ? (
              <Button label="Search" variant="secondary" onPress={onStartScan} />
            ) : (
              <Button label="Stop" variant="secondary" onPress={onStopScan} />
            )}
            {bleScanError ? <Text style={styles.connectErrorText}>{bleScanError}</Text> : null}
            {namedScannedDevices.map((device) => (
              <Pressable
                key={device.id}
                onPress={() => onConnectScannedDevice(device)}
                disabled={bleConnecting !== null}
                style={styles.scanDeviceRow}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.scanDeviceName}>{device.name ?? device.localName}</Text>
                  {isLikelyGlasses(device) || isLikelyGlove(device) ? <Text style={styles.scanDeviceDetail}>Looks like yours</Text> : null}
                </View>
                <Text style={styles.scanConnectLabel}>{bleConnecting === device.id ? "Connecting…" : "Connect"}</Text>
              </Pressable>
            ))}
            {scanning && namedScannedDevices.length === 0 ? <Text style={styles.debugDetail}>Searching…</Text> : null}
            {!scanning && searched && namedScannedDevices.length === 0 ? (
              <Text style={styles.debugDetail}>No gadgets found. Make sure they&apos;re switched on, then search again.</Text>
            ) : null}
          </View>
        ) : null}
      </Card>
      </View>

      {/* Hidden from Gadgets for now, per explicit request -- not deleted,
          just unreachable from here. Route itself still works
          (router.push("/glasses-stream")), and skill/[slug].tsx's own
          "Preview" button still links straight to it. */}
      {/* <Pressable onPress={() => router.push("/glasses-stream")}>
        <Card style={styles.debugCard}>
          <View style={styles.debugIconWrap}>
            <Wifi size={20} color={colors.sandDark} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.debugTitle}>Preview</Text>
            <Text style={styles.debugDetail}>Live camera + glove feed before recording.</Text>
          </View>
          <ChevronRight size={18} color={colors.textMuted} />
        </Card>
      </Pressable> */}

      {/* Hidden from the main nav for production -- dev-only raw connection
          tool, not meant for end users. Route itself still works
          (router.push("/glasses-debug")), just unreachable from here. */}
      {/* <Pressable onPress={() => router.push("/glasses-debug")}>
        <Card style={styles.debugCard}>
          <View style={styles.debugIconWrap}>
            <Bug size={20} color={colors.sandDark} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.debugTitle}>Debug</Text>
            <Text style={styles.debugDetail}>
              Real BLE + Wi-Fi connection to the glasses hardware -- live logs, no mock data.
            </Text>
          </View>
          <ChevronRight size={18} color={colors.textMuted} />
        </Card>
      </Pressable> */}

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
    fontSize: 30,
    color: colors.textPrimary,
  },
  subtitle: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textMuted,
    marginTop: 2,
    marginBottom: spacing.lg,
    lineHeight: 20,
  },
  deviceCard: {
    marginBottom: 12,
  },
  deviceTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  iconWrap: {
    width: 50,
    height: 50,
    borderRadius: radii.md,
    backgroundColor: colors.sandSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  iconWrapConnected: {
    backgroundColor: colors.successSurface,
  },
  deviceName: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 17,
    color: colors.textPrimary,
    letterSpacing: 0.2,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: 6,
  },
  batteryInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  batteryText: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.textMuted,
  },
  disconnectBtn: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.backgroundAlt,
  },
  connectBtn: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accent,
  },
  // Light theme: a soft gold-tinted circle, same family as the device
  // icon's own sandSurface wrap -- the solid, fully-saturated accent fill
  // (kept for dark mode, where it's meant to read as the hero color) was
  // too bright/attention-grabbing against this theme's pale cream card.
  connectBtnLight: {
    backgroundColor: colors.sandSurface,
  },
  connectBtnBusy: {
    backgroundColor: colors.backgroundAlt,
  },
  connectErrorText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.error,
    marginTop: spacing.sm,
  },
  debugCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  scanBanner: {
    marginTop: spacing.sm,
  },
  scanBannerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  debugIconWrap: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    backgroundColor: colors.sandSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  debugTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 14,
    color: colors.textPrimary,
  },
  debugDetail: {
    fontFamily: fonts.body,
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 1,
    lineHeight: 15,
  },
  scanPanel: {
    marginTop: spacing.sm,
    gap: spacing.sm,
  },
  scanDeviceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  scanDeviceName: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 14,
    color: colors.textPrimary,
  },
  scanDeviceDetail: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 1,
  },
  scanConnectLabel: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 12,
    color: colors.sandDark,
  },
});
