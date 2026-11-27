import { MAX_PATH_POINTS } from "../types.ts";
import { attackCapableIds, hasAdjacentWater } from "../geom.ts";
import type { Point, UnitId } from "../types.ts";
import type {
  ActionHint,
  BuildingKind,
  CommandCheck,
  CommandCost,
  MatchConfig,
  MatchRejectReason,
  MatchState,
  PlanCheck,
  ResearchId,
  SideId,
  StrategicCommand,
  UnitRole,
} from "./types.ts";
import {
  buildingGroundReason,
  buildingOccupied,
  dist2,
  effectiveQueueLimit,
  freeDepositNear,
  hasActiveBuilding,
  inMap,
  inSupply,
  nearOwnExtractor,
  pathLength,
  roadHasBuildableLand,
  roleOf,
  sideOf,
  truceTurnsBetween,
  unitOf,
  visibleTo,
  within,
} from "./util.ts";

export function buildingUnlocked(
  building: BuildingKind,
  side: Pick<NonNullable<ReturnType<typeof sideOf>>, "researched" | "marketUnlocked">,
): boolean {
  if (building === "lab") return side.researched.includes("science");
  if (building === "market") return side.marketUnlocked;
  return true;
}

export function roleUnlocked(match: MatchState, side: SideId, role: UnitRole): boolean {
  const req = match.config.roles[role].requiresBuilding;
  return !req || hasActiveBuilding(match, side, req);
}

export function researchUnlocked(match: MatchState, side: SideId, id: ResearchId): boolean {
  const req = match.config.research[id].requiresBuilding;
  return !req || hasActiveBuilding(match, side, req);
}

/** Единая цена команды: ОД, стройматериалы и топливо. Оборона и остановка бесплатны. */
export function commandCost(cmd: StrategicCommand, config: MatchConfig): CommandCost {
  switch (cmd.kind) {
    case "defend":
    case "stop":
      return { ap: 0, supplies: 0, fuel: 0 };
    case "move":
    case "attack":
    case "haul":
      return { ap: 1, supplies: 0, fuel: 0 };
    case "build":
      return {
        ap: 1,
        supplies: config.buildCosts[cmd.building],
        fuel: config.buildings[cmd.building].fuelCost ?? 0,
      };
    case "road":
      return { ap: 1, supplies: config.roadCost, fuel: 0 };
    case "repair":
      return { ap: 1, supplies: config.repairCost, fuel: 0 };
    case "spy": {
      const s = config.spy;
      const supplies = cmd.op === "recon" ? s.costRecon : cmd.op === "sabotage" ? s.costSabotage : s.costInfiltrate;
      return { ap: 1, supplies, fuel: 0 };
    }
    case "produce":
      return { ap: 1, supplies: config.roles[cmd.role].cost, fuel: config.roles[cmd.role].fuelCost };
    case "research":
      return { ap: 1, supplies: config.research[cmd.id].supplies, fuel: config.research[cmd.id].fuel ?? 0 };
    case "trade":
      return {
        ap: 0,
        supplies: cmd.giveResource === "materials" ? Math.max(0, Math.trunc(cmd.giveAmount)) : 0,
        fuel: cmd.giveResource === "fuel" ? Math.max(0, Math.trunc(cmd.giveAmount)) : 0,
      };
    case "diplomacy":
      return { ap: 0, supplies: 0, fuel: 0 };
  }
}

/** Все юниты, которых занимает команда. */
export function commandUnits(cmd: StrategicCommand): UnitId[] {
  switch (cmd.kind) {
    case "move":
    case "attack":
    case "defend":
    case "stop":
      return cmd.units;
    default:
      return [cmd.unit];
  }
}

