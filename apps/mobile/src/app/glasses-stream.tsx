// Test connection: a live, UNSAVED sanity check that the glasses' cameras
// and the glove are actually connected and sending real data, before
// recording anything for real -- not a recording screen itself. Uses the
// `test` command on each device (glasses: docs' Test session spec, routed
// by SSRC so this app can decode and show it even though normal video is
// always encrypted; gloves: its own test spec, plain 302-byte frames for
// the duration instead of the normal encrypted 318). Both revert to normal
// mode automatically when the test ends (the unsolicited test_done push),
// or immediately on Cancel/leaving this screen.
import { Buffer } from "buffer";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronUp, Circle, Square, Trash2, Upload, Volume2, VolumeX } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { LogActions, Row, Section } from "../components/DebugPanels";
import { GlassesVideoPanel } from "../components/GlassesVideoPanel";
import { GloveHandView } from "../components/GloveHandView";
import { Alert } from "../lib/alert";
import { useDevices } from "../lib/device-context";
import { formatDuration } from "../lib/format";
import { deleteSavedRecording, listSavedRecordings, type SavedRecording } from "../lib/glasses/episode-storage";
import { PreviewRecorder } from "../lib/glasses/preview-recorder";
import { formatBytes } from "../lib/glasses/recording-upload";
import { useNotifications } from "../lib/notifications-context";
import type { AudioRtpPacket, RtpJpegFrame } from "../lib/glasses/rtsp-client";
import { parseRtpHeader } from "../lib/glasses/rtp-jpeg";
import { LiveAudio, type LiveAudioHandle, type SpeakerState } from "../components/LiveAudio";
import { useSkills } from "../lib/skills-context";
import { friendlyError } from "../lib/friendly-error";
import type { GloveSession, GloveSessionState } from "../lib/gloves/glove-session";
import type { WireHandPacket } from "../lib/gloves/protocol";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";
import { RequireAuth } from "../components/RequireAuth";
import { goBack } from "../lib/navigation";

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

const STATE_LABEL: Record<string, string> = {
  ble_ready: "Ready",
  ble_connecting: "Connecting…",
  ble_disconnected: "Not connected",
  idle: "Not connected",
  starting_wifi: "Starting…",
  testing: "Live",
  stopping: "Stopping…",
  recording: "Recording",
  streaming: "Recording",
};

function formatTestRow(state: string, elapsedSeconds: number): string {
  const label = STATE_LABEL[state] ?? "Not connected";
  if (state !== "testing" || elapsedSeconds <= 0) return label;
  return `${label} · ${formatDuration(elapsedSeconds)} / ${formatDuration(TEST_TARGET_SECONDS)}`;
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
    // Real test frames arrive at 50-100 Hz; the hand view redraws at most
    // ~30 times a second, always with the NEWEST packet (a timer picks up
    // whatever arrived last), so it never shows a stale pose.
    let latest: WireHandPacket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubTestPacket = glove.link.on("testPacket", (p) => {
      latest = p;
      if (timer) return;
      const wait = Math.max(0, 33 - (Date.now() - lastUiUpdateRef.current));
      timer = setTimeout(() => {
        timer = null;
        lastUiUpdateRef.current = Date.now();
        if (latest) setPacket(latest);
      }, wait);
    });
    const unsubEpisode = glove.link.on("episodeEvent", (e) => {
      if (e.reason === "test_done") pushLog(`${label}: test ended`);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubState();
      unsubLog();
      unsubTestPacket();
      unsubEpisode();
    };
  }, [glove, label, pushLog]);

  return { state, packet, elapsed };
}

function TestConnectionScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const devices = useDevices();
  const session = devices.glassesSession;
  const leftGlove = devices.leftGloveSession;
  const rightGlove = devices.rightGloveSession;
  const { catalog, useCases } = useSkills();
  // A skill's group title ("Factory"), not its raw key ("FACTORY").
  const groupTitle = (slug: string, category: string) => useCases.find((u) => u.skillSlugs.includes(slug))?.title ?? category;
  const params = useLocalSearchParams<{ skill?: string }>();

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
  const [hand, setHand] = useState<"left" | "right">("right");

  const pushLog = useCallback((line: string) => {
    setLog((prev) => [`${new Date().toLocaleTimeString()}  ${line}`, ...prev].slice(0, 40));
  }, []);

  const left = useGloveTestState(leftGlove, "left glove", pushLog);
  const right = useGloveTestState(rightGlove, "right glove", pushLog);
  const glassesElapsed = useElapsedWhileTesting(glassesState === "testing");

  // ---- Recording what the preview shows (plain test-mode data) for upload.
  const [skillSlug, setSkillSlug] = useState<string | null>(params.skill ?? null);
  const [pickingSkill, setPickingSkill] = useState(false);
  const skill = catalog.find((c) => c.slug === skillSlug) ?? null;
  const recorderRef = useRef<PreviewRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [recStats, setRecStats] = useState({ elapsedSec: 0, frames: 0, gloveFrames: 0 });
  const [saved, setSaved] = useState<SavedRecording[]>([]);
  // Uploads run app-wide (notifications-context), so they keep going if this screen closes.
  const { startUpload, uploads } = useNotifications();
  const uploading = Object.keys(uploads)[0] ?? null;

  const reloadSaved = useCallback(() => {
    try {
      setSaved(listSavedRecordings().filter((r) => r.episodeName.startsWith("preview_")));
    } catch (err) {
      console.warn("[preview] couldn't list saved recordings:", err);
    }
  }, []);
  useFocusEffect(reloadSaved);

  // ---- The glasses' microphone (only glasses that have one): plain test-mode
  // audio is saved with the Preview recording, metered, and (unmuted) played
  // live on the phone's speaker. Encrypted packets can't be read here, same
  // as encrypted video.
  const speakerRef = useRef<LiveAudioHandle>(null);
  const micRef = useRef({ side: null as "left" | "right" | null, packets: 0, encrypted: 0, sumSq: 0, n: 0 });
  const [mic, setMic] = useState<{ side: "left" | "right" | null; packets: number; encrypted: number; level: number }>({ side: null, packets: 0, encrypted: 0, level: 0 });
  const [speakerOn, setSpeakerOn] = useState(false);
  const [speakerState, setSpeakerState] = useState<SpeakerState>("muted");
  const onAudio = useCallback((side: "left" | "right", p: AudioRtpPacket) => {
    const m = micRef.current;
    if (!p.test) {
      m.encrypted++;
      return;
    }
    const header = parseRtpHeader(p.packet);
    if (!header) return;
    const payload = p.packet.slice(header.payloadOffset);
    recorderRef.current?.addAudioPacket(side, header.timestamp, payload);
    m.side ??= side;
    if (side !== m.side) return; // meter / speaker: one microphone
    m.packets++;
    // L16 big-endian -> little-endian for the speaker, and the level
    const le = Buffer.alloc(payload.length & ~1);
    for (let i = 0; i + 1 < payload.length; i += 2) {
      const v = payload.readInt16BE(i);
      le.writeInt16LE(v, i);
      m.sumSq += (v / 32768) ** 2;
      m.n++;
    }
    speakerRef.current?.push(le);
  }, []);
  const onLeftAudio = useCallback((p: AudioRtpPacket) => onAudio("left", p), [onAudio]);
  const onRightAudio = useCallback((p: AudioRtpPacket) => onAudio("right", p), [onAudio]);
  useEffect(() => {
    const t = setInterval(() => {
      const m = micRef.current;
      if (!m.packets && !m.encrypted) return;
      const level = m.n ? Math.min(1, Math.sqrt(m.sumSq / m.n) * 4) : 0;
      m.sumSq = 0;
      m.n = 0;
      setMic({ side: m.side, packets: m.packets, encrypted: m.encrypted, level });
    }, 250);
    return () => clearInterval(t);
  }, []);

  // Stable identities: GlassesVideoPanel reconnects when onFrame changes.
  const onLeftFrame = useCallback((f: RtpJpegFrame) => recorderRef.current?.addVideoFrame("left", f.jpeg, f.rtpTimestamp), []);
  const onRightFrame = useCallback((f: RtpJpegFrame) => recorderRef.current?.addVideoFrame("right", f.jpeg, f.rtpTimestamp), []);
  useEffect(() => {
    const offL = leftGlove.link.on("testFrame", (f) => recorderRef.current?.addGloveFrame("left", f));
    const offR = rightGlove.link.on("testFrame", (f) => recorderRef.current?.addGloveFrame("right", f));
    return () => {
      offL();
      offR();
    };
  }, [leftGlove, rightGlove]);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => {
      const s = recorderRef.current?.stats;
      if (s) setRecStats({ elapsedSec: s.elapsedSec, frames: s.frames.left + s.frames.right, gloveFrames: s.gloveFrames.left + s.gloveFrames.right });
    }, 500);
    return () => clearInterval(t);
  }, [recording]);

  const stopRecording = useCallback(
    (reason?: string) => {
      const rec = recorderRef.current;
      if (!rec) return;
      recorderRef.current = null;
      setRecording(false);
      const summary = rec.finish();
      reloadSaved();
      const nothing = !summary.frames.left && !summary.frames.right && !summary.gloveFrames.left && !summary.gloveFrames.right;
      if (nothing) {
        rec.discard();
        reloadSaved();
        Alert.alert("Nothing recorded", "No data arrived. Please try again.");
      } else if (reason) {
        Alert.alert("Recording saved", `${formatDuration(summary.durationSec)} saved. Upload it below.`);
      }
    },
    [reloadSaved]
  );

  // Back (button, Android back or swipe) while recording asks first, like a skill's recording.
  const navigation = useNavigation();
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (e) => {
        if (!recording) return;
        e.preventDefault();
        Alert.alert("Stop recording?", "Leaving Preview stops the recording. What you recorded so far is saved, and you can upload it later.", [
          { text: "Keep recording", style: "cancel" },
          {
            text: "Stop and leave",
            style: "destructive",
            onPress: () => {
              stopRecording();
              navigation.dispatch(e.data.action);
            },
          },
        ]);
      }),
    [navigation, recording, stopRecording]
  );

  // Leaving the screen saves whatever was recorded (it can be uploaded later).
  useEffect(
    () => () => {
      recorderRef.current?.finish();
    },
    []
  );

  function onRecord() {
    if (!skill) {
      setPickingSkill(true);
      return;
    }
    recorderRef.current = new PreviewRecorder({ skillSlug: skill.slug, skillName: skill.name, environment: skill.category.toLowerCase() });
    setRecStats({ elapsedSec: 0, frames: 0, gloveFrames: 0 });
    setRecording(true);
  }

  async function onUpload(rec: SavedRecording) {
    try {
      // Progress, success and failure also go to the notification bell.
      await startUpload(rec);
    } catch {
      // Shown by the notification banner; the recording stays on the phone.
    } finally {
      reloadSaved();
    }
  }

  function onDelete(rec: SavedRecording) {
    Alert.alert("Delete recording?", "It hasn't been uploaded yet.", [
      { text: "Keep it", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          deleteSavedRecording(rec);
          reloadSaved();
        },
      },
    ]);
  }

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

  // The test session ending (time limit, Cancel, a device dropping) ends the recording too.
  useEffect(() => {
    if (recording && !isTesting) stopRecording("ended");
  }, [recording, isTesting, stopRecording]);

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
      setGlassesTestError("Please connect your gadgets first.");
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
        pushLog(`glasses: test failed (${err instanceof Error ? err.message : String(err)})`);
        setGlassesTestError(friendlyError(err, "glasses"));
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
        setError(friendlyError(err, label.toLowerCase()));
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
    if (recording) stopRecording();
    setBusy(true);
    await Promise.allSettled([session.stopTest(), leftGlove.stopTest(), rightGlove.stopTest()]);
    setBusy(false);
  }

  const errors = [isBusyElsewhere ? "A recording is running. Stop it first." : null, glassesTestError, leftGloveTestError, rightGloveTestError].filter((e): e is string => !!e);
  const live = isTesting || isStarting;

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}>
      <Pressable onPress={() => goBack("/settings")} style={styles.backBtn} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
        <ChevronLeft size={22} color={colors.textPrimary} />
      </Pressable>
      <Text style={styles.title}>Preview</Text>

      <Section title="Status">
        <Row label="Glasses" value={formatTestRow(glassesState, glassesElapsed)} />
        <Row label="Left glove" value={formatTestRow(left.state, left.elapsed)} />
        <Row label="Right glove" value={formatTestRow(right.state, right.elapsed)} />
      </Section>

      {errors.length ? (
        <View style={[styles.notice, styles.noticeError]}>
          <AlertTriangle size={16} color={colors.error} />
          <View style={styles.noticeBody}>
            {errors.map((e) => (
              <Text key={e} style={styles.noticeText}>
                {e}
              </Text>
            ))}
          </View>
        </View>
      ) : null}
      {warnings.length ? (
        <View style={[styles.notice, styles.noticeWarn]}>
          <AlertTriangle size={16} color={colors.sandDark} />
          <View style={styles.noticeBody}>
            {warnings.map((w, i) => (
              <Text key={i} style={styles.noticeText}>
                {w}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {live ? (
        <Button label={busy ? "Stopping…" : "Stop"} variant="danger" loading={busy} disabled={busy} onPress={onCancel} icon={<Square size={16} color={colors.white} />} style={styles.mainBtn} />
      ) : (
        <Button label="Start" loading={busy} disabled={busy || isBusyElsewhere || !anyReady} onPress={onStartTest} style={styles.mainBtn} />
      )}
      {!anyReady && !live ? (
        <Pressable onPress={() => router.push("/gadgets")} hitSlop={8} accessibilityRole="link">
          <Text style={styles.connectHint}>
            Connect your gadgets first. <Text style={styles.connectLink}>Open Gadgets ›</Text>
          </Text>
        </Pressable>
      ) : null}

      <Section title="Stereo Vision">
        <View style={styles.videoBox}>
          <View>
            <Text style={styles.camLabel}>Left</Text>
            {leftRtsp ? (
              <GlassesVideoPanel label="Left" url={leftRtsp} localPort={15000} localAddress={gatewayIp} onLog={pushLog} onFrame={onLeftFrame} onAudioPacket={onLeftAudio} hideLabel />
            ) : (
              <View style={styles.camEmpty}>
                <Text style={styles.camEmptyText}>{glassesState === "starting_wifi" ? "Connecting…" : isTesting ? "Glasses not connected" : "Press Start to see video"}</Text>
              </View>
            )}
          </View>
          <View>
            <Text style={styles.camLabel}>Right</Text>
            {rightRtsp ? (
              <GlassesVideoPanel label="Right" url={rightRtsp} localPort={15010} localAddress={gatewayIp} onLog={pushLog} onFrame={onRightFrame} onAudioPacket={onRightAudio} hideLabel />
            ) : (
              <View style={styles.camEmpty}>
                <Text style={styles.camEmptyText}>{glassesState === "starting_wifi" ? "Connecting…" : isTesting ? "Glasses not connected" : "Press Start to see video"}</Text>
              </View>
            )}
          </View>
        </View>
      </Section>

      {live || mic.packets || mic.encrypted ? (
        <Section title="Microphone">
          {mic.packets ? (
            <>
              <View style={styles.micBar}>
                <View style={[styles.micLevel, { width: `${Math.round(mic.level * 100)}%` }]} />
              </View>
              <Pressable
                onPress={() => setSpeakerOn((v) => !v)}
                style={[styles.speakerButton, speakerOn && styles.speakerButtonOn]}
                accessibilityRole="button"
                accessibilityLabel={speakerOn ? "Mute the glasses microphone" : "Listen to the glasses microphone"}
              >
                {speakerOn ? <VolumeX size={18} color={colors.accent} /> : <Volume2 size={18} color={colors.textPrimary} />}
                <Text style={[styles.speakerLabel, speakerOn && { color: colors.accent }]}>{speakerOn ? "Mute" : "Listen"}</Text>
              </Pressable>
              {speakerOn && speakerState !== "playing" ? (
                <Text style={styles.sectionHint}>{speakerState === "blocked" ? "No sound. Turn up the volume and tap again." : "Starting…"}</Text>
              ) : null}
              <LiveAudio ref={speakerRef} muted={!speakerOn} onState={setSpeakerState} />
            </>
          ) : mic.encrypted ? (
            <Text style={styles.sectionHint}>Audio is encrypted. Listen to it on the dashboard.</Text>
          ) : (
            <Text style={styles.sectionHint}>Waiting for audio…</Text>
          )}
        </Section>
      ) : null}

      <Section title="Gloves">
        <View style={styles.handTabs} accessibilityRole="tablist">
          {(["left", "right"] as const).map((h) => (
            <Pressable
              key={h}
              onPress={() => setHand(h)}
              style={[styles.handTab, hand === h && styles.handTabActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: hand === h }}
            >
              <Text style={[styles.handTabText, hand === h && styles.handTabTextActive]}>{h === "left" ? "Left" : "Right"}</Text>
            </Pressable>
          ))}
        </View>
        {hand === "left" ? (
          <GloveHandView key="left" packet={left.packet} handedness="left" persistKey="left" />
        ) : (
          <GloveHandView key="right" packet={right.packet} handedness="right" persistKey="right" />
        )}
      </Section>

      <Section title="Record">
        <Pressable onPress={() => !recording && setPickingSkill(true)} style={styles.skillPicker} disabled={recording} accessibilityRole="button" accessibilityLabel="Choose a skill">
          <Text style={styles.skillPickerLabel}>Skill</Text>
          <Text style={[styles.skillPickerValue, !skill && styles.skillPickerEmpty]} numberOfLines={1}>
            {skill ? skill.name : "Choose a skill"}
          </Text>
          <ChevronDown size={16} color={colors.textMuted} />
        </Pressable>
        {recording ? (
          <>
            <View style={styles.recRow}>
              <Circle size={12} color={colors.recording} fill={colors.recording} />
              <Text style={styles.recText}>Recording {formatDuration(recStats.elapsedSec)}</Text>
            </View>
            <Button label="Stop and save" variant="danger" icon={<Square size={16} color={colors.white} />} onPress={() => stopRecording()} style={styles.recBtn} />
          </>
        ) : (
          <Button label="Record" icon={<Circle size={16} color={colors.black} />} onPress={onRecord} disabled={!isTesting || !!uploading} style={styles.recBtn} />
        )}
        {!isTesting && !recording ? <Text style={styles.sectionHint}>Press Start to record.</Text> : null}
      </Section>

      {saved.length > 0 && (
        <Section title="Saved recordings">
          {saved.map((rec) => (
            <View key={rec.episodeName} style={styles.savedCard}>
              <Text style={styles.savedTitle}>
                {rec.skillName} · {formatDuration(rec.durationSec)}
              </Text>
              <Text style={styles.sectionHint}>{rec.recordedAt ? new Date(rec.recordedAt).toLocaleString() : ""}</Text>
              {uploads[rec.episodeName] && uploads[rec.episodeName]!.totalBytes > 0 && (
                <Text style={styles.sectionHint}>
                  Uploading {Math.floor((uploads[rec.episodeName]!.sentBytes / uploads[rec.episodeName]!.totalBytes) * 100)}% · {formatBytes(uploads[rec.episodeName]!.totalBytes)}
                </Text>
              )}
              <View style={styles.commandRow}>
                <Button
                  label="Delete"
                  variant="secondary"
                  icon={<Trash2 size={16} color={colors.textPrimary} />}
                  onPress={() => onDelete(rec)}
                  disabled={!!uploading}
                  style={styles.commandBtn}
                />
                <Button
                  label="Upload"
                  icon={<Upload size={16} color={colors.black} />}
                  onPress={() => onUpload(rec)}
                  loading={rec.episodeName in uploads}
                  disabled={!!uploading}
                  style={styles.commandBtn}
                />
              </View>
            </View>
          ))}
        </Section>
      )}

      <Modal visible={pickingSkill} transparent animationType="fade" onRequestClose={() => setPickingSkill(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setPickingSkill(false)}>
          <Pressable style={[styles.modalSheet, { paddingBottom: insets.bottom + spacing.md }]} onPress={() => undefined}>
            <Text style={styles.sectionTitle}>Choose a skill</Text>
            <ScrollView style={{ maxHeight: 420, marginTop: spacing.sm }}>
              {catalog.map((c) => (
                <Pressable
                  key={c.slug}
                  onPress={() => {
                    setSkillSlug(c.slug);
                    setPickingSkill(false);
                  }}
                  style={[styles.skillOption, c.slug === skillSlug && styles.skillOptionActive]}
                >
                  <Text style={styles.skillOptionName}>{c.name}</Text>
                  <Text style={styles.skillOptionCat}>{groupTitle(c.slug, c.category)}</Text>
                </Pressable>
              ))}
              {!catalog.length ? <Text style={styles.sectionHint}>No skills yet. Check your internet.</Text> : null}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {__DEV__ ? (
        <Card style={styles.logCard}>
          <Pressable onPress={() => setLogExpanded((v) => !v)} style={styles.logHeader} accessibilityRole="button">
            <Text style={styles.sectionTitle}>Log{log.length > 0 ? ` (${log.length})` : ""}</Text>
            {logExpanded ? <ChevronUp size={18} color={colors.textMuted} /> : <ChevronDown size={18} color={colors.textMuted} />}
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
      ) : null}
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
  micBar: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.border,
    overflow: "hidden",
    marginTop: spacing.sm,
  },
  micLevel: {
    height: 8,
    backgroundColor: colors.accent,
  },
  notice: {
    flexDirection: "row",
    gap: spacing.sm,
    borderRadius: radii.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  noticeError: {
    backgroundColor: colors.errorSurface,
  },
  noticeWarn: {
    backgroundColor: colors.sandSurface,
  },
  noticeBody: {
    flex: 1,
    gap: 2,
  },
  noticeText: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textPrimary,
  },
  mainBtn: {
    marginBottom: spacing.sm,
  },
  connectHint: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textMuted,
    textAlign: "center",
    marginBottom: spacing.md,
  },
  connectLink: {
    fontFamily: fonts.bodySemiBold,
    color: colors.sandDark,
  },
  speakerButton: {
    alignSelf: "flex-start",
    minHeight: 44,
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  speakerButtonOn: {
    borderColor: colors.accent,
  },
  speakerLabel: {
    fontFamily: fonts.bodySemiBold,
    color: colors.textMuted,
  },
  logHeader: {
    minHeight: 44,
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
  skillPicker: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
  },
  skillPickerLabel: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.textMuted,
    textTransform: "uppercase",
  },
  skillPickerValue: {
    flex: 1,
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textPrimary,
  },
  skillPickerEmpty: {
    color: colors.textMuted,
  },
  recRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  recText: {
    fontFamily: fonts.technical,
    fontSize: 14,
    color: colors.recording,
  },
  recBtn: {
    marginTop: spacing.md,
  },
  savedCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  savedTitle: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 14,
    color: colors.textPrimary,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    padding: spacing.lg,
  },
  skillOption: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  skillOptionActive: {
    backgroundColor: colors.sandSurface,
  },
  skillOptionName: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textPrimary,
  },
  skillOptionCat: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.textMuted,
  },
  commandBtn: {
    flex: 1,
  },
  handTabs: {
    flexDirection: "row",
    alignSelf: "stretch",
    backgroundColor: colors.surface,
    borderRadius: radii.pill,
    padding: 3,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  handTab: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 10,
    borderRadius: radii.pill,
  },
  handTabActive: {
    backgroundColor: colors.accent,
  },
  handTabText: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 13,
    color: colors.textMuted,
  },
  handTabTextActive: {
    color: colors.black,
  },
  camLabel: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.stageText,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  camEmpty: {
    width: "100%",
    aspectRatio: 640 / 480,
    borderRadius: radii.md,
    backgroundColor: colors.stage,
    alignItems: "center",
    justifyContent: "center",
  },
  camEmptyText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.stageText,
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

// Opens on top of whatever screen opened it (root stack, not a tab), so back
// returns there: Settings, a skill, ...
export default function TestConnectionScreenRoute() {
  return (
    <RequireAuth>
      <TestConnectionScreen />
    </RequireAuth>
  );
}
