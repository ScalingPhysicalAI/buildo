#!/usr/bin/env python3
"""Build a simulator environment from a declarative layout file.

    python3 scripts/build_environment.py office        # one environment
    python3 scripts/build_environment.py --all         # every environments/*/layout.json

Reads environments/<id>/layout.json and writes mjcf/environments/<id>/
(scene.xml + meshes/), the same format urdf_to_mjcf.py writes for the
kitchen: an MJCF fragment that the robot model <include>s alongside. Also
writes mjcf/props/ (prop meshes + catalog.json, see props.py). Run
apps/portal's `pnpm sync:mujoco` afterwards to copy it into the portal, then
register the environment in apps/portal/src/lib/mujoco/environments.ts.

Layout file:
    room:  x/y extents (m, MuJoCo world frame), wall height, colors. The
           robot spawns at the world origin unless the portal registry says
           otherwise, so keep ~1m around the spawn point clear.
    items: fixed furniture/decor. `asset` is a Poly Haven model id
           (https://polyhaven.com/models, all CC0) -- downloaded once into
           environments/.cache/ (gitignored). `pos` is the footprint center,
           `yaw` is degrees CCW from the model's own front (which faces -Y
           after import), `z` lifts it (e.g. onto a desk or shelf level).
           `collide: false` makes it visual-only (small decor resting on
           something that already has a collider).
    props: objects from props/catalog.json (see props.py) -- movable ones
           are real free bodies; `"movable": false` pins one in place. `z`
           is where the bottom should be; it's snapped onto whatever surface
           is under it. Both items and props take
           `"repeat": {"count": n, "step": [dx, dy]}` to place a row.
    decals: flat colored boxes with no collision (floor markings, rugs,
           baseboards beyond the automatic ones).
    blocks: boxes that make up a fixture with no model (e.g. a machine
           enclosure): `name`, `center`, `half`, `rgba`, optional `yaw`;
           solid unless `"collide": false`. Name them for `materials`.
           Blocks and decals take `repeat` too (stepping `center`); give
           `repeat` a list for a grid. A block may instead be another
           primitive: `"type": "cylinder" | "ellipsoid" | "sphere" |
           "capsule"` with MuJoCo's `size` in place of `half`, oriented by
           `euler` (degrees, xyz) in place of `yaw`. `"hidden": true` makes
           it a collider only (group 3, not drawn).
    models: Poly Haven models rendered with their own textures (packed
           into mjcf/polyhaven/<id>.glb) instead of flat-colored meshes,
           as one static body with a box collider; `pos`/`yaw`/`z` as for
           items.
    simready: NVIDIA SimReady assets (see simready.py), by dataset asset
           id. Physics (hull colliders, joints, mass) goes into the MJCF;
           the textured model is rendered by the portal from visuals.json.
           `pos`/`yaw`/`z`/`repeat` as for items, `"movable": true` for a
           free body, `mass` to override the source's mass (kg), `"weld": true`
           to fuse its moving parts into one static body.
           `id` names a placement for `machines` to refer to.
    surfaces: render-only PBR looks for the room's floor and walls
           ({"floor": {...}, "walls": {...}}, see the portal's
           lib/mujoco/environmentVisuals.ts), written to visuals.json.
    materials: as in a restyle file (below), over this environment's own geoms.
    machines: scripted motion the portal applies every physics step (see
           its lib/mujoco/machines.ts), resolved to joint/body names here:
             {"kind": "conveyor", "on": [ids], "speed": m/s, "flow": "straight"|"curve",
              "direction": 1|-1}: spins every roller so its top surface moves
              along the placement's +Y (straight) or CCW about the curve's
              center (curve), times `direction`.
             {"kind": "feed", "bodies": [ids], "spawn": [x, y, z], "sink": {"min": [x, y],
              "max": [x, y], "below": z}}: a movable body that drops below `below`
              inside the sink rectangle is put back at `spawn` once it's clear.
             {"kind": "cycle", "on": id, "period": s, "keys": [{joint label: value}]}:
              loops one placement's joints through the keyframes (eased).
    workers: posed copies of the robot drawn by the portal, each with a
           solid cylinder collider (see workers.py).

Restyle file (a layout with `base`): reuses environment `base`'s MJCF as-is
(same physics, props, and workflows) and only writes visuals.json:
    materials: ordered render-only material overrides for `base`'s geoms;
           the first whose `match` regex hits a geom name wins. `texture`
           (+ `source`: "polyhaven" | "ambientcg", default polyhaven) is
           world-space box-projected every `tile` meters; `color_map: false`
           keeps the geom's color and uses only the texture's relief and
           roughness. `color` multiplies the texture (or replaces the geom
           color), plus `roughness`, `metalness`, `opacity`, `emissive`,
           `envIntensity`, `castShadow` -- see the portal's
           lib/mujoco/environmentVisuals.ts applyMaterials().

Collision follows urdf_to_mjcf.py's bitmask convention: walls/furniture are
contype=1/conaffinity=1 (the robot's body collides against bit 1), the floor
slab is bit 4 only (the robot's base mesh dips below z=0, see
_build_kitchen_collision_proxy()), movable props are 8/15 (see props.py),
and every furniture collider is an oriented box in group 3, which the
portal's three.js loader hides. Mesh geoms themselves are never collidable
-- MuJoCo would collide against each mesh's convex hull, which for furniture
is a solid block (see _build_kitchen_import()).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil

import mujoco

import machines as machines_lib
import props as props_lib
import simready
import workers as workers_lib
import numpy as np

from assets import (
    OUTPUT_DIR,
    ROOT,
    ImportedModel,
    euler_quat,
    export_polyhaven_glb,
    fetch_ambientcg_texture,
    fetch_polyhaven_texture,
    fmt,
    yaw_quat,
)

LAYOUTS_DIR = ROOT / "environments"

WALL_THICKNESS = 0.12
BASEBOARD_HEIGHT = 0.1
BASEBOARD_DEPTH = 0.015


def _box(name: str, center, half, rgba=None, quat=None, collide=False, group=None, floor=False, type_="box") -> str:
    attrs = [f'name="{name}"', f'type="{type_}"', f'pos="{fmt(center)}"', f'size="{fmt(half)}"']
    if quat is not None:
        attrs.append(f'quat="{fmt(quat)}"')
    if rgba is not None:
        attrs.append(f'rgba="{fmt(rgba)}"')
    if group is not None:
        attrs.append(f'group="{group}"')
    if floor:
        attrs.append('contype="4" conaffinity="4"')
    elif collide:
        attrs.append('contype="1" conaffinity="1"')
    else:
        attrs.append('contype="0" conaffinity="0"')
    return f"  <geom {' '.join(attrs)}/>"


def _room_geoms(env_id: str, room: dict) -> list[str]:
    (x0, x1), (y0, y1) = room["x"], room["y"]
    h = room["height"]
    t = WALL_THICKNESS
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hx, hy = (x1 - x0) / 2, (y1 - y0) / 2
    floor_rgba = room["floor_rgba"]
    wall_rgba = room["wall_rgba"]
    base_rgba = room.get("baseboard_rgba")
    lines = [
        _box(f"{env_id}_floor_visual", (cx, cy, -0.01), (hx + t, hy + t, 0.01), rgba=floor_rgba),
        _box(f"{env_id}_floor", (cx, cy, -0.05), (hx + t, hy + t, 0.05), group=3, floor=True),
    ]
    walls = {
        "south": ((cx, y0 - t / 2, h / 2), (hx + t, t / 2, h / 2)),
        "north": ((cx, y1 + t / 2, h / 2), (hx + t, t / 2, h / 2)),
        "west": ((x0 - t / 2, cy, h / 2), (t / 2, hy, h / 2)),
        "east": ((x1 + t / 2, cy, h / 2), (t / 2, hy, h / 2)),
    }
    for side, (center, half) in walls.items():
        lines.append(_box(f"{env_id}_wall_{side}", center, half, rgba=wall_rgba, collide=True))
    if base_rgba:
        b, d = BASEBOARD_HEIGHT / 2, BASEBOARD_DEPTH / 2
        boards = {
            "south": ((cx, y0 + d, b), (hx, d, b)),
            "north": ((cx, y1 - d, b), (hx, d, b)),
            "west": ((x0 + d, cy, b), (d, hy, b)),
            "east": ((x1 - d, cy, b), (d, hy, b)),
        }
        for side, (center, half) in boards.items():
            lines.append(_box(f"{env_id}_baseboard_{side}", center, half, rgba=base_rgba))
    return lines


def _write_scene(out_dir, env_id: str, asset_lines: list[str], geom_lines: list[str], contact_lines: list[str] = ()):
    scene_xml = (
        f'<mujoco model="{env_id}">\n'
        f"<asset>\n" + "\n".join(asset_lines) + "\n</asset>\n"
        f"<worldbody>\n" + "\n".join(geom_lines) + "\n</worldbody>\n"
        + (f"<contact>\n" + "\n".join(contact_lines) + "\n</contact>\n" if contact_lines else "")
        + "</mujoco>\n"
    )
    scene_path = out_dir / "scene.xml"
    scene_path.write_text(scene_xml)
    return scene_path


TEXTURE_SOURCES = {
    "polyhaven": (fetch_polyhaven_texture, "Poly Haven", "https://polyhaven.com/a/{id}"),
    "ambientcg": (fetch_ambientcg_texture, "ambientCG", "https://ambientcg.com/view?id={id}"),
}


def _materials(specs: list[dict]) -> tuple[list[dict], dict[str, str]]:
    """visuals.json material records (texture ids -> map paths), and {texture id: source}."""
    materials, used = [], {}
    for spec in specs:
        out = {k: v for k, v in spec.items() if k not in ("texture", "source")}
        if "texture" in spec:
            source = spec.get("source", "polyhaven")
            fetch, _, _ = TEXTURE_SOURCES[source]
            maps = fetch(spec["texture"], OUTPUT_DIR / "textures")
            out["maps"] = {m: f"textures/{spec['texture']}/{f}" for m, f in maps.items()}
            used[spec["texture"]] = source
        materials.append(out)
    return materials, used


def _emit_model(env_id: str, i: int, item: dict) -> tuple[list[str], dict, ImportedModel]:
    """A textured Poly Haven model as one static body. The body sits at the model's
    glTF origin (converted to Z-up), so the portal can hang the glb's meshes on it as-is."""
    model = ImportedModel(env_id, item["asset"])
    export_polyhaven_glb(item["asset"], OUTPUT_DIR / "polyhaven" / f"{item['asset']}.glb")
    name = f"{env_id}_m{i:02d}_{item['asset']}".lower()
    x, y = item["pos"]
    yaw = np.radians(item.get("yaw", 0.0))
    rot = np.array([[np.cos(yaw), -np.sin(yaw), 0], [np.sin(yaw), np.cos(yaw), 0], [0, 0, 1]])
    pos = np.array([x, y, item.get("z", 0.0)]) + rot @ model.offset
    center = np.array([0, 0, model.size[2] / 2]) - model.offset
    lines = [
        f'  <body name="{name}" pos="{fmt(pos)}" quat="{fmt(yaw_quat(item.get("yaw", 0.0)))}">',
        f'    <geom name="{name}_collider" type="box" pos="{fmt(center)}" size="{fmt(model.size / 2)}" '
        'group="3" rgba="0.5 0.5 0.5 0.3" contype="1" conaffinity="1"/>',
        "  </body>",
    ]
    visual = {"asset": item["asset"], "glb": f"polyhaven/{item['asset']}.glb", "bodies": [], "root": name}
    return lines, visual, model