function roleAllows(role: UnitRole, kind: StrategicCommand["kind"]): boolean {
  if (kind === "defend" || kind === "stop") return true;
  switch (role) {
    case "hq":
      return kind === "attack" || kind === "produce" || kind === "research" || kind === "trade" || kind === "diplomacy";
    case "engineer":
      return kind === "move" || kind === "build" || kind === "road" || kind === "repair";
    case "harvester":
      return kind === "move" || kind === "haul";
    case "drone":
      return kind === "move";
    case "scout":
    case "line":
    case "armor":
    case "aircraft":
    case "naval":
      return kind === "move" || kind === "attack";
    case "spy":
      return kind === "move" || kind === "attack" || kind === "spy";
  }
}

function pathIsValid(match: MatchState, path: readonly Point[]): boolean {
  if (path.length === 0 || path.length > MAX_PATH_POINTS) return false;
  return path.every((p) => inMap(match, p) && Number.isInteger(p[0]) && Number.isInteger(p[1]));
}

/**
 * Проверка команды без учёта других команд плана и без списания.
 * Возвращает первую причину отказа; цена считается всегда, чтобы UI мог показать её рядом.
 */
function structuralReason(match: MatchState, side: SideId, cmd: StrategicCommand): MatchRejectReason | null {
  const me = sideOf(match, side);
  if (!me) return "bad-side";
  if (me.eliminated) return "eliminated";
  const cfg = match.config;

  const ids = commandUnits(cmd);
  if (ids.length === 0) return "empty-group";
  if (ids.length > cfg.maxGroup) return "group-too-big";
  const seen = new Set<UnitId>();
  for (const id of ids) {
    const u = unitOf(match, id);
    if (!u) return "unknown-unit";
    if (u.owner !== side) return "not-owner";
    if (seen.has(id)) return "duplicate";
    seen.add(id);
  }

  if ("units" in cmd) {
    for (const id of cmd.units) {
      const role = roleOf(match, id)!;
      if (!roleAllows(role, cmd.kind)) return "wrong-role";
      if (cmd.kind === "attack" && cfg.roles[role].dmg <= 0) return "wrong-role";
    }
  } else {
    const role = roleOf(match, cmd.unit)!;
    if (!roleAllows(role, cmd.kind)) return "wrong-role";
  }

  switch (cmd.kind) {
    case "move": {
      if (!pathIsValid(match, cmd.path)) return "bad-path";
      for (const id of cmd.units) {
        if (unitOf(match, id)!.speed <= 0) return "wrong-role";
      }
      return null;
    }
    case "attack": {
      if (!inMap(match, cmd.at)) return "bad-target";
      for (const id of cmd.units) {
        const u = unitOf(match, id)!;
        if (dist2(u.x, u.y, cmd.at[0], cmd.at[1]) > u.range * u.range) return "out-of-range";
      }
      return null;
    }
    case "defend":
    case "stop":
      return null;
    case "build": {
      const engineer = unitOf(match, cmd.unit)!;
      const ground = buildingGroundReason(match, cmd.at);
      if (ground) return ground;
      if (!buildingUnlocked(cmd.building, me)) return "not-unlocked";
      if (!within([engineer.x, engineer.y], cmd.at, cfg.buildRange)) return "out-of-range";
      if (cmd.building === "extractor") {
        if (!freeDepositNear(match, cmd.at)) return "no-deposit";
        if (!visibleTo(match, side, cmd.at[0], cmd.at[1])) return "no-vision";
        if (buildingOccupied(match, cmd.at, side, true, cmd.unit)) return "occupied";
        return null;
      }
      if (cmd.building === "depot") {
        if (!inSupply(match, side, cmd.at) && !nearOwnExtractor(match, side, cmd.at)) return "no-territory";
      } else if (!inSupply(match, side, cmd.at)) {
        return "no-territory";
      }
      if (cmd.building === "shipyard" && !hasAdjacentWater(match, cmd.at[0], cmd.at[1], cfg.shipyardWaterRange)) {
        return "no-shore";
      }
      if (!visibleTo(match, side, cmd.at[0], cmd.at[1])) return "no-vision";
      if (buildingOccupied(match, cmd.at, side, false, cmd.unit)) return "occupied";
      return null;
    }
    case "road": {
      if (cmd.path.length < 2 || !pathIsValid(match, cmd.path)) return "bad-path";
      const engineer = unitOf(match, cmd.unit)!;
      if (!within([engineer.x, engineer.y], cmd.path[0]!, cfg.roadRange)) return "out-of-range";
      if (pathLength(cmd.path) > cfg.roadLength) return "bad-path";
      if (!roadHasBuildableLand(match, cmd.path)) return "water";
      return null;
    }
    case "haul": {
      const ext = match.buildings.find((b) => b.id === cmd.extractor);
      if (!ext || ext.owner !== side || ext.kind !== "extractor") return "no-target";
      if (cmd.dropoff) {
        if (cmd.dropoff.kind === "hq") {
          const hq = unitOf(match, cmd.dropoff.id);
          if (!hq || hq.owner !== side || roleOf(match, hq.id) !== "hq") return "no-target";
        } else {
          const dep = match.buildings.find((b) => b.id === cmd.dropoff!.id);
          if (!dep || dep.owner !== side || dep.kind !== "depot") return "no-target";
        }
      } else {
        const hasHq = match.units.some((u) => u.owner === side && roleOf(match, u.id) === "hq");
        const hasDepot = match.buildings.some((b) => b.owner === side && b.kind === "depot");
        if (!hasHq && !hasDepot) return "no-target";
      }
      return null;
    }
    case "repair": {
      const engineer = unitOf(match, cmd.unit)!;
      const at: Point = [engineer.x, engineer.y];
      if (cmd.target.kind === "unit") {
        const target = unitOf(match, cmd.target.id);
        if (!target || target.owner !== side) return "no-target";
        if (!within(at, [target.x, target.y], cfg.repairRange)) return "out-of-range";
        const role = roleOf(match, target.id)!;
        if (target.hp >= cfg.roles[role].hp) return "no-target";
        return null;
      }
      const b = match.buildings.find((x) => x.id === cmd.target.id);
      if (!b || b.owner !== side) return "no-target";
      if (!within(at, [b.x, b.y], cfg.repairRange)) return "out-of-range";
      if (b.hp >= b.maxHp) return "no-target";
      return null;
    }
    case "spy": {
      const spy = unitOf(match, cmd.unit)!;
      if (!inMap(match, cmd.at)) return "bad-target";
      if (!within([spy.x, spy.y], cmd.at, cfg.spy.range)) return "out-of-range";
      if (cmd.op === "recon") return null;
      if (cmd.building === undefined) return "no-target";
      const b = match.buildings.find((x) => x.id === cmd.building);
      if (!b || b.owner === side) return "no-target";
      if (!within([spy.x, spy.y], [b.x, b.y], cfg.spy.range)) return "out-of-range";
      if (!within(cmd.at, [b.x, b.y], 200)) return "bad-target";
      if (cmd.op === "infiltrate" && sideOf(match, b.owner)?.eliminated) return "no-target";
      return null;
    }
    case "produce": {
      if (me.queue.length >= effectiveQueueLimit(match, side)) return "queue-full";
      if (cmd.role === "hq") return "wrong-role";
      if (!roleUnlocked(match, side, cmd.role)) return "not-unlocked";
      return null;
    }
    case "research": {
      if (me.researched.includes(cmd.id)) return "already-researched";
      if (me.research) return "already-researching";
      if (!researchUnlocked(match, side, cmd.id)) return "not-unlocked";
      return null;
    }
    case "trade": {
      const other = sideOf(match, cmd.target);
      if (!other || other.id === side || other.eliminated) return "bad-target";
      if (cmd.giveResource === cmd.wantResource) return "bad-target";
      if (!Number.isInteger(cmd.giveAmount) || !Number.isInteger(cmd.wantAmount)) return "bad-target";
      if (cmd.giveAmount < 1 || cmd.giveAmount > 50 || cmd.wantAmount < 1 || cmd.wantAmount > 50) return "bad-target";
      return null;
    }
    case "diplomacy": {
      const other = sideOf(match, cmd.target);
      if (!other || other.id === side || other.eliminated) return "bad-target";
      const inTruce = truceTurnsBetween(match, side, cmd.target) > 0;
      if (cmd.action === "truce" && inTruce) return "bad-target";
      if (cmd.action === "war" && !inTruce) return "bad-target";
      return null;
    }
  }
}

