// Plays the glasses' microphone live on the phone's speaker (Test screen).
// The audio arrives as 16 kHz mono 16-bit PCM; a hidden WebView plays it
// with the Web Audio API, queued back to back with a small (~150 ms) cushion
// so network jitter doesn't cause gaps. Muted: nothing is sent or played.
import { Buffer } from "buffer";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

export interface LiveAudioHandle {
  /** 16 kHz mono 16-bit little-endian samples. */
  push(pcmLE: Uint8Array): void;
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
var ctx = null, next = 0, on = false;
var played = 0;
function report() { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "state", state: ctx ? ctx.state : "none", played: played })); }
function start() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume().then(report, report); on = true; next = 0; report();
}
function stop() { on = false; if (ctx) ctx.suspend(); report(); }
setInterval(function () { if (on) report(); }, 1000);
function play(b64) {
  if (!on || !ctx) return;
  // not allowed to play yet: ask again, and drop this piece rather than queue it up
  if (ctx.state !== "running") { ctx.resume(); return; }
  var bin = atob(b64), n = bin.length >> 1;
  if (!n) return;
  var buf = ctx.createBuffer(1, n, 16000), d = buf.getChannelData(0);
  for (var i = 0; i < n; i++) { var v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v & 0x8000) v -= 0x10000; d[i] = v / 32768; }
  var now = ctx.currentTime;
  // keep ~150 ms ahead; if we fell behind or drifted too far ahead, start again from now
  if (next < now + 0.05 || next > now + 1.0) next = now + 0.15;
  var src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start(next); played++;
  next += buf.duration;
}
function onMessage(e) {
  var m; try { m = JSON.parse(e.data); } catch (x) { return; }
  if (m.type === "on") start(); else if (m.type === "off") stop(); else if (m.type === "pcm") play(m.b64);
}
window.addEventListener("message", onMessage);
document.addEventListener("message", onMessage);
window.ReactNativeWebView.postMessage(JSON.stringify({ type: "ready" }));
</script></body></html>`;

/** What the speaker is doing, for the screen: "starting", "playing", "blocked" (the phone won't let it play) or "muted". */
export type SpeakerState = "muted" | "starting" | "playing" | "blocked";

export const LiveAudio = forwardRef<LiveAudioHandle, { muted: boolean; onState?: (s: SpeakerState) => void }>(function LiveAudio({ muted, onState }, ref) {
  const web = useRef<WebView>(null);
  const ready = useRef(false);
  const pending = useRef<Uint8Array[]>([]);
  const pendingBytes = useRef(0);

  const send = useCallback((m: unknown) => web.current?.postMessage(JSON.stringify(m)), []);

  useImperativeHandle(
    ref,
    () => ({
      push(pcmLE: Uint8Array) {
        if (muted || !ready.current) return;
        pending.current.push(pcmLE);
        pendingBytes.current += pcmLE.length;
        // ~100 ms per message: low delay without flooding the bridge
        if (pendingBytes.current >= 3200) {
          const all = Buffer.concat(pending.current.map((p) => Buffer.from(p)));
          pending.current = [];
          pendingBytes.current = 0;
          send({ type: "pcm", b64: all.toString("base64") });
        }
      },
    }),
    [muted, send]
  );

  useEffect(() => {
    pending.current = [];
    pendingBytes.current = 0;
    onState?.(muted ? "muted" : "starting");
    if (ready.current) send({ type: muted ? "off" : "on" });
  }, [muted, send, onState]);

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      let m: { type: string; state?: string; played?: number };
      try {
        m = JSON.parse(e.nativeEvent.data);
      } catch {
        return;
      }
      if (m.type === "ready") {
        ready.current = true;
        send({ type: muted ? "off" : "on" });
      } else if (m.type === "state" && !muted) {
        onState?.(m.state === "running" ? ((m.played ?? 0) > 0 ? "playing" : "starting") : m.state === "suspended" ? "blocked" : "starting");
      }
    },
    [muted, send, onState]
  );

  return (
    <View style={styles.hidden} pointerEvents="none">
      <WebView
        ref={web}
        source={{ html: HTML, baseUrl: "https://localhost/" }}
        originWhitelist={["*"]}
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        onMessage={onMessage}
        onLoadStart={() => {
          ready.current = false;
        }}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
});
