// Test connection: a live, UNSAVED sanity check that the glasses' cameras
// and the glove are actually connected and sending real data, before
// recording anything for real -- not a recording screen itself. Uses the
// `test` command on each device (glasses: docs' Test session spec, routed
// by SSRC so this app can decode and show it even though normal video is
// always encrypted; gloves: its own test spec, plain 302-byte frames for
// the duration instead of the normal encrypted 318). Both revert to normal
// mode automatically when the test ends (the unsolicited test_done push),
// or immediately on Cancel/leaving this screen.
import { router } from "expo-router";
import { ChevronDown, ChevronLeft, ChevronUp } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/Button";
import { Card } from "../../components/Card";
import { LogActions, Row, Section } from "../../components/DebugPanels";
import { GlassesVideoPanel } from "../../components/GlassesVideoPanel";
import { GloveHandView } from "../../components/GloveHandView";
import { useDevices } from "../../lib/device-context";
import { TestUnsupportedError } from "../../lib/glasses/glasses-session";
import type { GloveSession, GloveSessionState } from "../../lib/gloves/glove-session";
import type { WireHandPacket } from "../../lib/gloves/protocol";
import { useTheme } from "../../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../../theme";

// Counts seconds while `isTesting` is true, and FREEZES (doesn't reset or
// keep ticking) the instant it goes false -- shows exactly how long a
// device actually streamed for. Replaces a single shared "remaining"
// countdown this screen used to run: that counter had no idea whether any
// given device had actually stopped sending data, so it just kept ticking
// down to 0 as pure decoration no matter what was really happening --
// device logs from this exact investigation (beacon timeouts, replay
// errors) showed data genuinely stop while that countdown carried on
// regardless.
function useElapsedWhileTesting(isTesting: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (isTesting) {
      // Resets the PREVIOUS run's frozen elapsed value for a fresh Start --
      // same precedent as GlassesVideoPanel.tsx's identical reset-on-new-url
      // effect.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setElapsed(0);
      timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [isTesting]);

  return elapsed;
}

// Both glasses (via GlassesSession's own 40s-window chaining) and gloves
// target a 5-minute Test session now. Shown as "elapsed / 300s" rather
// than a countdown -- once `elapsed` has frozen (the device's own state
// left "testing"), this is the honest, final "it actually ran for Xs out
// of the 300s target before stopping" rather than implying extra time was
// still left.
const TEST_TARGET_SECONDS = 300;

function formatTestRow(state: string, elapsedSeconds: number): string {
  if (elapsedSeconds <= 0) return state;
  return `${state} -- ${elapsedSeconds}s / ${TEST_TARGET_SECONDS}s`;
}

// One glove's own test-session state + live packet -- side-specific label
// just for clearer log lines, everything else is identical for either
// side. The two gloves are fully independent real connections now (see
// PROTOCOL.md's left/right update), never mirroring one another's data.
function useGloveTestState(glove: GloveSession, label: string, pushLog: (line: string) => void) {
  const [state, setState] = useState<GloveSessionState>(() => glove.state);
  const [packet, setPacket] = useState<WireHandPacket | null>(null);
  const lastUiUpdateRef = useRef(0);
  const elapsed = useElapsedWhileTesting(state === "testing");

  useEffect(() => {
    const unsubState = glove.on("state", ({ state }) => {
      setState(state);
      if (state !== "testing") setPacket(null);
    });
    const unsubLog = glove.on("log", ({ line }) => pushLog(`${label}: ${line}`));
    const unsubTestPacket = glove.link.on("testPacket", (p) => {
      // Real test frames can arrive at 50-100Hz -- re-rendering a 3D hand
      // view on every single one serves no visible purpose and just piles
      // up React work; ~15fps is smooth enough for a hand rig. Same
      // throttle the Debug screen's own dummy preview already uses.
      const now = Date.now();
      if (now - lastUiUpdateRef.current >= 66) {
        lastUiUpdateRef.current = now;
        setPacket(p);
      }
    });
    const unsubEpisode = glove.link.on("episodeEvent", (e) => {
      if (e.reason === "test_done") pushLog(`${label}: test ended`);
    });
    return () => {
      unsubState();
      unsubLog();
      unsubTestPacket();
      unsubEpisode();
    };
  }, [glove, label, pushLog]);

  return { state, packet, elapsed };
}

