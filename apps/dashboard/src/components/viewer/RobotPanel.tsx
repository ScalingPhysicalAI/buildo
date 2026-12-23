"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { PlayerClock } from "../player/clock";
import { Robot3D, type RobotModel, type RobotView } from "../player/robot3d";
import type { ArmSide } from "../player/robot-ik";
import { type ArmStatus, momentAt, type Prepared, prepare } from "../player/robot-motion";
import type { GloveSides } from "./gloves";
import { EmptyNote, Panel, Seg } from "./Panel";

// Teleoperation view: a robot's arms driven by the glove IMUs through inverse
// kinematics (robot-ik.ts, robot-motion.ts), on our Starforge O1 or a Unitree
// G1 with five-finger hands (robot-g1.ts). Each glove drives the robot's arm
// on the same side, its fingers by the glove's finger IMUs; the robot stays
// facing the viewer, and the upper body turns on the waist towards where the
// hands are working and leans forward when they reach low in front.

const SIDES: ArmSide[] = ["left", "right"];

export function RobotPanel({ n, clock, gloves, className }: { n?: number; clock: PlayerClock; gloves: GloveSides; className?: string }) {
  const [model, setModel] = useState<RobotModel>("o1");
  const [view, setView] = useState<RobotView>("angled");
  const [resetKey, setResetKey] = useState(0);
  const has = !!(gloves.left || gloves.right);
  return (
    <Panel
      id="robot"
      n={n}
      title="Robot teleoperation"
      hint="arms by IK from the gloves"
      info={
        model === "g1"
          ? "Unitree G1 with Inspire five-finger hands. Hands follow the glove IMUs; shoulders, elbows and the waist are estimated by IK (there are no sensors on the upper arm or body), within the G1's own joint limits, and the arms never pass through its body. Each Inspire finger has one motor, so it shows the finger's overall bend."
          : "Hands and fingers follow the glove IMUs. Shoulders, elbows and the waist are estimated by IK (there are no sensors on the upper arm or body); the arms never pass through the robot's body."
      }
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
          <div className="relative flex min-h-0 flex-1 flex-col">
            <RobotCanvas key={model} model={model} gloves={gloves} clock={clock} view={view} resetKey={resetKey} />
            <div className="absolute bottom-2 left-2">
              <Seg value={model} onChange={setModel} options={[["o1", "Starforge O1"], ["g1", "Unitree G1"]]} />
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

function RobotCanvas({ model, gloves, clock, view, resetKey }: { model: RobotModel; gloves: GloveSides; clock: PlayerClock; view: RobotView; resetKey: number }) {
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
    canvas.setAttribute("aria-label", `${model === "g1" ? "Unitree G1" : "Starforge O1"} arms driven by the gloves`);
    wrapRef.current!.prepend(canvas);
    Robot3D.create(canvas, css(), model)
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
    // One robot per canvas: switching models remounts this component (key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) robotRef.current?.setView(view);
  }, [view, resetKey, ready]);

  // Body heading, twist continuity and the solved arm path: one pass per set of gloves
  // and robot (the path is solved for this robot's proportions and body), in slices.
  useEffect(() => {
    const robot = robotRef.current;
    if (!ready || !robot) return;
    let cancelled = false;
    prepare(gloves, () => cancelled, robot.reachBody())
      .then((p) => !cancelled && p && setPreparedFor({ gloves, p }))
      .catch((e: unknown) => !cancelled && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [gloves, ready]);

  // Pose on every clock tick (the arms are interpolated along the solved path, so they move smoothly at any frame rate).
  useEffect(() => {
    if (!ready || !prepared) return;
    let lastMs = NaN;
    let lastUi = 0;
    const update = (force = false) => {
      const robot = robotRef.current;
      if (!robot) return;
      const ms = clock.state.timeMs;
      if (!force && ms === lastMs) return;
      lastMs = ms;
      const idx = { left: -1, right: -1 } as Record<ArmSide, number>;
      for (const side of SIDES) idx[side] = gloves[side]?.indexAt(ms) ?? -1;
      const m = momentAt(prepared, gloves, idx, ms);
      const st = m.status;
      robot.pose(m);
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
          {err ? `3D view unavailable: ${err}` : !ready ? `Loading the ${model === "g1" ? "Unitree G1" : "Starforge O1"}…` : "Preparing the arm motion…"}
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