def _build_restyle(env_id: str, layout: dict) -> pathlib.Path:
    base = layout["base"]
    base_scene = OUTPUT_DIR / "environments" / base / "scene.xml"
    if not base_scene.exists():
        raise SystemExit(f"{env_id}: base environment {base} isn't built ({base_scene.relative_to(ROOT)})")
    out_dir = OUTPUT_DIR / "environments" / env_id
    # A restyle owns no physics; drop anything a previous full build of this id left behind.
    if out_dir.exists():
        shutil.rmtree(out_dir)
    (OUTPUT_DIR / f"scene_{env_id}.xml").unlink(missing_ok=True)
    out_dir.mkdir(parents=True)

    materials, used = _materials(layout["materials"])
    (out_dir / "visuals.json").write_text(
        json.dumps({"assets": [], "surfaces": {}, "materials": materials}, indent=1) + "\n"
    )
    (out_dir / "CREDITS.md").write_text(
        f"# {env_id} environment asset credits\n\n"
        f"Geometry and physics are the `{base}` environment's (see its CREDITS). "
        "Surface textures (CC0, no attribution required, listed anyway):\n\n"
        + "\n".join(
            f"- [{tid}]({TEXTURE_SOURCES[src][2].format(id=tid)}) from {TEXTURE_SOURCES[src][1]}"
            for tid, src in sorted(used.items())
        )
        + "\n"
    )
    print(f"  wrote {(out_dir / 'visuals.json').relative_to(ROOT)}: {len(materials)} materials, "
          f"{len(used)} textures over {base}'s scene")
    return base_scene


