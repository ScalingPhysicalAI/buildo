"""Worker Buildos: scripted copies of the robot for busy environments.

They never enter the environment's physics -- eleven more robots would add
~500 dofs to every step for motion that's scripted anyway. Instead the portal
(lib/mujoco/workers.ts) runs the robot model on its own for kinematics only,
sets each worker's joints, and draws every worker as GPU instances of the
robot's meshes. What does enter the MJCF is one mocap collider per worker, so
the user's robot and loose props still bump into them.

Layout entries (`workers` in layout.json):
    {"id": name, "pos": [x, y], "heading": deg CCW from +x,
     "lift": 0..0.3 m (torso column), "bend": rad (torso forward, >= 0),
     "hands": [forward, height, spread]}   -- both palms at `height` (m above
                                              the floor), `forward` m ahead of
                                              the robot's center, `spread` apart
    or "hands" omitted for arms hanging at rest.
`pos` is the center of the robot's wheel base, not the base joint origin,
which the CAD export puts ~0.25m off to one side. Shoulders are ~1.48m up
(+lift) and ~0.04m behind center; arms reach ~0.55m, so a bench-height
target 0.4m out needs some `bend`.
"""

from __future__ import annotations

import functools
import math
import pathlib
import re

import meshoptimizer
import mujoco
import numpy as np
import trimesh

from assets import OUTPUT_DIR, fmt

ROBOT_XML = OUTPUT_DIR / "humanoid.xml"
# The robot is ~550k triangles of CAD mesh; a dozen workers drawn at full detail
# would be most of a frame. They're drawn from a decimated copy instead (same
# bodies, joints, and frames, so the same qpos poses it identically).
LOD_XML = OUTPUT_DIR / "humanoid_lod.xml"
LOD_MESH_DIR = "meshes_lod"
LOD_RATIO = 0.1
LOD_ERROR = 0.01  # fraction of each part's size
ARMS = {
    "right": (["Revolute 5", "Revolute 7", "Revolute 9", "Revolute 11", "Revolute 26"], "palm_right_1"),
    "left": (["Revolute 6", "Revolute 8", "Revolute 10", "Revolute 12", "Revolute 27"], "palm_left_1"),
}
LIFT_JOINT = "Slider 2"
BEND_JOINT = "Revolute 4"
COLLIDER_RADIUS = 0.34
COLLIDER_HALF_HEIGHT = 0.85
IK_TOLERANCE = 0.03  # m; reported when a pose can't reach its hand targets


@functools.cache
def _robot() -> tuple[mujoco.MjModel, mujoco.MjData]:
    model = mujoco.MjModel.from_xml_path(str(ROBOT_XML))
    return model, mujoco.MjData(model)


def _joint(model, name: str) -> int:
    j = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, name)
    if j < 0:
        raise SystemExit(f"workers: robot has no joint {name!r}")
    return j


def _body_center(model, data, body: str) -> np.ndarray:
    b = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, body)
    start, count = model.body_geomadr[b], model.body_geomnum[b]
    return data.geom_xpos[start : start + count].mean(axis=0)


@functools.cache
def _rest_center() -> np.ndarray:
    """The wheel base's center (x, y) at rest, in the base joints' frame at yaw 0."""
    model, data = _robot()
    mujoco.mj_resetData(model, data)
    mujoco.mj_kinematics(model, data)
    return _body_center(model, data, "base_link")[:2]


def _base(x: float, y: float, heading_deg: float) -> dict[str, float]:
    # Base yaw 0 faces -y, so facing heading h (CCW from +x) is yaw h + 90.
    yaw = math.radians(heading_deg + 90.0)
    c, s = math.cos(yaw), math.sin(yaw)
    cx, cy = _rest_center()
    return {"virtual_base_x": x - (c * cx - s * cy), "virtual_base_y": y - (s * cx + c * cy), "virtual_base_yaw": yaw}


