// Simulator environments. Each one is an MJCF fragment under
// public/mujoco/scene/environments/<id>/scene.xml (generated into
// packages/buildo-mujoco/mjcf/environments/), loaded alongside the robot
// via <include> -- see loadHumanoidModel(). Adding one: write
// packages/buildo-mujoco/environments/<id>/layout.json, run
// scripts/build_environment.py <id>, `pnpm sync:mujoco`, then add an entry
// below. Everything here that isn't
// physics (camera framing, lighting, spawn point, which scripted workflows
// the room supports) lives in this registry rather than the MJCF.
//
// Coordinates: camera/light values are three.js (Y-up; three.x = mj.x,
// three.y = mj.z, three.z = -mj.y). `spawn` is MuJoCo world frame (Z-up).

export type Vec3 = [number, number, number];

export interface CameraPreset {
  pos: Vec3;
  lookAt: Vec3;
}

export interface LightRig {
  ambient: number;
  hemisphere: number;
  key: number;
  fill: number;
  exposure: number;
}

export const DEFAULT_LIGHT_RIG: LightRig = { ambient: 0.65, hemisphere: 0.6, key: 1.5, fill: 0.4, exposure: 1.05 };

/** Scripted workflows that depend on a specific room layout (prop positions, park points). */
export type WorkflowId = "serveCoffee";

export interface SimEnvironment {
  id: string;
  name: string;
  description: string;
  /** Path of the environment's MJCF fragment, relative to /mujoco/scene/. */
  sceneFile: string;
  /** In-memory scene files for uploaded environments (see lib/mujoco/uploadEnvironment.ts). */
  files?: ReadonlyMap<string, Uint8Array | string>;
  /** Scene clear color; also used by the page behind the canvas before it paints. */
  background: string;
  /** Robot start position (facing +x), applied with applySpawn() in loadHumanoidScene.ts. */
  spawn: { x: number; y: number };
  camera: {
    orbitPosition: Vec3;
    orbitTarget: Vec3;
    /** Exactly four fixed "security camera" presets, one per room corner. */
    corners: [CameraPreset, CameraPreset, CameraPreset, CameraPreset];
  };
  lighting: {
    /** Point the key/fill lights aim at -- normally the room's center at counter height. */
    focus: Vec3;
    /** Half-width/half-depth of the key light's orthographic shadow frustum; must cover the room. */
    shadowHalfExtent: [number, number];
    /** Key light position (default [1, 8, 3]) and shadow depth range (default 20m); a big or tall
     * room needs the light above its tallest caster and a range that reaches its far floor. */
    keyPosition?: Vec3;
    shadowFar?: number;
    /** Light intensities; defaults suit the flat-colored rooms. PBR rooms lean on the env map instead of ambient fill. */
    rig?: LightRig;
  };
  workflows: WorkflowId[];
  /** Render-only textured models and surfaces (lib/mujoco/environmentVisuals.ts), relative to /mujoco/scene/. */
  visuals?: string;
}

// Kitchen framing values were measured against the imported kitchen's real
// boundary (see the comments that used to sit above CORNER_VIEWS /
// ORBIT_POSITION in MujocoViewer.tsx, preserved in git history): corners use
// MuJoCo y -2.75..6.0 (the kitchen proper, not the hallway past it), inset
// 1.8m and raised to 3.2m to clear the pantry cabinets.
const KITCHEN: SimEnvironment = {
  id: "kitchen",
  name: "Home — Kitchen",
  description: "Furnished residential kitchen with island, counters, and a coffee cup to serve.",
  sceneFile: "environments/kitchen/scene.xml",
  background: "#f3efe4",
  spawn: { x: 0, y: 0 },
  camera: {
    orbitPosition: [4.5, 3.5, 0.0],
    orbitTarget: [0, 0.9, -2.48],
    corners: [
      { pos: [1.93, 3.2, 0.95], lookAt: [0, 0.9, -1.6] },
      { pos: [-1.93, 3.2, 0.95], lookAt: [0, 0.9, -1.6] },
      { pos: [-1.93, 3.2, -4.2], lookAt: [0, 0.9, -1.6] },
      { pos: [1.93, 3.2, -4.2], lookAt: [0, 0.9, -1.6] },
    ],
  },
  lighting: { focus: [0, 0.6, -2.48], shadowHalfExtent: [5, 6] },
  workflows: ["serveCoffee"],
};