export function attackCapableUnits(
  match: MatchState,
  side: SideId,
  ids: readonly UnitId[],
  at: Point,
): UnitId[] {
  const own = match.units.filter((u) => u.owner === side);
  return attackCapableIds(own, ids, at);
}

/** Авторитетная проверка одной команды с ценой и кодом отказа. */
export function checkCommand(match: MatchState, side: SideId, cmd: StrategicCommand): CommandCheck {
  const cost = commandCost(cmd, match.config);
  if (match.result) return { ok: false, reason: "match-over", cost };
  const structural = structuralReason(match, side, cmd);
  if (structural) return { ok: false, reason: structural, cost };
  const me = sideOf(match, side)!;
  if (me.ap < cost.ap) return { ok: false, reason: "no-ap", cost };
  if (me.supplies < cost.supplies) return { ok: false, reason: "no-supplies", cost };
  if (me.fuel < (cost.fuel ?? 0)) return { ok: false, reason: "no-fuel", cost };
  return { ok: true, cost };
}

/**
 * Последовательная проверка плана: бюджет ОД, стройматериалов и топлива тратится по порядку,
 * каждая команда занимает свои юниты. Отказ ничего не списывает и не мешает следующим командам.
 */
export function validatePlan(match: MatchState, side: SideId, commands: readonly StrategicCommand[]): PlanCheck[] {
  const out: PlanCheck[] = [];
  const me = sideOf(match, side);
  let ap = me?.ap ?? 0;
  let supplies = me?.supplies ?? 0;
  let fuel = me?.fuel ?? 0;
  const used = new Set<UnitId>();
  const buildSites: Point[] = [];
  const claimedDeposits = new Set<number>();
  let queuedProduction = me?.queue.length ?? 0;
  const maxQueue = me ? effectiveQueueLimit(match, side) : match.config.queueLimit;
  let researchPlanned = Boolean(me?.research);
  const tradedTargets = new Set<SideId>();
  const diplomacyTargets = new Set<SideId>();
  for (let index = 0; index < commands.length; index++) {
    const cmd = commands[index]!;
    const cost = commandCost(cmd, match.config);
    let reason: MatchRejectReason | null = null;
    if (match.result) reason = "match-over";
    else reason = structuralReason(match, side, cmd);
    const isHqAdmin = cmd.kind === "produce" || cmd.kind === "research" || cmd.kind === "trade" || cmd.kind === "diplomacy";
    if (!reason && !isHqAdmin) {
      for (const id of commandUnits(cmd)) {
        if (used.has(id)) {
          reason = "unit-busy";
          break;
        }
      }
    }
    if (!reason && cmd.kind === "produce" && queuedProduction >= maxQueue) reason = "queue-full";
    if (!reason && cmd.kind === "research" && researchPlanned) reason = "already-researching";
    if (!reason && cmd.kind === "trade" && tradedTargets.has(cmd.target)) reason = "unit-busy";
    if (!reason && cmd.kind === "diplomacy" && diplomacyTargets.has(cmd.target)) reason = "unit-busy";
    if (!reason && ap < cost.ap) reason = "no-ap";
    if (!reason && supplies < cost.supplies) reason = "no-supplies";
    if (!reason && fuel < (cost.fuel ?? 0)) reason = "no-fuel";
    if (!reason && cmd.kind === "build" && buildSites.some((at) => dist2(at[0], at[1], cmd.at[0], cmd.at[1]) < match.config.buildingSpacing ** 2)) {
      reason = "occupied";
    }
    let depositId: number | undefined;
    if (!reason && cmd.kind === "build" && cmd.building === "extractor") {
      const dep = freeDepositNear(match, cmd.at);
      if (!dep || claimedDeposits.has(dep.id)) reason = "no-deposit";
      else depositId = dep.id;
    }
    if (!reason) {
      ap -= cost.ap;
      supplies -= cost.supplies;
      fuel -= cost.fuel ?? 0;
      if (!isHqAdmin) {
        for (const id of commandUnits(cmd)) used.add(id);
      } else if (cmd.kind === "produce") {
        queuedProduction++;
      } else if (cmd.kind === "research") {
        researchPlanned = true;
      } else if (cmd.kind === "trade") {
        tradedTargets.add(cmd.target);
      } else if (cmd.kind === "diplomacy") {
        diplomacyTargets.add(cmd.target);
      }
      if (cmd.kind === "build") buildSites.push(cmd.at);
      if (depositId !== undefined) claimedDeposits.add(depositId);
    }
    out.push(reason ? { index, ok: false, reason, cost } : { index, ok: true, cost });
  }
  return out;
}