class _Pose:
    def __init__(self, values: dict[str, float]):
        self.model, self.data = _robot()
        mujoco.mj_resetData(self.model, self.data)
        for name, value in values.items():
            self.data.qpos[self.model.jnt_qposadr[_joint(self.model, name)]] = value
        mujoco.mj_kinematics(self.model, self.data)

    def values(self, names) -> dict[str, float]:
        return {n: float(self.data.qpos[self.model.jnt_qposadr[_joint(self.model, n)]]) for n in names}

    def reach(self, side: str, target: np.ndarray, iters: int = 300) -> float:
        """Damped least squares on one arm's joints; returns the remaining palm error (m)."""
        model, data = self.model, self.data
        joints, palm = ARMS[side]
        ids = [_joint(model, n) for n in joints]
        dofs = [model.jnt_dofadr[j] for j in ids]
        body = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, palm)
        jacp = np.zeros((3, model.nv))
        for _ in range(iters):
            mujoco.mj_kinematics(model, data)
            mujoco.mj_comPos(model, data)
            point = _body_center(model, data, palm)
            err = target - point
            if np.linalg.norm(err) < 0.005:
                break
            mujoco.mj_jac(model, data, jacp, None, point, body)
            jac = jacp[:, dofs]
            step = jac.T @ np.linalg.solve(jac @ jac.T + 0.02 * np.eye(3), err)
            for j, d in zip(ids, step):
                adr = model.jnt_qposadr[j]
                lo, hi = model.jnt_range[j] if model.jnt_limited[j] else (-math.pi, math.pi)
                data.qpos[adr] = np.clip(data.qpos[adr] + 0.5 * d, lo, hi)
        mujoco.mj_kinematics(model, data)
        return float(np.linalg.norm(target - _body_center(model, data, palm)))


def write_lod_robot() -> None:
    """mjcf/humanoid_lod.xml + meshes_lod/: humanoid.xml with every mesh decimated."""
    xml = ROBOT_XML.read_text()
    out_dir = OUTPUT_DIR / LOD_MESH_DIR
    out_dir.mkdir(exist_ok=True)
    before = after = 0
    for rel in sorted(set(re.findall(r'<mesh [^>]*file="(meshes/[^"]+)"', xml))):
        mesh = trimesh.load(OUTPUT_DIR / rel, force="mesh")
        indices = mesh.faces.astype(np.uint32).ravel()
        verts = np.ascontiguousarray(mesh.vertices, dtype=np.float32)
        dest = np.zeros_like(indices)
        target = max(int(len(indices) * LOD_RATIO) // 3 * 3, 36)
        count = meshoptimizer.simplify(dest, indices, verts, target_index_count=target, target_error=LOD_ERROR)
        trimesh.Trimesh(verts, dest[:count].reshape(-1, 3), process=True).export(out_dir / pathlib.Path(rel).name)
        before += len(mesh.faces)
        after += count // 3
    LOD_XML.write_text(xml.replace('file="meshes/', f'file="{LOD_MESH_DIR}/'))
    print(f"  wrote {LOD_XML.name}: robot decimated {before} -> {after} triangles for workers")


def resolve(env_id: str, specs: list[dict]) -> tuple[list[str], list[dict]]:
    """(MJCF body lines for the colliders, visuals.json `workers` records)."""
    if specs:
        write_lod_robot()
    lines, records = [], []
    seen = set()
    for spec in specs:
        wid = spec["id"]
        if wid in seen:
            raise SystemExit(f"workers: duplicate id {wid!r}")
        seen.add(wid)
        x, y = spec["pos"]
        heading = spec.get("heading", 0.0)
        values = _base(x, y, heading)
        values[LIFT_JOINT] = spec.get("lift", 0.0)
        values[BEND_JOINT] = -abs(spec.get("bend", 0.0))
        pose = _Pose(values)
        names = list(values)
        if "hands" in spec:
            forward, height, spread = spec["hands"]
            h = math.radians(heading)
            fwd = np.array([math.cos(h), math.sin(h)])
            right = np.array([fwd[1], -fwd[0]])
            for side, sign in (("right", 1.0), ("left", -1.0)):
                xy = np.array([x, y]) + fwd * forward + right * sign * spread / 2
                miss = pose.reach(side, np.array([xy[0], xy[1], height]))
                if miss > IK_TOLERANCE:
                    print(f"  note: worker {wid} {side} hand ends {miss * 100:.0f} cm short of its target")
                names += ARMS[side][0]
        body = f"{env_id}_worker_{wid}"
        lines += [
            f'  <body name="{body}" mocap="true" pos="{fmt((x, y, 0.0))}">',
            f'    <geom name="{body}_collider" type="cylinder" size="{COLLIDER_RADIUS} {COLLIDER_HALF_HEIGHT}" '
            f'pos="0 0 {COLLIDER_HALF_HEIGHT}" group="3" rgba="0.5 0.5 0.5 0.3" contype="1" conaffinity="1"/>',
            "  </body>",
        ]
        records.append({"id": wid, "collider": body, "qpos": pose.values(names)})
    return lines, records
