// The 3D glove (glove-viewer/viewer.ts, bundled into glove-viewer-html.ts)
// in a WebView. Drag to turn, pinch to zoom. Poses are sent at most ~30 times
// a second, always the newest one.
import { useCallback, useEffect, useRef } from "react";
import { StyleSheet } from "react-native";

import { useTheme } from "../lib/theme-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { GLOVE_VIEWER_HTML } from "./glove-viewer-html";

type Quat = [number, number, number, number];

interface Props {
  side: "left" | "right";
  /** Per-IMU rotation from rest in view space (null = absent / not calibrated). */
  R: (Quat | null)[] | null;
  /** 0..1 pressure per finger x channel (null = finger absent). */
  levels: (number[] | null)[] | null;
  present: boolean[];
}

const SOURCE = { html: GLOVE_VIEWER_HTML };

export function GloveModelView({ side, R, levels, present }: Props) {
  const { colors } = useTheme();
  const ref = useRef<WebView>(null);
  const ready = useRef(false);
  const latest = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSent = useRef(0);

  const flush = useCallback(() => {
    timer.current = null;
    if (!ready.current || !latest.current) return;
    lastSent.current = Date.now();
    ref.current?.postMessage(latest.current);
    latest.current = null;
  }, []);

  useEffect(() => {
    latest.current = JSON.stringify({ t: "pose", R: R ?? new Array(12).fill(null), levels, present });
    if (timer.current) return;
    timer.current = setTimeout(flush, Math.max(0, 33 - (Date.now() - lastSent.current)));
  }, [R, levels, present, flush]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      if (e.nativeEvent.data !== "ready") return;
      ready.current = true;
      ref.current?.postMessage(JSON.stringify({ t: "init", side, stage: colors.stage, grid: "#2c2924" }));
      latest.current ??= JSON.stringify({ t: "pose", R: R ?? new Array(12).fill(null), levels, present });
      flush();
    },
    [side, R, levels, present, flush, colors.stage]
  );

  return (
    <WebView
      ref={ref}
      source={SOURCE}
      originWhitelist={["*"]}
      onMessage={onMessage}
      style={[styles.web, { backgroundColor: colors.stage }]}
      scrollEnabled={false}
      overScrollMode="never"
      bounces={false}
      javaScriptEnabled
      setSupportMultipleWindows={false}
      androidLayerType="hardware"
      nestedScrollEnabled
    />
  );
}

const styles = StyleSheet.create({
  web: { flex: 1 },
});