export default function TestConnectionScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const devices = useDevices();
  const session = devices.glassesSession;
  const leftGlove = devices.leftGloveSession;
  const rightGlove = devices.rightGloveSession;

  const [glassesState, setGlassesState] = useState(() => session.state);
  const [leftRtsp, setLeftRtsp] = useState<string | null>(null);
  const [rightRtsp, setRightRtsp] = useState<string | null>(null);
  const [gatewayIp, setGatewayIp] = useState<string | null>(() => session.gatewayIp);
  const [warnings, setWarnings] = useState<string[]>([]);
  // Separate per device -- one device's start failing (e.g. a stale BLE
  // connection) must never hide or get confused with another device's own,
  // independent result.
  const [glassesTestError, setGlassesTestError] = useState<string | null>(null);
  const [leftGloveTestError, setLeftGloveTestError] = useState<string | null>(null);
  const [rightGloveTestError, setRightGloveTestError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  // Collapsed by default -- diagnostic detail, not something that needs to
  // sit on screen alongside the live video/hand views it would otherwise
  // push below the fold (up to 40 lines, easily the single tallest thing
  // on this screen). Expand on demand instead of always showing it.
  const [logExpanded, setLogExpanded] = useState(false);

  const pushLog = useCallback((line: string) => {
    setLog((prev) => [`${new Date().toLocaleTimeString()}  ${line}`, ...prev].slice(0, 40));
  }, []);

  const left = useGloveTestState(leftGlove, "left glove", pushLog);
  const right = useGloveTestState(rightGlove, "right glove", pushLog);
  const glassesElapsed = useElapsedWhileTesting(glassesState === "testing");

  useEffect(() => {
    const unsubState = session.on("state", ({ state }) => {
      setGlassesState(state);
      setGatewayIp(session.gatewayIp);
      if (state !== "testing") {
        setLeftRtsp(null);
        setRightRtsp(null);
      }
    });
    const unsubLog = session.on("log", ({ line }) => pushLog(`glasses: ${line}`));
    // gatewayIp is set alongside these too, not just from the "state"
    // listener above -- session.hotspotGatewayIp is already assigned by the
    // time hello/peer can fire (startHotspot() resolves well before
    // waitForHello() even starts waiting), but the "testing" state change
    // that would otherwise refresh it doesn't land until AFTER hello/peer,
    // once the test command itself is acked. Without this, the video panel
    // below mounts (its url prop goes non-null right here) still holding
    // whatever gatewayIp was left over from the PREVIOUS hotspot (often
    // null), and binds its RTSP connection to that stale/wrong address
    // instead of this test's real one -- exactly what an "EADDRNOTAVAIL"
    // bind failure on this screen (but not the debug screen, which has the
    // same race but was lucky with its timing) looks like.
    const unsubHello = session.link.on("hello", (h) => {
      setGatewayIp(session.gatewayIp);
      setLeftRtsp(h.rtsp);
    });
    const unsubPeer = session.link.on("peer", (p) => {
      setGatewayIp(session.gatewayIp);
      setRightRtsp(p.rtsp);
    });
    const unsubEpisode = session.link.on("episodeEvent", (e) => {
      if (e.reason === "test_done") pushLog("glasses: test ended");
    });
    return () => {
      unsubState();
      unsubLog();
      unsubHello();
      unsubPeer();
      unsubEpisode();
    };
  }, [session, pushLog]);

  // Leaving the screen mid-test shouldn't leave Wi-Fi/the hotspot dangling
  // -- same "send stop on the way out" reasoning the Debug/Skill screens
  // already use elsewhere.
  useEffect(() => {
    return () => {
      if (session.state === "testing" || session.state === "starting_wifi") session.stopTest().catch(() => undefined);
      if (leftGlove.state === "testing" || leftGlove.state === "starting_wifi") leftGlove.stopTest().catch(() => undefined);
      if (rightGlove.state === "testing" || rightGlove.state === "starting_wifi") rightGlove.stopTest().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const glassesReady = glassesState === "ble_ready";
  const leftGloveReady = left.state === "ble_ready";
  const rightGloveReady = right.state === "ble_ready";
  const anyReady = glassesReady || leftGloveReady || rightGloveReady;
  const isTesting = glassesState === "testing" || left.state === "testing" || right.state === "testing";
  const isStarting = glassesState === "starting_wifi" || left.state === "starting_wifi" || right.state === "starting_wifi";
  const isBusyElsewhere = glassesState === "recording" || left.state === "streaming" || right.state === "streaming";

  // Glasses and both gloves each start their own Wi-Fi join independently
  // and AT THE SAME TIME, not one after the other. Sequencing them (await
  // glasses fully, only then start a glove) used to leave the later
  // device's BLE connection stale by the time its turn came: every board
  // drops BLE the instant Wi-Fi/the shared hotspot comes up (confirmed for
  // glasses from its own device logs -- see glasses-session.ts), so
  // whichever device went last could already have silently flipped from
  // "ble_ready" to "ble_disconnected" before its own startTest() even ran,
  // making it throw immediately and (with only a log line, easy to miss)
  // look like its data just never showed up. Running all three at once
  // means each starts while its own BLE connection is still the fresh one
  // the user just confirmed on the Pair screen -- whichever devices are
  // actually connected each get their own, independent attempt and their
  // own visible error if they fail, regardless of what the others do.
  async function onStartTest() {
    setGlassesTestError(null);
    setLeftGloveTestError(null);
    setRightGloveTestError(null);
    setWarnings([]);
    if (!anyReady) {
      setGlassesTestError("Connect over Bluetooth first (glasses and/or a glove) from the Pair screen.");
      return;
    }
    setBusy(true);

    async function runGlasses() {
      if (!glassesReady) {
        pushLog("glasses: not connected -- skipping");
        return;
      }
      try {
        const result = await session.startTest();
        setWarnings(result.warnings);
      } catch (err) {
        setGlassesTestError(err instanceof TestUnsupportedError ? err.message : `Glasses: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    async function runGlove(ready: boolean, glove: GloveSession, label: string, setError: (message: string) => void) {
      if (!ready) {
        pushLog(`${label}: not connected -- skipping`);
        return;
      }
      try {
        await glove.startTest();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(`${label}: ${message}`);
        pushLog(`${label}: test failed (${message})`);
      }
    }

    await Promise.all([
      runGlasses(),
      runGlove(leftGloveReady, leftGlove, "Left glove", setLeftGloveTestError),
      runGlove(rightGloveReady, rightGlove, "Right glove", setRightGloveTestError),
    ]);
    setBusy(false);
  }

  async function onCancel() {
    setBusy(true);
    await Promise.allSettled([session.stopTest(), leftGlove.stopTest(), rightGlove.stopTest()]);
    setBusy(false);
  }

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}>
      <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={12}>
        <ChevronLeft size={22} color={colors.textPrimary} />
      </Pressable>
      <Text style={styles.title}>Preview</Text>
      <Text style={styles.subtitle}>Live feed only -- nothing here is saved.</Text>

      <Section title="Status">
        <Row label="Glasses" value={formatTestRow(glassesState, glassesElapsed)} />
        <Row label="Left glove" value={formatTestRow(left.state, left.elapsed)} />
        <Row label="Right glove" value={formatTestRow(right.state, right.elapsed)} />
      </Section>

      {isBusyElsewhere ? <Text style={styles.errorText}>A real recording is already running -- stop it first.</Text> : null}
      {glassesTestError ? <Text style={styles.errorText}>{glassesTestError}</Text> : null}
      {leftGloveTestError ? <Text style={styles.errorText}>{leftGloveTestError}</Text> : null}
      {rightGloveTestError ? <Text style={styles.errorText}>{rightGloveTestError}</Text> : null}
      {warnings.map((w, i) => (
        <Text key={i} style={styles.warnText}>
          ⚠ {w}
        </Text>
      ))}

      <View style={styles.commandRow}>
        <Button
          label={isTesting || isStarting ? "Testing…" : "Start test"}
          loading={(busy && !isTesting) || isStarting}
          disabled={busy || isTesting || isStarting || isBusyElsewhere || !anyReady}
          onPress={onStartTest}
          style={styles.commandBtn}
        />
        <Button
          label={busy && (isTesting || isStarting) ? "Stopping…" : "Cancel"}
          variant="secondary"
          loading={busy && (isTesting || isStarting)}
          disabled={busy || (!isTesting && !isStarting)}
          onPress={onCancel}
          style={styles.commandBtn}
        />
      </View>
      {!anyReady ? <Text style={styles.sectionHint}>Connect over Bluetooth from the Pair screen first.</Text> : null}

      {leftRtsp || rightRtsp ? (
        <Section title="Live video">
          <View style={styles.videoBox}>
            <GlassesVideoPanel label="Left (master)" url={leftRtsp} localPort={15000} localAddress={gatewayIp} onLog={pushLog} />
            <GlassesVideoPanel label="Right (slave)" url={rightRtsp} localPort={15010} localAddress={gatewayIp} onLog={pushLog} />
          </View>
        </Section>
      ) : null}

      {/* Always shown, regardless of connection state -- the dummy-data
          toggle has to be reachable even with nothing connected yet, not
          hidden behind the very condition it exists to let you skip. */}
      <Section title="Glove hand view">
        <View style={styles.handsRow}>
          <View style={styles.handsCol}>
            <GloveHandView packet={left.packet} handedness="left" compact label="Left" persistKey="left" />
          </View>
          <View style={styles.handsCol}>
            <GloveHandView packet={right.packet} handedness="right" compact label="Right" persistKey="right" />
          </View>
        </View>
      </Section>

      <Card style={styles.logCard}>
        <Pressable onPress={() => setLogExpanded((v) => !v)} style={styles.logHeader}>
          <Text style={styles.sectionTitle}>Log{log.length > 0 ? ` (${log.length})` : ""}</Text>
          {logExpanded ? (
            <ChevronUp size={18} color={colors.textMuted} />
          ) : (
            <ChevronDown size={18} color={colors.textMuted} />
          )}
        </Pressable>
        {logExpanded ? (
          <>
            <LogActions lines={log} onClear={() => setLog([])} />
            {log.length === 0 ? <Text style={styles.sectionHint}>Nothing yet.</Text> : null}
            {log.map((line, i) => (
              <Text key={i} style={styles.logLine}>
                {line}
              </Text>
            ))}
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
  logCard: {
    marginBottom: spacing.md,
  },
  logHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 15,
    color: colors.textPrimary,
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
    marginTop: 2,
    marginBottom: spacing.lg,
    lineHeight: 18,
  },
  sectionHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    lineHeight: 17,
    marginTop: spacing.sm,
  },
  commandRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  commandBtn: {
    flex: 1,
  },
  handsRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  handsCol: {
    flex: 1,
  },
  errorText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.error,
    marginTop: spacing.sm,
  },
  warnText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.sandDark,
    marginTop: 4,
  },
  videoBox: {
    // Stacked, not side-by-side -- full width each, one above the other,
    // for a bigger single view (briefly tried side-by-side to fit the
    // glove views below without scrolling too, reverted back to this per
    // explicit request). The shared GlassesVideoPanel component itself is
    // untouched, so the Debug and Skill-recording screens (side-by-side
    // still suits their smaller, secondary role there) keep their own
    // layout regardless.
    flexDirection: "column",
    gap: spacing.md,
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.black,
  },
  logLine: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 4,
  },
});
