"""NVIDIA SimReady assets (CC BY 4.0) from the codepawl/simready-glb dataset.

Each .glb carries a textured model plus the SimReady physics: rigid bodies
with mass/inertia, baked convex collision hulls (up to 8 per concave part, so
cabinets and bins stay hollow), and the joints between parts. This module
turns one placement of an asset into MJCF and a visual record:

    MJCF: one body per SimReady rigid body. Root body free (movable) or welded
          (static), parts nested under it on hinge/slide/ball joints. Every
          hull is an inline-vertex mesh collider in group 3 (hidden by the
          portal's loader), so the textured model never enters MuJoCo.
    Visual record: which glb node each MuJoCo body carries. The portal loads
          the .glb with three.js and parents each body's meshes to that
          body's group (lib/mujoco/environmentVisuals.ts).

Frames: the glb is Y-up, MuJoCo Z-up, and three.js Y-up again with
three = (mj.x, mj.z, -mj.y), i.e. three space == glb space. A MuJoCo body's
local frame is C @ F^-1 applied to glb points, where F is the glb body
node's rigid world frame and C the Y-up -> Z-up rotation. Hull points are
stored in F's frame already, so they only need C. In three.js the body's
group then carries C^-1 P C F, and a mesh under it gets F^-1 @ M_mesh -- the
same F, recomputed there from the glb.

Parts of one asset never collide with each other (explicit <exclude>s):
SimReady parts overlap at rest, which would jam every hinge.
"""

from __future__ import annotations

import json
import math
import pathlib
import shutil
import struct
import subprocess
from dataclasses import dataclass, field

import numpy as np

from assets import OUTPUT_DIR, ROOT, _open, fmt

DATASET_URL = "https://huggingface.co/datasets/codepawl/simready-glb/resolve/main"
CACHE_DIR = ROOT / "environments" / ".cache" / "simready"
OUTPUT_GLB_DIR = OUTPUT_DIR / "simready"
OVERRIDES_PATH = ROOT / "props" / "simready.json"
EXTENSION = "KHR_physics_rigid_bodies"
GLTF_TRANSFORM = ["corepack", "pnpm", "dlx", "@gltf-transform/cli@4.5.1"]

MOVABLE_BITS = 'contype="8" conaffinity="15"'
STATIC_BITS = 'contype="1" conaffinity="1"'
PROP_CONDIM = 4
PROP_PRIORITY = 1
DEFAULT_FRICTION = 0.6
# Same floors as the dataset's Newton loader: tiny hinged parts shake or blow up below these.
INERTIA_FLOOR = 1e-6
JOINTED_INERTIA_FLOOR = 1e-4
MIN_PART_MASS = 0.05
# Hulls flatter than this are thickened -- MuJoCo can't take the convex hull of coplanar points.
MIN_HULL_THICKNESS = 0.002
MAX_CLOSED_GAP = 0.01
# Joints with less travel than this (m / rad) are welded: buttons, switches,
# and latches too small to grasp, which chatter against their limits.
MIN_SLIDE_TRAVEL = 0.025
MIN_HINGE_TRAVEL = 0.2
PART_LIMIT_SOLREF = "0.005 1"
MAX_EXCLUDED_BODIES = 24

# glb (Y-up) -> MuJoCo (Z-up): (x, y, z) -> (x, -z, y).
C3 = np.array([[1.0, 0, 0], [0, 0, -1.0], [0, 1.0, 0]])
C4 = np.eye(4)
C4[:3, :3] = C3

# --- download ----------------------------------------------------------------


def fetch(asset_id: str) -> pathlib.Path:
    path = CACHE_DIR / "glb" / f"{asset_id}.glb"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        with _open(f"{DATASET_URL}/glb/{asset_id}.glb") as res, open(tmp, "wb") as f:
            shutil.copyfileobj(res, f)
        tmp.rename(path)
        print(f"  downloaded simready/{asset_id}")
    return path


# --- glb parsing ---------------------------------------------------------------