const GROUP_KINDS = new Set<StrategicCommand["kind"]>(["move", "attack", "defend", "stop"]);
const TARGET_KINDS = new Set<StrategicCommand["kind"]>(["move", "attack", "build", "road", "haul", "repair", "spy", "produce"]);

/** Общие признаки легальных действий юнита для UI. */
export function unitActionHints(match: MatchState, side: SideId, unitId: UnitId): ActionHint[] {
  const me = sideOf(match, side);
  const u = unitOf(match, unitId);
  const role = roleOf(match, unitId);
  if (!me || !u || u.owner !== side || !role) return [];
  const cfg = match.config;
  const kinds: StrategicCommand["kind"][] = ["move", "attack", "defend", "stop", "build", "road", "haul", "repair", "spy", "produce", "research"];
  const out: ActionHint[] = [];
  for (const kind of kinds) {
    if (!roleAllows(role, kind)) continue;
    if (kind === "attack" && cfg.roles[role].dmg <= 0) continue;
    const cost = hintCost(kind, cfg);
    let reason: MatchRejectReason | undefined;
    if (me.eliminated) reason = "eliminated";
    else if (match.result) reason = "match-over";
    else if (me.ap < cost.ap) reason = "no-ap";
    else if (me.supplies < cost.supplies) reason = "no-supplies";
    else if (me.fuel < (cost.fuel ?? 0)) reason = "no-fuel";
    out.push({
      kind,
      cost,
      allowed: reason === undefined,
      needsTarget: TARGET_KINDS.has(kind),
      reason,
    });
  }
  return out;
}

