import type {
  BuildingKind,
  BuildingView,
  HaulRoute,
  MatchState,
  MatchView,
  PointView,
  PublicRules,
  ResearchId,
  RivalView,
  SideId,
  UnitRole,
  UnitView,
} from "./types.ts";
import { Terrain } from "../types.ts";
import { scoreOf } from "./round.ts";
import { sideOf, truceTurnsBetween } from "./util.ts";

/**
 * Проекция допустимых данных для одной стороны. Чужие ресурсы, приказы, исследования,
 * очереди, маршруты, рейсы и эффекты шпионов сюда не попадают.
 */
export function projectMatch(match: MatchState, side: SideId): MatchView {
  const me = sideOf(match, side);
  if (!me) throw new Error(`projectMatch: unknown side ${side}`);
  const cfg = match.config;

  const haulByUnit = new Map<number, HaulRoute>(match.hauls.map((h) => [h.unit, h]));

  const units: UnitView[] = [];
  for (const u of [...match.units].sort((a, b) => a.id - b.id)) {
    const own = u.owner === side;
    if (!own && !visibleFrom(match, side, u.x, u.y)) continue;
    const role = match.roles[u.id] ?? "line";
    const haul = haulByUnit.get(u.id);
    const view: UnitView = {
      id: u.id,
      owner: u.owner,
      role,
      domain: u.domain ?? cfg.roles[role].domain,
      x: u.x,
      y: u.y,
      hp: u.hp,
      maxHp: cfg.roles[role].hp,
      own,
      ...(haul && haul.carrying > 0 ? { carrying: { resource: haul.resource, amount: haul.carrying } } : {}),
    };
    if (own) {
      view.speed = u.speed;
      view.dmg = u.dmg;
      view.range = u.range;
      view.vision = u.vision;
      const route = match.routes.find((r) => r.unit === u.id);
      if (route) view.route = route.waypoints.map((p) => [p[0], p[1]]);
    }
    units.push(view);
  }

  const buildings: BuildingView[] = [];
  for (const b of [...match.buildings].sort((a, b) => a.id - b.id)) {
    const own = b.owner === side;
    if (!own && !visibleFrom(match, side, b.x, b.y)) continue;
    const involved = own || b.contest?.side === side;
    let disabled = b.disabled;
    if (!involved && disabled === "sabotaged") disabled = null;
    buildings.push({
      id: b.id,
      owner: b.owner,
      kind: b.kind,
      x: b.x,
      y: b.y,
      hp: b.hp,
      maxHp: b.maxHp,
      progress: b.progress,
      buildTurns: b.buildTurns,
      sabotageTurns: involved ? b.sabotageTurns : 0,
      active: b.active,
      disabled,
      own,
      contest: b.contest && involved ? { ...b.contest } : null,
      ...(b.depositId !== undefined ? { depositId: b.depositId } : {}),
    });
  }

  const points: PointView[] = match.points
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      owner: p.owner,
      income: p.income,
      resource: p.resource,
      yield: p.yield,
    }));

  const hauls: HaulRoute[] = match.hauls
    .filter((h) => {
      const u = match.units.find((x) => x.id === h.unit);
      return u && u.owner === side;
    })
    .sort((a, b) => a.unit - b.unit)
    .map((h) => ({
      ...h,
      roadPath: h.roadPath.map((p) => [p[0], p[1]] as [number, number]),
    }));

  const roads: [number, number][] = [];
  for (const index of [...new Set(match.roadMemory[side] ?? [])].sort((a, b) => a - b)) {
    if (index < 0 || index >= match.terrain.length || match.terrain[index] !== Terrain.Road) continue;
    roads.push([index % match.tw, Math.floor(index / match.tw)]);
  }

  const rivals: RivalView[] = [];
  for (const r of [...match.sides].sort((a, b) => a.id - b.id)) {
    if (r.id === side) continue;
    rivals.push({
      id: r.id,
      eliminated: r.eliminated,
      hqAlive: match.units.some((u) => u.owner === r.id && match.roles[u.id] === "hq"),
      pointsControlled: match.points.filter((p) => p.owner === r.id).length,
      workingBuildings: match.buildings.filter((b) => b.owner === r.id && b.active).length,
      score: scoreOf(match, r.id),
      truceTurns: truceTurnsBetween(match, side, r.id),
    });
  }

  const buildFuel = {} as Record<BuildingKind, number>;
  for (const kind of Object.keys(cfg.buildings) as BuildingKind[]) {
    buildFuel[kind] = cfg.buildings[kind].fuelCost ?? 0;
  }
  const produce = {} as Record<UnitRole, number>;
  const produceFuel = {} as Record<UnitRole, number>;
  for (const role of Object.keys(cfg.roles) as UnitRole[]) {
    produce[role] = cfg.roles[role].cost;
    produceFuel[role] = cfg.roles[role].fuelCost;
  }
  const research = {} as Record<ResearchId, number>;
  const researchFuel = {} as Record<ResearchId, number>;
  for (const id of Object.keys(cfg.research) as ResearchId[]) {
    research[id] = cfg.research[id].supplies;
    researchFuel[id] = cfg.research[id].fuel ?? 0;
  }

  const rules: PublicRules = {
    turnLimit: cfg.victory.turnLimit,
    apPerRound: cfg.apPerRound,
    extractionEconomy: cfg.extractionEconomy,
    victory: {
      military: cfg.victory.military,
      economic: cfg.victory.economic,
      scientific: cfg.victory.scientific,
      points: cfg.victory.points,
      sharePercent: cfg.victory.sharePercent,
      dominanceHold: cfg.victory.dominanceHold,
      marketHold: cfg.victory.marketHold,
      scienceLabs: cfg.victory.scienceLabs,
      scienceHold: cfg.victory.scienceHold,
    },
    costs: {
      build: { ...cfg.buildCosts },
      buildFuel,
      road: cfg.roadCost,
      repair: cfg.repairCost,
      produce,
      produceFuel,
      spy: { recon: cfg.spy.costRecon, sabotage: cfg.spy.costSabotage, infiltrate: cfg.spy.costInfiltrate },
      research,
      researchFuel,
    },
  };

  return {
    turn: match.turn,
    side: {
      id: me.id,
      supplies: me.supplies,
      fuel: me.fuel,
      income: me.income,
      fuelIncome: me.fuelIncome,
      expectedMaterials: me.expectedMaterials,
      expectedFuel: me.expectedFuel,
      ap: me.ap,
      researched: [...me.researched],
      research: me.research ? { ...me.research } : null,
      queue: me.queue.map((q) => ({ ...q })),
      dominanceStreak: me.dominanceStreak,
      marketHold: me.marketHold,
      marketUnlocked: me.marketUnlocked,
      scienceHold: me.scienceHold,
      eliminated: me.eliminated,
      effects: structuredClone(me.effects),
    },
    rivals,
    units,
    buildings,
    points,
    hauls,
    roads,
    pacts: (match.pacts ?? []).map((p) => ({ ...p, sides: [p.sides[0], p.sides[1]] as [SideId, SideId] })),
    tactical: (match.lastTactical[side] ?? []).map((e) => structuredClone(e)),
    events: (match.lastEvents[side] ?? []).map((e) => structuredClone(e)),
    result: match.result ? structuredClone(match.result) : null,
    rules,
  };
}

function visibleFrom(match: MatchState, side: SideId, x: number, y: number): boolean {
  for (const u of match.units) {
    if (u.owner !== side) continue;
    if ((u.x - x) ** 2 + (u.y - y) ** 2 <= u.vision * u.vision) return true;
  }
  const cfg = match.config;
  for (const b of match.buildings) {
    if (b.owner !== side || !b.active) continue;
    const vision = cfg.buildings[b.kind].vision;
    if (vision > 0 && (b.x - x) ** 2 + (b.y - y) ** 2 <= vision * vision) return true;
  }
  for (const p of match.points) {
    if (p.owner === side && (p.x - x) ** 2 + (p.y - y) ** 2 <= cfg.pointVision * cfg.pointVision) return true;
  }
  const me = sideOf(match, side);
  if (me) {
    for (const e of me.effects.recon) {
      if ((e.x - x) ** 2 + (e.y - y) ** 2 <= e.radius * e.radius) return true;
    }
  }
  return false;
}