def _read_glb(path: pathlib.Path) -> tuple[dict, bytes]:
    data = path.read_bytes()
    json_len, chunk_type = struct.unpack_from("<II", data, 12)
    if chunk_type != 0x4E4F534A:
        raise ValueError(f"{path}: first chunk is not JSON")
    doc = json.loads(data[20 : 20 + json_len])
    start = 20 + json_len
    binary = b""
    if start < len(data):
        (bin_len,) = struct.unpack_from("<I", data, start)
        binary = data[start + 8 : start + 8 + bin_len]
    return doc, binary


def _local_matrix(node: dict) -> np.ndarray:
    if "matrix" in node:
        return np.array(node["matrix"], dtype=float).reshape(4, 4).T
    m = np.eye(4)
    m[:3, :3] = _quat_xyzw_to_matrix(node.get("rotation", (0, 0, 0, 1))) * np.array(node.get("scale", (1, 1, 1)))
    m[:3, 3] = node.get("translation", (0, 0, 0))
    return m


def _quat_xyzw_to_matrix(q) -> np.ndarray:
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def _rigid(m: np.ndarray) -> np.ndarray:
    """Rotation + translation of a world matrix, scale removed (same as the dataset loader)."""
    r = m[:3, :3] / np.where(np.linalg.norm(m[:3, :3], axis=0) > 0, np.linalg.norm(m[:3, :3], axis=0), 1.0)
    u, _, vt = np.linalg.svd(r)
    r = u @ vt
    if np.linalg.det(r) < 0:
        u[:, -1] *= -1
        r = u @ vt
    out = np.eye(4)
    out[:3, :3] = r
    out[:3, 3] = m[:3, 3]
    return out


def _matrix_to_wxyz(r: np.ndarray) -> tuple[float, float, float, float]:
    t = np.trace(r)
    if t > 0:
        s = math.sqrt(t + 1.0) * 2
        q = (0.25 * s, (r[2, 1] - r[1, 2]) / s, (r[0, 2] - r[2, 0]) / s, (r[1, 0] - r[0, 1]) / s)
    elif r[0, 0] > r[1, 1] and r[0, 0] > r[2, 2]:
        s = math.sqrt(1.0 + r[0, 0] - r[1, 1] - r[2, 2]) * 2
        q = ((r[2, 1] - r[1, 2]) / s, 0.25 * s, (r[0, 1] + r[1, 0]) / s, (r[0, 2] + r[2, 0]) / s)
    elif r[1, 1] > r[2, 2]:
        s = math.sqrt(1.0 + r[1, 1] - r[0, 0] - r[2, 2]) * 2
        q = ((r[0, 2] - r[2, 0]) / s, (r[0, 1] + r[1, 0]) / s, 0.25 * s, (r[1, 2] + r[2, 1]) / s)
    else:
        s = math.sqrt(1.0 + r[2, 2] - r[0, 0] - r[1, 1]) * 2
        q = ((r[1, 0] - r[0, 1]) / s, (r[0, 2] + r[2, 0]) / s, (r[1, 2] + r[2, 1]) / s, 0.25 * s)
    q = np.array(q)
    q /= np.linalg.norm(q)
    if q[0] < 0:
        q = -q
    return tuple(float(v) for v in q)


def _rot_z(yaw_deg: float) -> np.ndarray:
    a = math.radians(yaw_deg)
    m = np.eye(4)
    m[:2, :2] = [[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]]
    return m


def _translate(v) -> np.ndarray:
    m = np.eye(4)
    m[:3, 3] = v
    return m


@dataclass
class _Body:
    node: int
    label: str
    frame: np.ndarray  # glb world, rigid
    mass: float
    com: np.ndarray | None
    inertia: np.ndarray | None  # 3x3, glb body frame
    hulls: list[tuple[np.ndarray, float]] = field(default_factory=list)  # (points in body frame, friction)


@dataclass
class _Joint:
    label: str
    kind: str  # revolute | prismatic | fixed | spherical
    axis: int | None
    lower: float | None
    upper: float | None
    first: int | None  # body node, None = world
    second: int | None
    first_world: np.ndarray
    second_world: np.ndarray


@dataclass
class _Edge:
    parent: int
    child: int
    joint: _Joint | None  # None = welded
    reversed: bool = False


