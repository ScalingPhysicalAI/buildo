// First-launch walkthrough. A welcome card shows the app's workflow, then
// hotspot setup, then each step opens its screen and spotlights the real
// element (the gadget list, Find nearby gadgets, the Hotspot and Preview
// rows, the skills) with a glass highlight. Skippable at any step;
// Settings > App tour starts it again.
import { router } from "expo-router";
import { Bluetooth, Circle, Eye, EyeOff, GraduationCap, Search, Sparkles, Upload, Video, Wifi } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Dimensions, Easing, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { isTourDone, markTourDone, measureTourTarget, onTourRestart, type TourRect, type TourTargetName } from "../lib/app-tour";
import { getSavedManualHotspot, saveManualHotspot, setHotspotMode } from "../lib/hotspot-mode-store";
import { useTheme } from "../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../theme";
import { Button } from "./Button";
import { TextField } from "./TextField";

type Tip = { kind: "tip"; tab: "train" | "pair" | "settings"; target: TourTargetName; icon: typeof Wifi; title: string; body: string };
type Step = { kind: "welcome" } | { kind: "hotspot" } | Tip | { kind: "done" };

const STEPS: Step[] = [
  { kind: "welcome" },
  { kind: "hotspot" },
  { kind: "tip", tab: "pair", target: "gadgets", icon: Bluetooth, title: "Connect your gadgets", body: "Tap a gadget to connect it over Bluetooth." },
  { kind: "tip", tab: "pair", target: "scan", icon: Search, title: "Can't find one?", body: "Search for nearby gadgets here and pick yours from the list." },
  { kind: "tip", tab: "settings", target: "hotspot", icon: Wifi, title: "Hotspot", body: "Turn on your phone's hotspot before you start an episode. Its details live here." },
  { kind: "tip", tab: "settings", target: "preview", icon: Video, title: "Preview", body: "Check your cameras, gloves and mic live before you collect data." },
  { kind: "tip", tab: "train", target: "skills", icon: GraduationCap, title: "Your skills", body: "Pick a skill and record it. New skills show up here." },
  { kind: "done" },
];

const WORKFLOW = [
  { icon: Bluetooth, label: "Connect" },
  { icon: Wifi, label: "Hotspot" },
  { icon: Video, label: "Preview" },
  { icon: Circle, label: "Record" },
  { icon: Upload, label: "Upload" },
];

const PAD = 8;
const TAB_BAR = 60;

/** True when the phone asks for less motion: the tour then skips its looping animations. */
function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduce).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

export function AppTour() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [index, setIndex] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    isTourDone().then((done) => {
      if (!cancelled && !done) setIndex(0);
    });
    const off = onTourRestart(() => setIndex(0));
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  if (index === null) return null;
  const step = STEPS[index];
  const finish = () => {
    setIndex(null);
    markTourDone().catch(() => undefined);
    router.navigate("/(app)/train");
  };
  const next = () => (index + 1 < STEPS.length ? setIndex(index + 1) : finish());

  return (
    <Modal visible transparent animationType="fade" onRequestClose={finish} statusBarTranslucent>
      {step.kind === "tip" ? (
        <Spotlight key={index} tip={step} index={index} onNext={next} onSkip={finish} styles={styles} colors={colors} />
      ) : (
        <CenterCard key={index} step={step} onNext={next} onSkip={finish} styles={styles} colors={colors} />
      )}
    </Modal>
  );
}

type Styles = ReturnType<typeof makeStyles>;

