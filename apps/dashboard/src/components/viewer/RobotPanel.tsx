"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { PlayerClock } from "../player/clock";
import { GLOVE_STRIDE } from "../player/loader";
import { rotations } from "../player/hand";
import { Robot3D, type RobotPose, type RobotView } from "../player/robot3d";
import {
  type ArmFrames,
  type ArmSide,
  type ArmTargets,
  BODY_WINDOWS,
  bodyYaw,
  coupleHands,
  fingerJoints,
  fk,
  forearmHeading,
  LEAN_WINDOW_MS,
  palmOf,
  leanFromScores,
  leanScore,
  headingSums,
  pointing,
  relativeToBody,
  relativeToUpper,
  REST,
  smoothNeed,
  solveArm,
  targetsFromGlove,
  TwistUnwrap,
  WAIST_WINDOWS,
  waistYaw,
  windowAverage,
} from "../player/robot-ik";
import type { GloveSides } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

// Teleoperation view: the Humanoid robot's arms driven by the glove IMUs
// through inverse kinematics (robot-ik.ts). Each glove drives the robot's arm
// on the same side, its fingers by the glove's finger IMUs; the base stays
// fixed, facing the viewer, and the upper body turns on the waist towards
// where the hands are working and leans forward when they reach low in front.

const SIDES: ArmSide[] = ["left", "right"];
const SLICE = 4000; // samples per slice of the one-off preparation passes

/** Per-glove data the arms need, prepared once per set of gloves. */
interface Prepared {
  targetsAt: Record<ArmSide, ((i: number) => ArmTargets) | null>;
  turns: Record<ArmSide, Int8Array | null>;
  waist: Record<ArmSide, Float32Array | null>;
  lean: Record<ArmSide, Float32Array | null>;
}

const idle = () => new Promise<void>((r) => setTimeout(r, 0));
const otherOf = (side: ArmSide): ArmSide => (side === "left" ? "right" : "left");

/** Per sample of each glove, `own(i) + other glove's at the same video time` (both gloves = one body). */
function combine<T>(gloves: GloveSides, per: Partial<Record<ArmSide, T>>, f: (side: ArmSide, i: number, other: { v: T; j: number } | null) => number): Partial<Record<ArmSide, Float32Array>> {
  const out: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g || !per[side]) continue;
    const o = gloves[otherOf(side)];
    const ov = per[otherOf(side)];
    const arr = new Float32Array(g.track.count);
    for (let i = 0; i < g.track.count; i++) {
      const j = o && ov !== undefined ? o.indexAt(g.toVideo(g.track.data[i * GLOVE_STRIDE])) : -1;
      arr[i] = f(side, i, j >= 0 ? { v: ov!, j } : null);
    }
    out[side] = arr;
  }
  return out;
}