// Office and warehouse are generated from layout files by
// packages/buildo-mujoco/scripts/build_environment.py. Rooms are
// x -4.5..4.5 / y -3.5..3.5 (2.8m walls) and x -8..8 / y -6..6 (6m walls).
const OFFICE: SimEnvironment = {
  id: "office",
  name: "Office",
  description: "Open-plan office with desk rows, a lounge corner, and shelving.",
  sceneFile: "environments/office/scene.xml",
  background: "#dcdad5",
  spawn: { x: 0, y: 0 },
  camera: {
    orbitPosition: [3.6, 2.6, 2.9],
    orbitTarget: [0, 0.6, 0],
    corners: [
      { pos: [3.7, 2.5, 2.8], lookAt: [0, 0.7, 0] },
      { pos: [-3.7, 2.5, 2.8], lookAt: [0, 0.7, 0] },
      { pos: [-3.7, 2.5, -2.8], lookAt: [0, 0.7, 0] },
      { pos: [3.7, 2.5, -2.8], lookAt: [0, 0.7, 0] },
    ],
  },
  lighting: { focus: [0, 0.6, 0], shadowHalfExtent: [5.5, 4.5] },
  workflows: [],
};

const WAREHOUSE: SimEnvironment = {
  id: "warehouse",
  name: "Warehouse",
  description: "Distribution warehouse with pallet racking, a staging area of wrapped pallets, and loading dock doors.",
  sceneFile: "environments/warehouse/scene.xml",
  background: "#c9ccd0",
  spawn: { x: 0, y: 0 },
  camera: {
    orbitPosition: [7, 4.8, 5.3],
    orbitTarget: [0, 0.8, 0],
    corners: [
      { pos: [7, 4.5, 5.2], lookAt: [0, 0.8, 0] },
      { pos: [-7, 4.5, 5.2], lookAt: [0, 0.8, 0] },
      { pos: [-7, 4.5, -5.2], lookAt: [0, 0.8, 0] },
      { pos: [7, 4.5, -5.2], lookAt: [0, 0.8, 0] },
    ],
  },
  lighting: { focus: [0, 0.6, 0], shadowHalfExtent: [9, 7] },
  workflows: [],
};

// Same room as WAREHOUSE, furnished with NVIDIA SimReady assets (CC BY 4.0,
// see environments/warehouse_sr/CREDITS.md): textured glb visuals, convex-hull
// colliders, and articulated parts (cabinet drawers, cart wheels, pallet jack).
const WAREHOUSE_SR: SimEnvironment = {
  ...WAREHOUSE,
  id: "warehouse_sr",
  name: "Warehouse (SimReady)",
  description: "Photoreal distribution warehouse: racking with pallets, a staging area, packing station, and movable carts and boxes.",
  sceneFile: "environments/warehouse_sr/scene.xml",
  background: "#bfc3c7",
  lighting: {
    ...WAREHOUSE.lighting,
    rig: { ambient: 0.12, hemisphere: 0.35, key: 2.4, fill: 0.35, exposure: 0.95 },
  },
  visuals: "environments/warehouse_sr/visuals.json",
};

