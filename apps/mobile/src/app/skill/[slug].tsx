// Recording happens via the capture glasses + haptic gloves (BLE pairing,
// video + IMU streamed to this phone over wifi), not the phone's own camera.
import { Redirect, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Check, Glasses, Hand, Square, Trash2, Upload, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/Button";
import { GlassesVideoPanel } from "../../components/GlassesVideoPanel";
import { Alert } from "../../lib/alert";
import { useDevices } from "../../lib/device-context";
import { formatDuration } from "../../lib/format";
import { deleteSavedRecording, EpisodeRecorder, listSavedRecordings, type SavedRecording } from "../../lib/glasses/episode-storage";
import { uploadSavedRecording } from "../../lib/glasses/recording-upload";
import type { SessionState } from "../../lib/glasses/glasses-session";
import type { HelloMessage, PeerMessage } from "../../lib/glasses/protocol";
import type { RawRtpPacket } from "../../lib/glasses/rtsp-client";
import type { GloveSessionState } from "../../lib/gloves/glove-session";
import { getDisplayStatus } from "../../lib/skill-status";
import { useSkills } from "../../lib/skills-context";
import { useTheme } from "../../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../../theme";

const CAPTURE_TIPS = [
  "Make sure the gloves are visible in the camera.",
  "While performing an upward task, move the camera of the specs up.",
  "While performing a downward task, push it down.",
  "Speak the action you're performing out loud as you do it.",
  "The specs will show a bigger alert if your hands aren't visible in the camera.",
];

// Short, self-explanatory wording for whatever's actually happening right
// now, driven by the same SessionState/GloveSessionState values already
// behind STATE_LABEL/GLOVE_STATE_LABEL (see DebugPanels.tsx,
// glove-session.ts) -- no new states, just better/shorter text for states
// already being read. Shows whichever of glasses/left glove/right glove
// isn't caught up yet, so one combined label reflects the real holdup.
function captureStageLabel(states: (SessionState | GloveSessionState)[]): string {
  if (states.some((s) => s === "stopping")) return "Stopping…";
  if (states.some((s) => s === "connecting_ble" || s === "idle" || s === "ble_ready" || s === "ble_disconnected")) {
    return "Connecting…";
  }
  if (states.some((s) => s === "starting_wifi")) return "Switching to Wi-Fi…";
  return "Recording";
}

function closeOrGoHome() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(app)/train");
  }
}

type Phase = "instructions" | "recording" | "review";

// Paid skills must record at least this long before Stop is allowed.
// TEMP: shortened from the real 2 minutes (120s) for testing.
const MIN_RECORDING_SECONDS = 10;