async function prepare(gloves: GloveSides, cancelled: () => boolean): Promise<Prepared | null> {
  const raw: Partial<Record<ArmSide, (i: number) => ArmTargets>> = {};
  const body: Partial<Record<ArmSide, Float32Array>> = {};
  const short: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g) continue;
    const at = (i: number) => targetsFromGlove(side, rotations(g.track, i, g.cal));
    const time = (i: number) => g.track.data[i * GLOVE_STRIDE];
    raw[side] = at;
    body[side] = headingSums(g.track.count, time, (i) => pointing(at(i)), BODY_WINDOWS);
    short[side] = headingSums(g.track.count, time, (i) => pointing(at(i)), WAIST_WINDOWS);
    await idle();
    if (cancelled()) return null;
  }
  // Both gloves' sums together, at each sample's video time.
  const sum3 = (a: Float32Array, i: number, o: { v: Float32Array; j: number } | null, k: number) => a[i * 3 + k] + (o ? o.v[o.j * 3 + k] : 0);
  const bx = combine(gloves, body, (s, i, o) => sum3(body[s]!, i, o, 0));
  const bz = combine(gloves, body, (s, i, o) => sum3(body[s]!, i, o, 1));
  const yaw: Partial<Record<ArmSide, Float32Array>> = {};
  const waist: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    if (!bx[side]) continue;
    const y = new Float32Array(bx[side]!.length);
    for (let i = 0; i < y.length; i++) y[i] = bodyYaw(bx[side]![i], bz[side]![i]);
    yaw[side] = y;
  }
  const sx = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 0));
  const sz = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 1));
  const sn = combine(gloves, short, (s, i, o) => sum3(short[s]!, i, o, 2));
  for (const side of SIDES) {
    if (!sx[side]) continue;
    const w = new Float32Array(sx[side]!.length);
    for (let i = 0; i < w.length; i++) w[i] = waistYaw([bx[side]![i], bz[side]![i]], [sx[side]![i], sz[side]![i], sn[side]![i]]);
    waist[side] = w;
  }
  await idle();
  if (cancelled()) return null;
  // Catch the heading up where a forearm would point far behind the body (the stronger glove's need).
  const need: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const at = raw[side];
    if (!g || !at) continue;
    need[side] = smoothNeed(g.track.count, (i) => g.track.data[i * GLOVE_STRIDE], (i) => forearmHeading(relativeToBody(at(i), yaw[side]![i] + waist[side]![i])));
  }
  const needBoth = combine(gloves, need, (s, i, o) => {
    const a = need[s]![i];
    const b = o ? o.v[o.j] : 0;
    return Math.abs(b) > Math.abs(a) ? b : a;
  });
  await idle();
  if (cancelled()) return null;

  // Forward lean: each forearm's low forward reach, averaged over +-0.6 s.
  const score: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const at = raw[side];
    if (!g || !at) continue;
    const yw = yaw[side]!;
    const ws = waist[side]!;
    const nb = needBoth[side]!;
    score[side] = windowAverage(g.track.count, (i) => g.track.data[i * GLOVE_STRIDE], (i) => leanScore(relativeToBody(at(i), yw[i] + ws[i] + nb[i])), LEAN_WINDOW_MS);
  }
  // Only when both hands reach low together (one forearm alone can't tell that from walking).
  const lean = combine(gloves, score, (s, i, o) => (o ? leanFromScores(score[s]![i], o.v[o.j]) : 0));
  await idle();
  if (cancelled()) return null;

  const out: Prepared = { targetsAt: { left: null, right: null }, turns: { left: null, right: null }, waist: { left: null, right: null }, lean: { left: null, right: null } };
  for (const side of SIDES) {
    const at = raw[side];
    const g = gloves[side];
    if (!at || !g) continue;
    const y = yaw[side]!;
    const w = waist[side]!;
    const n = needBoth[side]!;
    const l = lean[side]!;
    // Targets in the upper body's frame: body heading plus the waist's turn plus any catch-up, then the lean.
    const targetsAt = (i: number) => relativeToUpper(at(i), y[i] + w[i] + n[i], l[i]);
    const unwrap = new TwistUnwrap(side, g.track.count, targetsAt);
    while (!unwrap.step(SLICE)) {
      await idle();
      if (cancelled()) return null;
    }
    out.targetsAt[side] = targetsAt;
    out.turns[side] = unwrap.turns;
    out.waist[side] = w;
    out.lean[side] = l;
  }
  return out;
}

/** What the label above each arm says: is it being driven, and by what. */
type ArmStatus = "live" | "no-glove" | "no-sample" | "no-imu" | "no-forearm" | "no-hand";

