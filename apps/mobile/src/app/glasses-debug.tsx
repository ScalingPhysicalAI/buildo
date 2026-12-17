// Developer screen for the real glasses connection -- BLE stays on always;
// recording brings Wi-Fi up for the episode and drops it on stop.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../components/Button";
import { LogActions, Row, Section, STATE_LABEL } from "../components/DebugPanels";
import { GlassesVideoPanel } from "../components/GlassesVideoPanel";
import { GloveHandView } from "../components/GloveHandView";
import { isLikelyGlasses, type Device } from "../lib/ble/nordic-uart-link";
import { useDevices } from "../lib/device-context";
import { deleteLocalFile, EpisodeRecorder } from "../lib/glasses/episode-storage";
import { uploadEpisodeZip } from "../lib/glasses/episode-upload";
import type { SessionState } from "../lib/glasses/glasses-session";
import type { EpisodeEventMessage, HelloMessage, PeerMessage, StatusMessage } from "../lib/glasses/protocol";
import type { RawRtpPacket } from "../lib/glasses/rtsp-client";
import type { GloveSession, GloveSessionState } from "../lib/gloves/glove-session";
import { GLOVE_STATE_LABEL } from "../lib/gloves/glove-session";
import type {
  HelloMessage as GloveHelloMessage,
  StatusMessage as GloveStatusMessage,
  WireHandPacket,
} from "../lib/gloves/protocol";
import { generateDummyHandPacket } from "../lib/gloves/dummy-hand-data";
import { useSkills } from "../lib/skills-context";
import type { SkillCatalogEntry } from "../lib/skills-api";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";
import { RequireAuth } from "../components/RequireAuth";

const SCAN_DURATION_MS = 15000;

// One glove's own connection/live state, written once and used for both
// sides -- they're otherwise fully independent (separate BLE connections,
// separate Wi-Fi joins), never sharing state the way a single old "gloves"
// section used to imply. Doesn't touch the episode recorder -- see the
// left glove's own extra wiring below for why only one side feeds it today.
function useGloveDebugState(glove: GloveSession, pushLog: (line: string) => void) {
  const [state, setState] = useState<GloveSessionState>(() => glove.state);
  const [hello, setHello] = useState<GloveHelloMessage | null>(null);
  const [status, setStatus] = useState<GloveStatusMessage | null>(null);
  const [packetCount, setPacketCount] = useState(0);

  useEffect(() => {
    const unsubState = glove.on("state", ({ state }) => {
      // Deliberately doesn't clear hello/status/packetCount on any state
      // change (e.g. leaving "streaming" on stop) -- recorded data must
      // stay visible until it's actually been uploaded, not get zeroed
      // out the moment recording ends or the connection blips. Nothing
      // in this hook resets these; a fresh count only starts on a full
      // app reload.
      setState(state);
    });
    const unsubLog = glove.on("log", ({ line }) => pushLog(line));
    const unsubHello = glove.link.on("hello", setHello);
    const unsubStatus = glove.link.on("status", setStatus);
    const unsubRawPacket = glove.link.on("rawPacket", () => setPacketCount((c) => c + 1));

    return () => {
      unsubState();
      unsubLog();
      unsubHello();
      unsubStatus();
      unsubRawPacket();
    };
  }, [glove, pushLog]);

  return { state, hello, status, packetCount };
}

function GloveLiveStateRows({
  hello,
  status,
  packetCount,
}: {
  hello: GloveHelloMessage | null;
  status: GloveStatusMessage | null;
  packetCount: number;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <>
      {hello ? (
        <>
          <Row label="Firmware" value={hello.fw} />
          <Row label="Wi-Fi" value={`${hello.wifi.connected} / ssid=${hello.wifi.ssid ?? "?"}`} />
          <Row label="Reconnected" value={String(hello.reconnected)} />
        </>
      ) : (
        <Text style={styles.sectionHint}>No hello yet.</Text>
      )}
      {status ? (
        <>
          <Row label="Wi-Fi RSSI" value={status.wifi.rssi != null ? `${status.wifi.rssi} dBm` : "?"} />
          <Row label="Data sent / dropped / replayed" value={`${status.data.sent} / ${status.data.dropped} / ${status.data.replay_dropped}`} />
        </>
      ) : null}
      <Row label="Packets received (data channel)" value={String(packetCount)} />
    </>
  );
}

function GlassesDebugScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // Shares the one app-wide GlassesSession from DeviceProvider -- don't
  // construct a second one here, it'll double-bind the TCP servers.
  const devices = useDevices();
  const session = devices.glassesSession;
  const leftGlove = devices.leftGloveSession;
  const rightGlove = devices.rightGloveSession;
  const { catalog, recordUpload } = useSkills();
  const recorderRef = useRef<EpisodeRecorder | null>(null);
  const lastDurationSecRef = useRef<number | undefined>(undefined);

  // Lazy initializers: the session may already be past "idle".
  const [sessionState, setSessionState] = useState<SessionState>(() => session.state);
  const [episodeName, setEpisodeName] = useState("ep_0001");
  const [hello, setHello] = useState<HelloMessage | null>(null);
  const [status, setStatus] = useState<StatusMessage | null>(null);
  const [peerRtsp, setPeerRtsp] = useState<string | null>(null);
  const [gatewayIp, setGatewayIp] = useState<string | null>(() => session.gatewayIp);
  const [frameCount, setFrameCount] = useState(0);
  const [commandBusy, setCommandBusy] = useState<string | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  // User intent, separate from session state -- Stop must be pressable
  // immediately on Start, not only once the state reaches "recording".
  const [userWantsRecording, setUserWantsRecording] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scannedDevices, setScannedDevices] = useState<Map<string, Device>>(new Map());
  const [bleConnecting, setBleConnecting] = useState<string | null>(null);
  const [bleError, setBleError] = useState<string | null>(null);
  const [hotspotInfo, setHotspotInfo] = useState<string | null>(null);

  const [environmentInput, setEnvironmentInput] = useState("");
  const [skillSlugInput, setSkillSlugInput] = useState("");
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [hasRecording, setHasRecording] = useState(false);
  // Last few raw data-channel lines, newest first -- shown as-is (still
  // encrypted JSON envelopes once the board's encryption is on) so you can
  // see that *something* is actually arriving, since "Live video" can't
  // show a preview anymore either.
  const [rawLines, setRawLines] = useState<string[]>([]);
  const [leftPacketCount, setLeftPacketCount] = useState(0);
  const [rightPacketCount, setRightPacketCount] = useState(0);

  const [gloveDemoMode, setGloveDemoMode] = useState(false);
  const [dummyGlovePacket, setDummyGlovePacket] = useState<WireHandPacket | null>(null);

  const pushLog = useCallback((line: string) => {
    setLog((prev) => [`${new Date().toLocaleTimeString()}  ${line}`, ...prev].slice(0, 80));
  }, []);

  const leftGloveState = useGloveDebugState(leftGlove, pushLog);
  const rightGloveState = useGloveDebugState(rightGlove, pushLog);

  // Stable identity -- GlassesVideoPanel's own RTSP-connect effect re-runs
  // whenever onRawPacket's identity changes, same reason the Skill
  // recording screen's own callbacks are useCallback'd. Raw, undecoded
  // packets -- see rtsp-client.ts and episode-storage.ts.
  const onLeftPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("left", p.packet, p.encHeader);
    setLeftPacketCount((c) => c + 1);
  }, []);
  const onRightPacket = useCallback((p: RawRtpPacket) => {
    recorderRef.current?.saveVideoPacket("right", p.packet, p.encHeader);
    setRightPacketCount((c) => c + 1);
  }, []);

  useEffect(() => {
    // Only this screen's own listeners -- start()/destroy() belong to
    // DeviceProvider, since this is the one shared, app-wide session.
    const unsubState = session.on("state", ({ state }) => {
      setSessionState((prev) => {
        // Clear stale data whenever leaving an active Wi-Fi session, not
        // just "recording" -- this listener is always subscribed (debug
        // screen's own Start Episode button has nothing to do with it), so
        // if the LAST active session was actually started from the Test
        // screen ("testing", never "recording" from this screen's point of
        // view), the old `prev === "recording"` check never fired and
        // hello/peerRtsp just sat there forever holding that session's RTSP
        // URL. The next time BLE connects (or fails to, same as now) and
        // this panel re-renders, it tries to reconnect to that dead
        // board/hotspot -- which can genuinely finish a TCP connect against
        // whatever's left of the old network state and then hang, which is
        // exactly what an "RTSP OPTIONS: timed out" error with no fresh
        // hello in between looks like.
        const wasActive = prev === "recording" || prev === "testing" || prev === "starting_wifi";
        const isActive = state === "recording" || state === "testing" || state === "starting_wifi";
        if (wasActive && !isActive) {
          setHello(null);
          setStatus(null);
          setPeerRtsp(null);
          setFrameCount(0);
          setRawLines([]);
          setLeftPacketCount(0);
          setRightPacketCount(0);
        }
        return state;
      });
      setGatewayIp(session.gatewayIp);
    });
    const unsubLog = session.on("log", ({ line }) => pushLog(line));
    // See glasses-stream.tsx's identical comment on its own hello/peer
    // listeners -- same stale-gatewayIp race applies here too (leftRtsp
    // below is derived straight from `hello`, so it goes non-null at the
    // exact same moment), just less likely to be hit by luck of timing.
    const unsubHello = session.link.on("hello", (h) => {
      setGatewayIp(session.gatewayIp);
      setHello(h);
      recorderRef.current?.setHello(h);
    });
    const unsubStatus = session.link.on("status", (s) => {
      setStatus(s);
      recorderRef.current?.setStatus(s);
    });
    const unsubPeer = session.link.on("peer", (p: PeerMessage) => {
      setGatewayIp(session.gatewayIp);
      setPeerRtsp(p.rtsp);
    });
    const unsubEpisode = session.link.on("episodeEvent", (e: EpisodeEventMessage) => pushLog(`episode: ${e.event}`));
    const unsubDataHello = session.link.on("dataHello", (d) => recorderRef.current?.addDataHello(d));
    // Counts every data-channel line (hello/marker/frame-or-encrypted) --
    // was "frames received" when the content was readable; now that it's
    // encrypted, a per-line count is all this app can still show.
    const unsubRawLine = session.link.on("rawDataLine", ({ line }) => {
      setFrameCount((c) => c + 1);
      setRawLines((prev) => [line, ...prev].slice(0, 20));
      recorderRef.current?.appendRawDataLine(line);
    });

    return () => {
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
      unsubState();
      unsubLog();
      unsubHello();
      unsubStatus();
      unsubPeer();
      unsubEpisode();
      unsubDataHello();
      unsubRawLine();
    };
  }, [session, pushLog]);

  // The generic connection/live state for both gloves is handled by
  // useGloveDebugState() above (called once per side). This is just the
  // episode recorder's own extra wiring on top of that -- each glove feeds
  // its own side (see episode-storage.ts), so both end up in their own
  // file instead of one overwriting or interleaving with the other.
  useEffect(() => {
    const unsubLeftHello = leftGlove.link.on("hello", (h) => recorderRef.current?.setGloveHello("left", h));
    const unsubRightHello = rightGlove.link.on("hello", (h) => recorderRef.current?.setGloveHello("right", h));
    // Bytes 16-317 are encrypted (DATA_ENCRYPTION.md) -- this app has no key,
    // so unlike the old plaintext path, there's nothing to decode and show
    // live here. Store the raw frame for later server-side decrypt instead.
    const unsubLeftPacket = leftGlove.link.on("rawPacket", (p) => recorderRef.current?.saveGloveFrame("left", p.frame));
    const unsubRightPacket = rightGlove.link.on("rawPacket", (p) => recorderRef.current?.saveGloveFrame("right", p.frame));

    return () => {
      unsubLeftHello();
      unsubRightHello();
      unsubLeftPacket();
      unsubRightPacket();
    };
  }, [leftGlove, rightGlove]);

  // Preview-only: generates synthetic packets in the exact shape a real
  // glove sends, so the hand rig below can be demoed/tested with no
  // physical glove connected at all. Never touches glovePacket/glove state
  // above -- GloveHandView just gets fed whichever source is on.
  useEffect(() => {
    if (!gloveDemoMode) return;
    const startedAt = Date.now();
    let seq = 0;
    const timer = setInterval(() => {
      setDummyGlovePacket(generateDummyHandPacket(Date.now() - startedAt, seq++));
    }, 66);
    return () => {
      clearInterval(timer);
      setDummyGlovePacket(null);
    };
  }, [gloveDemoMode]);

  async function onStartRecording() {
    setRecordingError(null);
    setUploadError(null);
    setCommandBusy("start");
    setUserWantsRecording(true);
    // A previous recording that finished but was never uploaded (hasRecording
    // still true from last time) would otherwise just sit there, orphaned --
    // recorderRef below gets reassigned to the new episode with nothing ever
    // deleting the old one's directory on disk. Wipe it before starting the
    // new one, same as pressing "Delete recording" would.
    if (recorderRef.current) {
      recorderRef.current.delete();
      recorderRef.current = null;
    }
    recorderRef.current = new EpisodeRecorder({
      episodeName,
      environment: environmentInput || "debug",
      skillSlug: skillSlugInput || "debug",
      skillName: skillSlugInput || "debug",
    });
    setHasRecording(false);

    // Glasses and both gloves start independently now -- each gets its
    // own try/catch so one failing, or simply not being BLE-ready, never
    // blocks any of the others.
    const glassesReady = sessionState === "ble_ready";
    const leftReady = leftGloveState.state === "ble_ready";
    const rightReady = rightGloveState.state === "ble_ready";

    if (!glassesReady && !leftReady && !rightReady) {
      setRecordingError("Nothing is connected (BLE ready) -- connect the glasses and/or at least one glove first.");
      setUserWantsRecording(false);
      setCommandBusy(null);
      return;
    }

    if (glassesReady) {
      try {
        await session.startRecording(episodeName);
      } catch (err) {
        setRecordingError(err instanceof Error ? err.message : String(err));
      }
    } else {
      pushLog("glasses: not connected -- skipping");
    }
    setCommandBusy(null);

    if (leftReady) {
      leftGlove.startRecording(episodeName).catch((err) => {
        pushLog(`left glove: failed to start Wi-Fi (${err instanceof Error ? err.message : String(err)})`);
      });
    }
    if (rightReady) {
      rightGlove.startRecording(episodeName).catch((err) => {
        pushLog(`right glove: failed to start Wi-Fi (${err instanceof Error ? err.message : String(err)})`);
      });
    }
  }

  async function onStopRecording() {
    setCommandBusy("stop");
    try {
      await session.stopRecording(episodeName);
    } catch (err) {
      // Caught, not left to propagate -- an exception here used to skip
      // the gloves stop below entirely, since this used to be a bare
      // try/finally with no catch.
      pushLog(`glasses: stop failed (${err instanceof Error ? err.message : String(err)})`);
    } finally {
      lastDurationSecRef.current = recorderRef.current?.finish().durationSec;
      setHasRecording(true);
      setCommandBusy(null);
      setUserWantsRecording(false);
      setHello(null);
      setStatus(null);
      setPeerRtsp(null);
      setFrameCount(0);
      setRawLines([]);
      setLeftPacketCount(0);
      setRightPacketCount(0);
    }

    // Independent of glasses' own stop above -- best-effort, never throws
    // into it. Not gated on glasses having been started at all.
    if (leftGloveState.state === "streaming" || leftGloveState.state === "starting_wifi") {
      leftGlove.stopRecording(episodeName).catch((err) => {
        pushLog(`left glove: failed to stop cleanly (${err instanceof Error ? err.message : String(err)})`);
      });
    }
    if (rightGloveState.state === "streaming" || rightGloveState.state === "starting_wifi") {
      rightGlove.stopRecording(episodeName).catch((err) => {
        pushLog(`right glove: failed to stop cleanly (${err instanceof Error ? err.message : String(err)})`);
      });
    }
  }

  async function onUpload() {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (!skillSlugInput.trim() || !environmentInput.trim()) {
      setUploadError("Fill in both Environment and Skill slug before uploading -- they must match a real skill in the catalog.");
      return;
    }
    setUploadError(null);
    setUploadBusy(true);
    try {
      const { file: zipFile, sizeBytes } = recorder.buildZip();
      const collection = await recordUpload(
        skillSlugInput.trim(),
        `${episodeName}.zip`,
        lastDurationSecRef.current,
        sizeBytes,
        true // debug -- skips the server's real-recording minimum-length rule
      );
      await uploadEpisodeZip(zipFile, collection.id, environmentInput.trim(), skillSlugInput.trim());
      deleteLocalFile(zipFile);
      recorder.delete();
      recorderRef.current = null;
      setHasRecording(false);
      pushLog(`upload: done (${collection.id})`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed -- the recording is still saved on your phone.");
    } finally {
      setUploadBusy(false);
    }
  }

  // For a finished recording the user has decided not to upload -- frees
  // the space now instead of leaving it to the next Start press (which
  // cleans up silently) or forever if Start never comes.
  function onDeleteRecording() {
    recorderRef.current?.delete();
    recorderRef.current = null;
    setHasRecording(false);
    setUploadError(null);
    pushLog("recording: deleted local data (not uploaded)");
  }

  async function runCommand(name: string, fn: () => Promise<unknown>) {
    setCommandBusy(name);
    try {
      await fn();
    } finally {
      setCommandBusy(null);
    }
  }

  function stopScanTimer() {
    if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    scanTimerRef.current = null;
  }

  async function onStartScan() {
    setBleError(null);
    setScannedDevices(new Map());
    setScanning(true);
    try {
      await session.link.startBleScan((device) => {
        setScannedDevices((prev) => {
          const existing = prev.get(device.id);
          if (existing && (existing.rssi ?? -999) >= (device.rssi ?? -999)) return prev;
          return new Map(prev).set(device.id, device);
        });
      });
    } catch (err) {
      setBleError(err instanceof Error ? err.message : String(err));
      setScanning(false);
      return;
    }
    stopScanTimer();
    scanTimerRef.current = setTimeout(onStopScan, SCAN_DURATION_MS);
  }

  function onStopScan() {
    stopScanTimer();
    session.link.stopBleScan();
    setScanning(false);
  }

  async function onConnectToDevice(device: Device) {
    setBleError(null);
    onStopScan();
    setBleConnecting(device.id);
    try {
      await session.connectBleToDeviceManually(device);
    } catch (err) {
      setBleError(err instanceof Error ? err.message : String(err));
    } finally {
      setBleConnecting(null);
    }
  }

  async function onManualStartHotspot() {
    setHotspotInfo(null);
    try {
      const reservation = await session.link.startHotspot();
      setHotspotInfo(`ssid=${reservation.ssid} gateway=${reservation.gatewayIp}`);
    } catch (err) {
      setHotspotInfo(`error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function onManualStopHotspot() {
    await session.link.stopHotspot();
    setHotspotInfo(null);
  }

  async function onManualDisconnectBle() {
    await session.disconnectBleManually();
  }

  async function onManualConnectBle() {
    await session.connectBleManually();
  }

  // connectBleManually() never throws (same as glasses' own version) --
  // failures surface as a "log" line, already routed into pushLog above.
  async function onLeftGloveConnectBle() {
    await leftGlove.connectBleManually();
  }
  async function onLeftGloveDisconnectBle() {
    await leftGlove.disconnectBleManually();
  }
  async function onRightGloveConnectBle() {
    await rightGlove.connectBleManually();
  }
  async function onRightGloveDisconnectBle() {
    await rightGlove.disconnectBleManually();
  }

  const isRecording = sessionState === "recording";
  // Any device being BLE-ready is enough to enable Start now -- any one of
  // glasses/left glove/right glove can be tested on its own. Used to be
  // gated on glasses alone, which left the button disabled with gloves-only
  // connected even though onStartRecording() itself already handles that.
  const canStart = sessionState === "ble_ready" || leftGloveState.state === "ble_ready" || rightGloveState.state === "ble_ready";
  const leftRtsp = hello?.rtsp ?? null;

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}
    >
      <Text style={styles.title}>Debug</Text>
      <Text style={styles.subtitle}>
        Real flow: Bluetooth is always on; starting a recording brings Wi-Fi up just for the episode, stopping it
        drops back to Bluetooth-only. No mock data.
      </Text>

      <Section title="Connection">
        <Row label="State" value={STATE_LABEL[sessionState]} />
        <Text style={styles.sectionHint}>
          Bluetooth is manual only -- it does not connect automatically, and doesn&apos;t auto-reconnect if it drops.
          This board&apos;s BLE disconnects on its own the instant Wi-Fi comes up (confirmed from the device&apos;s own
          logs), and a background auto-reconnect loop that kept trying anyway was found to be the actual cause of
          recordings losing Wi-Fi after about a minute -- the reconnect scans were competing with the hotspot for
          radio time. Press Connect below once, before recording; no need to touch it again until you want to stop.
        </Text>
        <View style={styles.commandRow}>
          <Button
            label={sessionState === "connecting_ble" ? "Connecting…" : "Connect BLE"}
            loading={sessionState === "connecting_ble"}
            disabled={sessionState === "ble_ready" || sessionState === "recording" || sessionState === "starting_wifi"}
            onPress={onManualConnectBle}
            style={styles.commandBtn}
          />
          <Button
            label="Disconnect BLE"
            variant="secondary"
            disabled={sessionState === "recording" || sessionState === "starting_wifi"}
            onPress={onManualDisconnectBle}
            style={styles.commandBtn}
          />
        </View>
        {bleError ? <Text style={styles.errorText}>{bleError}</Text> : null}
      </Section>

      <Section title="Gloves connection">
        <Text style={styles.sectionHint}>
          Same manual-only BLE as glasses above -- connect once before recording. Each glove is its own independent
          connection (per PROTOCOL.md&apos;s left/right update) -- connect either or both. &ldquo;Start recording&rdquo;
          below brings glasses and whichever gloves are connected onto the same Wi-Fi hotspot together.
        </Text>
        <Row label="Left" value={GLOVE_STATE_LABEL[leftGloveState.state]} />
        <View style={styles.commandRow}>
          <Button
            label={leftGloveState.state === "connecting_ble" ? "Connecting…" : "Connect BLE"}
            loading={leftGloveState.state === "connecting_ble"}
            disabled={leftGloveState.state === "ble_ready" || leftGloveState.state === "streaming" || leftGloveState.state === "starting_wifi"}
            onPress={onLeftGloveConnectBle}
            style={styles.commandBtn}
          />
          <Button
            label="Disconnect BLE"
            variant="secondary"
            disabled={leftGloveState.state === "streaming" || leftGloveState.state === "starting_wifi"}
            onPress={onLeftGloveDisconnectBle}
            style={styles.commandBtn}
          />
        </View>
        <Row label="Right" value={GLOVE_STATE_LABEL[rightGloveState.state]} />
        <View style={styles.commandRow}>
          <Button
            label={rightGloveState.state === "connecting_ble" ? "Connecting…" : "Connect BLE"}
            loading={rightGloveState.state === "connecting_ble"}
            disabled={rightGloveState.state === "ble_ready" || rightGloveState.state === "streaming" || rightGloveState.state === "starting_wifi"}
            onPress={onRightGloveConnectBle}
            style={styles.commandBtn}
          />
          <Button
            label="Disconnect BLE"
            variant="secondary"
            disabled={rightGloveState.state === "streaming" || rightGloveState.state === "starting_wifi"}
            onPress={onRightGloveDisconnectBle}
            style={styles.commandBtn}
          />
        </View>
      </Section>

      <Section title="Recording">
        <TextInput
          style={styles.input}
          placeholder="Episode name (e.g. ep_0001)"
          placeholderTextColor={colors.textMuted}
          value={episodeName}
          onChangeText={setEpisodeName}
          autoCapitalize="none"
          editable={!userWantsRecording}
        />
        <View style={styles.commandRow}>
          <Button
            label={commandBusy === "start" ? "Starting…" : "Start recording"}
            loading={commandBusy === "start"}
            disabled={!canStart || userWantsRecording}
            onPress={onStartRecording}
            style={styles.commandBtn}
          />
          <Button
            label={commandBusy === "stop" ? "Stopping…" : "Stop recording"}
            variant="secondary"
            loading={commandBusy === "stop"}
            disabled={!userWantsRecording}
            onPress={onStopRecording}
            style={styles.commandBtn}
          />
        </View>
        {!canStart && !userWantsRecording ? (
          <Text style={styles.sectionHint}>
            Waiting for Bluetooth to connect first -- this happens automatically, no action needed.
          </Text>
        ) : null}
        {recordingError ? <Text style={styles.errorText}>{recordingError}</Text> : null}

        <Text style={[styles.sectionHint, { marginTop: spacing.md }]}>
          Must match a real skill in the catalog (its slug) and an existing environment -- same upload path the
          Skill recording screen uses. Tap one below to fill both fields exactly (no typos), or type your own.
        </Text>
        {catalog.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: spacing.sm }}>
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              {catalog.map((entry: SkillCatalogEntry) => (
                <Pressable
                  key={entry.id}
                  disabled={userWantsRecording}
                  onPress={() => {
                    setSkillSlugInput(entry.slug);
                    setEnvironmentInput(entry.category.toLowerCase());
                  }}
                  style={[styles.skillChip, skillSlugInput === entry.slug ? styles.skillChipActive : null]}
                >
                  <Text style={styles.skillChipText}>{entry.slug}</Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>
        ) : (
          <Text style={styles.sectionHint}>No skills in the catalog yet -- type the environment/slug manually.</Text>
        )}
        <TextInput
          style={styles.input}
          placeholder="Environment (e.g. hospital)"
          placeholderTextColor={colors.textMuted}
          value={environmentInput}
          onChangeText={setEnvironmentInput}
          autoCapitalize="none"
          editable={!userWantsRecording}
        />
        <TextInput
          style={styles.input}
          placeholder="Skill slug (e.g. pick-and-place)"
          placeholderTextColor={colors.textMuted}
          value={skillSlugInput}
          onChangeText={setSkillSlugInput}
          autoCapitalize="none"
          editable={!userWantsRecording}
        />
        <Button
          label={uploadBusy ? "Uploading…" : "Upload recording"}
          loading={uploadBusy}
          disabled={!hasRecording || userWantsRecording}
          onPress={onUpload}
          style={{ marginTop: spacing.sm }}
        />
        {hasRecording && !uploadBusy ? (
          <Button
            label="Delete recording (not uploaded)"
            variant="danger"
            disabled={userWantsRecording}
            onPress={onDeleteRecording}
            style={{ marginTop: spacing.sm }}
          />
        ) : null}
        {uploadError ? <Text style={styles.errorText}>{uploadError}</Text> : null}
      </Section>

      {leftRtsp || peerRtsp ? (
        <Section title="Raw video (encrypted -- no preview)">
          <Text style={styles.sectionHint}>
            Video is encrypted on the board and this app has no key, so there is nothing to show as a picture --
            these panels just confirm packets are actually arriving. Decode happens later, on the server
            (decrypt-episode.ts).
          </Text>
          {/* Kept up by hello/peer, not isRecording, on purpose -- a brief
              state flicker (e.g. a status-heartbeat gap during the Wi-Fi
              handoff) shouldn't yank the video view out from under you
              while the underlying stream might still be fine. */}
          <View style={styles.videoBox}>
            <GlassesVideoPanel
              label="Left (master)"
              url={leftRtsp}
              localPort={15000}
              localAddress={gatewayIp}
              onLog={pushLog}
              onRawPacket={onLeftPacket}
            />
            <GlassesVideoPanel
              label="Right (slave)"
              url={peerRtsp}
              localPort={15010}
              localAddress={gatewayIp}
              onLog={pushLog}
              onRawPacket={onRightPacket}
            />
          </View>
          <Row label="Left packets saved" value={String(leftPacketCount)} />
          <Row label="Right packets saved" value={String(rightPacketCount)} />
        </Section>
      ) : null}

      <Section title="Raw data channel">
        <Text style={styles.sectionHint}>
          Every line received on the data channel (TCP 5005), newest first -- still encrypted JSON envelopes
          (<Text style={styles.logLine}>{"{v,sid,src,seq,ct,tag}"}</Text>) once the board&apos;s encryption is on;
          only `data_hello` stays readable. This is what gets decrypted later by decrypt-episode.ts.
        </Text>
        {rawLines.length === 0 ? (
          <Text style={styles.sectionHint}>Nothing received yet -- start a recording.</Text>
        ) : (
          rawLines.map((line, i) => (
            <Text key={i} style={styles.logLine} numberOfLines={1}>
              {line}
            </Text>
          ))
        )}
      </Section>

      <Section title="Live state">
        {hello ? (
          <>
            <Row label="Firmware" value={hello.fw} />
            <Row label="Board state" value={hello.state} />
            <Row label="Slave" value={`${hello.slave.wifi} / ${hello.slave.state}`} />
          </>
        ) : (
          <Text style={styles.sectionHint}>No hello yet.</Text>
        )}
        {status ? (
          <>
            <Row label="FPS" value={String(status.fps)} />
            <Row label="Data sent / dropped" value={`${status.data.sent} / ${status.data.dropped}`} />
            <Row label="Wi-Fi RSSI" value={status.rssi != null ? `${status.rssi} dBm` : "?"} />
            <Row
              label="Battery (left)"
              value={status.battery.left ? `${status.battery.left.pct ?? "?"}% (${status.battery.left.source ?? "?"})` : "?"}
            />
            <Row
              label="Battery (right)"
              value={status.battery.right ? `${status.battery.right.pct ?? "?"}% (${status.battery.right.source ?? "?"})` : "?"}
            />
            <Row
              label="Video (master)"
              value={status.video ? `on=${status.video.on} client=${status.video.client} playing=${status.video.playing}` : "?"}
            />
            <Row
              label="Right camera (via master)"
              value={`${status.slave.wifi} · ${status.slave.state} · fps=${status.slave.fps ?? 0}`}
            />
          </>
        ) : null}
        <Row label="Data lines received (data channel)" value={String(frameCount)} />
      </Section>

      <Section title="Gloves live state">
        <Text style={styles.sectionHint}>Left</Text>
        <GloveLiveStateRows hello={leftGloveState.hello} status={leftGloveState.status} packetCount={leftGloveState.packetCount} />
        <Text style={[styles.sectionHint, { marginTop: spacing.md }]}>Right</Text>
        <GloveLiveStateRows hello={rightGloveState.hello} status={rightGloveState.status} packetCount={rightGloveState.packetCount} />
      </Section>

      <Section title="Gloves hand view">
        <View style={styles.commandRow}>
          <Button
            label={gloveDemoMode ? "Stop dummy-data preview" : "Preview with dummy data (no glove needed)"}
            variant="secondary"
            onPress={() => setGloveDemoMode((v) => !v)}
            style={styles.commandBtn}
          />
        </View>
        {gloveDemoMode ? (
          <>
            <Text style={styles.errorText}>Showing synthetic dummy data -- not from a real glove. Preview only.</Text>
            <Text style={styles.sectionHint}>
              Both hands below are driven from the same synthetic stream (the left is just a mirror image) -- this
              is a rendering preview only, unrelated to which real glove(s) are actually connected above. On this
              screen, recording&apos;s real glove data is encrypted end to end, so there&apos;s no live real hand to show
              here even once both gloves are connected -- see &ldquo;Test connection&rdquo; for that.
            </Text>
            <View style={styles.handsRow}>
              <View style={styles.handsCol}>
                <GloveHandView key="demo-left" packet={dummyGlovePacket} autoCalibrate handedness="left" compact label="Left (dummy)" />
              </View>
              <View style={styles.handsCol}>
                <GloveHandView key="demo-right" packet={dummyGlovePacket} autoCalibrate handedness="right" compact label="Right (dummy)" />
              </View>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.sectionHint}>
              The data channel is encrypted (DATA_ENCRYPTION.md) and this app has no key, so a real glove&apos;s
              frames can&apos;t be decoded here to drive a live hand -- same tradeoff as glasses&apos; video.
              &ldquo;Packets received&rdquo; above still counts real encrypted frames arriving and being saved;
              decoding happens later, server-side.
            </Text>
            <View style={styles.glovePreviewBox}>
              <Text style={styles.glovePreviewHint}>
                {leftGloveState.packetCount + rightGloveState.packetCount > 0
                  ? `${leftGloveState.packetCount + rightGloveState.packetCount} encrypted frames received -- no preview available`
                  : "Waiting for the first frame…"}
              </Text>
            </View>
          </>
        )}
      </Section>

      <Section title="Commands">
        <Text style={styles.sectionHint}>Needs Wi-Fi up (recording) -- these go over the TCP command channel.</Text>
        <View style={styles.commandRow}>
          <Button
            label="Time sync"
            variant="secondary"
            loading={commandBusy === "sync"}
            disabled={!isRecording}
            onPress={() => runCommand("sync", () => session.runTimeSyncNow())}
            style={styles.commandBtn}
          />
          <Button
            label="Status"
            variant="secondary"
            loading={commandBusy === "status"}
            disabled={!isRecording}
            onPress={() => runCommand("status", () => session.sendCommand({ cmd: "status" }))}
            style={styles.commandBtn}
          />
          <Button
            label="Reconnect"
            variant="secondary"
            loading={commandBusy === "reconnect"}
            disabled={!isRecording}
            onPress={() => runCommand("reconnect", () => session.sendCommand({ cmd: "reconnect" }))}
            style={styles.commandBtn}
          />
        </View>
      </Section>

      <Section title="Advanced / manual (diagnostics only)">
        <Text style={styles.sectionHint}>
          The flow above handles connection, hotspot, and credentials automatically. These are for testing each
          piece independently when something&apos;s not behaving -- not needed for normal use.
        </Text>
        <Button
          label={advancedOpen ? "Hide manual controls" : "Show manual controls"}
          variant="secondary"
          onPress={() => setAdvancedOpen((v) => !v)}
          style={{ marginTop: spacing.sm }}
        />
        {advancedOpen ? (
          <>
            <Text style={[styles.sectionHint, { marginTop: spacing.md }]}>Hotspot</Text>
            <View style={styles.commandRow}>
              <Button label="Start hotspot" variant="secondary" onPress={onManualStartHotspot} style={styles.commandBtn} />
              <Button label="Stop hotspot" variant="secondary" onPress={onManualStopHotspot} style={styles.commandBtn} />
            </View>
            {hotspotInfo ? <Text style={styles.sectionHint}>{hotspotInfo}</Text> : null}

            <Text style={[styles.sectionHint, { marginTop: spacing.md }]}>
              Bluetooth: Connect/Disconnect now live in the Connection section above. This scan is just for when that
              can&apos;t find &ldquo;Glasses-L&rdquo; by name and you need to pick the device from a full nearby list.
            </Text>
            <View style={styles.commandRow}>
              {!scanning ? (
                <Button label="Scan nearby (15s)" variant="secondary" onPress={onStartScan} style={styles.commandBtn} />
              ) : (
                <Button label="Stop scan" variant="secondary" onPress={onStopScan} style={styles.commandBtn} />
              )}
            </View>
            {(() => {
              const namedDevices = [...scannedDevices.values()]
                .filter((device) => !!(device.name ?? device.localName))
                .sort((a, b) => {
                  const aLikely = isLikelyGlasses(a) ? 1 : 0;
                  const bLikely = isLikelyGlasses(b) ? 1 : 0;
                  if (aLikely !== bLikely) return bLikely - aLikely;
                  return (b.rssi ?? -999) - (a.rssi ?? -999);
                });
              return (
                <>
                  {namedDevices.map((device) => (
                    <Pressable
                      key={device.id}
                      onPress={() => onConnectToDevice(device)}
                      disabled={bleConnecting !== null}
                      style={styles.deviceRow}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.deviceName}>
                          {device.name ?? device.localName}
                          {isLikelyGlasses(device) ? " ✓" : ""}
                        </Text>
                        <Text style={styles.deviceMeta}>
                          {device.id} · {device.rssi ?? "?"} dBm
                        </Text>
                      </View>
                      <Text style={styles.deviceConnectLabel}>{bleConnecting === device.id ? "Connecting…" : "Connect"}</Text>
                    </Pressable>
                  ))}
                  {scanning && namedDevices.length === 0 ? (
                    <Text style={styles.sectionHint}>Scanning… named devices will appear here as they&apos;re found.</Text>
                  ) : null}
                </>
              );
            })()}
          </>
        ) : null}
      </Section>

      <Section title="Log">
        <LogActions lines={log} onClear={() => setLog([])} />
        {log.length === 0 ? <Text style={styles.sectionHint}>Nothing yet.</Text> : null}
        {log.map((line, i) => (
          <Text key={i} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </Section>
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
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
  },
  input: {
    marginTop: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 10,
    fontFamily: fonts.technical,
    fontSize: 13,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
  },
  commandRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.sm,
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
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  deviceName: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 13,
    color: colors.textPrimary,
  },
  deviceMeta: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 1,
  },
  deviceConnectLabel: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 12,
    color: colors.sandDark,
  },
  skillChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  skillChipActive: {
    borderColor: colors.sandDark,
    backgroundColor: colors.background,
  },
  skillChipText: {
    fontFamily: fonts.technical,
    fontSize: 12,
    color: colors.textPrimary,
  },
  errorText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.error,
    marginTop: spacing.sm,
  },
  logLine: {
    fontFamily: fonts.technical,
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 4,
  },
  videoBox: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.black,
  },
  glovePreviewBox: {
    marginTop: spacing.sm,
    padding: spacing.lg,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  glovePreviewHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.textMuted,
    textAlign: "center",
  },
});

// Opens on top of whatever screen opened it (root stack, not a tab), so back
// returns there: Settings, a skill, ...
export default function GlassesDebugScreenRoute() {
  return (
    <RequireAuth>
      <GlassesDebugScreen />
    </RequireAuth>
  );
}
