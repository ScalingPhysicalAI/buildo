// Recording happens via the capture glasses + haptic gloves (BLE pairing,
// video + IMU streamed to this phone over wifi), not the phone's own camera.
//
// The screen only ever shows what is really happening:
//   instructions -> each device's real connection state; Start is blocked
//                   until the glasses and at least one glove are connected
//                   over Bluetooth and the phone has room for the recording.
//   starting     -> the glasses and the connected gloves join Wi-Fi at the
//                   same time (one after another left the later ones' BLE
//                   stale, see glasses-stream.tsx), each with its own visible
//                   step. The recording only counts as started once video
//                   from BOTH cameras and data from every started glove has
//                   actually arrived on the phone; if any of it doesn't
//                   within START_DATA_TIMEOUT_MS, everything is stopped,
//                   nothing is kept and the user is told exactly what's missing.
//   recording    -> one live row per stream (camera L/R, each glove) from the
//                   bytes actually being saved. A stream that goes quiet is
//                   shown red with a vibration; a device that disconnects, a
//                   camera silent for too long or a full phone stops and
//                   SAVES the recording, with the reason.
//   review       -> upload (resumable, with progress) or delete.
import { Redirect, router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { AlertTriangle, Check, Glasses, Hand, Square, Trash2, Upload, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, BackHandler, Easing, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, Vibration, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/Button";
import { GlassesVideoPanel } from "../../components/GlassesVideoPanel";
import { Alert } from "../../lib/alert";
import { useDevices } from "../../lib/device-context";
import { formatDuration } from "../../lib/format";
import { deleteSavedRecording, EpisodeRecorder, freeDiskBytes, listSavedRecordings, type SavedRecording } from "../../lib/glasses/episode-storage";
import { formatBytes } from "../../lib/glasses/recording-upload";
import { useNotifications } from "../../lib/notifications-context";
import type { SessionState } from "../../lib/glasses/glasses-session";
import type { EpisodeEventMessage } from "../../lib/glasses/protocol";
import type { AudioRtpPacket, RawRtpPacket } from "../../lib/glasses/rtsp-client";
import type { GloveSession, GloveSessionState } from "../../lib/gloves/glove-session";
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

function closeOrGoHome() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(app)/train");
  }
}

type Phase = "instructions" | "starting" | "recording" | "saving" | "review";
type Side = "left" | "right";
type StreamKey = "videoLeft" | "videoRight" | "gloveLeft" | "gloveRight";

// Paid skills must record at least this long before Stop is allowed.
// TEMP: shortened from the real 2 minutes (120s) for testing.
const MIN_RECORDING_SECONDS = 10;
/** After every device said "started", data must be arriving within this long. */
const START_DATA_TIMEOUT_MS = 20_000;
/** A stream with no data for this long is shown as stalled (red, vibration). */
const STALL_MS = 3_000;
/** A camera silent this long (while its session still claims to be recording) ends the recording. */
const LOST_MS = 30_000;
/** Recording rate estimate (both cameras + gloves + data), for the free-space checks. */
const BYTES_PER_MINUTE = 45 * 1024 * 1024;
/** Start needs room for at least this long; recording stops when free space falls under the reserve. */
const MIN_START_MINUTES = 10;
const DISK_RESERVE_BYTES = 300 * 1024 * 1024;
/** The server accepts up to 4 hours per recording. */
const MAX_RECORDING_SECONDS = 4 * 60 * 60;

type DeviceStep = { state: "idle" | "joining" | "started" | "failed" | "skipped"; detail?: string };

interface StreamHealth {
  key: StreamKey;
  label: string;
  /** ms since the last data, or null if none yet. */
  quietMs: number | null;
  rate: number;
  unit: string;
}

