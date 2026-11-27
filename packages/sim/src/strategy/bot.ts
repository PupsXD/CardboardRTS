// Стратегический бот: решения только по проекции своей стороны и публичной карте.
// Обновлённый ГДД: строит дороги к месторождениям, ставит добытчики, назначает сборщиков на рейсы,
// восстанавливает разорванные дороги, строит завод/аэродром/верфь/лабораторию, выпускает технику
// и ведёт бои за месторождения и переправы.

import { DEFAULT_MATCH_CONFIG } from "./config.ts";
import { hasAdjacentWater, isqrt, terrainSpeed, unitTerrainSpeed } from "../geom.ts";
import { TERRAIN_CELL, Terrain } from "../types.ts";
import type { Point } from "../types.ts";
import { projectMatch } from "./project.ts";
import { validatePlan } from "./validate.ts";
import type {
  BuildingKind,
  BuildingView,
  MatchConfig,
  MatchState,
  MatchView,
  PointView,
  ResearchId,
  SideId,
  StrategicCommand,
  UnitRole,
  UnitView,
} from "./types.ts";

/** Общая статическая карта: рельеф публичен, поэтому им можно пользоваться при выборе пути. */
export type StrategicBotMap = Pick<MatchState, "terrain" | "tw" | "th" | "w" | "h">;

export interface StrategicBotTuning {
  maxGroup: number;
  maxAttacks: number;
  pointRadius: number;
  armyMargin: number;
  buildRange: number;
  roadRange: number;
  roadLength: number;
  extractorRange: number;
  shipyardWaterRange: number;
  supplyRange: number;
  queueLimit: number;
  engage: Record<UnitRole, number>;
}

export function strategicBotTuning(config: MatchConfig = DEFAULT_MATCH_CONFIG): StrategicBotTuning {
  return {
    maxGroup: config.maxGroup,
    maxAttacks: 3,
    pointRadius: config.pointRadius,
    armyMargin: 0.8,
    buildRange: config.buildRange,
    roadRange: config.roadRange,
    roadLength: config.roadLength,
    extractorRange: config.extractorRange,
    shipyardWaterRange: config.shipyardWaterRange,
    supplyRange: config.supplyRange,
    queueLimit: config.queueLimit,
    engage: {
      hq: config.roles.hq.range,
      engineer: 0,
      harvester: 0,
      scout: config.roles.scout.range,
      spy: config.roles.spy.range,
      line: config.roles.line.range,
      armor: config.roles.armor.range,
      drone: 0,
      aircraft: config.roles.aircraft.range,
      naval: config.roles.naval.range,
    },
  };
}

/** План стороны на раунд: решения по проекции, затем фильтр легальности. */
export function planStrategicBot(match: MatchState, side: SideId): StrategicCommand[] {
  const view = projectMatch(match, side);
  const map: StrategicBotMap = { terrain: match.terrain, tw: match.tw, th: match.th, w: match.w, h: match.h };
  const candidates = planStrategicBotFromView(view, map, strategicBotTuning(match.config));
  const checks = validatePlan(match, side, candidates);
  return candidates.filter((_, index) => checks[index]?.ok === true);
}

/**
 * Чистая политика на проекции. При одинаковом видимом входе и карте возвращает
 * одинаковый план: нет случайности, все переборы отсортированы по id.
 */
