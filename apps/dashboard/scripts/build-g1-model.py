"""Builds public/models/g1.bin (the Unitree G1 in the teleoperation panel)
from Unitree's official description of the G1 with Inspire DFQ five-finger
hands: unitree_ros/robots/g1_description/g1_29dof_rev_1_0_with_inspire_hand_DFQ.urdf
and the STL meshes it references (https://github.com/unitreerobotics/unitree_ros,
BSD-3-Clause; the licence is kept in public/models/g1-LICENSE.txt).

Nothing is changed in the kinematics: every joint keeps Unitree's origin, axis,
limits and mimic coupling. Only the meshes are decimated to a browser size.

Run once after Unitree updates the model:
    uv venv /tmp/robot-venv && uv pip install --python /tmp/robot-venv/bin/python numpy fast-simplification
    /tmp/robot-venv/bin/python scripts/build-g1-model.py <g1_description dir> public/models/g1.bin

g1.bin: "URD1" | u32 jsonBytes | JSON | binary, 4-byte aligned.
JSON = { units: "m", up: "+z", forward: "+x", root: "pelvis",
joints: [{ name, type: "revolute" | "fixed", parent, child, xyz, rpy, axis?, limit?: [lower, upper],
mimic?: [joint, multiplier, offset] }],
links: [{ name, mat: "white" | "dark", pos: [offset, vertexCount] (f32 xyz, metres, link frame),
idx: [offset, count, 16|32] }] }.
"""

import json
import struct
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import fast_simplification
import numpy as np

URDF = "g1_29dof_rev_1_0_with_inspire_hand_DFQ.urdf"
TARGET_TRIS = 110_000
MIN_TRIS = 250


def floats(s, n=3):
    v = [float(x) for x in (s or "").split()]
    return v if len(v) == n else [0.0] * n


def read_stl(path):
    d = path.read_bytes()
    n = struct.unpack("<I", d[80:84])[0]
    if len(d) != 84 + 50 * n:
        raise SystemExit(f"{path.name}: not a binary STL")
    rec = np.frombuffer(d, dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]), count=n, offset=84)
    tris = rec["v"].reshape(-1, 3).astype(np.float64)
    # Weld identical corners so the mesh can be simplified and shaded smoothly.
    uniq, inv = np.unique(np.round(tris, 6), axis=0, return_inverse=True)
    return uniq, inv.reshape(-1, 3).astype(np.int64)


def main(src, out):
    src, out = Path(src), Path(out)
    root = ET.parse(src / URDF).getroot()
    joints = []
    for j in root.findall("joint"):
        o, a, lim, mim = j.find("origin"), j.find("axis"), j.find("limit"), j.find("mimic")
        e = {
            "name": j.get("name"),
            "type": j.get("type"),
            "parent": j.find("parent").get("link"),
            "child": j.find("child").get("link"),
            "xyz": floats(o.get("xyz") if o is not None else None),
            "rpy": floats(o.get("rpy") if o is not None else None),
        }
        if j.get("type") == "revolute":
            e["axis"] = floats(a.get("xyz"))
            e["limit"] = [float(lim.get("lower")), float(lim.get("upper"))]
        elif j.get("type") != "fixed":
            raise SystemExit(f"unexpected joint type {j.get('type')}")
        if mim is not None:
            e["mimic"] = [mim.get("joint"), float(mim.get("multiplier", 1)), float(mim.get("offset", 0))]
        joints.append(e)

    meshes = []
    for link in root.findall("link"):
        for v in link.findall("visual"):
            o = v.find("origin")
            if o is not None and (any(floats(o.get("xyz"))) or any(floats(o.get("rpy")))):
                raise SystemExit(f"{link.get('name')}: visual origin offsets are not supported")
            m = v.find("geometry/mesh")
            mat = v.find("material")
            verts, faces = read_stl(src / m.get("filename"))
            meshes.append((link.get("name"), "dark" if mat is not None and mat.get("name") == "dark" else "white", verts, faces))
    total = sum(len(f) for *_, f in meshes)

    blob = bytearray()

    def put(arr):
        off = len(blob)
        blob.extend(arr.tobytes())
        blob.extend(b"\0" * (-len(blob) % 4))
        return off

    links = []
    kept = 0
    for name, mat, verts, faces in meshes:
        want = max(MIN_TRIS, round(len(faces) * TARGET_TRIS / total))
        if len(faces) > want:
            verts, faces = fast_simplification.simplify(verts.astype(np.float32), faces.astype(np.int32), target_reduction=1 - want / len(faces))
        verts = np.asarray(verts, dtype=np.float32)
        faces = np.asarray(faces)
        kept += len(faces)
        wide = len(verts) > 65535
        idx = faces.astype(np.uint32 if wide else np.uint16).ravel()
        links.append({"name": name, "mat": mat, "pos": [put(verts.ravel()), len(verts)], "idx": [put(idx), len(idx), 32 if wide else 16]})

    meta = json.dumps({"units": "m", "up": "+z", "forward": "+x", "root": "pelvis", "joints": joints, "links": links}, separators=(",", ":")).encode()
    meta += b" " * (-len(meta) % 4)
    out.write_bytes(b"URD1" + struct.pack("<I", len(meta)) + meta + bytes(blob))
    print(f"{len(links)} meshes, {total} -> {kept} triangles, {len(joints)} joints, {out.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
