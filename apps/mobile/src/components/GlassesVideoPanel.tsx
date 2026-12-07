// Live glasses video, shared by the Debug screen and the Skills recording
// screen -- one RTSP/RTP/JPEG rendering path, not two copies.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { Buffer } from "buffer";

import { LiveRtp, liveVideoView } from "../../modules/live-rtp/src";
import { RtspJpegClient, type RawRtpPacket, type RtpJpegFrame } from "../lib/glasses/rtsp-client";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";

// Live view with no build-up of delay: like the device team's laptop
// client, it always shows the NEWEST frame. One frame decodes at a time
// (the second Image below); frames arriving meanwhile only replace the
// "next" slot, so a slow decode drops frames instead of falling behind.
// The JPEG -> base64 work is done only for frames actually shown.
// fadeDuration 0: Android's Image otherwise fades every new source in
// over 300 ms, which at 15-30 fps smears motion and reads as lag.
function LatestFrame({ frames, style }: { frames: { next: () => string | null; subscribe: (cb: () => void) => () => void }; style: StyleProp<ViewStyle> }) {
  const [shown, setShown] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);

  useEffect(() => {
    const pull = () => {
      if (pendingRef.current) return; // one decode at a time
      const uri = frames.next();
      if (!uri) return;
      pendingRef.current = uri;
      setPending(uri);
    };
    const off = frames.subscribe(pull);
    pull();
    return off;
  }, [frames]);

  const settle = useCallback(
    (ok: boolean) => {
      const uri = pendingRef.current;
      pendingRef.current = null;
      if (ok && uri) setShown(uri);
      setPending(null);
      // Straight on to the newest frame that arrived while this one decoded.
      const next = frames.next();
      if (next) {
        pendingRef.current = next;
        setPending(next);
      }
    },
    [frames]
  );

  // Never stall on a frame Android didn't report back on: move on after 1 s.
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      if (pendingRef.current === pending) settle(false);
    }, 1000);
    return () => clearTimeout(t);
  }, [pending, settle]);

  return (
    <View style={style}>
      {shown ? <Image source={{ uri: shown }} style={StyleSheet.absoluteFill} resizeMode="contain" fadeDuration={0} /> : null}
      {pending ? (
        <Image
          key={pending}
          source={{ uri: pending }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          fadeDuration={0}
          onLoad={() => settle(true)}
          onError={() => settle(false)}
        />
      ) : null}
    </View>
  );
}

// Native live view (modules/live-rtp): drawn straight from the UDP thread,
// no JS in between. Without the module: the JS LatestFrame path.
const NativeView = liveVideoView();