def _safe(name: str) -> str:
    return "".join(c if c.isalnum() or c == "_" else "_" for c in name).lower()


def _overrides() -> dict:
    if not OVERRIDES_PATH.exists():
        return {}
    return {k: v for k, v in json.loads(OVERRIDES_PATH.read_text()).items() if not k.startswith("_")}


class SimReadyAsset:
    def __init__(self, asset_id: str):
        self.id = asset_id
        self.path = fetch(asset_id)
        self.override = _overrides().get(asset_id, {})
        doc, binary = _read_glb(self.path)
        ext = doc.get("extensions", {}).get(EXTENSION, {})
        materials = ext.get("physicsMaterials", [])
        joint_defs = ext.get("physicsJoints", [])
        nodes = doc["nodes"]

        world: dict[int, np.ndarray] = {}
        parent: dict[int, int | None] = {}
        stack = [(n, None) for n in doc["scenes"][doc.get("scene", 0)]["nodes"]]
        while stack:
            n, p = stack.pop()
            world[n] = _local_matrix(nodes[n]) if p is None else world[p] @ _local_matrix(nodes[n])
            parent[n] = p
            stack.extend((c, n) for c in nodes[n].get("children", []))

        def physics(n):
            return nodes[n].get("extensions", {}).get(EXTENSION, {})

        body_nodes = [n for n in world if "motion" in physics(n)]
        if not body_nodes:
            raise ValueError(f"simready/{asset_id}: no rigid bodies")
        multi = len(body_nodes) > 1
        self.bodies: dict[int, _Body] = {}
        used_labels: set[str] = set()
        for n in body_nodes:
            motion = physics(n)["motion"]
            label = _safe(nodes[n].get("name", f"n{n}")).removesuffix("_obj_00") or f"n{n}"
            while label in used_labels:
                label += "_"
            used_labels.add(label)
            inertia = None
            diag = np.array(motion.get("inertiaDiagonal", (0, 0, 0)), dtype=float)
            if motion.get("mass", 0) > 0 and np.all(diag > 0):
                orient = motion.get("inertiaOrientation", (0, 0, 0, 1))
                if not np.any(orient):
                    orient = (0, 0, 0, 1)
                r = _quat_xyzw_to_matrix(orient)
                inertia = r @ np.diag(np.maximum(diag, JOINTED_INERTIA_FLOOR if multi else INERTIA_FLOOR)) @ r.T
            body = _Body(
                node=n,
                label=label,
                frame=_rigid(world[n]),
                mass=float(motion.get("mass", 0.0)),
                com=np.array(motion["centerOfMass"], dtype=float) if "centerOfMass" in motion else None,
                inertia=inertia,
            )
            record = nodes[n].get("extras", {}).get("collisionHulls")
            if record is not None:
                view = doc["bufferViews"][record["bufferView"]]
                start = view.get("byteOffset", 0) + record["byteOffset"]
                for count, mat in zip(record["counts"], record["materials"]):
                    pts = np.frombuffer(binary, dtype="<f4", count=count * 3, offset=start).reshape(-1, 3).astype(float)
                    start += count * 12
                    friction = float(materials[mat].get("dynamicFriction", DEFAULT_FRICTION)) if 0 <= mat < len(materials) else DEFAULT_FRICTION
                    body.hulls.append((pts, friction))
            self.bodies[n] = body

        body_set = set(body_nodes)

        def owner(n):
            while n is not None:
                if n in body_set:
                    return n
                n = parent.get(n)
            return None

        self.joints: list[_Joint] = []
        for n in world:
            jd = physics(n).get("joint")
            if jd is None:
                continue
            kind, axis, lo, hi = _joint_kind(joint_defs[jd["joint"]])
            first_world = _rigid(world[n])
            second_world = _rigid(world[jd["connectedNode"]])
            rel = np.linalg.inv(first_world) @ second_world
            if np.linalg.norm(rel[:3, 3]) <= MAX_CLOSED_GAP:
                kept = np.zeros(3)
                if kind == "prismatic":
                    kept[axis] = rel[axis, 3]
                rel[:3, 3] = kept
                second_world = first_world @ rel
            if lo is not None and hi is not None and lo > hi:
                lo, hi = hi, lo
            if lo is not None and hi is not None and hi - lo < (MIN_SLIDE_TRAVEL if kind == "prismatic" else MIN_HINGE_TRAVEL):
                kind = "fixed"  # latches, buttons, and switches are welds
            self.joints.append(_Joint(
                label=_safe(nodes[n].get("name", f"j{n}")).removesuffix("_frame0"),
                kind=kind, axis=axis, lower=lo, upper=hi,
                first=owner(n), second=owner(jd["connectedNode"]),
                first_world=first_world, second_world=second_world,
            ))

        self.root, self.edges = self._tree()
        self.owner_of_mesh_nodes = {n: owner(n) for n in world if "mesh" in nodes[n]}

        # Asset-local MuJoCo frame (A = C @ glb world), recentered so the footprint is
        # centered on the origin and the lowest hull point sits at z = 0.
        pts = np.vstack([
            (C3 @ (b.frame[:3, :3] @ h.T + b.frame[:3, 3:4])).T for b in self.bodies.values() for h, _ in b.hulls
        ]) if any(b.hulls for b in self.bodies.values()) else np.zeros((1, 3))
        lo, hi = pts.min(axis=0), pts.max(axis=0)
        self.offset = np.array([-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]])
        self.size = hi - lo
        self.lo = lo + self.offset
        self.hi = hi + self.offset

    def _tree(self) -> tuple[int, list[_Edge]]:
        """Root = heaviest body; every other body hangs off it through its joint, or is welded."""
        by_mass = sorted(self.bodies, key=lambda n: -self.bodies[n].mass)
        root = by_mass[0]
        adjacency: dict[int, list[_Joint]] = {}
        for j in self.joints:
            for b in (j.first, j.second):
                if b is not None:
                    adjacency.setdefault(b, []).append(j)
        edges: list[_Edge] = []
        visited = {root}
        queue = [root]
        while True:
            while queue:
                b = queue.pop(0)
                for j in adjacency.get(b, []):
                    if j.first is None or j.second is None:
                        continue
                    other = j.second if j.first == b else j.first
                    if other in visited:
                        continue
                    visited.add(other)
                    edges.append(_Edge(b, other, j, reversed=(other == j.first)))
                    queue.append(other)
            rest = [n for n in by_mass if n not in visited]
            if not rest:
                break
            # A body only jointed to the world (or to nothing) is welded to the root.
            b = rest[0]
            world_joint = next((j for j in adjacency.get(b, []) if j.first is None or j.second is None), None)
            if world_joint is not None and world_joint.kind != "fixed":
                edges.append(_Edge(root, b, world_joint, reversed=(b == world_joint.first)))
            else:
                edges.append(_Edge(root, b, None))
            visited.add(b)
            queue.append(b)
        return root, edges

    @property
    def jointed(self) -> bool:
        return any(e.joint is not None and e.joint.kind in ("revolute", "prismatic", "spherical") for e in self.edges)

    @property
    def mass(self) -> float:
        return sum(b.mass for b in self.bodies.values())

    # --- MJCF ------------------------------------------------------------------

    def placement_matrix(self, pos, yaw_deg: float) -> np.ndarray:
        """P: asset-local MuJoCo frame -> world, including the recentering offset."""
        return _translate(pos) @ _rot_z(yaw_deg) @ _translate(self.offset)

    def emit(self, name: str, pos, yaw_deg: float = 0.0, movable: bool = False, mass: float | None = None,
             weld: bool = False, indent: str = "  "):
        """(asset lines, body lines, contact lines, visual record) for one placement. `mass`
        rescales the whole asset (some SimReady masses are density guesses, e.g. a 48 kg wet-floor sign).
        `weld` keeps only the root body: every part is drawn with it and only the root's
        colliders remain (long conveyor runs, whose rollers would add ~50 bodies each)."""
        name = _safe(name)
        mass = mass or self.override.get("mass")
        self._mass_scale = mass / self.mass if mass and self.mass > 0 else 1.0
        # Override boxes stand in for the root body's hulls only; moving parts keep theirs.
        # `extra_colliders` are added next to the hulls instead (patching seams between them).
        box_colliders = self.override.get("colliders")
        extra_boxes = self.override.get("extra_colliders", [])
        p = self.placement_matrix(pos, yaw_deg)
        children: dict[int, list[_Edge]] = {}
        for e in [] if weld else self.edges:
            children.setdefault(e.parent, []).append(e)
        kept = [self.root] if weld else list(self.bodies)
        names = {n: name if n == self.root else f"{name}__{self.bodies[n].label}" for n in kept}
        assets: list[str] = []
        bits = MOVABLE_BITS if movable else STATIC_BITS

        def body_lines(n: int, edge: _Edge | None, depth: str) -> list[str]:
            b = self.bodies[n]
            if edge is None:
                g = p @ C4 @ b.frame @ C4.T
            else:
                rel = np.linalg.inv(self.bodies[edge.parent].frame) @ b.frame
                g = C4 @ rel @ C4.T
            out = [f'{depth}<body name="{names[n]}" pos="{fmt(g[:3, 3])}" quat="{fmt(_matrix_to_wxyz(g[:3, :3]))}">']
            inner = depth + "  "
            part_moves = edge is not None and edge.joint is not None and edge.joint.kind != "fixed"
            if edge is None and movable:
                out.append(f'{inner}<freejoint name="{names[n]}_free"/>')
            if part_moves:
                out.append(inner + self._joint_xml(names[n], b, edge))
            if movable or part_moves or edge is not None:
                inertial = self._inertial_xml(b, jointed=self.jointed)
                if inertial:
                    out.append(inner + inertial)
            part_bits = bits if not part_moves or movable else MOVABLE_BITS
            dynamic = movable or part_moves
            extra = f' condim="{PROP_CONDIM}" priority="{PROP_PRIORITY}"' if dynamic else ""
            boxed = bool(box_colliders) and n == self.root
            boxes = ((box_colliders if boxed else []) + extra_boxes) if n == self.root else []
            if boxes:
                # Asset-local (recentered MuJoCo) -> this body's frame.
                to_body = C4 @ np.linalg.inv(b.frame) @ C4.T @ _translate(-self.offset)
                quat = fmt(_matrix_to_wxyz(to_body[:3, :3]))
                for i, box in enumerate(boxes):
                    lo, hi = np.array(box["from"], dtype=float), np.array(box["to"], dtype=float)
                    center = to_body[:3, :3] @ ((lo + hi) / 2) + to_body[:3, 3]
                    out.append(
                        f'{inner}<geom name="{names[n]}_b{i}" type="box" pos="{fmt(center)}" quat="{quat}" '
                        f'size="{fmt(np.abs(hi - lo) / 2)}" group="3" rgba="0.5 0.5 0.5 0.3" {part_bits} '
                        f'friction="{box.get("friction", DEFAULT_FRICTION):g} 0.005 0.0001"{extra}/>'
                    )
            for i, (pts, friction) in enumerate([] if boxed else b.hulls):
                mesh = f"{names[n]}_h{i}"
                assets.append(f'  <mesh name="{mesh}" vertex="{_hull_vertex_attr(C3 @ pts.T)}"/>')
                out.append(
                    f'{inner}<geom name="{mesh}" type="mesh" mesh="{mesh}" group="3" rgba="0.5 0.5 0.5 0.3" '
                    f'{part_bits} friction="{friction:g} 0.005 0.0001"{extra}/>'
                )
            if weld and edge is None:
                welded = self._welded_bounds()
                if welded is not None:
                    lo, hi = welded
                    out.append(
                        f'{inner}<geom name="{names[n]}_welded" type="box" pos="{fmt((lo + hi) / 2)}" '
                        f'size="{fmt((hi - lo) / 2)}" group="3" rgba="0.5 0.5 0.5 0.3" {part_bits} '
                        f'friction="{DEFAULT_FRICTION:g} 0.005 0.0001"/>'
                    )
            for e in children.get(n, []):
                out += body_lines(e.child, e, inner)
            out.append(f"{depth}</body>")
            return out

        bodies = body_lines(self.root, None, indent)
        all_names = list(names.values())
        contacts = []
        if 1 < len(all_names) <= MAX_EXCLUDED_BODIES:
            for i, a in enumerate(all_names):
                for b2 in all_names[i + 1 :]:
                    contacts.append(f'  <exclude body1="{a}" body2="{b2}"/>')
        elif len(all_names) > MAX_EXCLUDED_BODIES:
            # Too many parts to pair up (conveyor rollers); a static root is welded to the world,
            # which MuJoCo's parent filter never covers, so its parts would grind against it.
            root = names[self.root]
            contacts += [f'  <exclude body1="{root}" body2="{b2}"/>' for b2 in all_names if b2 != root]
        visual = {
            "asset": self.id,
            "glb": f"simready/{self.id}.glb",
            "bodies": [{"body": names[n], "node": n} for n in kept],
            "root": names[self.root],
        }
        return assets, bodies, contacts, visual

    def _welded_bounds(self):
        """Root-frame (MuJoCo) bounds of every non-root body's hulls: a welded placement's one
        stand-in collider for its parts (for a conveyor, the roller bed)."""
        inv_root = np.linalg.inv(self.bodies[self.root].frame)
        pts = [
            (C3 @ (inv_root @ b.frame)[:3, :3] @ h.T).T + C3 @ (inv_root @ b.frame)[:3, 3]
            for n, b in self.bodies.items() if n != self.root for h, _ in b.hulls
        ]
        if not pts:
            return None
        stacked = np.vstack(pts)
        return stacked.min(axis=0), stacked.max(axis=0)

    def _joint_xml(self, name: str, body: _Body, edge: _Edge) -> str:
        j = edge.joint
        # Joint frame on the child's side, expressed in the child's (MuJoCo) body frame.
        child_frame = j.first_world if edge.reversed else j.second_world
        local = C4 @ np.linalg.inv(body.frame) @ child_frame
        pos = local[:3, 3]
        if j.kind == "spherical":
            return f'<joint name="{name}_joint" type="ball" pos="{fmt(pos)}" damping="0.05"/>'
        axis = local[:3, j.axis] * (-1.0 if edge.reversed else 1.0)
        kind = "hinge" if j.kind == "revolute" else "slide"
        attrs = [f'name="{name}_joint"', f'type="{kind}"', f'pos="{fmt(pos)}"', f'axis="{fmt(axis)}"']
        if j.lower is not None and j.upper is not None:
            attrs += [f'range="{j.lower:.5g} {j.upper:.5g}"', 'limited="true"', 'damping="1"', 'frictionloss="0.2"',
                      'armature="0.02"', f'solreflimit="{PART_LIMIT_SOLREF}"']
        else:
            attrs += ['limited="false"', 'damping="0.02"', 'armature="0.005"']
        return f"<joint {' '.join(attrs)}/>"

    def _inertial_xml(self, body: _Body, jointed: bool) -> str | None:
        scale = getattr(self, "_mass_scale", 1.0)
        mass = body.mass * scale
        floor = JOINTED_INERTIA_FLOOR if jointed else INERTIA_FLOOR
        if mass <= 0:
            mass = MIN_PART_MASS
        if body.inertia is not None and body.com is not None:
            com = C3 @ body.com
            inertia = C3 @ body.inertia @ C3.T * scale
        else:
            pts = np.vstack([h for h, _ in body.hulls]) if body.hulls else np.zeros((1, 3))
            pts = (C3 @ pts.T).T
            lo, hi = pts.min(axis=0), pts.max(axis=0)
            com = C3 @ body.com if body.com is not None else (lo + hi) / 2
            d = np.maximum(hi - lo, 0.01)
            inertia = np.diag([mass * (d[1] ** 2 + d[2] ** 2) / 12, mass * (d[0] ** 2 + d[2] ** 2) / 12, mass * (d[0] ** 2 + d[1] ** 2) / 12])
        vals, vecs = np.linalg.eigh((inertia + inertia.T) / 2)  # ascending
        vals = np.maximum(vals, floor)
        # Triangle inequality (MuJoCo rejects physically impossible inertia); keeps the order.
        if vals[0] + vals[1] < vals[2]:
            vals[0] = vals[1] = max(vals[1], vals[2] / 2)
        if np.linalg.det(vecs) < 0:
            vecs[:, 2] *= -1
        return (
            f'<inertial pos="{fmt(com)}" quat="{fmt(_matrix_to_wxyz(vecs))}" mass="{mass:.5g}" '
            f'diaginertia="{vals[0]:.5g} {vals[1]:.5g} {vals[2]:.5g}"/>'
        )

    def visual_triangles(self) -> np.ndarray:
        """(n, 3, 3) render-mesh triangles in the recentered asset frame -- for measuring
        override colliders. Needs the `meshoptimizer` package (the glb geometry is meshopt-compressed)."""
        doc, binary = _read_glb(self.path)
        nodes = doc["nodes"]
        out = []
        stack = [(n, np.eye(4)) for n in doc["scenes"][doc.get("scene", 0)]["nodes"]]
        while stack:
            n, parent_m = stack.pop()
            m = parent_m @ _local_matrix(nodes[n])
            stack.extend((c, m) for c in nodes[n].get("children", []))
            if "mesh" not in nodes[n]:
                continue
            for prim in doc["meshes"][nodes[n]["mesh"]]["primitives"]:
                pos = _read_accessor(doc, binary, prim["attributes"]["POSITION"])
                idx = _read_accessor(doc, binary, prim["indices"]).astype(int).reshape(-1, 3)
                world = pos @ m[:3, :3].T + m[:3, 3]
                out.append((world @ C3.T + self.offset)[idx])
        return np.concatenate(out) if out else np.zeros((0, 3, 3))

    def export_glb(self) -> pathlib.Path:
        OUTPUT_GLB_DIR.mkdir(parents=True, exist_ok=True)
        dest = OUTPUT_GLB_DIR / f"{self.id}.glb"
        error = self.override.get("simplify")
        source = _simplified_glb(self.path, self.id, error) if error else self.path
        if not dest.exists() or dest.stat().st_size != source.stat().st_size:
            shutil.copyfile(source, dest)
        return dest


