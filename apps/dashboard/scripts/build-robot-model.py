"""Builds public/models/robot.bin (the teleoperation panel's robot) from the
Humanoid CAD export, model/Humanoid v1.1.obj (316 MB, not committed).

The CAD file has no skeleton: it is 2,774 rigid parts. Each part is assigned
to one link by its centre (both arms are exact mirrors about x = 23.1 cm):
    arm  = parts beside the torso (x > 35.5 or x < 12.5; below y 95 also |x - 23.1| > 8), 58 < y < 136
    upper arm  y > 104.5   (shoulder disc 128.2, upper-arm motor 119, elbow motor 106.2)
    forearm    93.5 < y <= 104.5   (forearm motor 98.9)
    hand       y <= 93.5   (wrist motors 92.1 / 84.6, hand down to 60)
    torso = the rest above the waist (y > 93.5: chest, head), turning on the waist
    column = the rest below it (lift column, base)
Joint centres are the motor centres. Each link is decimated to a browser size.

Run once after the CAD model changes:
    uv venv /tmp/robot-venv && uv pip install --python /tmp/robot-venv/bin/python numpy fast-simplification
    /tmp/robot-venv/bin/python scripts/build-robot-model.py "model/Humanoid v1.1.obj" public/models/robot.bin

robot.bin: "RBT1" | u32 jsonBytes | JSON | binary, 4-byte aligned.
JSON = { units: "cm", up: "y", forward: "+z", joints: { "<side>.<joint>": [x, y, z], waist: [x, y, z] },
links: [{ name, pos: [offset, vertexCount] (f32 xyz), idx: [offset, count, 16|32] }] }.
Sides are the robot's own: "left" is +x (the robot faces +z, towards the viewer).
"""

import json
import struct
import sys

import fast_simplification
import numpy as np

CENTRE_X = 23.1
# Robot's left arm (x > centre); the right arm is the mirror image.
JOINTS_LEFT = {"shoulder": (40.1, 128.2, 17.7), "elbow": (40.6, 106.2, 17.7), "wrist": (40.8, 92.1, 17.7)}
# The upper body turns about the lift column's centre line; the chest starts at y 93.5.
WAIST = (CENTRE_X, 93.5, 17.7)
# Triangles kept per link (the CAD arm and hand parts are very dense).
BUDGET = {"torso": 45000, "column": 25000, "upper": 12000, "fore": 9000, "hand": 26000}


def load_obj(path):
    verts, faces, part = [], [], []
    g = -1
    with open(path, errors="ignore") as f:
        for line in f:
            c = line[:2]
            if c == "v ":
                p = line.split()
                verts.append((float(p[1]), float(p[2]), float(p[3])))
            elif c == "f ":
                idx = [int(t.split("/")[0]) for t in line.split()[1:]]
                for k in range(1, len(idx) - 1):
                    faces.append((idx[0], idx[k], idx[k + 1]))
                    part.append(g)
            elif c == "g ":
                g += 1
    V = np.asarray(verts, np.float64)
    F = np.asarray(faces, np.int64)
    F = np.where(F > 0, F - 1, F + len(V))
    return V, F, np.asarray(part, np.int64)


def link_of_parts(V, F, part):
    n = part.max() + 1
    tri_c = V[F].mean(1)
    cnt = np.bincount(part, minlength=n)
    centre = np.stack([np.bincount(part, tri_c[:, k], minlength=n) for k in range(3)], 1) / np.maximum(cnt, 1)[:, None]
    x, y = centre[:, 0], centre[:, 1]
    # Below the elbows the torso is only the lift column (17-29 cm), so the thumbs, which reach in
    # towards it, are still arm there.
    arm = ((x > 35.5) | (x < 12.5) | ((y < 95) & (np.abs(x - CENTRE_X) > 8))) & (y > 58) & (y < 136)
    side = np.where(x > CENTRE_X, "left", "right")
    seg = np.where(y > 104.5, "upper", np.where(y > 93.5, "fore", "hand"))
    body = np.where(y > WAIST[1], "torso", "column")
    return np.where(arm, np.char.add(np.char.add(side, "."), seg), body)


def compact(V, F):
    used, inv = np.unique(F.ravel(), return_inverse=True)
    v = V[used]
    # Weld duplicate vertices (CAD exports repeat them per face) so decimation can collapse edges.
    q = np.round(v * 1000).astype(np.int64)
    _, first, inv2 = np.unique(q, axis=0, return_index=True, return_inverse=True)
    f = inv2.ravel()[inv].reshape(-1, 3)
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    return v[first], f


def main(src, out):
    V, F, part = load_obj(src)
    link = link_of_parts(V, F, part)[part]
    names = ["torso", "column"] + [f"{s}.{seg}" for s in ("left", "right") for seg in ("upper", "fore", "hand")]
    meta = {"units": "cm", "up": "y", "forward": "+z", "joints": {"waist": list(WAIST)}, "links": []}
    for j, (x, y, z) in JOINTS_LEFT.items():
        meta["joints"][f"left.{j}"] = [x, y, z]
        meta["joints"][f"right.{j}"] = [round(2 * CENTRE_X - x, 3), y, z]
    blobs = []
    offset = 0

    def put(b):
        nonlocal offset
        b += b"\0" * (-len(b) % 4)
        blobs.append(b)
        start = offset
        offset += len(b)
        return start

    for name in names:
        v, f = compact(V, F[link == name])
        budget = BUDGET[name.split(".")[-1]]
        if len(f) > budget:
            v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_reduction=1 - budget / len(f))
        v = np.asarray(v, np.float32)
        f = np.asarray(f)
        bits = 16 if len(v) < 65536 else 32
        p = put(v.tobytes())
        i = put(f.astype(np.uint16 if bits == 16 else np.uint32).tobytes())
        meta["links"].append({"name": name, "pos": [p, len(v)], "idx": [i, f.size, bits]})
        print(f"{name:12s} {len(v):7d} verts {len(f):7d} tris", file=sys.stderr)
    js = json.dumps(meta, separators=(",", ":")).encode()
    js += b" " * (-(8 + len(js)) % 4)
    with open(out, "wb") as fh:
        fh.write(b"RBT1" + struct.pack("<I", len(js)) + js + b"".join(blobs))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
