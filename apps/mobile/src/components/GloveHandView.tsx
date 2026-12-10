// One glove in 3D: our own glove design (the same model and pose maths as
// the dashboard), posed live by its 12 IMUs, FSR pads coloured by pressure.
// The 3D view itself runs in a WebView (GloveModelView); this component owns
// the calibration, ported from the reference dashboard: a rest pose, then a
// tilt that resolves each sensor's own heading.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { getSavedGloveCalibration, saveGloveCalibration } from "../lib/gloves/glove-calibration-store";
import type { GloveSide, WireFsrFinger, WireHandPacket, WireImuSample } from "../lib/gloves/protocol";
import { useTheme } from "../lib/theme-context";
import { GloveModelView } from "./GloveModelView";
import { fonts, radii, spacing, type Colors } from "../theme";

// -- Vector / quaternion math -- names match the dashboard's own V/Q
// objects 1:1 so this can be diffed against dashboard.html directly. ------

type Vec3 = [number, number, number];
type Quat = [number, number, number, number]; // [w, x, y, z]



const Q = {
  mul: (a: Quat, b: Quat): Quat => [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ],
  conj: (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]],
  norm: (q: Quat): Quat => {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  },
  rot: (q: Quat, v: Vec3): Vec3 => {
    const p = Q.mul(Q.mul(q, [0, v[0], v[1], v[2]]), Q.conj(q));
    return [p[1], p[2], p[3]];
  },
  axisAngle: (ax: Vec3, a: number): Quat => {
    const s = Math.sin(a / 2);
    return [Math.cos(a / 2), ax[0] * s, ax[1] * s, ax[2] * s];
  },
  toAxisAngle: (q: Quat): { angle: number; axis: Vec3 } => {
    const k = q[0] < 0 ? -1 : 1;
    const s = Math.hypot(q[1], q[2], q[3]);
    return { angle: 2 * Math.atan2(s, k * q[0]), axis: s > 1e-9 ? [(k * q[1]) / s, (k * q[2]) / s, (k * q[3]) / s] : [1, 0, 0] };
  },
  slerp: (a: Quat, b: Quat, t: number): Quat => {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let bb = b;
    if (d < 0) {
      bb = [-b[0], -b[1], -b[2], -b[3]];
      d = -d;
    }
    if (d > 0.9995) return Q.norm([a[0] + t * (bb[0] - a[0]), a[1] + t * (bb[1] - a[1]), a[2] + t * (bb[2] - a[2]), a[3] + t * (bb[3] - a[3])]);
    const th = Math.acos(d);
    const s = Math.sin(th);
    return [
      (Math.sin((1 - t) * th) * a[0] + Math.sin(t * th) * bb[0]) / s,
      (Math.sin((1 - t) * th) * a[1] + Math.sin(t * th) * bb[1]) / s,
      (Math.sin((1 - t) * th) * a[2] + Math.sin(t * th) * bb[2]) / s,
      (Math.sin((1 - t) * th) * a[3] + Math.sin(t * th) * bb[3]) / s,
    ];
  },
};

const DEG = Math.PI / 180;

// Sensor world (z up) -> view (y up, x right, z towards the viewer):
// (x, y, z) -> (x, z, -y). Exact port of dashboard.html's toView().
function toView(s: WireImuSample): Quat {
  return Q.norm([s.w, s.x, s.z, -s.y]);
}

// One finger's pressure above its own rest baseline -- exact port of
// dashboard.html's own `v = Math.max(0, ...f.slice(2).map((x, c) => x -
// ((base[k] || [])[c] || 0)))`: the max over per-channel deltas, not the
// delta of the two maxes (those can disagree whenever a different channel
// becomes the largest one under pressure than the one that happened to be
// largest at rest).
function fsrDelta(f: WireFsrFinger, baseline: WireFsrFinger["channels"] | undefined): number {
  return Math.max(0, ...f.channels.map((v, c) => v - (baseline?.[c] ?? 0)));
}

// -- Slots -------------------------------------------------------------