def _simplified_glb(path: pathlib.Path, asset_id: str, error: float) -> pathlib.Path:
    """The render glb decimated (meshoptimizer, via gltf-transform) until it would deviate more
    than `error` x the mesh's size, then meshopt-compressed again. Node order is kept, which
    visuals.json's body -> node mapping relies on. Cached by error bound."""
    dest = CACHE_DIR / "simplified" / f"{asset_id}-{error:g}.glb"
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp.glb")
    print(f"  simplifying {asset_id} (error {error:g})")
    subprocess.run([*GLTF_TRANSFORM, "simplify", str(path), str(tmp), "--ratio", "0", "--error", f"{error:g}"],
                   check=True, capture_output=True)
    subprocess.run([*GLTF_TRANSFORM, "meshopt", str(tmp), str(dest)], check=True, capture_output=True)
    tmp.unlink()
    return dest


def _joint_kind(definition: dict) -> tuple[str, int | None, float | None, float | None]:
    linear = {0: None, 1: None, 2: None}
    angular = {0: None, 1: None, 2: None}
    for limit in definition["limits"]:
        rng = (limit.get("min"), limit.get("max"))
        for a in limit.get("linearAxes", []):
            linear[a] = rng
        for a in limit.get("angularAxes", []):
            angular[a] = rng

    def locked(r):
        return r is not None and r[0] is not None and r[1] is not None and abs(r[1] - r[0]) < 1e-9 and abs(r[0]) < 1e-9

    free_lin = [a for a, r in linear.items() if not locked(r)]
    free_ang = [a for a, r in angular.items() if not locked(r)]
    if not free_lin and not free_ang:
        return "fixed", None, None, None
    if not free_lin and len(free_ang) == 1:
        lo, hi = angular[free_ang[0]] or (None, None)
        return "revolute", free_ang[0], lo, hi
    if len(free_lin) == 1 and not free_ang:
        lo, hi = linear[free_lin[0]] or (None, None)
        return "prismatic", free_lin[0], lo, hi
    if not free_lin and len(free_ang) == 3:
        return "spherical", None, None, None
    # Anything more exotic is welded rather than guessed at.
    return "fixed", None, None, None


