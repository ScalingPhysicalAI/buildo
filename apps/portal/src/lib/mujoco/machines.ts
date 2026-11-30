// Scripted machinery for SimReady environments, mirroring
// packages/buildo-mujoco/scripts/machines.py's Driver (the build checks the
// same specs headlessly, so keep the two in step). Specs come from the
// environment's visuals.json `machines` list:
//   spin:  conveyor rollers held at a fixed joint speed
//   feed:  bodies that fall off the end of a line are put back at the spawn
//   cycle: joints driven through eased keyframes (qpos and qvel both set)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mujoco = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MjModel = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MjData = any;

export type MachineSpec =
  | { kind: "spin"; joints: { joint: string; speed: number }[] }
  | { kind: "cycle"; period: number; joints: string[]; keys: number[][] }
  | {
      kind: "feed";
      bodies: string[];
      spawn: [number, number, number];
      yaw: number;
      sink: { min: [number, number]; max: [number, number]; below: number };
      clearance: number;
    };

const FEED_INTERVAL_S = 0.25;

export interface MachineDriver {
  /** Call right before every mj_step. `isHeld(body)` keeps the robot's grasped objects out of the feed. */
  beforeStep(data: MjData, isHeld: (body: number) => boolean): void;
}

export function createMachineDriver(mujoco: Mujoco, model: MjModel, specs: readonly MachineSpec[]): MachineDriver | null {
  const OBJ_JOINT = mujoco.mjtObj.mjOBJ_JOINT.value;
  const OBJ_BODY = mujoco.mjtObj.mjOBJ_BODY.value;
  const spins: { dof: number; speed: number }[] = [];
  const cycles: { period: number; adrs: { qpos: number; dof: number }[]; keys: number[][] }[] = [];
  const feeds: { spec: Extract<MachineSpec, { kind: "feed" }>; bodies: { body: number; qpos: number; dof: number }[] }[] = [];

  for (const spec of specs) {
    if (spec.kind === "spin") {
      for (const { joint, speed } of spec.joints) {
        const j = mujoco.mj_name2id(model, OBJ_JOINT, joint);
        if (j >= 0) spins.push({ dof: model.jnt_dofadr[j], speed });
      }
    } else if (spec.kind === "cycle") {
      const ids = spec.joints.map((n) => mujoco.mj_name2id(model, OBJ_JOINT, n));
      if (ids.some((j) => j < 0) || spec.keys.length === 0) continue;
      cycles.push({
        period: spec.period,
        adrs: ids.map((j) => ({ qpos: model.jnt_qposadr[j], dof: model.jnt_dofadr[j] })),
        keys: spec.keys,
      });
    } else if (spec.kind === "feed") {
      const bodies = [];
      for (const n of spec.bodies) {
        const b = mujoco.mj_name2id(model, OBJ_BODY, n);
        if (b < 0 || model.body_jntnum[b] < 1) continue;
        const j = model.body_jntadr[b];
        bodies.push({ body: b, qpos: model.jnt_qposadr[j], dof: model.jnt_dofadr[j] });
      }
      feeds.push({ spec, bodies });
    }
  }
  if (!spins.length && !cycles.length && !feeds.length) return null;

  let nextFeed = 0;
  let lastTime = 0;

  return {
    beforeStep(data, isHeld) {
      const t: number = data.time;
      if (t < lastTime) nextFeed = 0; // mj_resetData
      lastTime = t;

      for (const { dof, speed } of spins) data.qvel[dof] = speed;

      for (const { period, adrs, keys } of cycles) {
        const n = keys.length;
        const u = ((t % period) / period) * n;
        const i = Math.floor(u) % n;
        const f = u - Math.floor(u);
        const s = (1 - Math.cos(Math.PI * f)) / 2;
        const ds = ((Math.PI * Math.sin(Math.PI * f)) / 2) * (n / period);
        const a = keys[i];
        const b = keys[(i + 1) % n];
        for (let k = 0; k < adrs.length; k++) {
          data.qpos[adrs[k].qpos] = a[k] + (b[k] - a[k]) * s;
          data.qvel[adrs[k].dof] = (b[k] - a[k]) * ds;
        }
      }

      if (!feeds.length || t < nextFeed) return;
      nextFeed = t + FEED_INTERVAL_S;
      for (const { spec, bodies } of feeds) {
        const { sink, spawn, clearance } = spec;
        for (const { body, qpos, dof } of bodies) {
          const x = data.qpos[qpos];
          const y = data.qpos[qpos + 1];
          const z = data.qpos[qpos + 2];
          if (!(z < sink.below && x >= sink.min[0] && x <= sink.max[0] && y >= sink.min[1] && y <= sink.max[1])) continue;
          if (isHeld(body)) continue;
          const blocked = bodies.some((o) =>
            Math.hypot(data.qpos[o.qpos] - spawn[0], data.qpos[o.qpos + 1] - spawn[1], data.qpos[o.qpos + 2] - spawn[2]) < clearance,
          );
          if (blocked) break;
          const half = (spec.yaw * Math.PI) / 360;
          data.qpos[qpos] = spawn[0];
          data.qpos[qpos + 1] = spawn[1];
          data.qpos[qpos + 2] = spawn[2];
          data.qpos[qpos + 3] = Math.cos(half);
          data.qpos[qpos + 4] = 0;
          data.qpos[qpos + 5] = 0;
          data.qpos[qpos + 6] = Math.sin(half);
          for (let k = 0; k < 6; k++) data.qvel[dof + k] = 0;
          break;
        }
      }
    },
  };
}
