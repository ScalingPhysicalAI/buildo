"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { PlayerClock } from "../player/clock";
import { GLOVE_STRIDE } from "../player/loader";
import { rotations } from "../player/hand";
import { Robot3D, type RobotView } from "../player/robot3d";
import {
  type ArmFrames,
  type ArmSide,
  type ArmTargets,
  bodyYaw,
  fk,
  headingSums,
  pointing,
  relativeToBody,
  REST,
  solveArm,
  targetsFromGlove,
  TwistUnwrap,
} from "../player/robot-ik";
import type { GloveSide, GloveSides } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

// Teleoperation view: the Humanoid robot's arms driven by the glove IMUs
// through inverse kinematics (robot-ik.ts). Each glove drives the robot's arm
// on the same side; the body stays fixed, facing the viewer.

const SIDES: ArmSide[] = ["left", "right"];
const SLICE = 4000; // samples per slice of the one-off preparation passes
const D = 180 / Math.PI;

/** Per-glove data the arms need, prepared once per set of gloves. */
interface Prepared {
  targetsAt: Record<ArmSide, ((i: number) => ArmTargets) | null>;
  turns: Record<ArmSide, Int8Array | null>;
}

const idle = () => new Promise<void>((r) => setTimeout(r, 0));

async function prepare(gloves: GloveSides, cancelled: () => boolean): Promise<Prepared | null> {
  const raw: Partial<Record<ArmSide, (i: number) => ArmTargets>> = {};
  const sums: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    if (!g) continue;
    const at = (i: number) => targetsFromGlove(side, rotations(g.track, i, g.cal));
    raw[side] = at;
    sums[side] = headingSums(g.track.count, (i) => g.track.data[i * GLOVE_STRIDE], (i) => pointing(at(i)));
    await idle();
    if (cancelled()) return null;
  }
  // Body heading per sample: this glove's window plus the other glove's at the same video time.
  const yaw: Partial<Record<ArmSide, Float32Array>> = {};
  for (const side of SIDES) {
    const g = gloves[side];
    const own = sums[side];
    if (!g || !own) continue;
    const otherSide: ArmSide = side === "left" ? "right" : "left";
    const other = gloves[otherSide];
    const otherSums = sums[otherSide];
    const y = new Float32Array(g.track.count);
    for (let i = 0; i < g.track.count; i++) {
      let sx = own[i * 2];
      let sz = own[i * 2 + 1];
      if (other && otherSums) {
        const j = other.indexAt(g.toVideo(g.track.data[i * GLOVE_STRIDE]));
        if (j >= 0) {
          sx += otherSums[j * 2];
          sz += otherSums[j * 2 + 1];
        }
      }
      y[i] = bodyYaw(sx, sz);
    }
    yaw[side] = y;
  }
  const out: Prepared = { targetsAt: { left: null, right: null }, turns: { left: null, right: null } };
  for (const side of SIDES) {
    const at = raw[side];
    const y = yaw[side];
    const g = gloves[side];
    if (!at || !y || !g) continue;
    const targetsAt = (i: number) => relativeToBody(at(i), y[i]);
    const unwrap = new TwistUnwrap(side, g.track.count, targetsAt);
    while (!unwrap.step(SLICE)) {
      await idle();
      if (cancelled()) return null;
    }
    out.targetsAt[side] = targetsAt;
    out.turns[side] = unwrap.turns;
  }
  return out;
}

interface ArmStatus {
  glove: boolean;
  sample: boolean;
  fore: boolean;
  hand: boolean;
  elbow: number;
  raise: number;
}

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
            Forearm and hand follow the glove IMUs. Shoulder and elbow are estimated by IK (no sensor on the upper arm), and the body is assumed to face where the
            hands work.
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
      const st = {} as Record<ArmSide, ArmStatus>;
      for (const side of SIDES) {
        const at = prepared.targetsAt[side];
        const i = idx[side];
        if (!at || i < 0) {
          frames[side] = rest[side];
          st[side] = { glove: !!gloves[side], sample: false, fore: false, hand: false, elbow: 0, raise: 0 };
          continue;
        }
        const t = at(i);
        const s = solveArm(side, t, prepared.turns[side]![i]);
        frames[side] = s.frames;
        const u = s.frames.upper;
        st[side] = { glove: true, sample: true, fore: !!t.fore, hand: !!t.hand, elbow: s.q[3] * D, raise: Math.acos(Math.max(-1, Math.min(1, u[4]))) * D };
      }
      robot.pose(frames);
      const now = performance.now();
      if (force || now - lastUi > 120) {
        lastUi = now;
        setStatus(st);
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
          <ArmLabel className="left-2.5" side="right" s={status.right} g={gloves.right} />
          <ArmLabel className="right-2.5 text-right" side="left" s={status.left} g={gloves.left} />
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

function ArmLabel({ side, s, g, className }: { side: ArmSide; s: ArmStatus; g: GloveSide | undefined; className: string }) {
  const name = side === "left" ? "LEFT ARM" : "RIGHT ARM";
  let detail: string;
  if (!s.glove) detail = `no ${side} glove`;
  else if (!s.sample) detail = "no glove sample now";
  else if (!s.fore && !s.hand) detail = "arm IMUs absent now";
  else detail = `elbow ${Math.round(s.elbow)}° · upper arm ${Math.round(s.raise)}°`;
  const missing = s.sample && s.glove && (s.fore !== s.hand) ? (s.fore ? "hand IMU absent" : "forearm IMU absent") : null;
  return (
    <div className={`pointer-events-none absolute top-2 max-w-[46%] font-mono text-[10px] leading-snug text-white/75 ${className}`}>
      <div className="font-semibold tracking-wider">{name}</div>
      <div>{detail}</div>
      {missing && <div className="text-white/55">{missing}</div>}
      {g && <div className="text-white/55">{g.cal.fromApp ? "app calibration" : "auto calibration"}</div>}
    </div>
  );
}
