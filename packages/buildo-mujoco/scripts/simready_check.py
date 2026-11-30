#!/usr/bin/env python3
"""Physics checks for SimReady assets converted by simready.py.

    python3 scripts/simready_check.py rack_large_empty_a01 pallet_a01 ...
    python3 scripts/simready_check.py --layout warehouse_sr   # every asset a layout uses

For each asset, on a floor at the scene's 2 ms timestep:
    drop:   placed free, 20 cm up -- must stay finite and come to rest within 4 s
    joints: every hinge/slide pushed to each end for 1 s -- must stay finite,
            move most of its range, and stay inside its limits
Assets placed as static only get the joint check (welded root).
"""

from __future__ import annotations

import argparse
import json
import sys

import mujoco
import numpy as np

from assets import ROOT
from simready import get_asset

TIMESTEP = 0.002
REST_LINEAR = 0.05
REST_ANGULAR = 0.5


def _scene(asset, movable: bool, z: float) -> mujoco.MjModel:
    assets, bodies, contacts, _ = asset.emit("t", (0, 0, z), 0, movable=movable)
    xml = (
        '<mujoco><compiler angle="radian"/><option timestep="0.002" integrator="implicitfast"/>'
        "<asset>" + "".join(assets) + "</asset><worldbody>"
        '<geom name="floor" type="plane" size="20 20 0.1" contype="4" conaffinity="4"/>'
        + "".join(bodies)
        + "</worldbody>"
        + (f"<contact>{''.join(contacts)}</contact>" if contacts else "")
        + "</mujoco>"
    )
    return mujoco.MjModel.from_xml_string(xml)


def _drop(asset) -> str:
    model = _scene(asset, True, 0.2)
    data = mujoco.MjData(model)
    root = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "t")
    for step in range(int(4.0 / TIMESTEP)):
        mujoco.mj_step(model, data)
        if not np.all(np.isfinite(data.qpos)):
            return f"FAIL went NaN at {step * TIMESTEP:.2f}s"
    vel = np.zeros(6)
    mujoco.mj_objectVelocity(model, data, mujoco.mjtObj.mjOBJ_BODY, root, vel, 0)
    lin, ang = np.linalg.norm(vel[3:]), np.linalg.norm(vel[:3])
    z = data.xpos[root][2]
    status = "ok" if lin < REST_LINEAR and ang < REST_ANGULAR else "SLOW"
    return f"{status} (rest {lin:.3f} m/s, {ang:.2f} rad/s, root z {z:.3f})"


def _joints(asset, movable: bool) -> list[str]:
    model = _scene(asset, movable, 0.0)
    results = []
    hinge, slide = int(mujoco.mjtJoint.mjJNT_HINGE), int(mujoco.mjtJoint.mjJNT_SLIDE)
    for j in range(model.njnt):
        jtype = int(model.jnt_type[j])
        if jtype not in (hinge, slide):
            continue
        name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_JOINT, j)
        limited = bool(model.jnt_limited[j])
        lo, hi = model.jnt_range[j]
        data = mujoco.MjData(model)
        dof = model.jnt_dofadr[j]
        adr = model.jnt_qposadr[j]
        body = model.jnt_bodyid[j]
        # Enough force to move the part against damping + frictionloss, scaled by its subtree mass.
        mass = float(model.body_subtreemass[body])
        force = 20.0 + 30.0 * mass if jtype == slide else 5.0 + 5.0 * mass
        seen = []
        ok = True
        for sign in (1.0, -1.0):
            for _ in range(int(1.0 / TIMESTEP)):
                data.qfrc_applied[:] = 0
                data.qfrc_applied[dof] = sign * force
                mujoco.mj_step(model, data)
                if not np.all(np.isfinite(data.qpos)):
                    ok = False
                    break
            if not ok:
                break
            seen.append(float(data.qpos[adr]))
        if not ok:
            results.append(f"{name}: FAIL went NaN")
            continue
        if limited:
            span = hi - lo
            reached = (max(seen) - min(seen)) / span if span > 0 else 1
            inside = min(seen) >= lo - 0.05 * span and max(seen) <= hi + 0.05 * span
            status = "ok" if reached > 0.7 and inside else ("STUCK" if reached <= 0.7 else "OVERSHOOT")
            results.append(f"{name}: {status} (moved {reached * 100:.0f}% of [{lo:.2f}, {hi:.2f}])")
        else:
            results.append(f"{name}: ok (free, swept {abs(seen[0] - seen[1]):.1f})")
    return results


def check(asset_id: str, movable_hint: bool | None = None) -> bool:
    asset = get_asset(asset_id)
    hulls = sum(len(b.hulls) for b in asset.bodies.values())
    print(f"{asset_id}: {len(asset.bodies)} bodies, {len(asset.edges)} links, {hulls} hulls, {asset.mass:.1f} kg, "
          f"size {np.round(asset.size, 2).tolist()} m")
    passed = True
    try:
        if movable_hint is not False:
            result = _drop(asset)
            passed &= result.startswith("ok")
            print(f"  drop: {result}")
        for line in _joints(asset, movable=bool(movable_hint)):
            passed &= ": ok" in line
            print(f"  joint {line}")
    except Exception as exc:  # compile errors name the offending element
        print(f"  FAIL {exc}")
        return False
    return passed


def geometry(asset_id: str) -> None:
    """Prints a render mesh's up-facing surface heights and its vertical faces' x/y
    positions (recentered asset frame), for writing props/simready.json colliders."""
    from collections import Counter

    asset = get_asset(asset_id)
    tris = asset.visual_triangles()
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    area = np.linalg.norm(normals, axis=1) / 2
    nz = normals[:, 2] / np.maximum(np.linalg.norm(normals, axis=1), 1e-12)
    centers = tris.mean(axis=1)
    print(f"{asset_id}: lo {np.round(asset.lo, 3).tolist()} hi {np.round(asset.hi, 3).tolist()}")
    heights: dict[float, float] = {}
    for z, a in zip(np.round(centers[nz > 0.95, 2], 2), area[nz > 0.95]):
        heights[float(z)] = heights.get(float(z), 0.0) + float(a)
    print("  up-facing surfaces (z: m^2):", {z: round(a, 2) for z, a in sorted(heights.items()) if a > 0.05})
    side = np.abs(nz) < 0.05
    for axis, label in ((0, "x"), (1, "y")):
        counts = Counter(np.round(centers[side, axis], 1).tolist())
        print(f"  vertical faces by {label}:", sorted(counts.most_common(12)))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("assets", nargs="*")
    parser.add_argument("--layout", help="check every simready asset a layout places")
    parser.add_argument("--geometry", metavar="ASSET", help="print an asset's surface heights/post positions, then exit")
    args = parser.parse_args()
    if args.geometry:
        geometry(args.geometry)
        return
    targets: dict[str, bool | None] = {a: None for a in args.assets}
    if args.layout:
        layout = json.loads((ROOT / "environments" / args.layout / "layout.json").read_text())
        for item in layout.get("simready", []):
            prev = targets.get(item["asset"])
            targets[item["asset"]] = bool(item.get("movable", False)) or bool(prev)
    failed = [a for a, movable in targets.items() if not check(a, movable)]
    print(f"\n{len(targets) - len(failed)}/{len(targets)} passed" + (f"; failed: {', '.join(failed)}" if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