export function RobotPanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const [view, setView] = useState<RobotView>("angled");
  const [resetKey, setResetKey] = useState(0);
  const has = !!(gloves.left || gloves.right);
  return (
    <Panel
      id="robot"
      n={n}
      title="Robot teleoperation"
      hint="arms by IK from the gloves"
      className={className}
      actions={
        <>
          <Seg value={view} onChange={setView} options={[["front", "Front"], ["angled", "Angled"], ["side", "Side"]]} />
          <button className="rounded-md p-1 text-muted hover:bg-bg-alt hover:text-ink" title="Reset the view" onClick={() => setResetKey((k) => k + 1)}>
            <RotateCcw className="size-3.5" />
          </button>
        </>
      }
      bodyClassName="flex flex-col"
    >
      {!has ? (
        <EmptyNote>No glove data in this episode, so there is nothing to drive the robot with.</EmptyNote>
      ) : (
        <>
          <RobotCanvas gloves={gloves} clock={clock} view={view} resetKey={resetKey} />
          <div className="shrink-0 border-t border-line px-3 py-1.5 text-[10px] leading-snug text-muted">
            Hands and fingers follow the glove IMUs, and the forearms follow theirs except when two hands work together, when the arms bring them closer.
            Shoulder, elbow and waist (turn and lean) are estimated by IK, as there are no sensors on the upper arm or body. The arms never pass through the
            robot&apos;s body.
          </div>
        </>
      )}
    </Panel>
  );
}