function hintCost(kind: StrategicCommand["kind"], cfg: MatchConfig): CommandCost {
  const min = (values: number[]): number => values.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
  switch (kind) {
    case "defend":
    case "stop":
      return { ap: 0, supplies: 0, fuel: 0 };
    case "move":
    case "attack":
    case "haul":
      return { ap: 1, supplies: 0, fuel: 0 };
    case "build":
      return { ap: 1, supplies: min(Object.values(cfg.buildCosts)), fuel: 0 };
    case "road":
      return { ap: 1, supplies: cfg.roadCost, fuel: 0 };
    case "repair":
      return { ap: 1, supplies: cfg.repairCost, fuel: 0 };
    case "spy":
      return { ap: 1, supplies: min([cfg.spy.costRecon, cfg.spy.costSabotage, cfg.spy.costInfiltrate]), fuel: 0 };
    case "produce":
      return {
        ap: 1,
        supplies: min(
          Object.entries(cfg.roles)
            .filter(([role]) => role !== "hq")
            .map(([, stats]) => stats.cost),
        ),
        fuel: 0,
      };
    case "research":
      return { ap: 1, supplies: min(Object.values(cfg.research).map((r) => r.supplies)), fuel: 0 };
    case "trade":
    case "diplomacy":
      return { ap: 0, supplies: 0, fuel: 0 };
  }
}

export { GROUP_KINDS };