export function planStrategicBotFromView(
  view: MatchView,
  map?: StrategicBotMap,
  tuning: StrategicBotTuning = strategicBotTuning(),
): StrategicCommand[] {
  if (view.result || view.side.eliminated) return [];

  const units = [...view.units].sort((a, b) => a.id - b.id);
  const own = units.filter((u) => u.own);
  const truceSides = new Set<SideId>(view.rivals.filter((r) => (r.truceTurns ?? 0) > 0).map((r) => r.id));
  const enemies = units.filter((u) => !u.own && !truceSides.has(u.owner));
  const commands: StrategicCommand[] = [];

  const attacks = attackCommands(own, enemies, tuning);
  commands.push(...attacks);
  const attacking = new Set<number>();
  for (const attack of attacks) if (attack.kind === "attack") for (const id of attack.units) attacking.add(id);

  const hq = own.find((u) => u.role === "hq");
  const engineer = own.find((u) => u.role === "engineer");
  const harvesters = own.filter((u) => u.role === "harvester");

  // 1) Сборщики: назначаем свободных сборщиков на работающие добытчики.
  const assignedExtractors = new Set(view.hauls.map((h) => h.extractorId));
  const ownExtractors = view.buildings.filter((b) => b.own && b.kind === "extractor").sort((a, b) => a.id - b.id);
  for (const harv of harvesters) {
    const existing = view.hauls.find((h) => h.unit === harv.id);
    if (existing && existing.status === "active") continue;
    if (existing && existing.pauseReason !== "extractor-inactive") continue;
    const targetExt =
      ownExtractors.find((b) => !assignedExtractors.has(b.id)) ??
      ownExtractors[0];
    if (targetExt) {
      commands.push({ kind: "haul", unit: harv.id, extractor: targetExt.id });
      assignedExtractors.add(targetExt.id);
    }
  }

  // 2) Инженер: добытчики и дороги к месторождениям, затем база (энергия, склад, завод, аэродром, верфь, лаборатория, рынок).
  if (engineer) {
    const engCmd = engineerCommand(view, own, engineer, map, tuning);
    if (engCmd) commands.push(engCmd);
  }

  // 3) Штаб: исследования и производство пехоты/сборщиков/техники/авиации/флота.
  if (hq) {
    const research = researchCommand(view, hq);
    if (research) commands.push(research);
    else {
      const produce = produceCommand(view, hq, own, tuning);
      if (produce) commands.push(produce);
    }
  }

  // 4) Войска: наземная и воздушная армия защищает маршруты или оспаривает месторождения; флот патрулирует воду.
  const landArmy = own.filter(
    (u) => (u.role === "line" || u.role === "scout" || u.role === "spy" || u.role === "armor") && !attacking.has(u.id),
  );
  const march = armyMoveCommand(view, landArmy, enemies, map, tuning);
  if (march) commands.push(march);

  const airArmy = own.filter((u) => (u.role === "drone" || u.role === "aircraft") && !attacking.has(u.id));
  const airMove = airMoveCommand(view, airArmy, tuning);
  if (airMove) commands.push(airMove);

  const navalArmy = own.filter((u) => u.role === "naval" && !attacking.has(u.id));
  const navalMove = navalMoveCommand(view, navalArmy, map, tuning);
  if (navalMove) commands.push(navalMove);

  return commands;
}

// ---------------------------------------------------------------------------------------------------------
// Бой
// ---------------------------------------------------------------------------------------------------------

