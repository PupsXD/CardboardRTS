import { MAX_VISION, SCALE, TERRAIN_CELL, Terrain } from "../types.ts";
import type { Ev, Point, Unit } from "../types.ts";
import { DEFAULT_MATCH_CONFIG } from "./config.ts";
import { fillProceduralTerrain, planProceduralLayout } from "./map.ts";
import type { MatchConfig, MatchEvent, MatchSide, MatchState, ResearchId, ResourceKind, SideId, UnitRole } from "./types.ts";
import { clamp, seededRandom } from "./util.ts";

/** Базовые стартовые точки для фиксированной карты (до 8 сторон). */
const FIXED_STARTS: readonly (readonly [number, number])[] = [
  [0.12, 0.88],
  [0.88, 0.12],
  [0.88, 0.88],
  [0.12, 0.12],
  [0.5, 0.88],
  [0.5, 0.12],
  [0.12, 0.5],
  [0.88, 0.5],
];

/** Смещения стартового отряда вокруг штаба: без наложений тел. */
const FIXED_START_OFFSETS: readonly { role: UnitRole; dx: number; dy: number }[] = [
  { role: "hq", dx: 0, dy: 0 },
  { role: "engineer", dx: 200, dy: 0 },
  { role: "harvester", dx: 200, dy: 200 },
  { role: "scout", dx: 0, dy: -200 },
  { role: "spy", dx: 200, dy: -200 },
  { role: "line", dx: -200, dy: 0 },
  { role: "line", dx: 0, dy: 200 },
];

/** Стартовый отряд обычной партии по ГДД: штаб, инженер, сборщик, разведчик, линейный. */
const PROCEDURAL_START_OFFSETS: readonly { role: UnitRole; dx: number; dy: number }[] = [
  { role: "hq", dx: 0, dy: 0 },
  { role: "engineer", dx: 200, dy: 0 },
  { role: "harvester", dx: 200, dy: 200 },
  { role: "scout", dx: 0, dy: -200 },
  { role: "line", dx: -200, dy: 0 },
];

/** Нейтральные месторождения на фиксированной карте. */
const FIXED_NEUTRAL_DEPOSITS: readonly { fx: number; fy: number; resource: ResourceKind; rich?: boolean }[] = [
  { fx: 0.5, fy: 0.5, resource: "materials", rich: true },
  { fx: 0.5, fy: 0.22, resource: "fuel", rich: true },
  { fx: 0.5, fy: 0.78, resource: "fuel", rich: true },
  { fx: 0.22, fy: 0.5, resource: "materials" },
  { fx: 0.78, fy: 0.5, resource: "materials" },
];

/** Юнит роли с учётом уже открытых исследований (логистика и тактика). */
export function makeUnit(
  id: number,
  owner: SideId,
  role: UnitRole,
  x: number,
  y: number,
  config: MatchConfig,
  researched: readonly ResearchId[],
): Unit {
  const r = config.roles[role];
  const speedBonus = role !== "hq" && researched.includes("logistics") ? 10 : 0;
  const warfare = researched.includes("warfare");
  const dmgBonus = warfare && r.dmg > 0 ? 10 : 0;
  const visionBonus = warfare ? 150 : 0;
  return {
    id,
    owner,
    x: clamp(Math.round(x), r.radius, Math.round(config.size * SCALE) - r.radius),
    y: clamp(Math.round(y), r.radius, Math.round(config.size * SCALE) - r.radius),
    hp: r.hp,
    dmg: r.dmg + dmgBonus,
    defense: r.defense,
    speed: r.speed + speedBonus,
    radius: r.radius,
    range: r.range,
    vision: Math.min(MAX_VISION, r.vision + visionBonus),
    aoe: r.aoe,
    domain: r.domain,
  };
}

function makeTerrain(config: MatchConfig, seed: number): { terrain: Uint8Array; tw: number; th: number } {
  const worldPoints = config.size * SCALE;
  const tw = Math.ceil(worldPoints / TERRAIN_CELL);
  const th = Math.ceil(worldPoints / TERRAIN_CELL);
  const terrain = new Uint8Array(tw * th);
  if (config.roughPatches <= 0) return { terrain, tw, th };
  const random = seededRandom(seed);
  const cell = TERRAIN_CELL / SCALE;
  for (let i = 0; i < config.roughPatches; i++) {
    const cx = (0.2 + random() * 0.6) * config.size;
    const cy = (0.2 + random() * 0.6) * config.size;
    const radius = 2 + random() * 3;
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const wx = (x + 0.5) * cell;
        const wy = (y + 0.5) * cell;
        if ((wx - cx) ** 2 + (wy - cy) ** 2 <= radius * radius) terrain[y * tw + x] = Terrain.Rough;
      }
    }
  }
  return { terrain, tw, th };
}