// Same room and framing as OFFICE, furnished with SimReady assets.
const OFFICE_SR: SimEnvironment = {
  ...OFFICE,
  id: "office_sr",
  name: "Office (SimReady)",
  description: "Photoreal open-plan office: desk pods with monitors, a meeting table, filing cabinets, shelving, and a lounge.",
  sceneFile: "environments/office_sr/scene.xml",
  background: "#e4e1db",
  // Below the hanging lamps (2.5-2.8m).
  camera: {
    orbitPosition: [3.8, 2.1, 3.0],
    orbitTarget: [-0.4, 0.6, -0.6],
    corners: [
      { pos: [3.9, 2.2, 3.0], lookAt: [0, 0.7, 0] },
      { pos: [-3.9, 2.2, 3.0], lookAt: [0, 0.7, 0] },
      { pos: [-3.9, 2.2, -3.0], lookAt: [0, 0.7, 0] },
      { pos: [3.9, 2.2, -3.0], lookAt: [0, 0.7, 0] },
    ],
  },
  lighting: {
    ...OFFICE.lighting,
    rig: { ambient: 0.2, hemisphere: 0.45, key: 2.0, fill: 0.4, exposure: 1.0 },
  },
  visuals: "environments/office_sr/visuals.json",
};

// KITCHEN itself -- same MJCF, props, and serveCoffee workflow -- with PBR
// materials (wood, marble, tile, steel, glass) over its flat-colored meshes;
// SimReady has no counterpart for this furnished room. Textures are CC0, see
// environments/kitchen_sr/CREDITS.md.
const KITCHEN_SR: SimEnvironment = {
  ...KITCHEN,
  id: "kitchen_sr",
  name: "Home — Kitchen (SimReady)",
  description: "Photoreal version of the home kitchen: walnut cabinets, marble island, tiled backsplash, and a coffee cup to serve.",
  lighting: {
    ...KITCHEN.lighting,
    rig: { ambient: 0.25, hemisphere: 0.45, key: 2.2, fill: 0.45, exposure: 1.0 },
  },
  visuals: "environments/kitchen_sr/visuals.json",
};

// SimReady-only (no flat-colored counterpart). Room x -7..7 / y -5..5, 5m
// walls. The conveyor line, its feed, and the robot arm cell are scripted by
// the visuals' `machines` (lib/mujoco/machines.ts).
const FACTORY_SR: SimEnvironment = {
  id: "factory_sr",
  name: "Factory (SimReady)",
  description: "Photoreal light-assembly floor: a running conveyor line, a robot arm cell, workbenches with tools, and storage.",
  sceneFile: "environments/factory_sr/scene.xml",
  background: "#c3c5c8",
  spawn: { x: 0, y: 0 },
  camera: {
    orbitPosition: [5.4, 3.1, 4.6],
    orbitTarget: [-0.5, 0.7, -1.4],
    // Below the LED frames (3.94m), which would otherwise fill the foreground.
    corners: [
      { pos: [6.4, 3.3, 4.6], lookAt: [0, 0.8, 0] },
      { pos: [-6.4, 3.3, 4.6], lookAt: [0, 0.8, 0] },
      { pos: [-6.4, 3.3, -4.6], lookAt: [0, 0.8, 0] },
      { pos: [6.4, 3.3, -4.6], lookAt: [0, 0.8, 0] },
    ],
  },
  lighting: {
    focus: [0, 0.6, 0],
    shadowHalfExtent: [8, 6],
    rig: { ambient: 0.12, hemisphere: 0.35, key: 2.4, fill: 0.35, exposure: 0.95 },
  },
  workflows: [],
  visuals: "environments/factory_sr/visuals.json",
};