function attackCommands(own: readonly UnitView[], enemies: readonly UnitView[], tuning: StrategicBotTuning): StrategicCommand[] {
  const combat = own.filter((u) => tuning.engage[u.role] > 0);
  const out: StrategicCommand[] = [];
  for (const unit of combat) {
    if (out.length >= tuning.maxAttacks) break;
    const reach = tuning.engage[unit.role];
    let target: UnitView | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const enemy of enemies) {
      const d = (unit.x - enemy.x) ** 2 + (unit.y - enemy.y) ** 2;
      if (d > reach * reach) continue;
      if (d < best) {
        best = d;
        target = enemy;
      }
    }
    if (target) out.push({ kind: "attack", units: [unit.id], at: [target.x, target.y] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Экономика, добыча и дороги
// ---------------------------------------------------------------------------------------------------------

const RESEARCH_ORDER: readonly ResearchId[] = ["industry", "logistics", "science", "warfare"];

function researchCommand(view: MatchView, hq: UnitView): StrategicCommand | null {
  if (view.side.research) return null;
  const hasLab = view.buildings.some((b) => b.own && b.kind === "lab" && b.active);
  const id = RESEARCH_ORDER.find((r) => {
    if (view.side.researched.includes(r)) return false;
    if (r === "warfare" && !hasLab) return false;
    return true;
  });
  if (!id) return null;
  if (view.side.supplies < view.rules.costs.research[id]) return null;
  if (view.side.fuel < (view.rules.costs.researchFuel[id] ?? 0)) return null;
  return { kind: "research", unit: hq.id, id };
}

function produceCommand(view: MatchView, hq: UnitView, own: readonly UnitView[], tuning: StrategicBotTuning): StrategicCommand | null {
  if (view.side.queue.length >= tuning.queueLimit) return null;
  const active = (kind: BuildingKind) => view.buildings.some((b) => b.own && b.kind === kind && b.active);
  const roleCount = (role: UnitRole) =>
    own.filter((u) => u.role === role).length + view.side.queue.filter((q) => q.role === role).length;
  const extCount = view.buildings.filter((b) => b.own && b.kind === "extractor").length;

  let role: UnitRole = "line";
  if (roleCount("engineer") === 0) role = "engineer";
  else if (roleCount("harvester") < Math.max(1, extCount)) role = "harvester";
  else if (active("factory") && view.side.fuel >= view.rules.costs.produceFuel.armor && roleCount("armor") < 3) role = "armor";
  else if (active("airfield") && view.side.fuel >= view.rules.costs.produceFuel.aircraft && roleCount("aircraft") < 2) role = "aircraft";
  else if (active("airfield") && view.side.fuel >= view.rules.costs.produceFuel.drone && roleCount("drone") < 1) role = "drone";
  else if (active("shipyard") && view.side.fuel >= view.rules.costs.produceFuel.naval && roleCount("naval") < 2) role = "naval";
  else role = "line";

  if (view.side.supplies < view.rules.costs.produce[role]) return null;
  if (view.side.fuel < (view.rules.costs.produceFuel[role] ?? 0)) return null;
  return { kind: "produce", unit: hq.id, role };
}

function engineerCommand(
  view: MatchView,
  own: readonly UnitView[],
  engineer: UnitView,
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): StrategicCommand | null {
  if ((engineer.route?.length ?? 0) > 0) return null;
  const hq = own.find((u) => u.role === "hq");
  if (!hq) return null;
  const hqPos: Point = [hq.x, hq.y];

  // A) Восстановить/проложить дорогу для добытчика без связной дороги.
  const ownExtractors = view.buildings.filter((b) => b.own && b.kind === "extractor").sort((a, b) => a.id - b.id);
  const needsRoad = ownExtractors.find((ext) => !roadConnectsPoints(view, map, hqPos, [ext.x, ext.y]));
  if (needsRoad && view.side.supplies >= view.rules.costs.road) {
    const roadCmd = stepRoadCommand(engineer, hqPos, [needsRoad.x, needsRoad.y], map, tuning);
    if (roadCmd) return roadCmd;
  }

  // B) Построить добытчик на ближайшем свободном месторождении (сначала стройматериалы, потом топливо).
  if (view.rules.extractionEconomy && ownExtractors.length < 2) {
    const targetDep = pickDepositForExtractor(view, hqPos, ownExtractors);
    if (targetDep && view.side.supplies >= view.rules.costs.build.extractor) {
      const spot = extractorSpot(targetDep, engineer, view, map, tuning);
      if (spot) return { kind: "build", unit: engineer.id, building: "extractor", at: spot };
      const d = (engineer.x - targetDep.x) ** 2 + (engineer.y - targetDep.y) ** 2;
      if (d > (tuning.buildRange * 0.8) ** 2) {
        return { kind: "move", units: [engineer.id], path: routeTo(map, [engineer.x, engineer.y], [targetDep.x, targetDep.y]) };
      }
    }
  }

  // C) Строительство инфраструктуры базы.
  const build = buildCommand(view, own, engineer, map, tuning);
  if (build) return build;

  // D) Если инженер ушёл далеко от штаба, вернуть его к базе.
  if ((engineer.x - hq.x) ** 2 + (engineer.y - hq.y) ** 2 > tuning.buildRange * tuning.buildRange) {
    return { kind: "move", units: [engineer.id], path: routeTo(map, [engineer.x, engineer.y], hqPos) };
  }
  return null;
}

function pickDepositForExtractor(view: MatchView, hqPos: Point, ownExtractors: readonly BuildingView[]): PointView | null {
  const taken = new Set(view.buildings.filter((b) => b.kind === "extractor" && b.depositId !== undefined).map((b) => b.depositId!));
  const hasMaterials = ownExtractors.some((b) => view.points.find((p) => p.id === b.depositId)?.resource === "materials");
  const candidates = view.points
    .filter((p) => !taken.has(p.id))
    .sort((a, b) => {
      const aPref = !hasMaterials ? (a.resource === "materials" ? 0 : 1) : (a.resource === "fuel" ? 0 : 1);
      const bPref = !hasMaterials ? (b.resource === "materials" ? 0 : 1) : (b.resource === "fuel" ? 0 : 1);
      if (aPref !== bPref) return aPref - bPref;
      const da = (a.x - hqPos[0]) ** 2 + (a.y - hqPos[1]) ** 2;
      const db = (b.x - hqPos[0]) ** 2 + (b.y - hqPos[1]) ** 2;
      return da - db || a.id - b.id;
    });
  const best = candidates[0];
  if (!best) return null;
  if ((best.x - hqPos[0]) ** 2 + (best.y - hqPos[1]) ** 2 > 2800 ** 2) return null;
  return best;
}

function roadConnectsPoints(view: MatchView, map: StrategicBotMap | undefined, a: Point, b: Point): boolean {
  if (!map || view.roads.length === 0) return false;
  const roadSet = new Set(view.roads.map(([x, y]) => y * map.tw + x));
  const attach2 = 450 * 450;
  const starts: number[] = [];
  const goals = new Set<number>();
  for (const [cx, cy] of view.roads) {
    const idx = cy * map.tw + cx;
    const wx = (cx + 0.5) * TERRAIN_CELL;
    const wy = (cy + 0.5) * TERRAIN_CELL;
    if ((wx - a[0]) ** 2 + (wy - a[1]) ** 2 <= attach2) starts.push(idx);
    if ((wx - b[0]) ** 2 + (wy - b[1]) ** 2 <= attach2) goals.add(idx);
  }
  if (starts.length === 0 || goals.size === 0) return false;
  const seen = new Set<number>(starts);
  const queue = [...starts];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i]!;
    if (goals.has(cur)) return true;
    const x = cur % map.tw;
    const y = (cur - x) / map.tw;
    for (const n of [x > 0 ? cur - 1 : -1, x + 1 < map.tw ? cur + 1 : -1, y > 0 ? cur - map.tw : -1, y + 1 < map.th ? cur + map.tw : -1]) {
      if (n >= 0 && roadSet.has(n) && !seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return false;
}

function stepRoadCommand(
  engineer: UnitView,
  from: Point,
  to: Point,
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): StrategicCommand | null {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const totalLen = isqrt(dx * dx + dy * dy);
  if (totalLen < 50) return null;
  const startNearEng = (engineer.x - from[0]) ** 2 + (engineer.y - from[1]) ** 2 <= tuning.roadRange ** 2;
  const endNearEng = (engineer.x - to[0]) ** 2 + (engineer.y - to[1]) ** 2 <= tuning.roadRange ** 2;
  const anchorA: Point = startNearEng ? from : endNearEng ? to : [engineer.x, engineer.y];
  const anchorB: Point = anchorA === from ? to : from;
  const segDx = anchorB[0] - anchorA[0];
  const segDy = anchorB[1] - anchorA[1];
  const segLen = isqrt(segDx * segDx + segDy * segDy);
  if (segLen < 50) return null;
  const maxSeg = Math.min(segLen, tuning.roadLength - 100);
  const endPt: Point = [
    Math.round(anchorA[0] + (segDx * maxSeg) / segLen),
    Math.round(anchorA[1] + (segDy * maxSeg) / segLen),
  ];
  if (map && (endPt[0] < 0 || endPt[1] < 0 || endPt[0] > map.w || endPt[1] > map.h)) return null;
  return { kind: "road", unit: engineer.id, path: [[Math.round(anchorA[0]), Math.round(anchorA[1])], endPt] };
}

function extractorSpot(
  dep: PointView,
  engineer: UnitView,
  view: MatchView,
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): Point | null {
  const offsets: readonly Point[] = [
    [0, 0],
    [220, 0],
    [-220, 0],
    [0, 220],
    [0, -220],
    [180, 180],
    [-180, 180],
    [180, -180],
    [-180, -180],
  ];
  for (const [ox, oy] of offsets) {
    const spot: Point = [dep.x + ox, dep.y + oy];
    if (map) {
      if (spot[0] < 220 || spot[1] < 220 || spot[0] > map.w - 220 || spot[1] > map.h - 220) continue;
      if (terrainSpeed(map, spot[0], spot[1]) === 0) continue;
    }
    if ((engineer.x - spot[0]) ** 2 + (engineer.y - spot[1]) ** 2 > tuning.buildRange ** 2) continue;
    if (view.units.some((u) => (u.x - spot[0]) ** 2 + (u.y - spot[1]) ** 2 < 270 ** 2)) continue;
    if (view.buildings.some((b) => (b.x - spot[0]) ** 2 + (b.y - spot[1]) ** 2 < 420 ** 2)) continue;
    return spot;
  }
  return null;
}

function nextBuilding(view: MatchView): BuildingKind | null {
  const mine = view.buildings.filter((b) => b.own);
  const count = (kind: BuildingKind): number => mine.filter((b) => b.kind === kind).length;
  if (count("power") === 0) return "power";
  if (count("depot") === 0) return "depot";
  if (count("factory") === 0 && view.side.fuel >= 2) return "factory";
  if (view.side.researched.includes("science") && count("lab") === 0) return "lab";
  if (count("power") < 2 && count("factory") > 0) return "power";
  if (count("airfield") === 0 && view.side.fuel >= 4) return "airfield";
  if (view.side.marketUnlocked && count("market") === 0) return "market";
  return null;
}

function buildCommand(
  view: MatchView,
  own: readonly UnitView[],
  engineer: UnitView,
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): StrategicCommand | null {
  const kind = nextBuilding(view);
  if (!kind) return null;
  if (view.side.supplies < view.rules.costs.build[kind]) return null;
  if (view.side.fuel < (view.rules.costs.buildFuel[kind] ?? 0)) return null;
  const hq = own.find((u) => u.role === "hq");
  const anchor: Point = hq ? [hq.x, hq.y] : [engineer.x, engineer.y];
  const spot = buildSpot(anchor, engineer, view, map, tuning, kind === "shipyard");
  if (!spot) return null;
  return { kind: "build", unit: engineer.id, building: kind, at: spot };
}

const BUILD_RING: readonly Point[] = [
  [340, 0],
  [-340, 0],
  [0, 340],
  [0, -340],
  [260, 260],
  [-260, 260],
  [260, -260],
  [-260, -260],
  [500, 0],
  [-500, 0],
  [0, 500],
  [0, -500],
  [380, 380],
  [-380, 380],
  [380, -380],
  [-380, -380],
];

function buildSpot(
  anchor: Point,
  engineer: UnitView,
  view: MatchView,
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
  needShore = false,
): Point | null {
  const unitGap = 300;
  const buildingGap = 420;
  for (const offset of BUILD_RING) {
    const spot: Point = [anchor[0] + offset[0], anchor[1] + offset[1]];
    if (!Number.isInteger(spot[0]) || !Number.isInteger(spot[1])) continue;
    if (map) {
      if (spot[0] < 220 || spot[1] < 220 || spot[0] > map.w - 220 || spot[1] > map.h - 220) continue;
      if (terrainSpeed(map, spot[0], spot[1]) === 0) continue;
      if (needShore && !hasAdjacentWater(map, spot[0], spot[1], tuning.shipyardWaterRange)) continue;
    }
    if ((engineer.x - spot[0]) ** 2 + (engineer.y - spot[1]) ** 2 > tuning.buildRange * tuning.buildRange) continue;
    if (view.units.some((u) => (u.x - spot[0]) ** 2 + (u.y - spot[1]) ** 2 < unitGap * unitGap)) continue;
    if (view.buildings.some((b) => (b.x - spot[0]) ** 2 + (b.y - spot[1]) ** 2 < buildingGap * buildingGap)) continue;
    if (view.points.some((p) => (p.x - spot[0]) ** 2 + (p.y - spot[1]) ** 2 < 290 ** 2)) continue;
    if ((anchor[0] - spot[0]) ** 2 + (anchor[1] - spot[1]) ** 2 > tuning.supplyRange * tuning.supplyRange) continue;
    return spot;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Движение армий (суша, воздух, флот)
// ---------------------------------------------------------------------------------------------------------

function armyMoveCommand(
  view: MatchView,
  army: readonly UnitView[],
  enemies: readonly UnitView[],
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): StrategicCommand | null {
  if (army.length === 0) return null;
  if (army.some((u) => (u.route?.length ?? 0) > 0)) return null;

  let cx = 0;
  let cy = 0;
  for (const u of army) {
    cx += u.x;
    cy += u.y;
  }
  cx = Math.trunc(cx / army.length);
  cy = Math.trunc(cy / army.length);

  // Если рейс заблокирован врагом и враг виден — перехватываем врага.
  const blockedHaul = view.hauls.find((h) => h.pauseReason === "road-blocked");
  if (blockedHaul && enemies.length > 0) {
    const threat = [...enemies].sort((a, b) => (a.x - cx) ** 2 + (a.y - cy) ** 2 - ((b.x - cx) ** 2 + (b.y - cy) ** 2))[0]!;
    const group = army.slice(0, tuning.maxGroup).map((u) => u.id);
    return { kind: "move", units: group, path: routeTo(map, [army[0]!.x, army[0]!.y], [threat.x, threat.y]) };
  }

  const truceSides = new Set<SideId>(view.rivals.filter((r) => (r.truceTurns ?? 0) > 0).map((r) => r.id));
  const points = [...view.points].sort((a, b) => a.id - b.id);
  let target: PointView | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const point of points) {
    if (point.owner === view.side.id || truceSides.has(point.owner)) continue;
    const d = (point.x - cx) ** 2 + (point.y - cy) ** 2;
    if (d < best) {
      best = d;
      target = point;
    }
  }
  if (!target) return null;

  const margin = tuning.pointRadius * tuning.armyMargin;
  if (army.every((u) => (u.x - target!.x) ** 2 + (u.y - target!.y) ** 2 <= margin * margin)) return null;

  const group = army.slice(0, tuning.maxGroup).map((u) => u.id);
  const lead = army[0]!;
  return {
    kind: "move",
    units: group,
    path: routeTo(map, [lead.x, lead.y], [target.x, target.y]),
  };
}

function airMoveCommand(view: MatchView, air: readonly UnitView[], tuning: StrategicBotTuning): StrategicCommand | null {
  if (air.length === 0 || air.some((u) => (u.route?.length ?? 0) > 0)) return null;
  const target = view.points.find((p) => p.owner !== view.side.id);
  if (!target) return null;
  const group = air.slice(0, tuning.maxGroup).map((u) => u.id);
  return { kind: "move", units: group, path: [[target.x, target.y]] };
}

function navalMoveCommand(
  view: MatchView,
  naval: readonly UnitView[],
  map: StrategicBotMap | undefined,
  tuning: StrategicBotTuning,
): StrategicCommand | null {
  if (!map || naval.length === 0 || naval.some((u) => (u.route?.length ?? 0) > 0)) return null;
  const lead = naval[0]!;
  // Находим ближайшую водную клетку ближе к центру карты.
  const cx = map.w / 2;
  const cy = map.h / 2;
  let bestPt: Point | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (let y = 0; y < map.th; y++) {
    for (let x = 0; x < map.tw; x++) {
      if (map.terrain[y * map.tw + x] !== Terrain.Water) continue;
      const wx = Math.round((x + 0.5) * TERRAIN_CELL);
      const wy = Math.round((y + 0.5) * TERRAIN_CELL);
      if (unitTerrainSpeed(map, wx, wy, "naval") === 0) continue;
      const d = (wx - cx) ** 2 + (wy - cy) ** 2;
      if (d < bestD && (wx - lead.x) ** 2 + (wy - lead.y) ** 2 > 300 ** 2) {
        bestD = d;
        bestPt = [wx, wy];
      }
    }
  }
  if (!bestPt) return null;
  return { kind: "move", units: naval.slice(0, tuning.maxGroup).map((u) => u.id), path: [bestPt] };
}

const ROUTE_STEP = Math.max(1, Math.trunc(TERRAIN_CELL / 2));
const DETOUR = 400;

function routeTo(map: StrategicBotMap | undefined, from: Point, to: Point): Point[] {
  if (!map || lineClear(map, from, to)) return [to];
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = isqrt(dx * dx + dy * dy);
  if (len === 0) return [to];
  const px = Math.trunc((-dy * DETOUR) / len);
  const py = Math.trunc((dx * DETOUR) / len);
  const mid: Point = [Math.trunc((from[0] + to[0]) / 2), Math.trunc((from[1] + to[1]) / 2)];
  for (const sign of [1, -1] as const) {
    const via: Point = [mid[0] + sign * px, mid[1] + sign * py];
    if (via[0] < 0 || via[1] < 0 || via[0] > map.w || via[1] > map.h) continue;
    if (lineClear(map, from, via) && lineClear(map, via, to)) return [via, to];
  }
  return [to];
}

function lineClear(map: StrategicBotMap, from: Point, to: Point): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = isqrt(dx * dx + dy * dy);
  const steps = Math.max(1, Math.trunc(len / ROUTE_STEP));
  for (let i = 0; i <= steps; i++) {
    const x = from[0] + Math.trunc((dx * i) / steps);
    const y = from[1] + Math.trunc((dy * i) / steps);
    if (terrainSpeed(map, x, y) === 0) return false;
  }
  return true;
}