// Logical IMU slots, per tools/glove_data.py (same numbering
// protocol.ts's own comment documents): thumb..pinky, mid then tip
// phalanx each, 10 = back of the palm, 11 = forearm/wrist. Nothing senses
// the proximal phalanx (or the thumb's metacarpal) -- it's drawn halfway
// between the palm and the next segment (see buildHand's slerp below).
const SLOT_NAMES = [
  "Thumb mid", "Thumb tip", "Index mid", "Index tip", "Middle mid", "Middle tip",
  "Ring mid", "Ring tip", "Pinky mid", "Pinky tip", "Palm", "Forearm",
];
const PALM_SLOT = 10;

// -- Calibration ---------------------------------------------------------
// The IMUs report a "game rotation vector": gravity is shared, but each
// sensor's heading is its own. Two steps resolve it: (1) a known pose
// (flat hand) gives every sensor's rest orientation; (2) tilting the
// stiff hand down turns every sensor about the same real axis
// (left-right), which tells each sensor's heading. Then
// bone_i = A_i * (q_i * rest_i^-1) * A_i^-1.

interface Calibration {
  boot: number;
  rest: (Quat | null)[]; // length 12, in view space (already toView'd)
  yaw: (number | null)[] | null; // length 12, radians; null until step 2
  // length 5, each the full 6-channel reading at calibration time -- kept
  // per-channel, not collapsed to one number, to match the reference
  // dashboard's own fsr0 exactly (dashboard.html's onGlovePacket: `fsr0:
  // pkt.fsr.map(f => f.slice(2))`). A single scalar (e.g. the max channel
  // at rest) would compare the wrong channels against each other once a
  // different channel becomes the max under pressure.
  fsrBaseline: WireFsrFinger["channels"][];
}

function rotations(packet: WireHandPacket | null, calib: Calibration | null): (Quat | null)[] | null {
  // Exact port of the reference dashboard's own rotations() (dashboard.html):
  // hard-gated on calib.boot === packet.bootId. A real reboot resets the
  // IMUs' own fusion state, so a calibration captured before it is stale --
  // the dashboard freezes the hand and says so (see the overlay text below)
  // rather than rendering a wrong pose silently. This is safe against a
  // flaky single-packet misread because calib.boot itself is only ever set
  // from a real packet at the moment a capture window closes (see the
  // auto-calibrate window above, and the manual rest-pose capture below),
  // never from a transient read.
  if (!packet || !calib || !calib.yaw || calib.boot !== packet.bootId) return null;
  const yaw = calib.yaw;
  return packet.imu.map((s, i) => {
    const r = calib.rest[i];
    const y = yaw[i];
    if (!s.present || !r || y === null || y === undefined) return null;
    const A = Q.axisAngle([0, 1, 0], y);
    return Q.mul(Q.mul(A, Q.mul(toView(s), Q.conj(r))), Q.conj(A));
  });
}

type TiltBest = ({ angle: number; axis: Vec3 } | null)[];

// Accumulated across the whole rest-pose capture window, not just whatever
// single packet happens to be live the instant the timer elapses -- a real
// glove's IMUs don't all report `present` continuously (firmware's own
// documented behaviour: a transient I2C read miss or bus hiccup drops a
// slot's `present` flag for up to ~1s before it self-heals on its own,
// nothing wrong with the hardware), so landing on one unlucky packet used
// to permanently miss whatever slot it happened to catch mid-blip --
// exactly the "palm sensor never found" symptom, for the entire session,
// with no way to recover short of restarting calibration and hoping for a
// luckier packet. Same "capture whichever slot's first still-present
// sample arrives, across the capture window" pattern the auto-calibrate
// (dummy-data) path below already uses, now also for the real manual path.
interface RestCapture {
  rest: (Quat | null)[];
  fsrBaseline: WireFsrFinger["channels"][];
}

type CalRun = { kind: "rest"; at: number; captured: RestCapture } | { kind: "tilt"; until: number; best: TiltBest };