/** Holds only the newest frame; encodes it for display when the view asks. */
function latestFrameSource() {
  let latest: Uint8Array | null = null;
  const listeners = new Set<() => void>();
  return {
    put(jpeg: Uint8Array) {
      latest = jpeg;
      listeners.forEach((l) => l());
    },
    clear() {
      latest = null;
    },
    next(): string | null {
      if (!latest) return null;
      const jpeg = latest;
      latest = null;
      return `data:image/jpeg;base64,${Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength).toString("base64")}`;
    },
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

export function GlassesVideoPanel({
  label,
  url,
  localPort,
  localAddress,
  onLog,
  onFrame,
  onRawPacket,
  style,
  hideLabel = false,
}: {
  label: string;
  url: string | null;
  localPort: number;
  localAddress: string | null;
  onLog: (line: string) => void;
  // Fires alongside the panel's own display update, same frame -- lets a
  // caller (the Skill recording screen) save every frame to disk without
  // opening a second RTSP connection of its own. Only ever fires for
  // unencrypted video now (see rtsp-client.ts) -- onRawPacket below is
  // what real recordings actually use.
  onFrame?: (frame: RtpJpegFrame) => void;
  // Every UDP packet, undecoded -- what gets saved now that video is
  // encrypted and this app has no key to decode it with.
  onRawPacket?: (packet: RawRtpPacket) => void;
  style?: StyleProp<ViewStyle>;
  hideLabel?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const clientRef = useRef<RtspJpegClient | null>(null);
  const [state, setState] = useState<"connecting" | "streaming" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);
  const frames = useMemo(() => latestFrameSource(), []);
  const [hasFrame, setHasFrame] = useState(false);
  const [frameCount, setFrameCount] = useState(0);
  const frameCountRef = useRef(0);
  // Raw-capture mode (onRawPacket set) never gets an onFrame callback --
  // video is encrypted, this app can't decode it -- so frameCount above
  // would otherwise stay 0 forever. Tracked separately so the panel can
  // still show *something* moving instead of "Waiting for the first
  // frame…" forever.
  const [rawPacketCount, setRawPacketCount] = useState(0);
  const [lastEncHeader, setLastEncHeader] = useState<string | null>(null);

  useEffect(() => {
    if (!url) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState("connecting");
    setError(null);
    setFrameCount(0);
    frameCountRef.current = 0;
    setHasFrame(false);
    frames.clear();
    setRawPacketCount(0);
    setLastEncHeader(null);

    // Makes a torn-down client's own callbacks inert, since stop() doesn't
    // cancel an already in-flight request that could resolve afterwards.
    let cancelled = false;

    const client = new RtspJpegClient(
      url,
      localPort,
      localAddress ?? undefined,
      (frame) => {
        if (cancelled) return;
        onFrame?.(frame);
        if (NativeView) return; // drawn natively; counted from onStats below
        frames.put(frame.jpeg);
        // The label's counter and state: a few updates a second, not one re-render per frame.
        if (frameCountRef.current++ % 8 === 0) {
          setState("streaming");
          setHasFrame(true);
          setFrameCount(frameCountRef.current);
        }
      },
      (line) => onLog(`${label}: ${line}`),
      onRawPacket
        ? (packet) => {
            if (cancelled) return;
            setState("streaming");
            setRawPacketCount((c) => c + 1);
            setLastEncHeader(packet.encHeader);
            onRawPacket(packet);
          }
        : undefined,
      !NativeView || !!onFrame
    );
    // Native view: state + frame counter from the receiver's once-a-second stats.
    const statsSub = NativeView
      ? LiveRtp!.addListener("onStats", (e) => {
          if (cancelled || e.port !== localPort || e.frames === 0) return;
          setState("streaming");
          setHasFrame(true);
          setFrameCount(e.frames);
        })
      : null;
    clientRef.current = client;
    client.start().catch((err) => {
      if (cancelled) return;
      setState("error");
      setError(err instanceof Error ? err.message : String(err));
    });

    return () => {
      cancelled = true;
      statsSub?.remove();
      client.stop().catch(() => undefined);
      clientRef.current = null;
    };
  }, [url, label, localPort, localAddress, onLog, onFrame, onRawPacket, frames]);

  if (!url) return null;

  return (
    <View style={[styles.panel, style]}>
      {hideLabel ? null : (
        <Text style={styles.panelLabel}>
          {label} · {state} · {onRawPacket ? `${rawPacketCount} packets` : `${frameCount} frames`}
        </Text>
      )}
      {hasFrame ? (
        NativeView ? (
          <NativeView port={localPort} style={styles.video} />
        ) : (
          <LatestFrame frames={frames} style={styles.video} />
        )
      ) : onRawPacket ? (
        // No preview is possible here -- the payload is encrypted and this
        // app has no key to decode it with -- so show that data is actually
        // flowing instead of a preview box that can never fill in.
        <View style={[styles.video, styles.videoEmpty, styles.rawBox]}>
          <Text style={styles.panelHint}>
            {state === "connecting"
              ? "Connecting…"
              : rawPacketCount === 0
                ? "Waiting for the first encrypted packet…"
                : "Encrypted -- no preview available"}
          </Text>
          {rawPacketCount > 0 ? (
            <>
              <Text style={styles.rawStat}>{rawPacketCount} raw packets received</Text>
              <Text style={styles.rawStat}>session: {lastEncHeader ?? "(none)"}</Text>
            </>
          ) : null}
        </View>
      ) : (
        <View style={[styles.video, styles.videoEmpty]}>
          <Text style={styles.panelHint}>{state === "connecting" ? "Connecting…" : "Waiting for the first frame…"}</Text>
        </View>
      )}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    panel: {
      flex: 1,
    },
    panelLabel: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 14,
      color: colors.textPrimary,
      marginBottom: spacing.sm,
    },
    panelHint: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.textMuted,
      textAlign: "center",
      paddingHorizontal: spacing.lg,
    },
    video: {
      width: "100%",
      // 640x480 -- the glasses camera's own frame size, not an arbitrary
      // square. A 1:1 box was cropping/distorting the actual image to fit.
      aspectRatio: 640 / 480,
      backgroundColor: "#000",
      borderRadius: radii.md,
      overflow: "hidden",
    },
    videoEmpty: {
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1,
      borderColor: colors.border,
    },
    rawBox: {
      gap: 4,
      paddingHorizontal: spacing.sm,
    },
    rawStat: {
      fontFamily: fonts.technical,
      fontSize: 11,
      color: colors.textMuted,
      textAlign: "center",
    },
    errorText: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.error,
      marginTop: spacing.xs,
    },
  });