_COMPONENT_DTYPES = {5120: "<i1", 5121: "<u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
_NORMALIZED = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}
_WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def _read_accessor(doc: dict, binary: bytes, index: int) -> np.ndarray:
    import meshoptimizer  # only needed for render geometry, not for physics

    acc = doc["accessors"][index]
    view = doc["bufferViews"][acc["bufferView"]]
    comp = view.get("extensions", {}).get("EXT_meshopt_compression")
    if comp is None:
        start = view.get("byteOffset", 0)
        raw, stride = binary[start : start + view["byteLength"]], view.get("byteStride")
    else:
        data = binary[comp.get("byteOffset", 0) : comp.get("byteOffset", 0) + comp["byteLength"]]
        count, stride, mode = comp["count"], comp["byteStride"], comp["mode"]
        if mode == "ATTRIBUTES":
            decoded = meshoptimizer.decode_vertex_buffer(count, stride, data)
        elif mode == "TRIANGLES":
            decoded = meshoptimizer.decode_index_buffer(count, stride, data)
        else:
            decoded = meshoptimizer.decode_index_sequence(count, stride, data)
        decoded = np.frombuffer(np.asarray(decoded).tobytes(), dtype=np.uint8).copy()
        filt = comp.get("filter", "NONE")
        if filt == "EXPONENTIAL":
            decoded = meshoptimizer.decode_filter_exp(decoded, count, stride)
        elif filt == "OCTAHEDRAL":
            decoded = meshoptimizer.decode_filter_oct(decoded, count, stride)
        elif filt == "QUATERNION":
            decoded = meshoptimizer.decode_filter_quat(decoded, count, stride)
        raw = np.asarray(decoded).tobytes()
    dtype = np.dtype(_COMPONENT_DTYPES[acc["componentType"]])
    width = _WIDTHS[acc["type"]]
    stride = stride or dtype.itemsize * width
    buf = np.frombuffer(raw, dtype=np.uint8)
    start = acc.get("byteOffset", 0)
    rows = buf[start + stride * np.arange(acc["count"])[:, None] + np.arange(dtype.itemsize * width)[None, :]]
    values = rows.copy().view(dtype).reshape(acc["count"], width).astype(float)
    if acc.get("normalized") and acc["componentType"] in _NORMALIZED:
        values = np.maximum(values / _NORMALIZED[acc["componentType"]], -1.0)
    return values