const STREAM_LABEL: Record<StreamKey, string> = {
  videoLeft: "Glasses camera L",
  videoRight: "Glasses camera R",
  gloveLeft: "Left glove",
  gloveRight: "Right glove",
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wall clock, for event handlers (kept out of the component body for the React compiler's purity check). */
const nowMs = () => Date.now();

export default function SkillDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { catalog } = useSkills();
  const { startUpload, uploads } = useNotifications();
  const devices = useDevices();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [phase, setPhase] = useState<Phase>("instructions");
  const phaseRef = useRef<Phase>("instructions");
  const goPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);
  const [ring] = useState(() => new Animated.Value(1));
  const recorderRef = useRef<EpisodeRecorder | null>(null);
  const episodeRef = useRef<string | null>(null);
  /** Which gloves this recording uses (started successfully). */
  const glovesInUse = useRef<Side[]>([]);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const dataStartedAt = useRef<number | null>(null);

  // Finished recordings of this skill still on the phone, i.e. not uploaded
  // yet (a recording is deleted from the phone only once its upload lands).
  const [saved, setSaved] = useState<SavedRecording[]>([]);
  // Uploads run app-wide (notifications-context), so they keep going if this screen closes.
  const uploading = Object.keys(uploads)[0] ?? null;
  const [currentEpisode, setCurrentEpisode] = useState<string | null>(null);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const reloadSaved = useCallback(() => {
    try {
      setSaved(listSavedRecordings(slug));
    } catch (err) {
      console.warn("[skill] couldn't list saved recordings:", err);
    }
  }, [slug]);
  useFocusEffect(reloadSaved);

  // Live device state, kept current on every phase (the instructions phase
  // shows it too, so the user sees what's connected before pressing Start).
  const [glassesState, setGlassesState] = useState<SessionState>(devices.glassesSession.state);
  const [gloveStates, setGloveStates] = useState<Record<Side, GloveSessionState>>({
    left: devices.leftGloveSession.state,
    right: devices.rightGloveSession.state,
  });
  useEffect(() => {
    const a = devices.glassesSession.on("state", ({ state }) => setGlassesState(state));
    const b = devices.leftGloveSession.on("state", ({ state }) => setGloveStates((s) => ({ ...s, left: state })));
    const c = devices.rightGloveSession.on("state", ({ state }) => setGloveStates((s) => ({ ...s, right: state })));
    return () => {
      a();
      b();
      c();
    };
  }, [devices.glassesSession, devices.leftGloveSession, devices.rightGloveSession]);

  const [steps, setSteps] = useState<{ glasses: DeviceStep; left: DeviceStep; right: DeviceStep }>({
    glasses: { state: "idle" },
    left: { state: "idle" },
    right: { state: "idle" },
  });
  const [leftRtsp, setLeftRtsp] = useState<string | null>(null);
  const [peerRtsp, setPeerRtsp] = useState<string | null>(null);
  const [health, setHealth] = useState<StreamHealth[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);
  const addWarning = useCallback((w: string) => setWarnings((prev) => (prev.includes(w) ? prev : [...prev, w].slice(-4))), []);

  const gloveSession = useCallback((side: Side): GloveSession => (side === "left" ? devices.leftGloveSession : devices.rightGloveSession), [devices]);

  // Stable identity (recorderRef, not state) -- GlassesVideoPanel's own
  // RTSP-connect effect re-runs whenever onRawPacket's identity changes.
  const onLeftPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("left", p.packet, p.encHeader);
  }, []);
  const onRightPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("right", p.packet, p.encHeader);
  }, []);
  // The glasses' microphone (only glasses that have one): saved still
  // encrypted, like video. Test-tagged packets inside an encrypted session
  // aren't part of the recording (video skips those too).
  const onLeftAudio = useCallback((p: AudioRtpPacket) => {
    if (p.test && p.encHeader) return;
    recorderRef.current?.saveAudioPacket("left", p.packet, p.encHeader);
  }, []);
  const onRightAudio = useCallback((p: AudioRtpPacket) => {
    if (p.test && p.encHeader) return;
    recorderRef.current?.saveAudioPacket("right", p.packet, p.encHeader);
  }, []);
  const noLog = useCallback((line: string) => console.log(`[skill-record] ${line}`), []);

  /** Every device listener the recording needs, attached before anything starts (hello arrives during start). */
  const subscribe = useCallback(() => {
    const g = devices.glassesSession;
    const offs = [
      g.link.on("hello", (h) => {
        recorderRef.current?.setHello(h);
        setLeftRtsp(h.rtsp);
      }),
      g.link.on("peer", (p) => setPeerRtsp(p.rtsp)),
      g.link.on("status", (st) => recorderRef.current?.setStatus(st)),
      g.link.on("dataHello", (d) => recorderRef.current?.addDataHello(d)),
      g.link.on("rawDataLine", ({ line }) => recorderRef.current?.appendRawDataLine(line)),
      g.link.on("episodeEvent", (e: EpisodeEventMessage) => {
        if (e.event === "slave_lost") addWarning("The glasses lost the right camera.");
        if (e.event === "slave_back") addWarning("Right camera is back.");
        if (e.event === "battery_low") addWarning("Glasses battery is low.");
        if (e.event === "stop") recorderRef.current?.setSummary(e);
      }),
      g.on("log", ({ line }) => console.log(`[skill-record] glasses: ${line}`)),
      g.on("clockSync", (c) => recorderRef.current?.addClockSync(c)),
    ];
    for (const side of ["left", "right"] as Side[]) {
      const gs = gloveSession(side);
      offs.push(
        gs.link.on("hello", (h) => recorderRef.current?.setGloveHello(side, h)),
        gs.link.on("rawPacket", (p) => recorderRef.current?.saveGloveFrame(side, p.frame)),
        gs.on("clockSync", (c) => recorderRef.current?.addClockSync(c)),
        gs.on("log", ({ line }) => console.log(`[skill-record] ${side} glove: ${line}`))
      );
    }
    return () => offs.forEach((off) => off());
  }, [devices.glassesSession, gloveSession, addWarning]);

  const stopDevices = useCallback(async () => {
    const name = episodeRef.current ?? "";
    await Promise.race([
      Promise.allSettled([
        devices.glassesSession.stopRecording(name),
        devices.leftGloveSession.stopRecording(name),
        devices.rightGloveSession.stopRecording(name),
      ]),
      sleep(8000),
    ]);
  }, [devices]);

  /** Ends the recording and keeps it (stop button, auto-stop, leaving the screen). */
  const finishRecording = useCallback(
    async (reason: string | null) => {
      if (phaseRef.current !== "recording") return;
      goPhase("saving");
      setStopReason(reason);
      if (reason) Vibration.vibrate([0, 400, 200, 400]);
      // Stop the devices first and give the last packets a moment to land.
      await stopDevices();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      try {
        recorder?.finish({ stopReason: reason ?? "stopped by user", gloves: glovesInUse.current });
      } catch (err) {
        Alert.alert("Couldn't finish saving", `${errorText(err)}\n\nThe recording up to the last checkpoint (10 s) is still on the phone.`);
      }
      setLeftRtsp(null);
      setPeerRtsp(null);
      reloadSaved();
      goPhase("review");
    },
    [goPhase, reloadSaved, stopDevices]
  );

  /** Gives up on a start: stops everything, keeps nothing. */
  const abortStart = useCallback(
    async (title: string, message: string) => {
      goPhase("saving");
      await stopDevices();
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      recorderRef.current?.delete();
      recorderRef.current = null;
      setLeftRtsp(null);
      setPeerRtsp(null);
      goPhase("instructions");
      if (title) Alert.alert(title, message);
    },
    [goPhase, stopDevices]
  );

  const entry = catalog.find((s) => s.slug === slug);

  // ---------------------------------------------------------------- start

  const free = freeDiskBytes();
  const roomMinutes = free === null ? null : Math.floor(Math.max(0, free - DISK_RESERVE_BYTES) / BYTES_PER_MINUTE);
  const glassesReady = glassesState === "ble_ready";
  const readyGloves = (["left", "right"] as Side[]).filter((s) => gloveStates[s] === "ble_ready");
  const blocker = !glassesReady
    ? glassesState === "testing" || glassesState === "starting_wifi" || glassesState === "stopping"
      ? "The glasses are busy (a Preview test may still be running). Wait a moment, or end it on the Preview screen."
      : "Connect your glasses first."
    : readyGloves.length === 0
      ? "Connect at least one glove first."
      : roomMinutes !== null && roomMinutes < MIN_START_MINUTES
        ? `Your phone has room for only about ${roomMinutes} min of recording. Upload or delete old recordings to free space.`
        : null;

  async function handleStartRecording() {
    if (!entry) return;
    if (blocker) {
      Alert.alert("Can't start yet", blocker, [
        { text: "OK", style: "cancel" },
        ...(!glassesReady || readyGloves.length === 0 ? [{ text: "Connect devices", onPress: () => router.push("/(app)/pair") }] : []),
      ]);
      return;
    }
    const episodeName = `ep_${entry.slug}_${nowMs()}`;
    episodeRef.current = episodeName;
    setCurrentEpisode(episodeName);
    setStopReason(null);
    setWarnings([]);
    setHealth([]);
    setElapsed(0);
    setBytes(0);
    setLeftRtsp(null);
    setPeerRtsp(null);
    dataStartedAt.current = null;
    glovesInUse.current = [];
    recorderRef.current = new EpisodeRecorder({
      episodeName,
      environment: entry.category.toLowerCase(),
      skillSlug: entry.slug,
      skillName: entry.name,
    });
    unsubscribeRef.current = subscribe();
    const gloves = readyGloves;
    setSteps({
      glasses: { state: "joining" },
      left: gloves.includes("left") ? { state: "joining" } : { state: "skipped" },
      right: gloves.includes("right") ? { state: "joining" } : { state: "skipped" },
    });
    goPhase("starting");

    // All at once -- see the header comment.
    const results = await Promise.allSettled([
      devices.glassesSession.startRecording(episodeName).then(
        () => setSteps((s) => ({ ...s, glasses: { state: "started" } })),
        (err) => {
          setSteps((s) => ({ ...s, glasses: { state: "failed", detail: errorText(err) } }));
          throw err;
        }
      ),
      ...gloves.map((side) =>
        gloveSession(side)
          .startRecording(episodeName)
          .then(
            () => setSteps((s) => ({ ...s, [side]: { state: "started" } })),
            (err) => {
              setSteps((s) => ({ ...s, [side]: { state: "failed", detail: errorText(err) } }));
              throw err;
            }
          )
      ),
    ]);
    if (phaseRef.current !== "starting") return; // cancelled meanwhile

    const glassesResult = results[0];
    const gloveResults = gloves.map((side, i) => ({ side, r: results[i + 1] }));
    const startedGloves = gloveResults.filter((g) => g.r.status === "fulfilled").map((g) => g.side);
    // startRecording() resolves without throwing when it was cancelled; trust the session state too.
    const glassesOk = glassesResult.status === "fulfilled" && devices.glassesSession.state === "recording";
    if (!glassesOk || startedGloves.length === 0) {
      const lines = [
        !glassesOk ? `Glasses: ${glassesResult.status === "rejected" ? errorText(glassesResult.reason) : "didn't start"}` : null,
        ...gloveResults.filter((g) => g.r.status === "rejected").map((g) => `${g.side === "left" ? "Left" : "Right"} glove: ${errorText((g.r as PromiseRejectedResult).reason)}`),
      ].filter(Boolean);
      await abortStart("Recording didn't start", `${lines.join("\n\n")}\n\nNothing was recorded. Check the devices are on and close to the phone, then try again.`);
      return;
    }
    glovesInUse.current = startedGloves;
    for (const g of gloveResults) {
      if (g.r.status === "rejected") addWarning(`${g.side === "left" ? "Left" : "Right"} glove didn't start; recording with the other glove.`);
    }

    // Wait until data from every required stream is actually on the phone.
    const required: StreamKey[] = ["videoLeft", "videoRight", ...startedGloves.map((s) => (s === "left" ? "gloveLeft" : "gloveRight") as StreamKey)];
    const deadline = nowMs() + START_DATA_TIMEOUT_MS;
    let missing: StreamKey[] = required;
    while (nowMs() < deadline) {
      if (phaseRef.current !== "starting") return;
      const st = recorderRef.current?.liveStats();
      if (!st) return;
      missing = required.filter((k) => !st.lastAt[k]);
      if (!missing.length) break;
      await sleep(250);
    }
    if (phaseRef.current !== "starting") return;
    if (missing.length) {
      await abortStart(
        "No data from the devices",
        `They connected, but nothing arrived from: ${missing.map((k) => STREAM_LABEL[k]).join(", ")}.\n\nNothing was recorded. Turn that device off and on, reconnect it, and try again.`
      );
      return;
    }
    recorderRef.current?.markDataStarted();
    dataStartedAt.current = nowMs();
    goPhase("recording");
  }

  function handleCancelStart() {
    abortStart("", "").catch(() => undefined);
  }

  // ---------------------------------------------------------------- live health

  useEffect(() => {
    if (phase !== "recording" && phase !== "starting") return;
    let prev = recorderRef.current?.liveStats() ?? null;
    let prevAt = Date.now();
    let lastDiskCheck = 0;
    let vibratedFor = new Set<StreamKey>();
    const tick = setInterval(() => {
      const rec = recorderRef.current;
      if (!rec) return;
      const now = Date.now();
      const st = rec.liveStats();
      const dt = Math.max(0.001, (now - prevAt) / 1000);
      const keys: StreamKey[] = ["videoLeft", "videoRight", ...glovesInUse.current.map((s) => (s === "left" ? "gloveLeft" : "gloveRight") as StreamKey)];
      if (phaseRef.current === "starting") keys.push(...(["gloveLeft", "gloveRight"] as StreamKey[]).filter((k) => !keys.includes(k) && steps[k === "gloveLeft" ? "left" : "right"].state !== "skipped"));
      const count = (s: typeof st, k: StreamKey) =>
        k === "videoLeft" ? s.packets.left : k === "videoRight" ? s.packets.right : k === "gloveLeft" ? s.gloveFrames.left : s.gloveFrames.right;
      setHealth(
        keys.map((k) => ({
          key: k,
          label: STREAM_LABEL[k],
          quietMs: st.lastAt[k] ? now - st.lastAt[k] : null,
          rate: prev ? Math.max(0, (count(st, k) - count(prev, k)) / dt) : 0,
          unit: k.startsWith("video") ? "packets/s" : "samples/s",
        }))
      );
      setBytes(st.bytes);
      prev = st;
      prevAt = now;
      if (phaseRef.current !== "recording" || dataStartedAt.current === null) return;

      const secs = Math.floor((now - dataStartedAt.current) / 1000);
      setElapsed(secs);
      const stalled = keys.filter((k) => st.lastAt[k] && now - st.lastAt[k] > STALL_MS);
      const fresh = stalled.filter((k) => !vibratedFor.has(k));
      if (fresh.length) Vibration.vibrate(500);
      vibratedFor = new Set(stalled);

      // Auto-stops (the recording so far is kept).
      const lostCamera = (["videoLeft", "videoRight"] as StreamKey[]).find((k) => st.lastAt[k] && now - st.lastAt[k] > LOST_MS);
      if (lostCamera) {
        finishRecording(`${STREAM_LABEL[lostCamera]} sent nothing for ${LOST_MS / 1000} s.`).catch(() => undefined);
        return;
      }
      const usedGloves = glovesInUse.current;
      if (usedGloves.length && usedGloves.every((s) => st.lastAt[s === "left" ? "gloveLeft" : "gloveRight"] && now - st.lastAt[s === "left" ? "gloveLeft" : "gloveRight"] > LOST_MS)) {
        finishRecording(`No glove data for ${LOST_MS / 1000} s.`).catch(() => undefined);
        return;
      }
      if (secs >= MAX_RECORDING_SECONDS) {
        finishRecording("Reached the 4-hour limit for one recording.").catch(() => undefined);
        return;
      }
      if (now - lastDiskCheck > 15_000) {
        lastDiskCheck = now;
        const freeNow = freeDiskBytes();
        if (freeNow !== null && freeNow < DISK_RESERVE_BYTES) finishRecording("The phone is almost out of storage.").catch(() => undefined);
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [phase, steps, finishRecording]);

  // A device dropping out while recording.
  useEffect(() => {
    if (phase !== "recording") return;
    if (glassesState !== "recording" && glassesState !== "stopping") {
      finishRecording("The glasses disconnected.").catch(() => undefined);
      return;
    }
    const used = glovesInUse.current;
    const down = used.filter((s) => gloveStates[s] !== "streaming" && gloveStates[s] !== "stopping");
    if (used.length && down.length === used.length) {
      finishRecording(used.length > 1 ? "Both gloves disconnected." : `The ${used[0]} glove disconnected.`).catch(() => undefined);
    } else if (down.length) {
      addWarning(`${down[0] === "left" ? "Left" : "Right"} glove disconnected; still recording with the other glove.`);
    }
  }, [phase, glassesState, gloveStates, finishRecording, addWarning]);

  // Leaving the screen can't silently abandon a recording.
  useEffect(() => {
    if (phase !== "recording" && phase !== "starting" && phase !== "saving") return;
    const ask = (proceed: () => void) => {
      if (phaseRef.current === "saving") return;
      Alert.alert(
        phaseRef.current === "starting" ? "Cancel starting?" : "Stop recording?",
        phaseRef.current === "starting" ? "Nothing has been recorded yet." : "The recording so far will be saved.",
        [
          { text: "Keep going", style: "cancel" },
          {
            text: phaseRef.current === "starting" ? "Cancel" : "Stop and save",
            style: "destructive",
            onPress: () => {
              const done = phaseRef.current === "starting" ? abortStart("", "") : finishRecording(null);
              done.then(proceed).catch(() => undefined);
            },
          },
        ]
      );
    };
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      ask(() => undefined);
      return true;
    });
    const unsub = navigation.addListener("beforeRemove", (e) => {
      if (phaseRef.current !== "recording" && phaseRef.current !== "starting" && phaseRef.current !== "saving") return;
      e.preventDefault();
      ask(() => navigation.dispatch(e.data.action));
    });
    return () => {
      back.remove();
      unsub();
    };
  }, [phase, navigation, abortStart, finishRecording]);

  // Last resort on unmount (e.g. the whole app navigating away): keep what was recorded.
  useEffect(() => {
    return () => {
      const rec = recorderRef.current;
      if (!rec) return;
      recorderRef.current = null;
      unsubscribeRef.current?.();
      const name = episodeRef.current ?? "";
      devices.glassesSession.stopRecording(name).catch(() => undefined);
      devices.leftGloveSession.stopRecording(name).catch(() => undefined);
      devices.rightGloveSession.stopRecording(name).catch(() => undefined);
      try {
        // Keep anything that got data (recording, or mid-save); only a start that never got data is thrown away.
        if (dataStartedAt.current !== null) rec.finish({ stopReason: "left the recording screen" });
        else rec.delete();
      } catch {
        // recording.json lets the saved list recover it.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  if (!entry) return <Redirect href="/(app)/train" />;

  const displayStatus = getDisplayStatus(entry.collection);
  const current = saved.find((r) => r.episodeName === currentEpisode) ?? null;
  const canStop = elapsed >= MIN_RECORDING_SECONDS;

  function handleStopRecording() {
    if (!canStop) return;
    finishRecording(null).catch(() => undefined);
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
          if (rec.episodeName === episodeRef.current) goPhase("instructions");
        },
      },
    ]);
  }

  async function handleUpload(rec: SavedRecording) {
    try {
      // Progress, success and failure also go to the notification bell.
      await startUpload(rec);
      if (rec.episodeName === episodeRef.current) goPhase("instructions");
    } catch {
      // Shown by the notification banner; the recording stays on the phone.
    } finally {
      reloadSaved();
    }
  }

  const uploadLabel = (rec: SavedRecording) => {
    const p = uploads[rec.episodeName];
    return p && p.totalBytes ? `${Math.floor((p.sentBytes / p.totalBytes) * 100)}% · ${formatBytes(p.sentBytes)} of ${formatBytes(p.totalBytes)}` : null;
  };

  // ---------------------------------------------------------------- live screens

  if (phase === "starting" || phase === "recording" || phase === "saving") {
    const recording = phase === "recording";
    const stepRow = (label: string, step: DeviceStep) =>
      step.state === "skipped" ? null : (
        <View key={label} style={styles.healthRow}>
          <View style={[styles.dot, { backgroundColor: step.state === "started" ? colors.success : step.state === "failed" ? colors.recording : colors.sandDark }]} />
          <Text style={styles.healthLabel}>{label}</Text>
          <Text style={[styles.healthDetail, step.state === "failed" && { color: colors.recording }]} numberOfLines={2}>
            {step.state === "joining" ? "Joining Wi-Fi…" : step.state === "started" ? "Started" : step.state === "failed" ? (step.detail ?? "Failed") : ""}
          </Text>
        </View>
      );
    const anyStalled = health.some((h) => h.quietMs !== null && h.quietMs > STALL_MS);

    return (
      <ScrollView style={styles.cameraContainer} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={[styles.cameraOverlay, { paddingTop: insets.top + spacing.lg, minHeight: windowHeight }]}>
          <View style={[styles.liveBadge, recording && !anyStalled ? styles.liveBadgeOn : null, anyStalled && recording ? styles.liveBadgeBad : null]}>
            <View style={[styles.dot, { backgroundColor: recording ? (anyStalled ? colors.recording : colors.success) : colors.textMuted }]} />
            <Text style={styles.liveBadgeText}>
              {phase === "starting" ? "Starting devices…" : phase === "saving" ? "Saving…" : anyStalled ? "Data interrupted" : "Recording · all data arriving"}
            </Text>
          </View>

          <View style={styles.healthCard}>
            {phase === "starting" && (
              <>
                {stepRow("Glasses", steps.glasses)}
                {stepRow("Left glove", steps.left)}
                {stepRow("Right glove", steps.right)}
                <View style={styles.divider} />
              </>
            )}
            {health.map((h) => {
              const ok = h.quietMs !== null && h.quietMs <= STALL_MS;
              return (
                <View key={h.key} style={styles.healthRow}>
                  <View style={[styles.dot, { backgroundColor: ok ? colors.success : h.quietMs === null ? colors.sandDark : colors.recording }]} />
                  <Text style={styles.healthLabel}>{h.label}</Text>
                  <Text style={[styles.healthDetail, !ok && h.quietMs !== null && { color: colors.recording }]}>
                    {h.quietMs === null ? "Waiting for data…" : ok ? `${Math.round(h.rate)} ${h.unit}` : `No data for ${Math.round(h.quietMs / 1000)} s`}
                  </Text>
                </View>
              );
            })}
            {health.length === 0 && phase === "starting" && <Text style={styles.healthDetail}>Waiting for the devices to connect…</Text>}
          </View>

          {warnings.map((w) => (
            <View key={w} style={styles.warning}>
              <AlertTriangle size={14} color={colors.white} />
              <Text style={styles.warningText}>{w}</Text>
            </View>
          ))}

          {/* Kept mounted but not shown: onRawPacket is what saves every video
              packet (EpisodeRecorder.saveVideoPacket) -- removing these would
              stop video from being recorded at all. */}
          <View style={styles.hiddenCapture} pointerEvents="none">
            <GlassesVideoPanel label="Left (master)" url={leftRtsp} localPort={15000} localAddress={devices.glassesSession.gatewayIp} onLog={noLog} onRawPacket={onLeftPacket} onAudioPacket={onLeftAudio} hideLabel />
            <GlassesVideoPanel label="Right (slave)" url={peerRtsp} localPort={15010} localAddress={devices.glassesSession.gatewayIp} onLog={noLog} onRawPacket={onRightPacket} onAudioPacket={onRightAudio} hideLabel />
          </View>

          {recording ? (
            <>
              <Text style={styles.cameraTimer}>{formatDuration(elapsed)}</Text>
              <Text style={styles.cameraHint}>{formatBytes(bytes)} saved on the phone</Text>
              <View style={styles.recordControlsRow}>
                <Pressable onPress={handleStopRecording} disabled={!canStop} style={styles.recordButtonWrap}>
                  <Animated.View style={[styles.recordRing, { transform: [{ scale: ring }] }]} />
                  <View style={[styles.stopButton, !canStop && styles.stopButtonDisabled]}>
                    <Square size={26} color={colors.white} fill={colors.white} />
                  </View>
                </Pressable>
              </View>
              <Text style={styles.cameraHint}>{!canStop ? `Keep recording — ${MIN_RECORDING_SECONDS - elapsed}s more` : "Tap stop when you're done"}</Text>
            </>
          ) : phase === "starting" ? (
            <>
              <Text style={styles.cameraHint}>The timer starts once video and glove data are actually arriving.</Text>
              <Button label="Cancel" variant="secondary" onPress={handleCancelStart} style={{ alignSelf: "stretch" }} />
            </>
          ) : (
            <Text style={styles.cameraHint}>Stopping the devices and saving the recording…</Text>
          )}
        </View>
      </ScrollView>
    );
  }

  // ---------------------------------------------------------------- instructions / review

  const chip = (label: string, ok: boolean) => (
    <View key={label} style={styles.chip}>
      <View style={[styles.dotSmall, { backgroundColor: ok ? colors.success : colors.border }]} />
      <Text style={[styles.chipText, ok && { color: colors.textPrimary }]}>{label}</Text>
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={[styles.container, { paddingTop: insets.top + spacing.md, paddingBottom: spacing.xl }]}>
      <Pressable onPress={closeOrGoHome} style={styles.closeBtn} hitSlop={12}>
        <X size={20} color={colors.textPrimary} />
      </Pressable>

      <Text style={styles.name}>{entry.name}</Text>
      <View style={styles.categoryRow}>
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
          <Text style={styles.reviewTitle}>Recording saved</Text>
          <Text style={styles.reviewMeta}>
            {formatDuration(current?.durationSec ?? elapsed)} recorded · {formatBytes(bytes)}
          </Text>
          {stopReason && (
            <View style={styles.stopReason}>
              <AlertTriangle size={14} color={colors.recording} />
              <Text style={styles.stopReasonText}>Stopped automatically: {stopReason}</Text>
            </View>
          )}
          {current && uploadLabel(current) && <Text style={styles.progressText}>{uploadLabel(current)}</Text>}
          {uploading && <Text style={styles.reviewMeta}>You can leave this screen; the upload continues (see the bell on the Skills tab). Keep the app open. If it stops, tap Upload again; it continues where it left off.</Text>}
          <View style={styles.reviewActions}>
            <Button
              label="Delete"
              variant="secondary"
              icon={<Trash2 size={18} color={colors.textPrimary} />}
              onPress={() => (current ? handleDelete(current) : goPhase("instructions"))}
              disabled={!!uploading}
              style={{ flex: 1 }}
            />
            <Button
              label="Upload"
              icon={<Upload size={18} color={colors.white} />}
              onPress={() => current && handleUpload(current)}
              loading={!!current && current.episodeName in uploads}
              disabled={!current || !!uploading}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      ) : (
        <>
          <Text style={styles.instructionsLabel}>How to record it</Text>
          <Text style={styles.instructions}>{entry.instructions}</Text>

          {/* Device status: one small line, not the main thing on the screen. */}
          <Pressable style={styles.statusStrip} onPress={() => router.push("/(app)/pair")} hitSlop={6}>
            {chip("Glasses", glassesReady)}
            {chip("L glove", gloveStates.left === "ble_ready")}
            {chip("R glove", gloveStates.right === "ble_ready")}
            <Text style={styles.chipText}>· {roomMinutes === null ? "storage ?" : roomMinutes >= 600 ? "10+ h free" : `${roomMinutes} min free`}</Text>
          </Pressable>
          {blocker && (
            <Pressable onPress={() => router.push("/(app)/pair")} hitSlop={6}>
              <Text style={styles.statusHint}>
                {blocker}
                {!glassesReady || readyGloves.length === 0 ? <Text style={styles.statusLink}> Connect ›</Text> : null}
              </Text>
            </Pressable>
          )}

          {saved.map((rec) => (
            <View key={rec.episodeName} style={styles.pendingCard}>
              <Text style={styles.pendingTitle}>Not uploaded yet</Text>
              <Text style={styles.reviewMeta}>
                {formatDuration(rec.durationSec)} recorded{rec.recordedAt ? ` · ${new Date(rec.recordedAt).toLocaleString()}` : ""}
              </Text>
              {uploadLabel(rec) && <Text style={styles.progressText}>{uploadLabel(rec)}</Text>}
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
                  loading={rec.episodeName in uploads}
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

          {displayStatus === "rerecord" && (
            <View style={styles.rerecordCard}>
              <AlertTriangle size={16} color={colors.recording} />
              <View style={{ flex: 1 }}>
                <Text style={styles.pendingTitle}>Your reviewer asked you to record this again</Text>
                {entry.collection?.review?.note ? <Text style={styles.rerecordNote}>“{entry.collection.review.note}”</Text> : null}
              </View>
            </View>
          )}
          {displayStatus === "available" || displayStatus === "rerecord" ? (
            <>
              <Button label="Start recording" onPress={handleStartRecording} disabled={!!blocker} style={{ marginTop: spacing.lg }} />
              <Button
                label="Preview"
                variant="secondary"
                onPress={() => router.push(`/glasses-stream?skill=${encodeURIComponent(entry.slug)}`)}
                style={{ marginTop: spacing.sm }}
              />
            </>
          ) : displayStatus === "uploaded" || displayStatus === "trained" || displayStatus === "training" ? (
            <View style={styles.statusCardSuccess}>
              <Check size={18} color={colors.success} />
              <Text style={styles.statusText}>Uploaded</Text>
            </View>
          ) : (
            <View style={styles.statusCard}>
              <Text style={styles.statusText}>That recording didn&apos;t go through. You can record again.</Text>
              <Button label="Record again" onPress={handleStartRecording} disabled={!!blocker} style={{ marginTop: spacing.md }} />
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
  categoryRow: {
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
  healthCard: {
    alignSelf: "stretch",
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: radii.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  healthRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  healthLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.white,
    width: 130,
  },
  healthDetail: {
    flex: 1,
    fontFamily: fonts.technical,
    fontSize: 12,
    color: "rgba(255,255,255,0.75)",
    textAlign: "right",
  },
  divider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.15)",
    marginVertical: spacing.xs,
  },
  liveBadgeOn: {
    backgroundColor: "rgba(46,160,67,0.25)",
  },
  liveBadgeBad: {
    backgroundColor: "rgba(220,38,38,0.35)",
  },
  warning: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: "rgba(220,38,38,0.35)",
    borderRadius: radii.md,
    padding: spacing.sm,
  },
  warningText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.white,
  },
  statusStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  dotSmall: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  chipText: {
    fontFamily: fonts.technical,
    fontSize: 11,
    color: colors.textMuted,
  },
  statusHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 4,
  },
  statusLink: {
    fontFamily: fonts.bodySemiBold,
    color: colors.accent,
  },
  devicesCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginTop: spacing.lg,
    gap: spacing.sm,
  },
  devicesTitle: {
    fontFamily: fonts.technical,
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.textMuted,
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  deviceLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textPrimary,
    flex: 1,
  },
  deviceDetail: {
    fontFamily: fonts.technical,
    fontSize: 12,
    color: colors.textMuted,
  },
  devicesHint: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.textMuted,
    marginTop: spacing.xs,
  },
  stopReason: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  stopReasonText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.recording,
  },
  rerecordCard: {
    flexDirection: "row",
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.recording,
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  rerecordNote: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textPrimary,
    marginTop: spacing.xs,
  },
  progressText: {
    fontFamily: fonts.technical,
    fontSize: 13,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
});