def build_environment(env_id: str):
    layout_path = LAYOUTS_DIR / env_id / "layout.json"
    layout = json.loads(layout_path.read_text())
    print(f"building {env_id} from {layout_path.relative_to(ROOT)}")
    if "base" in layout:
        return _build_restyle(env_id, layout)
    items = props_lib.expand_repeats(layout.get("items", []))

    models: dict[str, ImportedModel] = {}
    for item in items:
        if item["asset"] not in models:
            models[item["asset"]] = ImportedModel(env_id, item["asset"])

    out_dir = OUTPUT_DIR / "environments" / env_id
    meshes_dir = out_dir / "meshes"
    if meshes_dir.exists():
        shutil.rmtree(meshes_dir)
    meshes_dir.mkdir(parents=True)

    asset_lines = []
    for model in models.values():
        for name, mesh, _ in model.parts:
            mesh.export(meshes_dir / f"{name}.stl")
            asset_lines.append(f'  <mesh name="{name}" file="environments/{env_id}/meshes/{name}.stl"/>')

    geom_lines = _room_geoms(env_id, layout["room"])
    for decal in props_lib.expand_repeats(layout.get("decals", [])):
        geom_lines.append(
            _box(f"{env_id}_{decal['name']}", decal["center"], decal["half"], rgba=decal["rgba"],
                 quat=yaw_quat(decal.get("yaw", 0)))
        )
    for block in props_lib.expand_repeats(layout.get("blocks", [])):
        hidden = block.get("hidden", False)
        geom_lines.append(
            _box(f"{env_id}_{block['name']}", block["center"], block.get("size", block.get("half")),
                 rgba=[0.5, 0.5, 0.5, 0.3] if hidden else block["rgba"],
                 quat=euler_quat(block["euler"]) if "euler" in block else yaw_quat(block.get("yaw", 0)),
                 collide=block.get("collide", True), group=3 if hidden else None, type_=block.get("type", "box"))
        )

    for i, item in enumerate(items):
        model = models[item["asset"]]
        x, y = item["pos"]
        z = item.get("z", 0.0)
        quat = yaw_quat(item.get("yaw", 0.0))
        label = f"{env_id}_{i:02d}_{item['asset']}".lower()
        for j, (mesh_name, _, rgba) in enumerate(model.parts):
            geom_lines.append(
                f'  <geom name="{label}_v{j}" type="mesh" mesh="{mesh_name}" pos="{fmt((x, y, z))}" '
                f'quat="{fmt(quat)}" rgba="{fmt(rgba)}" contype="0" conaffinity="0"/>'
            )
        if item.get("collide", True):
            sx, sy, sz = model.size
            geom_lines.append(
                _box(f"{label}_collider", (x, y, z + sz / 2), (sx / 2, sy / 2, sz / 2), quat=quat, collide=True, group=3)
            )

    sr_items = props_lib.expand_repeats(layout.get("simready", []))
    sr_movable: list[str] = []
    contact_lines: list[str] = []
    visual_assets = []
    placed: dict[str, list[tuple[str, dict]]] = {}
    for i, item in enumerate(sr_items):
        asset = simready.get_asset(item["asset"])
        asset.export_glb()
        x, y = item["pos"]
        movable = bool(item.get("movable", False))
        name = f"{env_id}_sr{i:02d}_{item['asset']}".lower()
        if "id" in item:
            placed.setdefault(item["id"], []).append((name, item))
        a_lines, b_lines, c_lines, visual = asset.emit(
            name, (x, y, item.get("z", 0.0)), item.get("yaw", 0.0), movable=movable, mass=item.get("mass"),
            weld=bool(item.get("weld", False)),
        )
        asset_lines += a_lines
        geom_lines += b_lines
        contact_lines += c_lines
        visual_assets.append(visual)
        if movable:
            sr_movable.append(visual["root"])
    textured: dict[str, ImportedModel] = {}
    for i, item in enumerate(layout.get("models", [])):
        lines, visual, textured[item["asset"]] = _emit_model(env_id, i, item)
        geom_lines += lines
        visual_assets.append(visual)
    worker_lines, workers = workers_lib.resolve(env_id, layout.get("workers", []))
    geom_lines += worker_lines
    materials, material_textures = _materials(layout.get("materials", []))
    surfaces = {}
    for key, spec in layout.get("surfaces", {}).items():
        maps = fetch_polyhaven_texture(spec["texture"], OUTPUT_DIR / "textures")
        surfaces[key] = {
            **{k: v for k, v in spec.items() if k != "texture"},
            "maps": {m: f"textures/{spec['texture']}/{f}" for m, f in maps.items()},
        }
    composite = OUTPUT_DIR / f"scene_{env_id}.xml"
    composite.write_text(
        f'<mujoco model="buildo_{env_id}">\n'
        '  <include file="humanoid.xml"/>\n'
        f'  <include file="environments/{env_id}/scene.xml"/>\n'
        "</mujoco>\n"
    )

    # Props: compile the room without them first, so each one can be snapped
    # onto the furniture actually under it.
    placements = props_lib.placements_from_layout(env_id, layout.get("props", []))
    _write_scene(out_dir, env_id, asset_lines, geom_lines, contact_lines)
    props_lib.settle_heights(placements, props_lib.static_boxes_from_model(mujoco.MjModel.from_xml_path(str(composite))))
    prop_assets, prop_bodies = props_lib.emit(placements)
    scene_path = _write_scene(out_dir, env_id, asset_lines + prop_assets, geom_lines + prop_bodies, contact_lines)

    prop_types = {p.prop.id: p.prop for p in placements}.values()
    credits = sorted(
        {(m.asset_id, m.info.get("name", m.asset_id), ", ".join(m.info.get("authors", {}).keys()))
         for m in [*models.values(), *textured.values()]}
        | set(props_lib.credits(prop_types))
    )
    sr_credits = simready.credit_lines(item["asset"] for item in sr_items)
    (out_dir / "CREDITS.md").write_text(
        f"# {env_id} environment asset credits\n\n"
        "Poly Haven models are CC0 (no attribution required, listed anyway). "
        "Props without a credit are built from primitives in props/catalog.json.\n\n"
        + "\n".join(f"- [{name}](https://polyhaven.com/a/{aid}) by {authors}" for aid, name, authors in credits)
        + ("\n\n## NVIDIA SimReady (CC BY 4.0, attribution required)\n\n" + "\n".join(sr_credits) if sr_credits else "")
        + ("\n\n## Textures (CC0)\n\n" + "\n".join(
            f"- [{tid}]({TEXTURE_SOURCES[src][2].format(id=tid)}) from {TEXTURE_SOURCES[src][1]}"
            for tid, src in sorted(material_textures.items())) if material_textures else "")
        + "\n"
    )

    model = mujoco.MjModel.from_xml_path(str(composite))
    machines = machines_lib.resolve(layout.get("machines", []), placed, model)
    if visual_assets or surfaces or materials or workers:
        visuals = {"assets": visual_assets, "surfaces": surfaces}
        if materials:
            visuals["materials"] = materials
        if machines:
            visuals["machines"] = machines
        if workers:
            visuals["workers"] = workers
        (out_dir / "visuals.json").write_text(json.dumps(visuals, indent=1) + "\n")
    elif (out_dir / "visuals.json").exists():
        (out_dir / "visuals.json").unlink()
    faces = sum(len(mesh.faces) for m in models.values() for _, mesh, _ in m.parts)
    size_mb = sum(p.stat().st_size for p in meshes_dir.glob("*.stl")) / 1e6
    movable = sum(p.movable for p in placements)
    print(f"  wrote {scene_path.relative_to(ROOT)}: {len(items)} items, {len(placements)} props ({movable} movable), "
          f"{sum(len(m.parts) for m in models.values())} meshes, {faces} faces, {size_mb:.1f} MB; "
          f"composite compiles ({model.ngeom} geoms, {model.nbody} bodies)")
    if sr_items:
        print(f"  {len(sr_items)} simready placements ({len(sr_movable)} movable, "
              f"{len({i['asset'] for i in sr_items})} distinct assets)")
    props_lib.settle_check(composite, placements, extra_movable=sr_movable)
    if machines:
        machines_lib.check(model, machines)
    return scene_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("env_ids", nargs="*", help="environment ids (directories under environments/)")
    parser.add_argument("--all", action="store_true", help="build every environment with a layout.json, and the prop catalog")
    parser.add_argument("--surfaces", metavar="ASSET", help="print an asset's size and up-facing surface heights, then exit")
    args = parser.parse_args()

    if args.surfaces:
        model = ImportedModel("probe", args.surfaces)
        print(f"{args.surfaces}: size (x, y, z) = {fmt(model.size)}; surfaces at z = {model.up_surfaces()}")
        return

    env_ids = sorted(p.parent.name for p in LAYOUTS_DIR.glob("*/layout.json")) if args.all else args.env_ids
    if not env_ids:
        parser.error("pass environment ids or --all")
    for env_id in env_ids:
        build_environment(env_id)
    if args.all:
        path = props_lib.write_catalog_json()
        print(f"wrote {path.relative_to(ROOT)} ({len(props_lib.catalog_specs())} prop types)")


if __name__ == "__main__":
    main()