interface Props {
  packet: WireHandPacket | null;
  // The glove protocol carries no handedness field -- this mirrors the
  // same hand model horizontally, standing in for "the other hand" until
  // there's a second real glove to drive a genuinely independent pose.
  handedness?: "left" | "right";
  // Hides the drag hint and pressure legend so two of these can sit side
  // by side under one shared caption (the calibration controls themselves
  // always show when autoCalibrate is off -- they're required, not extra).
  compact?: boolean;
  label?: string;
  // For a dummy-data preview, not real hardware: there's no real per-sensor
  // heading ambiguity to resolve (we made the data up), so skip the
  // two-step manual calibration and capture rest + assume yaw=0 from the
  // first frame.
  autoCalibrate?: boolean;
  // When set (a real glove's side), a completed manual calibration is
  // saved under this key and restored on mount, so the ~15s two-step dance
  // only has to happen once per physical glove, not once per test run --
  // the mounting heading and flat-pose reading are properties of the
  // hardware itself, not the boot session (see glove-calibration-store.ts).
  persistKey?: GloveSide;
}

export function GloveHandView({ packet, handedness = "right", compact = false, label, autoCalibrate = false, persistKey }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [calib, setCalib] = useState<Calibration | null>(null);
  const [calRun, setCalRun] = useState<CalRun | null>(null);
  const [calNote, setCalNote] = useState("");
  const autoCalibratedRef = useRef(false);
  const calRunRef = useRef<CalRun | null>(null);
  const calibRef = useRef<Calibration | null>(null);
  // In-progress auto-calibration capture -- see the effect below for why
  // this can't just grab the very first packet and be done.
  const autoWindowRef = useRef<{
    startedAt: number;
    boot: number;
    rest: (Quat | null)[];
    fsrBaseline: WireFsrFinger["channels"][];
  } | null>(null);
  // True once a load attempt (found or not) has resolved, so the one-shot
  // restore below never clobbers a calibration the user has since captured
  // by hand (e.g. the storage read is still in flight when step 1 finishes).
  const loadedPersistedRef = useRef(false);

  // Restore a previously-saved calibration for this physical glove, if
  // there is one. Its own `boot` comes along with it (not fudged to match
  // whatever packet happens to be live right now) -- rotations()/the
  // overlay above compare that against the live packet's bootId, so this
  // only skips the two-step dance when the glove hasn't actually rebooted
  // since the saved calibration was captured, exactly like the reference
  // dashboard's own calibration storage.
  useEffect(() => {
    if (!persistKey) {
      loadedPersistedRef.current = true;
      return;
    }
    let cancelled = false;
    getSavedGloveCalibration(persistKey).then((saved) => {
      if (cancelled || loadedPersistedRef.current) return;
      loadedPersistedRef.current = true;
      if (saved) setCalib({ boot: saved.boot, rest: saved.rest, yaw: saved.yaw, fsrBaseline: saved.fsrBaseline });
    });
    return () => {
      cancelled = true;
    };
  }, [persistKey]);

  useEffect(() => {
    calRunRef.current = calRun;
  }, [calRun]);
  useEffect(() => {
    calibRef.current = calib;
  }, [calib]);

  // Auto path (dummy-data previews only -- real gloves always use the
  // manual two-step below, matching the reference dashboard, which has no
  // auto-calibrate mode at all): builds the rest pose up across the first
  // ~1.2s of packets, not just whichever frame happens to arrive first. A
  // real glove's IMUs don't all report `present` in the very same frame
  // the moment streaming starts -- some can take a beat to warm up -- and
  // locking the rest pose onto an early, incomplete frame freezes every
  // bone that frame missed for the entire session (nothing else ever
  // re-calibrates it). Dummy data's first frame is always fully populated,
  // so this still resolves in one tick there.
  //
  // Locks onto the FIRST packet's bootId and keeps it for the whole
  // window, rather than restarting the capture whenever a packet's bootId
  // doesn't match -- a single misread/flaky bootId mid-capture would
  // otherwise wipe out everything captured so far and restart the clock,
  // and if that keeps happening the window never finishes at all.
  useEffect(() => {
    if (!autoCalibrate || !packet || autoCalibratedRef.current) return;
    const now = Date.now();
    if (!autoWindowRef.current) {
      autoWindowRef.current = {
        startedAt: now,
        boot: packet.bootId,
        rest: new Array(12).fill(null),
        fsrBaseline: new Array(5).fill(null).map(() => [0, 0, 0, 0, 0, 0]),
      };
    }
    const win = autoWindowRef.current;
    packet.imu.forEach((s, i) => {
      if (s.present && !win.rest[i]) win.rest[i] = toView(s);
    });
    packet.fsr.forEach((f, i) => {
      if (f.present) win.fsrBaseline[i] = win.fsrBaseline[i].map((v, c) => Math.max(v, f.channels[c])) as WireFsrFinger["channels"];
    });
    const fullyCaptured = win.rest.every((r) => r !== null);
    const windowElapsed = now - win.startedAt > 1200;
    if (fullyCaptured || windowElapsed) {
      autoCalibratedRef.current = true;
      setCalib({ boot: win.boot, rest: win.rest, yaw: new Array(12).fill(0), fsrBaseline: win.fsrBaseline });
    }
  }, [autoCalibrate, packet]);

  function finishTilt(best: TiltBest) {
    setCalRun(null);
    // Tilting the fingers down turns the hand about -x. Each sensor's
    // measured axis, flattened, gives the heading that maps it there:
    // rotating about +y by psi multiplies (x - iz) by e^(i*psi).
    const yaw = best.map((aa) => {
      if (!aa || aa.angle < 20 * DEG || Math.hypot(aa.axis[0], aa.axis[2]) < 0.5) return null;
      return Math.PI - Math.atan2(-aa.axis[2], aa.axis[0]);
    });
    if (yaw[PALM_SLOT] === null) {
      setCalNote("Tilt further, then try again.");
      return;
    }
    setCalib((prev) => (prev ? { ...prev, yaw } : prev));
    const weak = SLOT_NAMES.filter((_, i) => calibRef.current?.rest[i] && yaw[i] === null);
    setCalNote(weak.length ? `Done. Tilt further to fix: ${weak.join(", ")}.` : "Calibrated.");
    // Save so the next test run on this glove starts already calibrated,
    // as long as it's still the same boot (see rotations() and this
    // component's persistKey effect above for why `boot` comes along too).
    const rest = calibRef.current?.rest;
    const boot = calibRef.current?.boot;
    if (persistKey && rest && boot !== undefined) {
      saveGloveCalibration(persistKey, { boot, rest, yaw, fsrBaseline: calibRef.current?.fsrBaseline ?? [] }).catch(() => undefined);
    }
  }

  // Manual path (real glove): drive the two-step capture off each new
  // packet's timestamp, same cadence the reference dashboard uses.
  useEffect(() => {
    if (autoCalibrate || !packet) return;
    const run = calRunRef.current;
    if (!run) return;
    const now = Date.now();
    if (run.kind === "rest") {
      const rest = run.captured.rest.slice();
      const fsrBaseline = run.captured.fsrBaseline.slice();
      let changed = false;
      packet.imu.forEach((s, i) => {
        if (s.present && !rest[i]) {
          rest[i] = toView(s);
          changed = true;
        }
      });
      packet.fsr.forEach((f, i) => {
        if (f.present) {
          fsrBaseline[i] = f.channels.map((v, c) => Math.max(v, fsrBaseline[i][c])) as WireFsrFinger["channels"];
          changed = true;
        }
      });
      if (now >= run.at) {
        setCalib({ boot: packet.bootId, rest, fsrBaseline, yaw: null });
        setCalRun(null);
        setCalNote("Step 1 done.");
      } else if (changed) {
        setCalRun({ ...run, captured: { rest, fsrBaseline } });
      }
    } else {
      const best = run.best.slice();
      const restArr = calibRef.current?.rest;
      packet.imu.forEach((s, i) => {
        const r = restArr?.[i];
        if (!s.present || !r) return;
        const aa = Q.toAxisAngle(Q.mul(toView(s), Q.conj(r)));
        if (!best[i] || aa.angle > best[i]!.angle) best[i] = aa;
      });
      if (now >= run.until) finishTilt(best);
      else setCalRun({ ...run, best });
    }
    // finishTilt is a fresh closure every render (it reads calibRef/persistKey)
    // but this effect must still only re-run off packet/autoCalibrate, exactly
    // like the auto-calibrate effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packet, autoCalibrate]);

  function onCaptureRest() {
    // The user is now explicitly (re)calibrating by hand -- a slow storage
    // read for a previously-saved calibration must never land after this
    // and overwrite what's about to be captured.
    loadedPersistedRef.current = true;
    setCalNote("");
    setCalRun({
      kind: "rest",
      at: Date.now() + 3000,
      captured: { rest: new Array(12).fill(null), fsrBaseline: new Array(5).fill(null).map(() => [0, 0, 0, 0, 0, 0]) },
    });
  }
  function onCaptureTilt() {
    setCalNote("");
    setCalRun({ kind: "tilt", until: Date.now() + 4000, best: new Array(12).fill(null) });
  }

  const R = useMemo(() => rotations(packet, calib), [packet, calib]);

  // Auto-ranging per finger channel (the dashboard's fsrMax): the running max goes
  // through state + an effect, not a ref mutated during render.
  const [fsrMax, setFsrMax] = useState<number[]>([300, 300, 300, 300, 300]);
  useEffect(() => {
    if (!packet) return;
    // Running max of each newly arrived packet (same pattern as GlassesVideoPanel.tsx).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFsrMax((prev) => {
      let changed = false;
      const next = prev.slice();
      for (let i = 0; i < 5; i++) {
        const f = packet.fsr[i];
        if (!f?.present) continue;
        const v = fsrDelta(f, calib?.fsrBaseline[i]);
        if (v > next[i]) {
          next[i] = v;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [packet, calib]);

  // 0..1 pressure per finger x channel for the FSR pads (null = finger absent).
  const levels = useMemo(
    () =>
      [0, 1, 2, 3, 4].map((i) => {
        const f = packet?.fsr[i];
        if (!f?.present) return null;
        const base = calib?.fsrBaseline[i];
        const max = Math.max(fsrMax[i], 1);
        return f.channels.map((v, c) => Math.min(1, Math.max(0, v - (base?.[c] ?? 0)) / max));
      }),
    [packet, calib, fsrMax]
  );
  const present = useMemo(() => (packet ? packet.imu.map((s) => s.present) : new Array(12).fill(false)), [packet]);

  const presentImuCount = packet ? packet.imu.filter((s) => s.present).length : 0;
  const presentFsrCount = packet ? packet.fsr.filter((f) => f.present).length : 0;
  const step1Done = !!calib?.rest && !!packet && calib.boot === packet.bootId;
  const step2Done = step1Done && !!calib?.yaw;
  const needsCal = !!packet && !autoCalibrate && (!calib || !calib.yaw || calib.boot !== packet.bootId);

  return (
    <View>
      {label ? <Text style={styles.handLabel}>{label}</Text> : null}
      <View style={[styles.stage, { height: compact ? 260 : 320 }]}>
        <GloveModelView side={handedness} R={R} levels={levels} present={present} />
        {!packet || needsCal ? (
          <View style={styles.overlay} pointerEvents="none">
            <Text style={styles.overlayText}>{!packet ? "Press Start to see your glove" : "Calibrate below to move the hand"}</Text>
          </View>
        ) : null}
      </View>
      {packet && (presentImuCount < 12 || presentFsrCount < 5) ? (
        <Text style={styles.sensorCount}>
          {presentImuCount} of 12 motion sensors · {presentFsrCount} of 5 pressure pads
        </Text>
      ) : null}

      {autoCalibrate ? null : (
        <View style={[styles.calCard, compact ? styles.calCardCompact : null]}>
          <View style={styles.calHead}>
            <Text style={styles.calTitle}>Calibrate</Text>
            <Text style={[styles.calStatus, step2Done ? styles.calStatusDone : null]}>{step2Done ? "Done" : packet ? "Needed" : "Press Start"}</Text>
          </View>
          <CalStepRow n={1} text="Hold your hand flat, palm down." done={step1Done} disabled={!packet || !!calRun} onPress={onCaptureRest} styles={styles} colors={colors} />
          <CalStepRow n={2} text="Tilt your hand down, then back up." done={step2Done} disabled={!packet || !!calRun || !calib?.rest} onPress={onCaptureTilt} styles={styles} colors={colors} />
          {calRun ? <Text style={styles.hintStrong}>{calRun.kind === "rest" ? "Hold still…" : "Tilt down now…"}</Text> : null}
          {calNote && !calRun ? <Text style={styles.hint}>{calNote}</Text> : null}
        </View>
      )}
    </View>
  );
}

function CalStepRow({
  n,
  text,
  done,
  disabled,
  onPress,
  styles,
  colors,
}: {
  n: number;
  text: string;
  done: boolean;
  disabled: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  colors: Colors;
}) {
  return (
    <View style={styles.calStep}>
      <View style={[styles.calBadge, done ? styles.calBadgeDone : null]}>
        {done ? <Check size={13} color={colors.white} strokeWidth={3} /> : <Text style={styles.calBadgeText}>{n}</Text>}
      </View>
      <Text style={styles.calText}>{text}</Text>
      <Pressable
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={done ? `Redo step ${n}` : `Capture step ${n}`}
        accessibilityHint={text}
        accessibilityState={{ disabled, checked: done }}
        hitSlop={4}
        style={({ pressed }) => [styles.calBtn, disabled && styles.calBtnDisabled, pressed && styles.calBtnPressed]}
      >
        <Text style={[styles.calBtnText, disabled && styles.calBtnTextDisabled]}>{done ? "Redo" : "Capture"}</Text>
      </Pressable>
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    handLabel: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 12,
      color: colors.textPrimary,
      marginBottom: 4,
      textAlign: "center",
    },
    stage: {
      backgroundColor: colors.stage,
      borderRadius: radii.lg,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: "hidden",
    },
    sensorCount: {
      fontFamily: fonts.technical,
      fontSize: 11,
      color: colors.textMuted,
      marginTop: spacing.xs,
      textAlign: "center",
    },
    hint: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.textMuted,
      lineHeight: 17,
    },
    hintStrong: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 13,
      color: colors.accent,
      textAlign: "center",
    },
    calCard: {
      marginTop: spacing.md,
      paddingTop: spacing.md,
      gap: spacing.md,
      borderTopWidth: 1,
      borderColor: colors.border,
    },
    calCardCompact: {
      gap: spacing.sm,
    },
    overlay: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: spacing.md,
      alignItems: "center",
    },
    overlayText: {
      fontFamily: fonts.bodyMedium,
      fontSize: 13,
      color: colors.stageText,
      backgroundColor: "rgba(0,0,0,0.45)",
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
      borderRadius: radii.pill,
      overflow: "hidden",
    },
    calHead: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    calTitle: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    calStatus: {
      fontFamily: fonts.technical,
      fontSize: 11,
      color: colors.textMuted,
      textTransform: "uppercase",
    },
    calStatusDone: {
      color: colors.success,
    },
    calStep: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    calBadge: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.backgroundAlt,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
    calBadgeDone: {
      backgroundColor: colors.success,
      borderColor: colors.success,
    },
    calBadgeText: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 12,
      color: colors.textPrimary,
    },
    calText: {
      flex: 1,
      flexShrink: 1,
      fontFamily: fonts.body,
      fontSize: 13,
      lineHeight: 18,
      color: colors.textPrimary,
    },
    calBtn: {
      flexShrink: 0,
      minWidth: 76,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      borderRadius: radii.pill,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.accent,
    },
    calBtnDisabled: {
      backgroundColor: colors.backgroundAlt,
    },
    calBtnPressed: {
      opacity: 0.8,
    },
    calBtnText: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 13,
      color: colors.black,
    },
    calBtnTextDisabled: {
      color: colors.textMuted,
    },
  });
