"""Scripted machinery for environment layouts (see build_environment.py's `machines`).

resolve() turns layout specs into joint/body names and per-joint speeds,
written to visuals.json; the portal's lib/mujoco/machines.ts applies them
before every physics step. Driver mirrors that so check() can run the
same motion here:

    spin:  roller joints held at a fixed angular velocity
    feed:  movable bodies that fall off the end of a line (into the sink
           rectangle, below a height) are put back at the spawn point
    cycle: joints driven through eased keyframes, qpos and qvel both set
"""

from __future__ import annotations

import math

import mujoco
import numpy as np

JNT = mujoco.mjtObj.mjOBJ_JOINT
BODY = mujoco.mjtObj.mjOBJ_BODY
FEED_CLEARANCE = 0.45
FEED_INTERVAL = 0.25


def _joints_of(model: mujoco.MjModel, body_prefix: str, needle: str = "") -> list[int]:
    out = []
    for j in range(model.njnt):
        name = mujoco.mj_id2name(model, JNT, j) or ""
        if name.startswith(body_prefix + "__") and needle in name and int(model.jnt_type[j]) == int(mujoco.mjtJoint.mjJNT_HINGE):
            out.append(j)
    return out


def _roller_radius(model, data, j) -> float:
    b = model.jnt_bodyid[j]
    anchor, axis = data.xanchor[j], data.xaxis[j]
    radius = 0.0
    for g in range(model.body_geomadr[b], model.body_geomadr[b] + model.body_geomnum[b]):
        if int(model.geom_type[g]) != int(mujoco.mjtGeom.mjGEOM_MESH):
            continue
        mid = model.geom_dataid[g]
        verts = model.mesh_vert[model.mesh_vertadr[mid] : model.mesh_vertadr[mid] + model.mesh_vertnum[mid]]
        pts = data.geom_xpos[g] + verts @ data.geom_xmat[g].reshape(3, 3).T
        rel = pts - anchor
        radial = rel - np.outer(rel @ axis, axis)
        radius = max(radius, float(np.linalg.norm(radial, axis=1).max()))
    return radius or 0.03


def _curve_center(anchors, axes) -> np.ndarray:
    # Roller axes of a curved section all point at its center: least-squares intersection in xy.
    rows, rhs = [], []
    for p, u in zip(anchors, axes):
        n = np.array([-u[1], u[0]])
        n /= np.linalg.norm(n) or 1
        rows.append(n)
        rhs.append(n @ p[:2])
    return np.linalg.lstsq(np.array(rows), np.array(rhs), rcond=None)[0]


def resolve(specs: list[dict], placed: dict[str, list[tuple[str, dict]]], model: mujoco.MjModel) -> list[dict]:
    if not specs:
        return []
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    out = []
    for spec in specs:
        kind = spec["kind"]
        if kind == "conveyor":
            joints = []
            for pid in spec["on"]:
                for name, item in placed[pid]:
                    rollers = _joints_of(model, name, "roller")
                    if not rollers:
                        raise SystemExit(f"machines: {pid} ({name}) has no roller joints")
                    anchors = [data.xanchor[j].copy() for j in rollers]
                    axes = [data.xaxis[j].copy() for j in rollers]
                    yaw = math.radians(item.get("yaw", 0.0))
                    center = _curve_center(anchors, axes) if spec.get("flow") == "curve" else None
                    for j, p, u in zip(rollers, anchors, axes):
                        if center is None:
                            flow = np.array([-math.sin(yaw), math.cos(yaw), 0.0])
                        else:
                            r = np.array([p[0] - center[0], p[1] - center[1], 0.0])
                            flow = np.cross([0.0, 0.0, 1.0], r)
                        flow *= spec.get("direction", 1)
                        top = np.cross(u, [0.0, 0.0, 1.0])
                        sign = 1.0 if top @ flow >= 0 else -1.0
                        joints.append({"joint": mujoco.mj_id2name(model, JNT, j), "speed": round(sign * spec["speed"] / _roller_radius(model, data, j), 3)})
            out.append({"kind": "spin", "joints": joints})
        elif kind == "feed":
            bodies = [name for pid in spec["bodies"] for name, _ in placed[pid]]
            out.append({"kind": "feed", "bodies": bodies, "spawn": spec["spawn"], "yaw": spec.get("yaw", 0.0),
                        "sink": spec["sink"], "clearance": spec.get("clearance", FEED_CLEARANCE)})
        elif kind == "cycle":
            (name, _), = placed[spec["on"]]
            labels = sorted({k for key in spec["keys"] for k in key})
            joints = []
            for label in labels:
                full = f"{name}__{label}_joint"
                if mujoco.mj_name2id(model, JNT, full) < 0:
                    raise SystemExit(f"machines: {spec['on']} has no joint {label}")
                joints.append(full)
            keys = []
            for key in spec["keys"]:
                row = []
                for label, full in zip(labels, joints):
                    j = mujoco.mj_name2id(model, JNT, full)
                    lo, hi = model.jnt_range[j]
                    v = key.get(label, 0.0)
                    row.append(float(np.clip(v, lo, hi)) if lo < hi else v)
                keys.append(row)
            out.append({"kind": "cycle", "period": spec["period"], "joints": joints, "keys": keys})
        else:
            raise SystemExit(f"machines: unknown kind {kind}")
    return out