export default function SkillDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { catalog, recordUpload, refreshCatalog } = useSkills();
  const devices = useDevices();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [phase, setPhase] = useState<Phase>("instructions");
  const [elapsed, setElapsed] = useState(0);
  const [ring] = useState(() => new Animated.Value(1));
  const episodeRef = useRef<string | null>(null);
  const recorderRef = useRef<EpisodeRecorder | null>(null);
  // Finished recordings of this skill still on the phone, i.e. not uploaded
  // yet (a recording is deleted from the phone only once its upload lands).
  // Read from disk, so they survive leaving this screen or restarting the app.
  const [saved, setSaved] = useState<SavedRecording[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  // The recording just made on this screen (shown in the review card).
  const [currentEpisode, setCurrentEpisode] = useState<string | null>(null);
  const reloadSaved = useCallback(() => {
    try {
      setSaved(listSavedRecordings(slug));
    } catch (err) {
      console.warn("[skill] couldn't list saved recordings:", err);
    }
  }, [slug]);
  useFocusEffect(reloadSaved);

  const [sessionState, setSessionState] = useState<SessionState>(devices.glassesSession.state);
  const [hello, setHello] = useState<HelloMessage | null>(null);
  const [peerRtsp, setPeerRtsp] = useState<string | null>(null);
  // Write-only now -- the on-screen log panel was removed, but pushLog()
  // is still the catch-all callback wired into the session/glove "log"
  // events and GlassesVideoPanel's onLog, so setLogs stays for that;
  // nothing reads the array back anymore.
  const [, setLogs] = useState<string[]>([]);
  const [leftGloveState, setLeftGloveState] = useState<GloveSessionState>(devices.leftGloveSession.state);
  const [rightGloveState, setRightGloveState] = useState<GloveSessionState>(devices.rightGloveSession.state);

  const pushLog = useCallback((line: string) => {
    setLogs((prev) => [`${new Date().toLocaleTimeString()}  ${line}`, ...prev].slice(0, 40));
  }, []);

  // Stable identity (recorderRef, not state) -- GlassesVideoPanel's own
  // RTSP-connect effect re-runs whenever onRawPacket's identity changes, so
  // a fresh closure here on every render would restart the video
  // connection on every frame. Raw, undecoded packets now -- see
  // rtsp-client.ts and episode-storage.ts for why there's no decode step
  // on this app anymore.
  const onLeftPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("left", p.packet, p.encHeader);
  }, []);
  const onRightPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("right", p.packet, p.encHeader);
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const session = devices.glassesSession;
    const unsubState = session.on("state", ({ state }) => setSessionState(state));
    const unsubLog = session.on("log", ({ line }) => pushLog(line));
    const unsubHello = session.link.on("hello", (h) => {
      setHello(h);
      recorderRef.current?.setHello(h);
    });
    // No React state update here anymore -- the status UI display was
    // removed, but the recording itself still needs every status message,
    // so this still feeds the recorder directly.
    const unsubStatus = session.link.on("status", (s) => {
      recorderRef.current?.setStatus(s);
    });
    const unsubPeer = session.link.on("peer", (p: PeerMessage) => setPeerRtsp(p.rtsp));
    const unsubDataHello = session.link.on("dataHello", (d) => recorderRef.current?.addDataHello(d));
    const unsubRawLine = session.link.on("rawDataLine", ({ line }) => recorderRef.current?.appendRawDataLine(line));
    return () => {
      unsubState();
      unsubLog();
      unsubHello();
      unsubStatus();
      unsubPeer();
      unsubDataHello();
      unsubRawLine();
    };
  }, [phase, devices.glassesSession, pushLog]);

  // Each glove is its own independent connection -- feeds the recorder
  // under its own side (see episode-storage.ts) so left and right end up
  // in their own files, never interleaved or dropped on the floor the way
  // this screen used to (it recorded glasses only, despite its own copy
  // below claiming "glasses + gloves").
  useEffect(() => {
    if (phase !== "recording") return;
    const left = devices.leftGloveSession;
    const right = devices.rightGloveSession;
    const unsubLeftState = left.on("state", ({ state }) => setLeftGloveState(state));
    const unsubRightState = right.on("state", ({ state }) => setRightGloveState(state));
    const unsubLeftLog = left.on("log", ({ line }) => pushLog(`left glove: ${line}`));
    const unsubRightLog = right.on("log", ({ line }) => pushLog(`right glove: ${line}`));
    const unsubLeftHello = left.link.on("hello", (h) => recorderRef.current?.setGloveHello("left", h));
    const unsubRightHello = right.link.on("hello", (h) => recorderRef.current?.setGloveHello("right", h));
    const unsubLeftPacket = left.link.on("rawPacket", (p) => recorderRef.current?.saveGloveFrame("left", p.frame));
    const unsubRightPacket = right.link.on("rawPacket", (p) => recorderRef.current?.saveGloveFrame("right", p.frame));
    return () => {
      unsubLeftState();
      unsubRightState();
      unsubLeftLog();
      unsubRightLog();
      unsubLeftHello();
      unsubRightHello();
      unsubLeftPacket();
      unsubRightPacket();
    };
  }, [phase, devices.leftGloveSession, devices.rightGloveSession, pushLog]);

  const isLive = sessionState === "recording";

  useEffect(() => {
    if (!isLive) return;
    const interval = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(interval);
  }, [isLive]);

  useEffect(() => {
    if (phase !== "recording") {
      ring.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(ring, { toValue: 1.25, duration: 900, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.timing(ring, { toValue: 1, duration: 0, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [phase, ring]);

  const entry = catalog.find((s) => s.slug === slug);
  if (!entry) return <Redirect href="/(app)/train" />;

  const displayStatus = getDisplayStatus(entry.collection);
  const current = saved.find((r) => r.episodeName === currentEpisode) ?? null;
  const minRecordingSeconds = MIN_RECORDING_SECONDS;
  const canStop = elapsed >= minRecordingSeconds;

  async function handleStartRecording() {
    const gearConnected = devices.glasses === "connected" && devices.gloves === "connected";
    if (!gearConnected) {
      Alert.alert("Glasses and gloves are not connected", "Pair your capture glasses and haptic gloves before recording.", [
        { text: "Cancel", style: "cancel" },
        { text: "Connect", onPress: () => router.push("/(app)/pair") },
      ]);
      return;
    }
    const episodeName = `ep_${entry!.slug}_${Date.now()}`;
    episodeRef.current = episodeName;
    setCurrentEpisode(episodeName);
    recorderRef.current = new EpisodeRecorder({
      episodeName,
      environment: entry!.category.toLowerCase(),
      skillSlug: entry!.slug,
      skillName: entry!.name,
    });
    setElapsed(0);
    setHello(null);
    setPeerRtsp(null);
    setLogs([]);
    setPhase("recording");
    try {
      await devices.glassesSession.startRecording(episodeName);
    } catch (err) {
      setPhase("instructions");
      Alert.alert("Couldn't start recording", err instanceof Error ? err.message : "Check your glasses and try again.");
      return;
    }
    // Each glove starts independently of glasses and of each other -- one
    // being unready or failing to start must never block the others, same
    // reasoning as glasses-debug.tsx's own onStartRecording().
    if (devices.leftGloveSession.state === "ble_ready") {
      devices.leftGloveSession.startRecording(episodeName).catch((err) => {
        pushLog(`left glove: failed to start Wi-Fi (${err instanceof Error ? err.message : String(err)})`);
      });
    }
    if (devices.rightGloveSession.state === "ble_ready") {
      devices.rightGloveSession.startRecording(episodeName).catch((err) => {
        pushLog(`right glove: failed to start Wi-Fi (${err instanceof Error ? err.message : String(err)})`);
      });
    }
  }

  function handleStopRecording() {
    if (!canStop) return;
    const episodeName = episodeRef.current;
    if (episodeName) {
      devices.glassesSession.stopRecording(episodeName).catch(() => undefined);
      if (leftGloveState === "streaming" || leftGloveState === "starting_wifi") {
        devices.leftGloveSession.stopRecording(episodeName).catch(() => undefined);
      }
      if (rightGloveState === "streaming" || rightGloveState === "starting_wifi") {
        devices.rightGloveSession.stopRecording(episodeName).catch(() => undefined);
      }
    }
    recorderRef.current?.finish();
    recorderRef.current = null;
    reloadSaved();
    setPhase("review");
  }

  function handleDelete(rec: SavedRecording) {
    Alert.alert("Delete this recording?", `${formatDuration(rec.durationSec)} of ${rec.skillName}. It hasn't been uploaded, so it will be gone for good.`, [
      { text: "Keep it", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          deleteSavedRecording(rec);
          reloadSaved();
          if (rec.episodeName === episodeRef.current) setPhase("instructions");
        },
      },
    ]);
  }

  async function handleUpload(rec: SavedRecording) {
    setUploading(rec.episodeName);
    try {
      await uploadSavedRecording(rec, recordUpload);
      if (rec.episodeName === episodeRef.current) setPhase("instructions");
      await refreshCatalog().catch(() => undefined);
      Alert.alert("Uploaded", `${rec.skillName} (${formatDuration(rec.durationSec)}) is on the server now.`);
    } catch (err) {
      Alert.alert("Upload failed", `${err instanceof Error ? err.message : String(err)}\n\nThe recording is still saved on your phone. You can upload it again from this skill.`);
    } finally {
      reloadSaved();
      setUploading(null);
    }
  }

  if (phase === "recording") {
    const leftRtsp = hello?.rtsp ?? null;
    const captureStage = captureStageLabel([sessionState, leftGloveState, rightGloveState]);
    const recordingLive = captureStage === "Recording";

    return (
      <ScrollView style={styles.cameraContainer} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={[styles.cameraOverlay, { paddingTop: insets.top + spacing.md, minHeight: windowHeight }]}>
          <View style={styles.liveRow}>
            <View style={styles.liveBadge}>
              <Glasses size={14} color={recordingLive ? colors.recording : colors.textMuted} />
              <Text style={[styles.liveBadgeText, !recordingLive && styles.liveBadgeTextPaused]}>{captureStage}</Text>
            </View>
          </View>

          {/* Kept mounted but visually hidden, not removed: onRawPacket is
              what actually saves each video packet into the recording
              (EpisodeRecorder.saveVideoPacket()) -- taking GlassesVideoPanel
              out of the tree would silently stop real video from being
              captured at all, not just hide a display box. The single
              status badge above already covers what's shown on screen. */}
          <View style={styles.hiddenCapture} pointerEvents="none">
            <GlassesVideoPanel
              label="Left (master)"
              url={leftRtsp}
              localPort={15000}
              localAddress={devices.glassesSession.gatewayIp}
              onLog={pushLog}
              onRawPacket={onLeftPacket}
              hideLabel
            />
            <GlassesVideoPanel
              label="Right (slave)"
              url={peerRtsp}
              localPort={15010}
              localAddress={devices.glassesSession.gatewayIp}
              onLog={pushLog}
              onRawPacket={onRightPacket}
              hideLabel
            />
          </View>

          <Text style={styles.cameraTimer}>{formatDuration(elapsed)}</Text>
          <View style={styles.recordControlsRow}>
            <Pressable onPress={handleStopRecording} disabled={!canStop} style={styles.recordButtonWrap}>
              <Animated.View style={[styles.recordRing, { transform: [{ scale: ring }] }]} />
              <View style={[styles.stopButton, !canStop && styles.stopButtonDisabled]}>
                <Square size={26} color={colors.white} fill={colors.white} />
              </View>
            </Pressable>
          </View>
          <Text style={styles.cameraHint}>
            {!canStop
              ? `Keep recording — ${minRecordingSeconds - elapsed}s more`
              : "Tap stop when you're done"}
          </Text>
        </View>
      </ScrollView>
    );
  }

  return (
    // ScrollView, not a plain View: this phase stacks title/summary/
    // instructions/a 5-item tips list/then the "Start recording" button --
    // on a smaller screen or a larger system font size that stack can
    // overflow a fixed-height View and push the button off-screen
    // entirely. styles.container's own padding moves to
    // contentContainerStyle (ScrollView's own style prop isn't where
    // padding belongs -- same reasoning as every other ScrollView screen
    // in this app).
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[styles.container, { paddingTop: insets.top + spacing.md, paddingBottom: spacing.xl }]}
    >
      <Pressable onPress={closeOrGoHome} style={styles.closeBtn} hitSlop={12}>
        <X size={20} color={colors.textPrimary} />
      </Pressable>

      <Text style={styles.name}>{entry.name}</Text>
      <View style={styles.rewardRow}>
        <Text style={styles.category}>{entry.category}</Text>
      </View>
      <Text style={styles.summary}>{entry.summary}</Text>

      {phase === "review" ? (
        <View style={styles.reviewCard}>
          <View style={styles.reviewSourceRow}>
            <Glasses size={14} color={colors.textMuted} />
            <Hand size={14} color={colors.textMuted} />
            <Text style={styles.reviewSourceText}>Captured from glasses + gloves</Text>
          </View>
          <Text style={styles.reviewTitle}>Recording ready</Text>
          <Text style={styles.reviewMeta}>{formatDuration(current?.durationSec ?? elapsed)} recorded</Text>

          {/* No preview -- the video is encrypted on the wire now and this
              app has no key to decode it with, by design (see
              episode-storage.ts). The data is still captured and uploaded
              exactly as received; it's just not visible until the server
              decrypts it. */}
          <View style={[styles.previewBox, styles.previewBoxEmpty]}>
            <Text style={styles.reviewMeta}>Recording captured and encrypted -- no preview available.</Text>
          </View>

          <View style={styles.reviewActions}>
            <Button
              label="Delete"
              variant="secondary"
              icon={<Trash2 size={18} color={colors.textPrimary} />}
              onPress={() => (current ? handleDelete(current) : setPhase("instructions"))}
              disabled={!!uploading}
              style={{ flex: 1 }}
            />
            <Button
              label="Upload"
              icon={<Upload size={18} color={colors.white} />}
              onPress={() => current && handleUpload(current)}
              loading={!!current && uploading === current.episodeName}
              disabled={!current || !!uploading}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      ) : (
        <>
          <Text style={styles.instructionsLabel}>How to record it</Text>
          <Text style={styles.instructions}>{entry.instructions}</Text>
          <View style={styles.gearNote}>
            <Glasses size={13} color={colors.textMuted} />
            <Hand size={13} color={colors.textMuted} />
            <Text style={styles.gearNoteText}>
              Recorded via your capture glasses + haptic gloves, not the phone camera.
            </Text>
          </View>

          {saved.map((rec) => (
            <View key={rec.episodeName} style={styles.pendingCard}>
              <Text style={styles.pendingTitle}>Not uploaded yet</Text>
              <Text style={styles.reviewMeta}>
                {formatDuration(rec.durationSec)} recorded{rec.recordedAt ? ` · ${new Date(rec.recordedAt).toLocaleString()}` : ""}
              </Text>
              <View style={styles.reviewActions}>
                <Button
                  label="Delete"
                  variant="secondary"
                  icon={<Trash2 size={18} color={colors.textPrimary} />}
                  onPress={() => handleDelete(rec)}
                  disabled={!!uploading}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Upload"
                  icon={<Upload size={18} color={colors.white} />}
                  onPress={() => handleUpload(rec)}
                  loading={uploading === rec.episodeName}
                  disabled={!!uploading}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          ))}

          <Text style={styles.tipsLabel}>Capture tips</Text>
          {CAPTURE_TIPS.map((tip) => (
            <Text key={tip} style={styles.tipText}>
              • {tip}
            </Text>
          ))}

          {displayStatus === "available" ? (
            <>
              <Button label="Start recording" onPress={handleStartRecording} style={{ marginTop: spacing.lg }} />
              <Button
                label="Preview"
                variant="secondary"
                onPress={() => router.push(`/glasses-stream?skill=${encodeURIComponent(entry.slug)}`)}
                style={{ marginTop: spacing.sm }}
              />
            </>
          ) : displayStatus === "uploaded" || displayStatus === "trained" ? (
            <View style={styles.statusCardSuccess}>
              <Check size={18} color={colors.success} />
              <Text style={styles.statusText}>Uploaded</Text>
            </View>
          ) : displayStatus === "training" ? (
            <View style={styles.statusCardSuccess}>
              <Check size={18} color={colors.success} />
              <Text style={styles.statusText}>Uploaded</Text>
            </View>
          ) : (
            <View style={styles.statusCard}>
              <Text style={styles.statusText}>That recording didn&apos;t go through. You can record again.</Text>
              <Button label="Record again" onPress={handleStartRecording} style={{ marginTop: spacing.md }} />
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  // Used as a ScrollView's contentContainerStyle now, not a flex box --
  // no flex: 1 here, the ScrollView's own style prop handles filling the
  // screen.
  container: {
    backgroundColor: colors.background,
    padding: spacing.lg,
  },
  closeBtn: {
    alignSelf: "flex-end",
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.md,
  },
  name: {
    fontFamily: fonts.display,
    fontSize: 24,
    color: colors.textPrimary,
  },
  rewardRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: 4,
  },
  category: {
    fontFamily: fonts.technical,
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.textMuted,
  },
  summary: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textMuted,
    marginTop: spacing.sm,
    lineHeight: 20,
  },
  instructionsLabel: {
    fontFamily: fonts.technical,
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.textMuted,
    marginTop: spacing.xl,
    marginBottom: spacing.xs,
  },
  instructions: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textPrimary,
    lineHeight: 20,
  },
  gearNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: spacing.sm,
  },
  gearNoteText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
  },
  tipsLabel: {
    fontFamily: fonts.technical,
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.sandDark,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
  tipText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textPrimary,
    lineHeight: 19,
  },
  statusCard: {
    backgroundColor: colors.sandSurface,
    borderRadius: radii.lg,
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  statusCardSuccess: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.successSurface,
    borderRadius: radii.lg,
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  statusText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.success,
  },
  statusTextTraining: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.sandDark,
  },
  pendingCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.sandDark,
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  pendingTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 15,
    color: colors.textPrimary,
  },
  reviewCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    marginTop: spacing.lg,
  },
  reviewSourceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: spacing.sm,
  },
  reviewSourceText: {
    fontFamily: fonts.technical,
    fontSize: 10,
    letterSpacing: 0.3,
    textTransform: "uppercase",
    color: colors.textMuted,
  },
  reviewTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 16,
    color: colors.textPrimary,
  },
  reviewMeta: {
    fontFamily: fonts.technical,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 2,
    marginBottom: spacing.md,
  },
  previewBox: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: radii.md,
    overflow: "hidden",
    backgroundColor: colors.black,
    marginBottom: spacing.md,
  },
  previewBoxEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  reviewActions: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  cameraContainer: {
    flex: 1,
    backgroundColor: colors.black,
  },
  cameraOverlay: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
  },
  liveRow: {
    position: "absolute",
    top: spacing.xxl,
    flexDirection: "row",
    gap: spacing.sm,
  },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255,255,255,0.1)",
    borderRadius: radii.pill,
    paddingVertical: 6,
    paddingHorizontal: spacing.sm,
  },
  liveBadgeText: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.recording,
    letterSpacing: 0.3,
  },
  liveBadgeTextPaused: {
    color: colors.textMuted,
  },
  // GlassesVideoPanel stays mounted (so its RTSP connection and
  // onRawPacket -> saveVideoPacket() keep running) but is never shown --
  // see its own usage comment above.
  hiddenCapture: {
    width: 0,
    height: 0,
    overflow: "hidden",
  },
  cameraTimer: {
    fontFamily: fonts.technical,
    fontSize: 28,
    color: colors.white,
  },
  recordControlsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.lg,
  },
  recordButtonWrap: {
    width: 120,
    height: 120,
    alignItems: "center",
    justifyContent: "center",
  },
  recordRing: {
    position: "absolute",
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: colors.recording,
    opacity: 0.4,
  },
  stopButton: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.recording,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 4,
    borderColor: "rgba(255,255,255,0.3)",
  },
  stopButtonDisabled: {
    opacity: 0.4,
  },
  cameraHint: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: "rgba(255,255,255,0.7)",
  },
});