// SimReady-only. Hall x -25..25 / y -15..15 under a 12m roof: an EV battery
// pack line (forward lane y +1.5, return lane y -1.5, six stations at x
// -10..10) staffed by worker Buildos (lib/mujoco/workers.ts), with storage to
// the west, the shipping dock to the east, and a charging bay to the south.
const BATTERY_PLANT: SimEnvironment = {
  id: "battery_plant",
  name: "Battery Plant (SimReady)",
  description: "Large EV battery pack plant: a six-station assembly line staffed by worker Buildos, module storage, a charging bay, and a shipping dock.",
  sceneFile: "environments/battery_plant/scene.xml",
  background: "#b9bdc2",
  spawn: { x: -14, y: -5.5 },
  camera: {
    orbitPosition: [-17, 4.5, 7],
    orbitTarget: [0, 1, -1.5],
    // Below the zone LED frames (9.2m) and level with the line's (7-8m), well clear of both.
    corners: [
      { pos: [23.5, 8, 13.5], lookAt: [0, 0.8, 0] },
      { pos: [-23.5, 8, 13.5], lookAt: [0, 0.8, 0] },
      { pos: [-23.5, 8, -13.5], lookAt: [0, 0.8, 0] },
      { pos: [23.5, 8, -13.5], lookAt: [0, 0.8, 0] },
    ],
  },
  lighting: {
    focus: [0, 0.6, 0],
    shadowHalfExtent: [28, 18],
    keyPosition: [8, 30, 10],
    shadowFar: 60,
    rig: { ambient: 0.14, hemisphere: 0.4, key: 2.4, fill: 0.35, exposure: 0.95 },
  },
  workflows: [],
  visuals: "environments/battery_plant/visuals.json",
};

// SimReady-only. Hall x -60..60 / y -25..25 under a 20m roof: a coil-to-tank
// line for 3.7m propellant tanks running west to east down the middle (coil
// store, decoiler, laser blanker, four-bar roller, friction stir welder, two
// vertical stacking towers, finished stages by the east doors), the dome cell
// and parts kitting in the south bay, and the machine shop in the north bay.
const ROCKET_TANK_LINE: SimEnvironment = {
  id: "rocket_tank_line",
  name: "Rocket Tank Line (SimReady)",
  description: "Huge rocket tank factory: aluminum coil rolled and welded into 3.7m tank barrels, vertical stacking towers, a dome cell, a machine shop, and worker Buildos.",
  sceneFile: "environments/rocket_tank_line/scene.xml",
  background: "#b9bdc2",
  spawn: { x: -19.5, y: -13.4 },
  camera: {
    orbitPosition: [-34, 9, 21],
    orbitTarget: [-12, 1, 4],
    // Below the LED frames (16m) and the stacking towers' headers (17.4m).
    corners: [
      { pos: [58, 13, 23.5], lookAt: [0, 2, 0] },
      { pos: [-58, 13, 23.5], lookAt: [0, 2, 0] },
      { pos: [-58, 13, -23.5], lookAt: [0, 2, 0] },
      { pos: [58, 13, -23.5], lookAt: [0, 2, 0] },
    ],
  },
  lighting: {
    focus: [0, 0.6, 0],
    shadowHalfExtent: [64, 28],
    keyPosition: [20, 70, 25],
    shadowFar: 140,
    rig: { ambient: 0.14, hemisphere: 0.4, key: 2.4, fill: 0.35, exposure: 0.95 },
  },
  workflows: [],
  visuals: "environments/rocket_tank_line/visuals.json",
};

export const ENVIRONMENTS: SimEnvironment[] = [
  KITCHEN,
  KITCHEN_SR,
  OFFICE,
  OFFICE_SR,
  WAREHOUSE,
  WAREHOUSE_SR,
  FACTORY_SR,
  ROCKET_TANK_LINE,
];

/** Built and shipped, but left out of the environment picker until they're finished. */
export const HIDDEN_ENVIRONMENTS: SimEnvironment[] = [BATTERY_PLANT];

export const DEFAULT_ENVIRONMENT_ID = KITCHEN.id;

export function getEnvironment(id: string | null | undefined, extra: readonly SimEnvironment[] = []): SimEnvironment {
  return ENVIRONMENTS.find((env) => env.id === id) ?? extra.find((env) => env.id === id) ?? KITCHEN;
}