class Driver:
    def __init__(self, model: mujoco.MjModel, machines: list[dict]):
        self.m = model
        self.spins = []
        self.cycles = []
        self.feeds = []
        self.next_feed = 0.0
        self.recycled = 0
        for spec in machines:
            if spec["kind"] == "spin":
                self.spins += [(model.jnt_dofadr[mujoco.mj_name2id(model, JNT, s["joint"])], s["speed"]) for s in spec["joints"]]
            elif spec["kind"] == "cycle":
                ids = [mujoco.mj_name2id(model, JNT, n) for n in spec["joints"]]
                self.cycles.append((spec["period"], [(model.jnt_qposadr[j], model.jnt_dofadr[j]) for j in ids], np.array(spec["keys"])))
            elif spec["kind"] == "feed":
                bodies = []
                for n in spec["bodies"]:
                    b = mujoco.mj_name2id(model, BODY, n)
                    j = model.body_jntadr[b]
                    bodies.append((b, model.jnt_qposadr[j], model.jnt_dofadr[j]))
                self.feeds.append((spec, bodies))

    def before_step(self, d: mujoco.MjData) -> None:
        for dof, speed in self.spins:
            d.qvel[dof] = speed
        for period, adrs, keys in self.cycles:
            n = len(keys)
            u = (d.time % period) / period * n
            i = int(u) % n
            f = u - int(u)
            s = (1 - math.cos(math.pi * f)) / 2
            ds = math.pi * math.sin(math.pi * f) / 2 * n / period
            a, b = keys[i], keys[(i + 1) % n]
            for k, (qa, va) in enumerate(adrs):
                d.qpos[qa] = a[k] + (b[k] - a[k]) * s
                d.qvel[va] = (b[k] - a[k]) * ds
        if self.feeds and d.time >= self.next_feed:
            self.next_feed = d.time + FEED_INTERVAL
            for spec, bodies in self.feeds:
                sink, spawn = spec["sink"], np.array(spec["spawn"])
                for b, qa, va in bodies:
                    x, y, z = d.qpos[qa : qa + 3]
                    if not (z < sink["below"] and sink["min"][0] <= x <= sink["max"][0] and sink["min"][1] <= y <= sink["max"][1]):
                        continue
                    if any(np.linalg.norm(d.qpos[q : q + 3] - spawn) < spec["clearance"] for _, q, _ in bodies):
                        break
                    half = math.radians(spec["yaw"]) / 2
                    d.qpos[qa : qa + 3] = spawn
                    d.qpos[qa + 3 : qa + 7] = [math.cos(half), 0, 0, math.sin(half)]
                    d.qvel[va : va + 6] = 0
                    self.recycled += 1
                    break


def check(model: mujoco.MjModel, machines: list[dict], seconds: float = 30.0) -> None:
    """Runs the machines on the built scene; boxes on a fed line must keep cycling."""
    d = mujoco.MjData(model)
    mujoco.mj_forward(model, d)
    driver = Driver(model, machines)
    start = {b: d.xpos[b].copy() for _, bodies in driver.feeds for b, _, _ in bodies}
    travel = {b: 0.0 for b in start}
    last = {b: p.copy() for b, p in start.items()}
    steps = int(seconds / model.opt.timestep)
    for i in range(steps):
        driver.before_step(d)
        mujoco.mj_step(model, d)
        if i % 50 == 0:
            for b in travel:
                step = np.linalg.norm(d.xpos[b] - last[b])
                travel[b] += step if step < 0.5 else 0.0
                last[b] = d.xpos[b].copy()
    if not np.all(np.isfinite(d.qpos)):
        raise SystemExit("machines: simulation diverged")
    if travel:
        moved = sorted(round(t, 2) for t in travel.values())
        print(f"  machines ok over {seconds:.0f}s: {len(driver.spins)} rollers, {len(driver.cycles)} cycles; "
              f"fed bodies traveled {moved} m, {driver.recycled} recycled")
        if driver.recycled == 0:
            raise SystemExit("machines: nothing reached the end of the line")
    else:
        print(f"  machines ok over {seconds:.0f}s: {len(driver.spins)} rollers, {len(driver.cycles)} cycles")