/**
 * Новый матч на 2–8 сторон.
 * Обычная партия: процедурная карта с ближним месторождением стройматериалов, фланговым топливом,
 * водоёмами, узкой переправой и запасным сухим маршрутом; стартовый отряд: штаб, инженер, сборщик,
 * разведчик и линейный боец.
 */
export function createMatch(config: MatchConfig = DEFAULT_MATCH_CONFIG, seed = 1): MatchState {
  const cfg = structuredClone(config);
  const sides = clamp(Math.trunc(cfg.sides), 2, 8);
  cfg.sides = sides;
  if (cfg.procedural && sides > 4 && cfg.size < 112) cfg.size = 112;
  const W = Math.round(cfg.size * SCALE);
  const { terrain, tw, th } = makeTerrain(cfg, seed);
  const center: Point = [W / 2, W / 2];
  const layout = cfg.procedural ? planProceduralLayout(cfg, sides, seed) : null;
  if (layout) fillProceduralTerrain(terrain, tw, th, W, layout, seed);

  const units: Unit[] = [];
  const roles: Record<number, UnitRole> = {};
  const points: MatchState["points"] = [];
  const matchSides: MatchSide[] = [];
  let unitId = 1;
  let pointId = 1;

  for (let side = 0; side < sides; side++) {
    const corner = FIXED_STARTS[side]!;
    const base: Point = layout ? layout.starts[side]! : [Math.round(corner[0] * W), Math.round(corner[1] * W)];
    for (const off of layout ? PROCEDURAL_START_OFFSETS : FIXED_START_OFFSETS) {
      const u = makeUnit(unitId, side, off.role, base[0] + off.dx, base[1] + off.dy, cfg, []);
      units.push(u);
      roles[unitId] = off.role;
      unitId++;
    }
    const dx = center[0] - base[0];
    const dy = center[1] - base[1];
    const dLen = Math.hypot(dx, dy) || 1;
    const homeDist = layout ? 720 : 640;
    const homeX = clamp(Math.round(base[0] + (dx / dLen) * homeDist), 300, W - 300);
    const homeY = clamp(Math.round(base[1] + (dy / dLen) * homeDist), 300, W - 300);
    points.push({
      id: pointId++,
      x: homeX,
      y: homeY,
      owner: side,
      income: cfg.extractionEconomy ? cfg.materialsYield : cfg.homeIncome,
      resource: "materials",
      yield: cfg.materialsYield,
    });
    matchSides.push({
      id: side,
      supplies: cfg.startSupplies,
      fuel: cfg.startFuel,
      ap: cfg.apPerRound,
      income: cfg.extractionEconomy ? cfg.baseIncome : cfg.baseIncome + cfg.homeIncome,
      fuelIncome: 0,
      expectedMaterials: 0,
      expectedFuel: 0,
      researched: [],
      research: null,
      queue: [],
      dominanceStreak: 0,
      marketHold: 0,
      marketUnlocked: false,
      scienceHold: 0,
      eliminated: false,
      effects: { recon: [], intel: [] },
    });
  }

  if (layout) {
    for (const d of layout.deposits) {
      points.push({
        id: pointId++,
        x: d.at[0],
        y: d.at[1],
        owner: -1,
        income: cfg.extractionEconomy ? d.yield : cfg.neutralIncome,
        resource: d.resource,
        yield: d.yield,
      });
    }
  } else {
    for (const d of FIXED_NEUTRAL_DEPOSITS) {
      const baseYield = d.resource === "fuel" ? cfg.fuelYield : cfg.materialsYield;
      const yld = baseYield + (d.rich ? cfg.richBonus : 0);
      points.push({
        id: pointId++,
        x: Math.round(d.fx * W),
        y: Math.round(d.fy * W),
        owner: -1,
        income: cfg.extractionEconomy ? yld : cfg.neutralIncome,
        resource: d.resource,
        yield: yld,
      });
    }
  }

  const lastTactical: Record<number, Ev[]> = {};
  const lastEvents: Record<number, MatchEvent[]> = {};
  const roadMemory: Record<number, number[]> = {};
  for (const s of matchSides) {
    lastTactical[s.id] = [];
    lastEvents[s.id] = [];
    roadMemory[s.id] = [];
  }

  return {
    turn: 1,
    seed: seed >>> 0,
    config: cfg,
    sideIds: matchSides.map((s) => s.id),
    sides: matchSides,
    units,
    roles,
    routes: [],
    hauls: [],
    buildings: [],
    points,
    pressure: [],
    nextUnitId: unitId,
    nextBuildingId: 1,
    result: null,
    w: W,
    h: W,
    terrain,
    relief: terrain.slice(),
    tw,
    th,
    roadMemory,
    ticks: cfg.ticksPerRound,
    maxGroup: cfg.maxGroup,
    lastTactical,
    lastEvents,
    pacts: [],
  };
}