function SkipLink({ onPress, styles }: { onPress: () => void; styles: Styles }) {
  return (
    <Pressable onPress={onPress} hitSlop={10}>
      <Text style={styles.skip}>Skip tour</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------- spotlight

function Spotlight({ tip, index, onNext, onSkip, styles, colors }: { tip: Tip; index: number; onNext: () => void; onSkip: () => void; styles: Styles; colors: Colors }) {
  const { width: W, height: H } = Dimensions.get("window");
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const [bubbleH, setBubbleH] = useState(240);
  const [rect, setRect] = useState<TourRect | null>(null);
  const [failed, setFailed] = useState(false);
  // Hole position (JS-driven: it animates layout).
  const [hole] = useState(() => ({ x: new Animated.Value(W / 2), y: new Animated.Value(H / 2), w: new Animated.Value(0), h: new Animated.Value(0) }));
  const [appear] = useState(() => new Animated.Value(0));
  const [pulse] = useState(() => new Animated.Value(0));
  const [shine] = useState(() => new Animated.Value(0));

  useEffect(() => {
    let cancelled = false;
    router.navigate(`/(app)/${tip.tab}`);
    measureTourTarget(tip.target).then((r) => {
      if (cancelled) return;
      if (!r) {
        setFailed(true);
        return;
      }
      // Keep the hole on screen (a long list is cut at the screen edge).
      const top = Math.max(r.y - PAD, 40);
      const bottom = Math.min(r.y + r.height + PAD, H - insets.bottom - TAB_BAR - 8);
      const clamped = { x: Math.max(r.x - PAD, 8), y: top, width: Math.min(r.width + 2 * PAD, W - 16), height: Math.max(bottom - top, 48) };
      setRect(clamped);
      Animated.parallel([
        Animated.timing(hole.x, { toValue: clamped.x, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(hole.y, { toValue: clamped.y, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(hole.w, { toValue: clamped.width, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(hole.h, { toValue: clamped.height, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
      ]).start();
      Animated.timing(appear, { toValue: 1, duration: 320, delay: 200, easing: Easing.out(Easing.back(1.4)), useNativeDriver: true }).start();
    });
    const loops = [
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: 1100, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 0, duration: 1100, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        ])
      ),
      Animated.loop(Animated.sequence([Animated.timing(shine, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.quad), useNativeDriver: true }), Animated.delay(900)])),
    ];
    if (!reduceMotion) loops.forEach((l) => l.start());
    return () => {
      cancelled = true;
      loops.forEach((l) => l.stop());
    };
  }, [tip, hole, appear, pulse, shine, W, H, insets.bottom, reduceMotion]);

  const tips = STEPS.filter((s) => s.kind === "tip").length;
  const tipNo = STEPS.slice(0, index + 1).filter((s) => s.kind === "tip").length;
  const Icon = tip.icon;

  // Bubble below the element if there's room, else above it.
  const below = !rect || rect.y + rect.height + 16 + bubbleH < H - insets.bottom;
  const bubbleTop = rect ? (below ? rect.y + rect.height + 16 : undefined) : H / 2 - 90;
  const bubbleBottom = rect && !below ? H - rect.y + 16 : undefined;
  const arrowLeft = rect ? Math.min(Math.max(rect.x + rect.width / 2 - spacing.lg - 9, 18), W - 2 * spacing.lg - 36) : 0;

  return (
    <View style={StyleSheet.absoluteFill}>
      {/* Dim everything except the hole. */}
      <Animated.View style={[styles.dim, { top: 0, left: 0, right: 0, height: hole.y }]} />
      <Animated.View style={[styles.dim, { top: Animated.add(hole.y, hole.h), left: 0, right: 0, bottom: 0 }]} />
      <Animated.View style={[styles.dim, { top: hole.y, height: hole.h, left: 0, width: hole.x }]} />
      <Animated.View style={[styles.dim, { top: hole.y, height: hole.h, left: Animated.add(hole.x, hole.w), right: 0 }]} />
      {/* Taps on the highlighted element are held while the tour is open. */}
      <Animated.View style={{ position: "absolute", top: hole.y, left: hole.x, width: hole.w, height: hole.h }}>
        {rect ? (
          <View style={styles.glass}>
            <Animated.View
              style={[
                styles.glassGlow,
                { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.9] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.025] }) }] },
              ]}
            />
            <Animated.View
              pointerEvents="none"
              style={[styles.shine, { transform: [{ translateX: shine.interpolate({ inputRange: [0, 1], outputRange: [-120, rect.width + 40] }) }, { skewX: "-20deg" }] }]}
            >
              <Svg width={80} height="100%">
                <Defs>
                  <LinearGradient id="tourShine" x1="0" y1="0" x2="1" y2="0">
                    <Stop offset="0" stopColor="#ffffff" stopOpacity={0} />
                    <Stop offset="0.5" stopColor="#ffffff" stopOpacity={0.32} />
                    <Stop offset="1" stopColor="#ffffff" stopOpacity={0} />
                  </LinearGradient>
                </Defs>
                <Rect x={0} y={0} width={80} height="100%" fill="url(#tourShine)" />
              </Svg>
            </Animated.View>
          </View>
        ) : null}
      </Animated.View>

      {rect || failed ? (
        <Animated.View
          style={[
            styles.bubbleWrap,
            { top: bubbleTop, bottom: bubbleBottom },
            { opacity: failed ? 1 : appear, transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [below ? 14 : -14, 0] }) }] },
          ]}
        >
          {rect && below ? <View style={[styles.arrow, styles.arrowUp, { left: arrowLeft }]} /> : null}
          <View style={styles.bubble} onLayout={(e) => setBubbleH(e.nativeEvent.layout.height + 12)}>
            <View style={styles.bubbleHead}>
              <View style={styles.bubbleIcon}>
                <Icon size={18} color={colors.accent} />
              </View>
              <Text style={styles.bubbleTitle}>{tip.title}</Text>
              <Text style={styles.counter}>
                {tipNo}/{tips}
              </Text>
            </View>
            <Text style={styles.bubbleBody}>{tip.body}</Text>
            <View style={styles.dots}>
              {Array.from({ length: tips }, (_, i) => (
                <View key={i} style={[styles.dot, i + 1 === tipNo && styles.dotActive, i + 1 < tipNo && styles.dotDone]} />
              ))}
            </View>
            <View style={styles.row}>
              <SkipLink onPress={onSkip} styles={styles} />
              <Button label="Next" onPress={onNext} style={styles.nextBtn} />
            </View>
          </View>
          {rect && !below ? <View style={[styles.arrow, styles.arrowDown, { left: arrowLeft }]} /> : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- cards

function Workflow({ styles, colors }: { styles: Styles; colors: Colors }) {
  const reduceMotion = useReduceMotion();
  const [active, setActive] = useState(0);
  const [progress] = useState(() => new Animated.Value(0));
  const [bump] = useState(() => new Animated.Value(1));
  const first = useRef(true);

  useEffect(() => {
    if (reduceMotion) return;
    const t = setInterval(() => setActive((a) => (a + 1) % WORKFLOW.length), 1000);
    return () => clearInterval(t);
  }, [reduceMotion]);
  useEffect(() => {
    if (active === 0) {
      progress.setValue(0);
      return;
    }
    Animated.timing(progress, { toValue: active / (WORKFLOW.length - 1), duration: 420, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    if (first.current) {
      first.current = false;
      return;
    }
    bump.setValue(0.8);
    Animated.spring(bump, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
  }, [active, progress, bump]);

  return (
    <View style={styles.flow}>
      <View style={styles.flowTrack}>
        <Animated.View style={[styles.flowFill, { width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }]} />
      </View>
      <View style={styles.flowRow}>
        {WORKFLOW.map(({ icon: Icon, label }, i) => {
          const on = i === active;
          const done = i < active;
          return (
            <View key={label} style={styles.flowItem}>
              <Animated.View style={[styles.flowIcon, (on || done) && styles.flowIconOn, on && { transform: [{ scale: bump }] }]}>
                <Icon size={16} color={on || done ? colors.black : colors.textMuted} fill={label === "Record" && on ? colors.recording : "transparent"} />
              </Animated.View>
              <Text style={[styles.flowLabel, on && styles.flowLabelOn]}>{label}</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function CenterCard({ step, onNext, onSkip, styles, colors }: { step: Exclude<Step, Tip>; onNext: () => void; onSkip: () => void; styles: Styles; colors: Colors }) {
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [appear] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.spring(appear, { toValue: 1, friction: 7, tension: 70, useNativeDriver: true }).start();
    if (step.kind !== "hotspot") return;
    getSavedManualHotspot().then((saved) => {
      if (!saved) return;
      setSsid(saved.ssid);
      setPassword(saved.password);
    });
  }, [step, appear]);

  async function saveHotspot() {
    if (ssid.trim() && password) {
      await saveManualHotspot(ssid.trim(), password);
      await setHotspotMode("manual");
    }
    onNext();
  }
  const filled = !!ssid.trim() && !!password;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.center}>
      <View style={[styles.dim, StyleSheet.absoluteFill]} />
      <Animated.View
        style={[
          styles.card,
          { opacity: appear, transform: [{ scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }, { translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }] },
        ]}
      >
        <ScrollView keyboardShouldPersistTaps="handled" bounces={false} contentContainerStyle={styles.cardScroll}>
        {step.kind === "welcome" ? (
          <>
            <View style={styles.hero}>
              <Sparkles size={26} color={colors.accent} />
            </View>
            <Text style={styles.cardTitle}>Welcome</Text>
            <Text style={styles.cardBody}>Here&apos;s how collecting data works.</Text>
            <Workflow styles={styles} colors={colors} />
            <Button label="Show me around" onPress={onNext} style={styles.full} />
            <View style={styles.centerRow}>
              <SkipLink onPress={onSkip} styles={styles} />
            </View>
          </>
        ) : step.kind === "hotspot" ? (
          <>
            <View style={styles.hero}>
              <Wifi size={26} color={colors.accent} />
            </View>
            <Text style={styles.cardTitle}>Your hotspot</Text>
            <Text style={styles.cardBody}>Your gadgets connect through your phone&apos;s hotspot. Enter its name and password.</Text>
            <TextField label="Hotspot name" value={ssid} onChangeText={setSsid} autoCapitalize="none" autoCorrect={false} placeholder="e.g. Pixel_1234" />
            <TextField
              label="Password"
              value={password}
              onChangeText={setPassword}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!showPassword}
              rightElement={
                <Pressable onPress={() => setShowPassword((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityLabel={showPassword ? "Hide password" : "Show password"}>
                  {showPassword ? <EyeOff size={18} color={colors.textMuted} /> : <Eye size={18} color={colors.textMuted} />}
                </Pressable>
              }
            />
            <Button label={filled ? "Save and continue" : "Later"} variant={filled ? "primary" : "secondary"} onPress={saveHotspot} style={styles.full} />
          </>
        ) : (
          <>
            <View style={styles.hero}>
              <Sparkles size={26} color={colors.accent} />
            </View>
            <Text style={styles.cardTitle}>You&apos;re all set</Text>
            <Text style={styles.cardBody}>Replay this tour anytime in Settings.</Text>
            <Workflow styles={styles} colors={colors} />
            <Button label="Start collecting" onPress={onSkip} style={styles.full} />
          </>
        )}
        </ScrollView>
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    dim: { position: "absolute", backgroundColor: "rgba(8,7,6,0.72)" },
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg },
    card: {
      width: "100%",
      maxWidth: 420,
      maxHeight: "92%",
      backgroundColor: colors.surface,
      borderRadius: 24,
      padding: spacing.lg,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      shadowColor: "#000",
      shadowOpacity: 0.35,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 12 },
      elevation: 16,
    },
    hero: {
      width: 56,
      height: 56,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSurface,
      alignItems: "center",
      justifyContent: "center",
      alignSelf: "center",
      marginBottom: spacing.md,
    },
    cardTitle: { fontFamily: fonts.display, fontSize: 30, color: colors.textPrimary, textAlign: "center" },
    cardBody: { fontFamily: fonts.body, fontSize: 14, color: colors.textMuted, textAlign: "center", lineHeight: 20, marginTop: spacing.xs, marginBottom: spacing.lg },
    full: { alignSelf: "stretch", marginTop: spacing.md },
    cardScroll: { flexGrow: 0 },
    centerRow: { alignItems: "center", marginTop: spacing.md },
    skip: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.textMuted },

    flow: { marginBottom: spacing.sm },
    flowTrack: { position: "absolute", left: "10%", right: "10%", top: 19, height: 2, borderRadius: 1, backgroundColor: colors.border, overflow: "hidden" },
    flowFill: { height: 2, backgroundColor: colors.accent },
    flowRow: { flexDirection: "row", justifyContent: "space-between" },
    flowItem: { width: "20%", alignItems: "center", gap: 6 },
    flowIcon: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.backgroundAlt,
      borderWidth: 1,
      borderColor: colors.border,
    },
    flowIconOn: { backgroundColor: colors.accent, borderColor: colors.accent },
    flowLabel: { fontFamily: fonts.bodyMedium, fontSize: 11, color: colors.textMuted },
    flowLabelOn: { color: colors.textPrimary, fontFamily: fonts.bodySemiBold },

    glass: {
      flex: 1,
      borderRadius: 18,
      overflow: "hidden",
      backgroundColor: "rgba(255,255,255,0.07)",
      borderWidth: 1.5,
      borderColor: "rgba(255,255,255,0.55)",
    },
    glassGlow: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: 18,
      borderWidth: 2,
      borderColor: colors.accent,
    },
    shine: { position: "absolute", top: 0, bottom: 0, width: 80 },

    bubbleWrap: { position: "absolute", left: spacing.lg, right: spacing.lg },
    bubble: {
      backgroundColor: colors.surface,
      borderRadius: 20,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      shadowColor: "#000",
      shadowOpacity: 0.3,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 12,
    },
    bubbleHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
    bubbleIcon: { width: 36, height: 36, borderRadius: radii.pill, backgroundColor: colors.accentSurface, alignItems: "center", justifyContent: "center" },
    bubbleTitle: { flex: 1, fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.textPrimary },
    counter: { fontFamily: fonts.technical, fontSize: 11, color: colors.textMuted },
    bubbleBody: { fontFamily: fonts.body, fontSize: 14, color: colors.textMuted, lineHeight: 20, marginTop: spacing.sm },
    dots: { flexDirection: "row", gap: 6, marginTop: spacing.md },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.border },
    dotActive: { width: 18, backgroundColor: colors.accent },
    dotDone: { backgroundColor: colors.sandLight },
    row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: spacing.md },
    nextBtn: { minWidth: 110 },
    arrow: { position: "absolute", width: 18, height: 18, backgroundColor: colors.surface, borderColor: colors.borderStrong, transform: [{ rotate: "45deg" }], zIndex: 2 },
    arrowUp: { top: -8, borderLeftWidth: 1, borderTopWidth: 1 },
    arrowDown: { bottom: -8, borderRightWidth: 1, borderBottomWidth: 1 },
  });