function RobotCanvas({ gloves, clock, view, resetKey }: { gloves: GloveSides; clock: PlayerClock; view: RobotView; resetKey: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const robotRef = useRef<Robot3D | null>(null);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Tagged with the gloves it was made for, so a stale one is never used.
  const [preparedFor, setPreparedFor] = useState<{ gloves: GloveSides; p: Prepared } | null>(null);
  const prepared = preparedFor?.gloves === gloves ? preparedFor.p : null;
  const [status, setStatus] = useState<Record<ArmSide, ArmStatus> | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });

  // Build the WebGL robot once.
  useEffect(() => {
    let cancelled = false;
    let robot: Robot3D | null = null;
    const css = () => {
      const st = getComputedStyle(document.documentElement);
      return { stage: st.getPropertyValue("--stage").trim(), grid: st.getPropertyValue("--stage-grid").trim() };
    };
    // A canvas of its own per instance: a WebGL context released by a previous instance can't be reused.
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 block h-full w-full cursor-grab touch-none active:cursor-grabbing";
    canvas.setAttribute("aria-label", "Robot arms driven by the gloves");
    wrapRef.current!.prepend(canvas);
    Robot3D.create(canvas, css())
      .then((r) => {
        if (cancelled) return r.dispose();
        robot = r;
        robotRef.current = r;
        r.setView(viewRef.current);
        const box = wrapRef.current!.getBoundingClientRect();
        r.resize(box.width, box.height);
        setReady(true);
      })
      .catch((e: unknown) => !cancelled && setErr(e instanceof Error ? e.message : String(e)));
    const ro = new ResizeObserver(() => {
      const box = wrapRef.current?.getBoundingClientRect();
      if (box) robotRef.current?.resize(box.width, box.height);
    });
    ro.observe(wrapRef.current!);
    const mo = new MutationObserver(() => robotRef.current?.setColors(css()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      cancelled = true;
      ro.disconnect();
      mo.disconnect();
      robot?.dispose();
      canvas.remove();
      robotRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    if (ready) robotRef.current?.setView(view);
  }, [view, resetKey, ready]);

  // Body heading and twist continuity: one pass per set of gloves, in slices.
  useEffect(() => {
    let cancelled = false;
    prepare(gloves, () => cancelled)
      .then((p) => !cancelled && p && setPreparedFor({ gloves, p }))
      .catch((e: unknown) => !cancelled && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [gloves]);

  // Pose on every clock tick where a glove sample changes.
  useEffect(() => {
    if (!ready || !prepared) return;
    const last: Record<ArmSide, number> = { left: -2, right: -2 };
    let lastUi = 0;
    const rest = { left: fk("left", REST), right: fk("right", REST) };
    const update = (force = false) => {
      const robot = robotRef.current;
      if (!robot) return;
      const idx = { left: -1, right: -1 } as Record<ArmSide, number>;
      for (const side of SIDES) idx[side] = gloves[side]?.indexAt(clock.state.timeMs) ?? -1;
      if (!force && idx.left === last.left && idx.right === last.right) return;
      last.left = idx.left;
      last.right = idx.right;
      const frames = {} as Record<ArmSide, ArmFrames>;
      const fingers = { left: [], right: [] } as RobotPose["fingers"];
      const st = {} as Record<ArmSide, ArmStatus>;
      // Waist and lean from whichever glove has a sample now (both gloves agree: they share one body).
      let waist = 0;
      let lean = 0;
      for (const side of SIDES) {
        if (idx[side] < 0 || !prepared.waist[side]) continue;
        waist = prepared.waist[side]![idx[side]];
        lean = prepared.lean[side]![idx[side]];
      }
      const live: Partial<Record<ArmSide, { t: ArmTargets; i: number }>> = {};
      for (const side of SIDES) {
        const at = prepared.targetsAt[side];
        const g = gloves[side];
        const i = idx[side];
        if (!at || !g || i < 0) {
          frames[side] = rest[side];
          st[side] = g ? "no-sample" : "no-glove";
          continue;
        }
        const t = at(i);
        live[side] = { t, i };
        frames[side] = solveArm(side, t, prepared.turns[side]![i], prepared.waist[side]![i], prepared.lean[side]![i]).frames;
        fingers[side] = fingerJoints(side, rotations(g.track, i, g.cal));
        st[side] = t.fore && t.hand ? "live" : t.fore ? "no-hand" : t.hand ? "no-forearm" : "no-imu";
      }
      // Two hands working together: draw the palms towards each other (only the arms move; the hands keep their IMUs).
      const l = live.left;
      const r = live.right;
      const goals = l && r ? coupleHands(palmOf("left", frames.left), palmOf("right", frames.right)) : null;
      if (l && r && goals) {
        frames.left = solveArm("left", l.t, prepared.turns.left![l.i], prepared.waist.left![l.i], prepared.lean.left![l.i], goals[0]).frames;
        frames.right = solveArm("right", r.t, prepared.turns.right![r.i], prepared.waist.right![r.i], prepared.lean.right![r.i], goals[1]).frames;
      }
      robot.pose({ waist, lean, arms: frames, fingers });
      const now = performance.now();
      if (force || now - lastUi > 250) {
        lastUi = now;
        setStatus((prev) => (prev && prev.left === st.left && prev.right === st.right ? prev : st));
      }
    };
    update(true);
    const unsub = clock.subscribe(() => update());
    return () => {
      unsub();
    };
  }, [clock, gloves, prepared, ready]);

  return (
    <div ref={wrapRef} className="relative min-h-40 min-w-0 flex-1">
      {status && (
        <>
          {/* The robot faces the viewer: its right arm is on the left of the picture. */}
          <ArmLabel className="left-2.5" side="right" s={status.right} />
          <ArmLabel className="right-2.5 text-right" side="left" s={status.left} />
        </>
      )}
      {(err || !ready || !prepared) && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-muted">
          {err ? `3D view unavailable: ${err}` : !ready ? "Loading the robot…" : "Preparing the arm motion…"}
        </div>
      )}
    </div>
  );
}

const STATUS_TEXT: Record<ArmStatus, string> = {
  live: "Live",
  "no-glove": "No glove recorded",
  "no-sample": "No glove data at this moment",
  "no-imu": "Arm sensors not sending",
  "no-forearm": "Live · forearm sensor not sending",
  "no-hand": "Live · hand sensor not sending",
};

function ArmLabel({ side, s, className }: { side: ArmSide; s: ArmStatus; className: string }) {
  const live = s === "live" || s === "no-forearm" || s === "no-hand";
  return (
    <div className={`pointer-events-none absolute top-2 max-w-[46%] font-mono text-[10px] leading-snug ${className}`}>
      <div className="font-semibold tracking-wider text-white/75">{side === "left" ? "LEFT ARM" : "RIGHT ARM"}</div>
      <div className={live ? "text-[#4ade80]" : "text-white/50"}>{STATUS_TEXT[s]}</div>
    </div>
  );
}