def _hull_vertex_attr(pts_t: np.ndarray) -> str:
    """Inline mesh vertices (3 x N, body frame). Flat hulls get a second, offset copy."""
    pts = pts_t.T
    center = pts.mean(axis=0)
    _, s, vt = np.linalg.svd(pts - center, full_matrices=False)
    if len(s) < 3 or s[-1] / math.sqrt(len(pts)) < MIN_HULL_THICKNESS / 2:
        normal = vt[-1] if len(vt) == 3 else np.array([0.0, 0.0, 1.0])
        pts = np.vstack([pts + normal * MIN_HULL_THICKNESS / 2, pts - normal * MIN_HULL_THICKNESS / 2])
    return " ".join(f"{v:.5f}".rstrip("0").rstrip(".") if abs(v) > 1e-9 else "0" for v in pts.flatten())


_ASSET_CACHE: dict[str, SimReadyAsset] = {}


def get_asset(asset_id: str) -> SimReadyAsset:
    if asset_id not in _ASSET_CACHE:
        _ASSET_CACHE[asset_id] = SimReadyAsset(asset_id)
    return _ASSET_CACHE[asset_id]


def credit_lines(asset_ids) -> list[str]:
    return [
        f"- `{a}` — NVIDIA SimReady ([nvidia/simready-assets](https://huggingface.co/datasets/nvidia/simready-assets)), "
        f"CC BY 4.0, web conversion by [codepawl/simready-glb](https://huggingface.co/datasets/codepawl/simready-glb)"
        for a in sorted(set(asset_ids))
    ]
