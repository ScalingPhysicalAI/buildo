"""Builds public/models/robot.bin (the teleoperation panel's robot) from the
Humanoid CAD export, model/Humanoid v1.1.obj (316 MB, not committed).

The CAD file has no skeleton: it is 2,774 rigid parts. Each part is assigned
to one link by its centre (both arms are exact mirrors about x = 23.1 cm):
    arm  = parts beside the torso (x > 35.5 or x < 12.5; below y 95 also |x - 23.1| > 8), 58 < y < 136
    upper arm  y > 104.5   (shoulder disc 128.2, upper-arm motor 119, elbow motor 106.2)
    forearm    93.5 < y <= 104.5   (forearm motor 98.9)
    hand       y <= 93.5   (wrist motors 92.1 / 84.6, palm down to ~70)
    fingers    each finger and the thumb is 3 CAD parts (phalanges), split out of
               the hand as "<side>.<finger>.<1|2|3>" (1 = nearest the palm); the
               four fingers hang in lanes across the hand (index nearest the thumb),
               the thumb points in, down and forward. Knuckle centres are where
               neighbouring phalanges overlap.
    torso = the rest above the waist (y > 93.5: chest, head), turning on the waist
    column = the rest below it (lift column, base)
Joint centres are the motor centres. Each link is decimated to a browser size.

Colours (the real robot's): every part gets a material, and each link is
stored as one mesh per material:
    gloss    head, front face (glossy black)
    black    rest of the head, neck, hands and fingers, wheel base, and the
             actuators and hardware everywhere (parts that are round or cube
             shaped up to 11 cm across, rods and screws, anything under 2.5 cm)
    silver   acrylic plates and brackets of the chest, arms and upper leg
    acrylic  lower leg (black acrylic: the outer section of the lift column,
             parts that don't reach above 70 cm)

Run once after the CAD model changes:
    uv venv /tmp/robot-venv && uv pip install --python /tmp/robot-venv/bin/python numpy fast-simplification
    /tmp/robot-venv/bin/python scripts/build-robot-model.py "model/Humanoid v1.1.obj" public/models/robot.bin

robot.bin: "RBT1" | u32 jsonBytes | JSON | binary, 4-byte aligned.
JSON = { units: "cm", up: "y", forward: "+z", joints: { "<side>.<joint>": [x, y, z], waist: [x, y, z],
"<side>.<finger>.<1|2|3>": knuckle centre at the base of that phalanx }, thumbAxis: { <side>: [x, y, z] },
links: [{ name, mat: "silver" | "black" | "gloss" | "acrylic", pos: [offset, vertexCount] (f32 xyz),
idx: [offset, count, 16|32] }] } (a link may have one entry per material).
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
# Triangles kept in all, shared out by visible surface: each CAD part is reduced on its own (no welding
# across parts), so plates keep their flat faces and edges instead of collapsing into dents and slivers.
TOTAL_TRIS = 200_000
# Every part keeps at least this many triangles (or all it has); the finger phalanges keep at least 400.
MIN_PART_TRIS = 48
MIN_FINGER_TRIS = 400
# Parts smaller than this (cm, bounding-box diagonal) are screws, nuts and pins: hidden at any viewing
# distance (2300 of the 2800 parts, 22 % of the triangles, 0.1 % of the surface), so they are left out.
SMALL_PART = 1.2
# Quadric decimation aggressiveness (fast-simplification; lower = closer to the original shape).
AGGRESSION = 5
FINGERS = ["thumb", "index", "middle", "ring", "pinky"]
# Left hand: finger lanes (z) and the line the fingers hang on (x).
LANES = {"index": 21.1, "middle": 18.8, "ring": 16.6, "pinky": 14.1}
FINGER_X = 40.95
# Knuckle positions measured on the fingers (cm): base knuckle 0.85 below the proximal phalanx's top;
# the middle / end knuckles split the phalanx centres 0.58 / 0.49 of the way down.
MCP_DROP = 0.85
PIP_AT = 0.58
DIP_AT = 0.49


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


def part_boxes(V, F, part):
    n = part.max() + 1
    T = V[F]
    lo = np.full((n, 3), np.inf)
    hi = np.full((n, 3), -np.inf)
    np.minimum.at(lo, part, T.min(1))
    np.maximum.at(hi, part, T.max(1))
    return lo, hi


def fingers(V, F, part):
    """{part id: "<side>.<finger>.<k>"}, knuckle centres and thumb axes, both hands."""
    lo, hi = part_boxes(V, F, part)
    c = (lo + hi) / 2
    names, joints, thumb_axis = {}, {}, {}
    for side, m in (("left", 1), ("right", -1)):
        x = CENTRE_X + (c[:, 0] - CENTRE_X) * m  # mirrored into left-hand coordinates
        ok = np.isfinite(c[:, 0])
        for finger, lane in LANES.items():
            ids = np.where(ok & (np.abs(x - FINGER_X) < 1.5) & (c[:, 1] > 57) & (c[:, 1] < 70.2) & (np.abs(c[:, 2] - lane) < 1.1))[0]
            if len(ids) != 3:
                raise SystemExit(f"{side} {finger}: expected 3 phalanges, found {len(ids)}")
            ids = ids[np.argsort(-c[ids, 1])]
            cx = c[ids[0], 0]
            ys = [hi[ids[0], 1] - MCP_DROP, (lo[ids[0], 1] + hi[ids[1], 1]) / 2, (lo[ids[1], 1] + hi[ids[2], 1]) / 2]
            for k, (g, y) in enumerate(zip(ids, ys), 1):
                names[g] = f"{side}.{finger}.{k}"
                joints[f"{side}.{finger}.{k}"] = [round(float(cx), 3), round(float(y), 3), lane]
        ids = np.where(ok & (c[:, 1] > 70.5) & (c[:, 1] < 78.5) & (c[:, 2] > 22.0) & (x > 30) & (x < 39.6))[0]
        if len(ids) != 3:
            raise SystemExit(f"{side} thumb: expected 3 phalanges, found {len(ids)}")
        ids = ids[np.argsort(-x[ids])]  # from the palm outwards
        P = c[ids]
        axis = (P[2] - P[0]) / np.linalg.norm(P[2] - P[0])
        pts = [P[0] - axis * MCP_DROP * 1.47, P[0] + (P[1] - P[0]) * PIP_AT, P[1] + (P[2] - P[1]) * DIP_AT]
        for k, (g, q) in enumerate(zip(ids, pts), 1):
            names[g] = f"{side}.thumb.{k}"
            joints[f"{side}.thumb.{k}"] = [round(float(v), 3) for v in q]
        thumb_axis[side] = [round(float(v), 4) for v in axis]
    return names, joints, thumb_axis


def materials(V, F, part, link):
    """Material per part, from its bounding box and the link it belongs to."""
    lo, hi = part_boxes(V, F, part)
    c = (lo + hi) / 2
    e = hi - lo
    srt = np.sort(e, axis=1)
    small = srt[:, 2] < 2.5
    rod = srt[:, 1] < 1.0
    cube = (srt[:, 2] / np.maximum(srt[:, 0], 1e-6) < 1.18) & (srt[:, 0] >= 3.5) & (srt[:, 2] <= 11)

    def pair(a, b, k):
        return (np.abs(e[:, a] - e[:, b]) < 0.35) & (np.minimum(e[:, a], e[:, b]) >= 4) & (e[:, k] >= 0.6)

    round_ = (pair(0, 1, 2) | pair(0, 2, 1) | pair(1, 2, 0)) & (srt[:, 2] <= 11)
    hardware = small | rod | cube | round_
    mat = np.where(hardware, "black", "silver").astype(object)
    y, z = c[:, 1], c[:, 2]
    hand = np.array([str(n).endswith(".hand") or str(n).count(".") == 2 for n in link])
    mat[hand] = "black"
    torso = link == "torso"
    mat[torso & (y > 136)] = "black"  # neck and head
    mat[torso & (y > 141) & (z > 20)] = "gloss"  # the head's front face
    column = link == "column"
    mat[column & (hi[:, 1] <= 70)] = "acrylic"  # lower leg
    mat[column & (y <= 10)] = "black"  # wheel base
    return mat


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
    link = np.where(arm, np.char.add(np.char.add(side, "."), seg), body).astype(object)
    finger_names, joints, thumb_axis = fingers(V, F, part)
    for g, name in finger_names.items():
        link[g] = name
    return link, joints, thumb_axis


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
    per_part, finger_joints, thumb_axis = link_of_parts(V, F, part)
    per_mat = materials(V, F, part, per_part)
    link = per_part[part].astype(str)
    mat = per_mat[part].astype(str)
    names = ["torso", "column"] + [f"{s}.{seg}" for s in ("left", "right") for seg in ("upper", "fore", "hand")]
    names += [f"{s}.{f}.{k}" for s in ("left", "right") for f in FINGERS for k in (1, 2, 3)]
    meta = {"units": "cm", "up": "y", "forward": "+z", "joints": {"waist": list(WAIST), **finger_joints}, "thumbAxis": thumb_axis, "links": []}
    print("finger knuckles:", json.dumps(finger_joints), "thumb axes:", json.dumps(thumb_axis), file=sys.stderr)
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

    lo, hi = part_boxes(V, F, part)
    diag = np.linalg.norm(hi - lo, axis=1)
    tri = V[F]
    area = 0.5 * np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
    part_area = np.bincount(part, area, minlength=len(diag))
    part_link = per_part
    finger = np.array([str(n).count(".") == 2 for n in part_link])
    keep_part = (diag >= SMALL_PART) | finger
    per_area = TOTAL_TRIS / part_area[keep_part].sum()
    order = np.argsort(part, kind="stable")
    bounds = np.searchsorted(part[order], np.arange(len(diag) + 1))
    print(f"parts kept {keep_part.sum()} of {len(diag)}", file=sys.stderr)

    for name in names:
        for m in ("silver", "black", "gloss", "acrylic"):
            parts = [g for g in np.unique(part[(link == name) & (mat == m)]) if keep_part[g]]
            if not parts:
                continue
            vs, fs, nv = [], [], 0
            for g in parts:
                v, f = compact(V, F[order[bounds[g]:bounds[g + 1]]])
                if not len(f):
                    continue
                floor = MIN_FINGER_TRIS if finger[g] else MIN_PART_TRIS
                budget = int(max(floor, part_area[g] * per_area))
                if len(f) > budget:
                    v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_reduction=1 - budget / len(f), agg=AGGRESSION)
                vs.append(np.asarray(v, np.float32))
                fs.append(np.asarray(f) + nv)
                nv += len(v)
            v = np.concatenate(vs)
            f = np.concatenate(fs)
            bits = 16 if len(v) < 65536 else 32
            p = put(v.tobytes())
            i = put(f.astype(np.uint16 if bits == 16 else np.uint32).tobytes())
            meta["links"].append({"name": name, "mat": m, "pos": [p, len(v)], "idx": [i, f.size, bits]})
            print(f"{name:14s} {m:8s} {len(parts):4d} parts {len(v):7d} verts {len(f):7d} tris", file=sys.stderr)
    js = json.dumps(meta, separators=(",", ":")).encode()
    js += b" " * (-(8 + len(js)) % 4)
    with open(out, "wb") as fh:
        fh.write(b"RBT1" + struct.pack("<I", len(js)) + js + b"".join(blobs))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
