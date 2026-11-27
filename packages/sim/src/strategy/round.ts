import { resolveTurn } from "../resolve.ts";
import { blockingTerrain } from "../geom.ts";
import { MAX_VISION, TERRAIN_CELL, Terrain } from "../types.ts";
import type { Ev, Order, PlayerOrders, Point, State, Unit, UnitId } from "../types.ts";
import { makeUnit } from "./create.ts";
import type {
  Building,
  BuildingKind,
  CommandCost,
  HaulDropoff,
  HaulPauseReason,
  HaulRoute,
  MatchEvent,
  MatchRejection,
  MatchResult,
  MatchSide,
  MatchState,
  ResearchId,
  RoundOutcome,
  SideId,
  StrategicCommand,
  UnitRole,
  VictoryType,
} from "./types.ts";
import {
  buildingPlacementFree,
  clamp,
  coreState,
  dist2,
  findRoadRoute,
  freeDepositNear,
  freeSpotNear,
  hasActiveBuilding,
  isqrt,
  pointOfUnit,
  roleOf,
  sideOf,
  sortedSides,
  truceTurnsBetween,
  unitOf,
  visibleTo,
  within,
} from "./util.ts";
import { commandUnits, validatePlan } from "./validate.ts";
import { filterEventsFor } from "../fog.ts";

interface Accepted {
  side: SideId;
  index: number;
  command: StrategicCommand;
  cost: CommandCost;
}

const buildingMaxHp = (match: MatchState, kind: BuildingKind): number => match.config.buildings[kind].hp;

/**
 * Одновременное исполнение раунда: проверка планов, стратегические способности, подготовка
 * рейсов сборщиков по дорожной сети, бой и движение ядра, один upkeep, доставка грузов, проверка победы.
 * Возвращает НОВЫЙ матч; вход не меняется.
 */
export function resolveRound(match: MatchState, plans: readonly { side: SideId; commands: StrategicCommand[] }[]): RoundOutcome {
  if (match.result) {
    const rejections: MatchRejection[] = [];
    for (const plan of plans) {
      plan.commands.forEach((command, index) => rejections.push({ side: plan.side, index, command, reason: "match-over" }));
    }
    return { match, tactical: [], events: [], rejections };
  }

  const next = structuredClone(match);
  next.pacts = next.pacts ? next.pacts.map((p) => ({ ...p, sides: [p.sides[0], p.sides[1]] as [SideId, SideId] })) : [];
  const cfg = next.config;
  const executedTurn = match.turn;
  const events: MatchEvent[] = [];
  const rejections: MatchRejection[] = [];

  // ---- Сбор планов по сторонам: одинаковые side склеиваются, порядок команд сохраняется -------------
  const bySide = new Map<SideId, StrategicCommand[]>();
  for (const plan of plans) {
    if (!sideOf(next, plan.side)) {
      plan.commands.forEach((command, index) => rejections.push({ side: plan.side, index, command, reason: "bad-side" }));
      continue;
    }
    const list = bySide.get(plan.side);
    if (list) list.push(...plan.commands);
    else bySide.set(plan.side, [...plan.commands]);
  }

  const accepted: Accepted[] = [];
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const commands = bySide.get(side) ?? [];
    const checks = validatePlan(next, side, commands);
    for (const check of checks) {
      const command = commands[check.index]!;
      if (check.ok) accepted.push({ side, index: check.index, command, cost: check.cost });
      else rejections.push({ side, index: check.index, command, reason: check.reason! });
    }
  }

  // ---- Стратегические способности до боя: дорога должна успеть повлиять на движение и рейсы ---------
  const acceptedUnits = new Set<UnitId>();
  const haulAssignedThisTurn = new Set<UnitId>();
  const defenders = new Set<UnitId>();
  const attacks: { side: SideId; units: UnitId[]; at: Point }[] = [];
  const pendingTrades: { side: SideId; cmd: Extract<StrategicCommand, { kind: "trade" }> }[] = [];
  const pendingDiplomacy: { side: SideId; cmd: Extract<StrategicCommand, { kind: "diplomacy" }> }[] = [];
  const skipped = new Set<Accepted>();
  for (const a of accepted) {
    const cmd = a.command;
    if (cmd.kind === "build") {
      const isExtractor = cmd.building === "extractor";
      if (!buildingPlacementFree(next, cmd.at, isExtractor, cmd.unit) || (isExtractor && !freeDepositNear(next, cmd.at))) {
        rejections.push({ side: a.side, index: a.index, command: cmd, reason: isExtractor && !freeDepositNear(next, cmd.at) ? "no-deposit" : "occupied" });
        skipped.add(a);
        continue;
      }
    }
    const isHqAdmin = cmd.kind === "produce" || cmd.kind === "research" || cmd.kind === "trade" || cmd.kind === "diplomacy";
    if (!isHqAdmin) {
      for (const id of commandUnits(cmd)) {
        acceptedUnits.add(id);
        clearRoute(next, id);
        if (cmd.kind !== "haul") clearHaul(next, id);
      }
    }
    switch (cmd.kind) {
      case "build":
        applyBuild(next, a.side, cmd.unit, cmd.building, cmd.at, events);
        break;
      case "road":
        applyRoad(next, a.side, cmd.path, events);
        break;
      case "haul":
        if (applyHaul(next, a.side, cmd.unit, cmd.extractor, cmd.dropoff, events)) {
          haulAssignedThisTurn.add(cmd.unit);
        }
        break;
      case "repair":
        applyRepair(next, a.side, cmd.unit, cmd.target, events);
        break;
      case "spy":
        applySpy(next, a.side, cmd.unit, cmd.op, cmd.at, cmd.building, events);
        break;
      case "produce":
        applyProduce(next, a.side, cmd.role, events);
        break;
      case "research":
        applyResearch(next, a.side, cmd.id, events);
        break;
      case "trade":
        pendingTrades.push({ side: a.side, cmd });
        break;
      case "diplomacy":
        pendingDiplomacy.push({ side: a.side, cmd });
        break;
      case "move": {
        const group = cmd.units.map((id) => unitOf(next, id)!).filter(Boolean);
        let sx = 0;
        let sy = 0;
        for (const u of group) {
          sx += u.x;
          sy += u.y;
        }
        const cx = Math.trunc(sx / group.length);
        const cy = Math.trunc(sy / group.length);
        for (const u of group) {
          const waypoints = cmd.path.map<Point>((p) => [
            clamp(p[0] + (u.x - cx), 0, next.w),
            clamp(p[1] + (u.y - cy), 0, next.h),
          ]);
          next.routes.push({ unit: u.id, waypoints });
        }
        break;
      }
      case "attack":
        attacks.push({ side: a.side, units: [...cmd.units], at: cmd.at });
        break;
      case "defend":
        for (const id of cmd.units) defenders.add(id);
        break;
      case "stop":
        break;
    }
  }

  // ---- Списание ресурсов за принятые команды: отказ ничего не стоил (торговля списывает при принятии) -
  for (const me of next.sides) {
    let spendSup = 0;
    let spendFuel = 0;
    for (const a of accepted) {
      if (a.side === me.id && !skipped.has(a) && a.command.kind !== "trade") {
        spendSup += a.cost.supplies;
        spendFuel += a.cost.fuel ?? 0;
      }
    }
    me.supplies = Math.max(0, me.supplies - spendSup);
    me.fuel = Math.max(0, me.fuel - spendFuel);
  }

  // ---- Дипломатия и торговля между сторонами --------------------------------------------------------
  resolveDiplomacyAndTrade(next, pendingDiplomacy, pendingTrades, attacks, events);

  // ---- Подготовка повторяемых рейсов сборщиков до движения ядра -------------------------------------
  const haulOrdersBySide = prepareHaulsForMovement(next, acceptedUnits, haulAssignedThisTurn);

  // ---- Приказы ядру: явные команды + продолжение маршрутов + активные рейсы сборщиков --------------
  const coreOrders: PlayerOrders[] = [];
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const orders: Order[] = [];
    for (const a of accepted) {
      if (a.side !== side) continue;
      if (a.command.kind === "move") orders.push({ kind: "move", units: [...a.command.units], path: [...a.command.path] });
      else if (a.command.kind === "attack") orders.push({ kind: "attack", units: [...a.command.units], at: a.command.at });
      else if (a.command.kind === "defend") orders.push({ kind: "defend", units: [...a.command.units] });
    }
    for (const route of [...next.routes].sort((x, y) => x.unit - y.unit)) {
      const u = unitOf(next, route.unit);
      if (!u || u.owner !== side || acceptedUnits.has(route.unit) || route.waypoints.length === 0) continue;
      orders.push({ kind: "move", units: [route.unit], path: [...route.waypoints] });
    }
    for (const ho of haulOrdersBySide.get(side) ?? []) {
      orders.push(ho);
    }
    coreOrders.push({ player: side, orders });
  }

  // ---- Бой и движение ядра --------------------------------------------------------------------------
  const preState: State = coreState(next);
  const hqPos = new Map<SideId, Point>();
  for (const u of next.units) {
    if (next.roles[u.id] === "hq") hqPos.set(u.owner, [u.x, u.y]);
  }
  const startPos = new Map<UnitId, Point>(next.units.map((u) => [u.id, [u.x, u.y] as Point]));
  const result = resolveTurn(preState, coreOrders, cfg.resolve);
  next.units = result.state.units;
  next.turn = executedTurn + 1;
  const tactical: Ev[] = [...result.events];

  for (const rej of result.rejected) {
    const found = accepted.find(
      (a) =>
        a.side === rej.player &&
        a.command.kind !== "build" &&
        a.command.kind !== "road" &&
        a.command.kind !== "haul" &&
        a.command.kind !== "repair" &&
        a.command.kind !== "spy" &&
        a.command.kind !== "produce" &&
        a.command.kind !== "research" &&
        a.command.kind !== "trade" &&
        a.command.kind !== "diplomacy" &&
        [...commandUnits(a.command)].sort((x, y) => x - y).join(",") === [...rej.units].sort((x, y) => x - y).join(","),
    );
    rejections.push({
      side: rej.player,
      index: found?.index ?? -1,
      command: found?.command ?? { kind: "defend", units: [...rej.units] },
      reason: rej.reason,
    });
  }

  // ---- Реакционный огонь обороны (opt-in) ------------------------------------------------------------
  if (cfg.reaction.enabled && defenders.size > 0) {
    applyReactions(next, [...defenders].sort((a, b) => a - b), startPos, tactical);
  }

  // ---- Осада зданий и перерезание пустых дорог залпом по точке ---------------------------------------
  const hitByAttacker = new Set<UnitId>();
  const preOwners = new Map<UnitId, SideId>(preState.units.map((u) => [u.id, u.owner]));
  for (const e of tactical) {
    if (e.t === "attack") {
      hitByAttacker.add(e.attacker);
      const aSide = preOwners.get(e.attacker);
      const tSide = preOwners.get(e.target);
      if (aSide !== undefined && tSide !== undefined && aSide !== tSide && truceTurnsBetween(next, aSide, tSide) > 0) {
        breakTruce(next, aSide, tSide, events);
      }
    }
  }
  for (const atk of attacks) {
    const damage = atk.units.reduce((sum, id) => sum + (unitOf(next, id)?.dmg ?? 0), 0);
    if (damage <= 0) continue;
    const aoe = Math.max(0, ...atk.units.map((id) => unitOf(next, id)?.aoe ?? 0));
    const reach = cfg.buildingRadius + aoe;
    let hitBuilding = false;
    for (const b of [...next.buildings].sort((x, y) => x.id - y.id)) {
      if (b.owner === atk.side) continue;
      if (!visibleTo(next, atk.side, b.x, b.y)) continue;
      if (!within(atk.at, [b.x, b.y], reach)) continue;
      hitBuilding = true;
      b.hp -= damage;
      if (b.hp <= 0) {
        events.push({ t: "build-destroyed", side: b.owner, building: b.id, kind: b.kind, at: [b.x, b.y] });
        next.buildings = next.buildings.filter((x) => x.id !== b.id);
      } else {
        events.push({ t: "build-damaged", side: b.owner, building: b.id, hp: b.hp, at: [b.x, b.y] });
      }
    }
    // Если залп пришёлся по пустой клетке дороги (без попаданий по юнитам и зданиям), дорога перерезается.
    const hitUnit = atk.units.some((id) => hitByAttacker.has(id));
    if (!hitBuilding && !hitUnit) {
      const cx = clamp(Math.floor(atk.at[0] / TERRAIN_CELL), 0, next.tw - 1);
      const cy = clamp(Math.floor(atk.at[1] / TERRAIN_CELL), 0, next.th - 1);
      const idx = cy * next.tw + cx;
      if (next.terrain[idx] === Terrain.Road) {
        const cellX = (cx + 0.5) * TERRAIN_CELL;
        const cellY = (cy + 0.5) * TERRAIN_CELL;
        const friendlyHere = next.units.some((u) => u.owner === atk.side && within([u.x, u.y], [cellX, cellY], 160));
        if (!friendlyHere) {
          const restored = next.relief?.[idx];
          next.terrain[idx] = restored !== undefined && restored !== Terrain.Road ? restored : Terrain.Plain;
          events.push({ t: "road-damaged", side: atk.side, at: [Math.round(cellX), Math.round(cellY)], cells: 1 });
        }
      }
    }
  }

  // ---- Маршруты: снять пройденные точки, не пропуская сегменты ---------------------------------------
  const trimmed: typeof next.routes = [];
  for (const route of next.routes) {
    const start = startPos.get(route.unit);
    const u = unitOf(next, route.unit);
    if (!start || !u) continue;
    const left = trimRoute(start, [u.x, u.y], route.waypoints, cfg.routeCorridor);
    if (left.length > 0) trimmed.push({ unit: route.unit, waypoints: left });
  }
  next.routes = trimmed;

  // Убираем метаданные погибших юнитов и их рейсы.
  for (const key of Object.keys(next.roles)) {
    const id = Number(key);
    if (!unitOf(next, id)) delete next.roles[id];
  }
  next.hauls = next.hauls.filter((h) => unitOf(next, h.unit) !== undefined);

  // ---- Upkeep ---------------------------------------------------------------------------------------
  // 1) Штабы: уничтожение в бою и захват присутствием.
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (me.eliminated) continue;
    const hq = next.units.find((u) => u.owner === side && next.roles[u.id] === "hq");
    if (!hq) eliminate(next, side, "hq-destroyed", hqPos.get(side) ?? [next.w / 2, next.h / 2], events);
  }
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (me.eliminated) continue;
    const hq = next.units.find((u) => u.owner === side && next.roles[u.id] === "hq");
    if (!hq) continue;
    const enemies = next.units.filter((u) => u.owner !== side && within([hq.x, hq.y], pointOfUnit(u), cfg.capture.hqRadius));
    const owners = next.units.filter(
      (u) => u.id !== hq.id && u.owner === side && within([hq.x, hq.y], pointOfUnit(u), cfg.capture.hqRadius),
    );
    if (enemies.length > 0 && owners.length === 0) {
      const by = strongestSide(enemies);
      const existing = next.pressure.find((p) => p.unit === hq.id);
      if (existing && existing.side === by) existing.turns++;
      else {
        const rest = next.pressure.filter((p) => p.unit !== hq.id);
        rest.push({ unit: hq.id, side: by, turns: 1 });
        next.pressure = rest;
      }
      const pressure = next.pressure.find((p) => p.unit === hq.id)!;
      events.push({ t: "pressure", unit: hq.id, side, by, turns: pressure.turns, needed: cfg.capture.hqTurns, at: [hq.x, hq.y] });
      if (pressure.turns >= cfg.capture.hqTurns) {
        next.units = next.units.filter((u) => u.id !== hq.id);
        delete next.roles[hq.id];
        eliminate(next, side, "hq-captured", [hq.x, hq.y], events);
      }
    } else {
      next.pressure = next.pressure.filter((p) => p.unit !== hq.id);
    }
  }

  // 2) Территории / месторождения: большинство наземных юнитов в радиусе.
  for (const point of [...next.points].sort((a, b) => a.id - b.id)) {
    const counts = new Map<SideId, number>();
    for (const u of next.units) {
      if (sideOf(next, u.owner)?.eliminated) continue;
      if ((u.domain ?? "land") === "air") continue;
      if (!within([point.x, point.y], pointOfUnit(u), cfg.pointRadius)) continue;
      counts.set(u.owner, (counts.get(u.owner) ?? 0) + 1);
    }
    let bestSide: SideId | -1 = point.owner;
    let best = 0;
    let tied = false;
    for (const [side, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
      if (count > best) {
        best = count;
        bestSide = side;
        tied = false;
      } else if (count === best) {
        tied = true;
      }
    }
    let newOwner = tied ? point.owner : bestSide;
    if (point.owner !== -1 && sideOf(next, point.owner)?.eliminated) newOwner = -1;
    if (best === 0 && !cfg.extractionEconomy) newOwner = -1;
    if (newOwner !== point.owner) {
      events.push({ t: "control", point: point.id, side: newOwner, previous: point.owner, at: [point.x, point.y] });
      point.owner = newOwner;
    }
  }

  // 3) Оспаривание зданий присутствием.
  for (const b of [...next.buildings].sort((x, y) => x.id - y.id)) {
    if (b.owner < 0 || sideOf(next, b.owner)?.eliminated) continue;
    const enemies = next.units.filter(
      (u) => u.owner !== b.owner && (u.domain ?? "land") !== "air" && within([b.x, b.y], pointOfUnit(u), cfg.capture.buildingRadius),
    );
    const owners = next.units.filter(
      (u) => u.owner === b.owner && (u.domain ?? "land") !== "air" && within([b.x, b.y], pointOfUnit(u), cfg.capture.buildingRadius),
    );
    if (enemies.length > 0 && owners.length === 0) {
      const by = strongestSide(enemies);
      if (b.contest && b.contest.side === by) b.contest.turns++;
      else b.contest = { side: by, turns: 1 };
      if (b.contest.turns >= cfg.capture.buildingTurns) {
        const from = b.owner;
        b.owner = by;
        b.progress = 0;
        b.sabotageTurns = 0;
        b.contest = null;
        b.active = false;
        b.disabled = "building";
        events.push({ t: "build-captured", side: by, building: b.id, from, at: [b.x, b.y] });
      }
    } else {
      b.contest = null;
    }
  }

  // 4) Стройка, саботаж, энергия.
  for (const b of [...next.buildings].sort((x, y) => x.id - y.id)) {
    if (b.sabotageTurns > 0) {
      b.sabotageTurns--;
    } else if (b.progress < b.buildTurns) {
      b.progress++;
      if (b.progress >= b.buildTurns) {
        events.push({ t: "build-done", side: b.owner, building: b.id, kind: b.kind, at: [b.x, b.y] });
      }
    }
  }
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    if (sideOf(next, side)!.eliminated) continue;
    const mine = next.buildings.filter((b) => b.owner === side);
    let capacity = 0;
    for (const b of mine) {
      if (b.kind === "power" && b.progress >= b.buildTurns && b.sabotageTurns === 0) capacity += cfg.buildings[b.kind].power;
    }
    const consumers = mine
      .filter((b) => b.kind !== "power" && b.progress >= b.buildTurns && b.sabotageTurns === 0 && cfg.buildings[b.kind].power > 0)
      .sort((a, b) => cfg.buildings[a.kind].priority - cfg.buildings[b.kind].priority || a.id - b.id);
    let demand = consumers.reduce((sum, b) => sum + cfg.buildings[b.kind].power, 0);
    const unpowered = new Set<number>();
    for (const b of consumers) {
      if (demand <= capacity) break;
      unpowered.add(b.id);
      demand -= cfg.buildings[b.kind].power;
    }
    const disabled: number[] = [];
    for (const b of mine) {
      if (b.progress < b.buildTurns) {
        b.active = false;
        b.disabled = "building";
      } else if (b.sabotageTurns > 0) {
        b.active = false;
        b.disabled = "sabotaged";
      } else if (b.kind !== "power" && unpowered.has(b.id)) {
        b.active = false;
        b.disabled = "unpowered";
        disabled.push(b.id);
      } else {
        b.active = true;
        b.disabled = null;
      }
    }
    if (disabled.length > 0) {
      events.push({
        t: "power",
        side,
        capacity,
        demand: demand + disabled.reduce((s, id) => s + cfg.buildings[next.buildings.find((b) => b.id === id)!.kind].power, 0),
        disabled,
      });
    }
  }

  // 5) Погрузка и доставка грузов сборщиками + обновление статуса рейсов.
  const delivered = resolveHaulsUpkeep(next, events);

  // 6) Доход и прогноз поступлений.
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (me.eliminated) {
      me.income = 0;
      me.fuelIncome = 0;
      me.expectedMaterials = 0;
      me.expectedFuel = 0;
      continue;
    }
    const del = delivered.get(side) ?? { materials: 0, fuel: 0 };
    if (cfg.extractionEconomy) {
      me.supplies += cfg.baseIncome;
      me.income = cfg.baseIncome + del.materials + del.fuel;
      me.fuelIncome = del.fuel;
      if (cfg.baseIncome > 0 || del.materials > 0 || del.fuel > 0) {
        events.push({ t: "income", side, amount: cfg.baseIncome + del.materials, ...(del.fuel > 0 ? { fuel: del.fuel } : {}) });
      }
    } else {
      let income = cfg.baseIncome;
      if (me.researched.includes("industry")) income += 2;
      for (const p of next.points) if (p.owner === side) income += p.income;
      for (const b of next.buildings) {
        if (b.owner === side && b.active) income += cfg.buildings[b.kind].income;
      }
      me.income = income + del.materials + del.fuel;
      me.fuelIncome = del.fuel;
      me.supplies += income;
      events.push({ t: "income", side, amount: income + del.materials, ...(del.fuel > 0 ? { fuel: del.fuel } : {}) });
    }
  }

  // Пересчитываем актуальный статус всех рейсов и прогноз поступления на начало нового раунда.
  refreshHaulsPreview(next);

  // 7) Исследования и их измеримые эффекты.
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (!me.research) continue;
    me.research.turnsLeft--;
    if (me.research.turnsLeft > 0) continue;
    const id = me.research.id;
    me.research = null;
    if (!me.researched.includes(id)) me.researched.push(id);
    if (id === "logistics") {
      for (const u of next.units) {
        if (u.owner === side && roleOf(next, u.id) !== "hq") u.speed += 10;
      }
    } else if (id === "warfare") {
      for (const u of next.units) {
        if (u.owner !== side) continue;
        if (u.dmg > 0) u.dmg += 10;
        u.vision = Math.min(MAX_VISION, u.vision + 150);
      }
    }
    events.push({ t: "research-done", side, id });
  }

  // 8) Очередь производства (у штаба, казармы, завода, аэродрома или верфи на воде).
  // При работающей Казарме пехота и основная линия производства продвигаются параллельно!
  const INFANTRY_ROLES = new Set<UnitRole>(["line", "scout", "spy"]);
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (me.eliminated || me.queue.length === 0) continue;
    const hasBarracks = hasActiveBuilding(next, side, "barracks");
    const activeIndices: number[] = [0];
    if (hasBarracks && me.queue.length > 1) {
      const headIsInfantry = INFANTRY_ROLES.has(me.queue[0]!.role);
      const parallelIdx = me.queue.findIndex(
        (item, idx) => idx > 0 && (headIsInfantry ? !INFANTRY_ROLES.has(item.role) : INFANTRY_ROLES.has(item.role)),
      );
      if (parallelIdx > 0) activeIndices.push(parallelIdx);
    }
    const doneIndices: number[] = [];
    for (const idx of activeIndices) {
      const item = me.queue[idx]!;
      item.turnsLeft--;
      if (item.turnsLeft > 0) continue;
      const stats = cfg.roles[item.role];
      const anchor = spawnAnchor(next, side, item.role);
      if (!anchor) continue;
      const spot = freeSpotNear(next, anchor[0], anchor[1], stats.radius, stats.domain);
      if (!spot) continue;
      const unit = makeUnit(next.nextUnitId++, side, item.role, spot[0], spot[1], cfg, me.researched);
      next.units.push(unit);
      next.roles[unit.id] = item.role;
      doneIndices.push(idx);
      events.push({ t: "unit-spawned", side, unit: unit.id, role: item.role, at: spot });
    }
    if (doneIndices.length > 0) {
      const doneSet = new Set(doneIndices);
      me.queue = me.queue.filter((_, idx) => !doneSet.has(idx));
    }
  }

  // 9) Пополнение в снабжении.
  for (const side of [...next.sideIds].sort((a, b) => a - b)) {
    const me = sideOf(next, side)!;
    if (me.eliminated) continue;
    for (const u of next.units) {
      if (u.owner !== side) continue;
      const role = roleOf(next, u.id)!;
      const max = cfg.roles[role].hp;
      if (u.hp >= max) continue;
      if (!inSupplyAt(next, side, [u.x, u.y])) continue;
      const amount = Math.min(cfg.replenishHp, max - u.hp);
      u.hp += amount;
      events.push({ t: "replenish", side, unit: u.id, amount, at: [u.x, u.y] });
    }
  }

  // 10) Экономическая и научная серии.
  const aliveSides = sortedSides(next).filter((s) => !s.eliminated);
  const econValue = (s: MatchSide): number =>
    cfg.extractionEconomy ? s.income + s.expectedMaterials + s.expectedFuel : s.income;
  const totalEcon = aliveSides.reduce((sum, s) => sum + econValue(s), 0);
  for (const me of aliveSides) {
    let maxRival = 0;
    for (const other of aliveSides) if (other.id !== me.id) maxRival = Math.max(maxRival, econValue(other));
    const mine = econValue(me);
    const dominant = totalEcon > 0 && mine * 100 >= cfg.victory.sharePercent * totalEcon && mine >= cfg.victory.gapRatio * maxRival;
    if (dominant) {
      if (!me.marketUnlocked) {
        me.dominanceStreak++;
        if (me.dominanceStreak >= cfg.victory.dominanceHold) {
          me.marketUnlocked = true;
          me.dominanceStreak = 0;
          events.push({ t: "market-unlocked", side: me.id });
        }
      } else {
        const market = next.buildings.some((b) => b.owner === me.id && b.kind === "market" && b.active && b.progress >= b.buildTurns);
        if (market) {
          me.marketHold++;
          events.push({ t: "hold", side: me.id, victory: "economic", counter: me.marketHold, needed: cfg.victory.marketHold });
        } else {
          me.marketHold = 0;
        }
      }
    } else {
      if (!me.marketUnlocked) me.dominanceStreak = 0;
      me.marketHold = 0;
    }
    const labs = next.buildings.filter((b) => b.owner === me.id && b.kind === "lab" && b.active).length;
    if (labs >= cfg.victory.scienceLabs) {
      me.scienceHold++;
      events.push({ t: "hold", side: me.id, victory: "scientific", counter: me.scienceHold, needed: cfg.victory.scienceHold });
    } else {
      me.scienceHold = 0;
    }
  }

  // 11) Проверка победы: военная → научная → экономика → очки.
  const result2 = checkVictory(next, executedTurn);
  if (result2) {
    next.result = result2;
    events.push({ t: "victory", result: result2 });
  }

  // 12) Новый бюджет ОД.
  for (const me of next.sides) me.ap = cfg.apPerRound;

  // 13) Отфильтрованные логи для проекций.
  refreshRoadMemory(next);
  next.lastTactical = {};
  next.lastEvents = {};
  for (const side of next.sideIds) {
    next.lastTactical[side] = filterTactical(next, preState, side, tactical);
    next.lastEvents[side] = events.filter((e) => strategicVisible(next, side, e));
  }

  // 14) Эффекты шпиона и перемирия теряют единицу длительности после раунда.
  for (const me of next.sides) {
    for (const e of me.effects.recon) e.turnsLeft--;
    me.effects.recon = me.effects.recon.filter((e) => e.turnsLeft > 0);
    for (const e of me.effects.intel) e.turnsLeft--;
    me.effects.intel = me.effects.intel.filter((e) => e.turnsLeft > 0);
  }
  if (next.pacts && next.pacts.length > 0) {
    for (const p of next.pacts) p.turnsLeft--;
    next.pacts = next.pacts.filter((p) => p.turnsLeft > 0);
  }

  return { match: next, tactical, events, rejections };
}

// ---------------------------------------------------------------------------------------------------------
// Рейсы доставки сборщиков
// ---------------------------------------------------------------------------------------------------------

function clearHaul(match: MatchState, unit: UnitId): void {
  match.hauls = match.hauls.filter((h) => h.unit !== unit);
}

function dropoffPosition(match: MatchState, side: SideId, kind: "hq" | "building", id: number): { at: Point; active: boolean } | null {
  if (kind === "hq") {
    const hq = unitOf(match, id);
    if (!hq || hq.owner !== side || roleOf(match, hq.id) !== "hq") return null;
    return { at: [hq.x, hq.y], active: true };
  }
  const b = match.buildings.find((x) => x.id === id);
  if (!b || b.owner !== side || b.kind !== "depot") return null;
  return { at: [b.x, b.y], active: b.active };
}

function chooseDropoff(match: MatchState, side: SideId, from: Point, requested?: HaulDropoff): { kind: "hq" | "building"; id: number } | null {
  if (requested) {
    const pos = dropoffPosition(match, side, requested.kind, requested.id);
    return pos ? { kind: requested.kind, id: requested.id } : null;
  }
  const candidates: { kind: "hq" | "building"; id: number; at: Point; active: boolean }[] = [];
  for (const b of match.buildings) {
    if (b.owner === side && b.kind === "depot") candidates.push({ kind: "building", id: b.id, at: [b.x, b.y], active: b.active });
  }
  for (const u of match.units) {
    if (u.owner === side && roleOf(match, u.id) === "hq") candidates.push({ kind: "hq", id: u.id, at: [u.x, u.y], active: true });
  }
  if (candidates.length === 0) return null;
  // Сначала активные с готовой дорожной связью, затем ближайшие.
  candidates.sort((a, b) => {
    const ac = a.active && findRoadRoute(match, side, from, a.at).connected ? 0 : a.active ? 1 : 2;
    const bc = b.active && findRoadRoute(match, side, from, b.at).connected ? 0 : b.active ? 1 : 2;
    if (ac !== bc) return ac - bc;
    return dist2(from[0], from[1], a.at[0], a.at[1]) - dist2(from[0], from[1], b.at[0], b.at[1]) || a.id - b.id;
  });
  return { kind: candidates[0]!.kind, id: candidates[0]!.id };
}

function applyHaul(
  match: MatchState,
  side: SideId,
  unit: UnitId,
  extractorId: number,
  dropoff: HaulDropoff | undefined,
  events: MatchEvent[],
): boolean {
  const ext = match.buildings.find((b) => b.id === extractorId && b.owner === side && b.kind === "extractor");
  if (!ext) return false;
  const chosen = chooseDropoff(match, side, [ext.x, ext.y], dropoff);
  if (!chosen) return false;
  const deposit = ext.depositId !== undefined ? match.points.find((p) => p.id === ext.depositId) : undefined;
  const resource = deposit?.resource ?? "materials";
  const prev = match.hauls.find((h) => h.unit === unit);
  const keepCargo = prev && prev.resource === resource && prev.carrying > 0;
  clearHaul(match, unit);
  match.hauls.push({
    unit,
    extractorId: ext.id,
    dropoffKind: chosen.kind,
    dropoffId: chosen.id,
    resource,
    phase: keepCargo ? "to-dropoff" : "to-extractor",
    carrying: keepCargo ? prev!.carrying : 0,
    status: "active",
    pauseReason: null,
    roadPath: [],
  });
  events.push({
    t: "haul-assigned",
    side,
    unit,
    extractor: ext.id,
    dropoffKind: chosen.kind,
    dropoffId: chosen.id,
    resource,
  });
  return true;
}

function evaluateHaulLink(match: MatchState, side: SideId, haul: HaulRoute): {
  ok: boolean;
  reason: HaulPauseReason | null;
  extractorAt?: Point;
  dropoffAt?: Point;
  roadPath: Point[];
} {
  const ext = match.buildings.find((b) => b.id === haul.extractorId);
  if (!ext || ext.owner !== side || ext.kind !== "extractor" || !ext.active) {
    return { ok: false, reason: "extractor-inactive", roadPath: [] };
  }
  const drop = dropoffPosition(match, side, haul.dropoffKind, haul.dropoffId);
  if (!drop || !drop.active) {
    return { ok: false, reason: "dropoff-inactive", extractorAt: [ext.x, ext.y], roadPath: [] };
  }
  const route = findRoadRoute(match, side, [ext.x, ext.y], drop.at);
  if (!route.connected) {
    return {
      ok: false,
      reason: route.blockedByEnemy ? "road-blocked" : "no-road",
      extractorAt: [ext.x, ext.y],
      dropoffAt: drop.at,
      roadPath: route.path,
    };
  }
  return { ok: true, reason: null, extractorAt: [ext.x, ext.y], dropoffAt: drop.at, roadPath: route.path };
}

function prepareHaulsForMovement(
  match: MatchState,
  acceptedUnits: ReadonlySet<UnitId>,
  haulAssignedThisTurn: ReadonlySet<UnitId>,
): Map<SideId, Order[]> {
  const bySide = new Map<SideId, Order[]>();
  for (const haul of [...match.hauls].sort((a, b) => a.unit - b.unit)) {
    const u = unitOf(match, haul.unit);
    if (!u || sideOf(match, u.owner)?.eliminated) continue;
    if (acceptedUnits.has(haul.unit) && !haulAssignedThisTurn.has(haul.unit)) continue;
    const link = evaluateHaulLink(match, u.owner, haul);
    if (!link.ok || !link.extractorAt || !link.dropoffAt) {
      haul.status = "paused";
      haul.pauseReason = link.reason;
      haul.roadPath = link.roadPath;
      continue;
    }
    haul.status = "active";
    haul.pauseReason = null;
    haul.roadPath = link.roadPath;

    const target = haul.phase === "to-extractor" ? link.extractorAt : link.dropoffAt;
    if (within([u.x, u.y], target, match.config.haulLoadRange - 60)) continue;
    const leg = findRoadRoute(match, u.owner, [u.x, u.y], target);
    const waypoints: Point[] = leg.connected && leg.path.length > 0
      ? leg.path
      : haul.phase === "to-extractor"
        ? [...link.roadPath].reverse()
        : [...link.roadPath];
    if (waypoints.length === 0) waypoints.push(target);
    const list = bySide.get(u.owner) ?? [];
    list.push({ kind: "move", units: [u.id], path: waypoints });
    bySide.set(u.owner, list);
  }
  return bySide;
}

function resolveHaulsUpkeep(match: MatchState, events: MatchEvent[]): Map<SideId, { materials: number; fuel: number }> {
  const delivered = new Map<SideId, { materials: number; fuel: number }>();
  const cfg = match.config;
  for (const haul of [...match.hauls].sort((a, b) => a.unit - b.unit)) {
    const u = unitOf(match, haul.unit);
    if (!u) continue;
    const me = sideOf(match, u.owner);
    if (!me || me.eliminated) continue;

    const link = evaluateHaulLink(match, u.owner, haul);
    if (!link.ok || !link.extractorAt || !link.dropoffAt) {
      haul.status = "paused";
      haul.pauseReason = link.reason;
      haul.roadPath = link.roadPath;
      events.push({ t: "haul-paused", side: u.owner, unit: u.id, resource: haul.resource, reason: link.reason!, at: [u.x, u.y] });
      continue;
    }
    haul.status = "active";
    haul.pauseReason = null;
    haul.roadPath = link.roadPath;

    if (haul.phase === "to-extractor" && within([u.x, u.y], link.extractorAt, cfg.haulLoadRange)) {
      const ext = match.buildings.find((b) => b.id === haul.extractorId);
      const deposit = ext?.depositId !== undefined ? match.points.find((p) => p.id === ext.depositId) : undefined;
      const baseYield = deposit?.yield ?? (haul.resource === "fuel" ? cfg.fuelYield : cfg.materialsYield);
      const bonus = me.researched.includes("industry") ? 2 : 0;
      haul.carrying = baseYield + bonus;
      haul.phase = "to-dropoff";
      events.push({
        t: "haul-loaded",
        side: u.owner,
        unit: u.id,
        extractor: haul.extractorId,
        resource: haul.resource,
        amount: haul.carrying,
        at: [u.x, u.y],
      });
    } else if (haul.phase === "to-dropoff" && haul.carrying > 0 && within([u.x, u.y], link.dropoffAt, cfg.haulLoadRange + 80)) {
      const amt = haul.carrying;
      if (haul.resource === "fuel") me.fuel += amt;
      else me.supplies += amt;
      const cur = delivered.get(u.owner) ?? { materials: 0, fuel: 0 };
      if (haul.resource === "fuel") cur.fuel += amt;
      else cur.materials += amt;
      delivered.set(u.owner, cur);
      haul.carrying = 0;
      haul.phase = "to-extractor";
      events.push({
        t: "haul-delivered",
        side: u.owner,
        unit: u.id,
        resource: haul.resource,
        amount: amt,
        at: [u.x, u.y],
      });
    }
  }
  return delivered;
}

function refreshHaulsPreview(match: MatchState): void {
  const cfg = match.config;
  for (const me of match.sides) {
    me.expectedMaterials = 0;
    me.expectedFuel = 0;
  }
  for (const haul of match.hauls) {
    const u = unitOf(match, haul.unit);
    if (!u) continue;
    const me = sideOf(match, u.owner);
    if (!me || me.eliminated) continue;
    const link = evaluateHaulLink(match, u.owner, haul);
    if (!link.ok) {
      haul.status = "paused";
      haul.pauseReason = link.reason;
      haul.roadPath = link.roadPath;
      continue;
    }
    haul.status = "active";
    haul.pauseReason = null;
    haul.roadPath = link.roadPath;
    const ext = match.buildings.find((b) => b.id === haul.extractorId);
    const deposit = ext?.depositId !== undefined ? match.points.find((p) => p.id === ext.depositId) : undefined;
    const baseYield = deposit?.yield ?? (haul.resource === "fuel" ? cfg.fuelYield : cfg.materialsYield);
    const amt = haul.carrying > 0 ? haul.carrying : baseYield + (me.researched.includes("industry") ? 2 : 0);
    if (haul.resource === "fuel") me.expectedFuel += amt;
    else me.expectedMaterials += amt;
  }
}

function spawnAnchor(match: MatchState, side: SideId, role: UnitRole): Point | null {
  const req = match.config.roles[role].requiresBuilding;
  if (req) {
    const facility = match.buildings.find((b) => b.owner === side && b.kind === req && b.active);
    if (facility) return [facility.x, facility.y];
  }
  if (role === "line" || role === "scout" || role === "spy") {
    const barracks = match.buildings.find((b) => b.owner === side && b.kind === "barracks" && b.active);
    if (barracks) return [barracks.x, barracks.y];
  }
  const hq = match.units.find((u) => u.owner === side && match.roles[u.id] === "hq");
  return hq ? [hq.x, hq.y] : null;
}

function breakTruce(match: MatchState, side: SideId, target: SideId, events: MatchEvent[]): void {
  const lo = Math.min(side, target);
  const hi = Math.max(side, target);
  const before = (match.pacts ?? []).length;
  match.pacts = (match.pacts ?? []).filter((p) => !(p.sides[0] === lo && p.sides[1] === hi));
  if (match.pacts.length < before) {
    events.push({ t: "diplomacy", side, target, action: "war", accepted: true });
  }
}

function resolveDiplomacyAndTrade(
  match: MatchState,
  diplomacyList: readonly { side: SideId; cmd: Extract<StrategicCommand, { kind: "diplomacy" }> }[],
  tradeList: readonly { side: SideId; cmd: Extract<StrategicCommand, { kind: "trade" }> }[],
  attacks: readonly { side: SideId; units: UnitId[]; at: Point }[],
  events: MatchEvent[],
): void {
  const attackingSides = new Set<SideId>(attacks.map((a) => a.side));
  match.pacts = match.pacts ?? [];

  for (const item of diplomacyList) {
    const { side, cmd } = item;
    const other = sideOf(match, cmd.target);
    if (!other || other.eliminated) continue;
    if (cmd.action === "war") {
      breakTruce(match, side, cmd.target, events);
      continue;
    }
    if (truceTurnsBetween(match, side, cmd.target) > 0) continue;
    const myScore = scoreOf(match, side);
    const otherScore = scoreOf(match, cmd.target);
    // Перемирие принимается, если нет взаимного удара в этот ход и соперник не подавляюще сильнее.
    const mutualHostile = attackingSides.has(side) && attackingSides.has(cmd.target);
    const accepted = !mutualHostile && otherScore <= myScore * 2 + 10;
    if (accepted) {
      const lo = Math.min(side, cmd.target);
      const hi = Math.max(side, cmd.target);
      const turns = 5;
      match.pacts.push({ sides: [lo, hi], status: "truce", turnsLeft: turns });
      events.push({ t: "diplomacy", side, target: cmd.target, action: "truce", accepted: true, turns });
    } else {
      events.push({ t: "diplomacy", side, target: cmd.target, action: "truce", accepted: false });
    }
  }

  for (const item of tradeList) {
    const { side, cmd } = item;
    const sender = sideOf(match, side);
    const partner = sideOf(match, cmd.target);
    if (!sender || !partner || sender.eliminated || partner.eliminated) continue;
    const senderStock = cmd.giveResource === "fuel" ? sender.fuel : sender.supplies;
    const partnerStock = cmd.wantResource === "fuel" ? partner.fuel : partner.supplies;
    const inTruce = truceTurnsBetween(match, side, cmd.target) > 0;
    if (senderStock < cmd.giveAmount) {
      events.push({ t: "trade", side, target: cmd.target, giveResource: cmd.giveResource, giveAmount: cmd.giveAmount, wantResource: cmd.wantResource, wantAmount: cmd.wantAmount, accepted: false, reason: "не хватает своих ресурсов" });
      continue;
    }
    const minReserve = inTruce ? 0 : 2;
    if (partnerStock < cmd.wantAmount + minReserve) {
      events.push({ t: "trade", side, target: cmd.target, giveResource: cmd.giveResource, giveAmount: cmd.giveAmount, wantResource: cmd.wantResource, wantAmount: cmd.wantAmount, accepted: false, reason: "у партнёра не хватает ресурса" });
      continue;
    }
    // Курс честный (отдаём не меньше 75% от запрашиваемого, при перемирии — от 65%).
    const fair = inTruce ? cmd.giveAmount * 20 >= cmd.wantAmount * 13 : cmd.giveAmount * 4 >= cmd.wantAmount * 3;
    if (!fair) {
      events.push({ t: "trade", side, target: cmd.target, giveResource: cmd.giveResource, giveAmount: cmd.giveAmount, wantResource: cmd.wantResource, wantAmount: cmd.wantAmount, accepted: false, reason: "невыгодный курс обмена" });
      continue;
    }
    if (cmd.giveResource === "fuel") {
      sender.fuel -= cmd.giveAmount;
      partner.fuel += cmd.giveAmount;
    } else {
      sender.supplies -= cmd.giveAmount;
      partner.supplies += cmd.giveAmount;
    }
    if (cmd.wantResource === "fuel") {
      partner.fuel -= cmd.wantAmount;
      sender.fuel += cmd.wantAmount;
    } else {
      partner.supplies -= cmd.wantAmount;
      sender.supplies += cmd.wantAmount;
    }
    events.push({
      t: "trade",
      side,
      target: cmd.target,
      giveResource: cmd.giveResource,
      giveAmount: cmd.giveAmount,
      wantResource: cmd.wantResource,
      wantAmount: cmd.wantAmount,
      accepted: true,
    });
  }
}

// ---------------------------------------------------------------------------------------------------------
// Способности
// ---------------------------------------------------------------------------------------------------------

function clearRoute(match: MatchState, unit: UnitId): void {
  match.routes = match.routes.filter((r) => r.unit !== unit);
}

function applyBuild(match: MatchState, side: SideId, unit: UnitId, kind: BuildingKind, at: Point, events: MatchEvent[]): void {
  const cfg = match.config;
  const deposit = kind === "extractor" ? freeDepositNear(match, at) : null;
  const b: Building = {
    id: match.nextBuildingId++,
    owner: side,
    kind,
    x: at[0],
    y: at[1],
    hp: buildingMaxHp(match, kind),
    maxHp: buildingMaxHp(match, kind),
    progress: 0,
    buildTurns: cfg.buildings[kind].buildTurns,
    sabotageTurns: 0,
    active: false,
    disabled: "building",
    contest: null,
    ...(deposit ? { depositId: deposit.id } : {}),
  };
  match.buildings.push(b);
  // Если инженер-строитель стоял прямо на площадке, он мягко отступает к её краю.
  const builder = unitOf(match, unit);
  if (builder && dist2(builder.x, builder.y, b.x, b.y) < (builder.radius + cfg.buildingRadius) ** 2) {
    const spot = freeSpotNear(match, b.x, b.y, builder.radius, builder.domain ?? "land");
    if (spot) {
      builder.x = spot[0];
      builder.y = spot[1];
    }
  }
  events.push({ t: "build-start", side, building: b.id, kind, at: [b.x, b.y] });
}

function applyRoad(match: MatchState, side: SideId, path: readonly Point[], events: MatchEvent[]): void {
  const built: number[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const builtBeforeSegment = built.length;
    const a = path[i]!;
    const b = path[i + 1]!;
    const len = isqrt(dist2(a[0], a[1], b[0], b[1]));
    const steps = Math.max(1, Math.ceil(len / (TERRAIN_CELL / 2)));
    let prevCell: [number, number] | null = null;
    for (let s = 0; s <= steps; s++) {
      const x = a[0] + Math.trunc(((b[0] - a[0]) * s) / steps);
      const y = a[1] + Math.trunc(((b[1] - a[1]) * s) / steps);
      const cx = clamp(Math.floor(x / TERRAIN_CELL), 0, match.tw - 1);
      const cy = clamp(Math.floor(y / TERRAIN_CELL), 0, match.th - 1);
      if (prevCell && prevCell[0] !== cx && prevCell[1] !== cy) {
        const join: [number, number] = (cx + cy) % 2 === 0 ? [cx, prevCell[1]] : [prevCell[0], cy];
        const cell = setRoad(match, join[0], join[1]);
        if (cell >= 0) built.push(cell);
      }
      const cell = setRoad(match, cx, cy);
      if (cell >= 0) built.push(cell);
      prevCell = [cx, cy];
    }
    events.push({ t: "road", side, from: [a[0], a[1]], to: [b[0], b[1]], cells: built.length - builtBeforeSegment });
  }
  rememberRoads(match, side, built);
}

/** Возвращает индекс построенной клетки или -1, если клетка уже была дорогой/стеной. */
function setRoad(match: MatchState, cx: number, cy: number): number {
  if (cx < 0 || cy < 0 || cx >= match.tw || cy >= match.th) return -1;
  const index = cy * match.tw + cx;
  if (blockingTerrain(match.terrain[index]) || match.terrain[index] === Terrain.Road) return -1;
  match.terrain[index] = Terrain.Road;
  return index;
}

function rememberRoads(match: MatchState, builder: SideId, cells: readonly number[]): void {
  if (cells.length === 0) return;
  for (const side of match.sideIds) {
    const known = match.roadMemory[side] ?? (match.roadMemory[side] = []);
    for (const index of cells) {
      if (known.includes(index)) continue;
      if (side === builder) {
        known.push(index);
        continue;
      }
      const cx = index % match.tw;
      const cy = Math.floor(index / match.tw);
      if (visibleTo(match, side, (cx + 0.5) * TERRAIN_CELL, (cy + 0.5) * TERRAIN_CELL)) known.push(index);
    }
  }
}

function refreshRoadMemory(match: MatchState): void {
  for (const side of match.sideIds) {
    const known = (match.roadMemory[side] ?? []).filter((index) => {
      if (match.terrain[index] === Terrain.Road) return true;
      const cx = index % match.tw;
      const cy = Math.floor(index / match.tw);
      // Если сторона видит разрушенный участок дороги, убираем его из памяти.
      return !visibleTo(match, side, (cx + 0.5) * TERRAIN_CELL, (cy + 0.5) * TERRAIN_CELL);
    });
    match.roadMemory[side] = known;
    for (let index = 0; index < match.terrain.length; index++) {
      if (match.terrain[index] !== Terrain.Road || known.includes(index)) continue;
      const cx = index % match.tw;
      const cy = Math.floor(index / match.tw);
      if (visibleTo(match, side, (cx + 0.5) * TERRAIN_CELL, (cy + 0.5) * TERRAIN_CELL)) known.push(index);
    }
  }
}

function applyRepair(
  match: MatchState,
  side: SideId,
  engineer: UnitId,
  target: { kind: "unit"; id: UnitId } | { kind: "building"; id: number },
  events: MatchEvent[],
): void {
  const cfg = match.config;
  if (target.kind === "unit") {
    const u = match.units.find((x) => x.id === target.id);
    if (!u) return;
    const max = cfg.roles[roleOf(match, u.id)!].hp;
    const amount = Math.min(cfg.repairUnitHp, max - u.hp);
    u.hp += amount;
    events.push({ t: "repair", side, targetKind: "unit", target: u.id, amount, at: [u.x, u.y] });
    return;
  }
  const b = match.buildings.find((x) => x.id === target.id);
  if (!b) return;
  const amount = Math.min(cfg.repairBuildingHp, b.maxHp - b.hp);
  b.hp += amount;
  events.push({ t: "repair", side, targetKind: "building", target: b.id, amount, at: [b.x, b.y] });
  void engineer;
}

function applySpy(
  match: MatchState,
  side: SideId,
  spy: UnitId,
  op: "recon" | "sabotage" | "infiltrate",
  at: Point,
  building: number | undefined,
  events: MatchEvent[],
): void {
  const me = sideOf(match, side)!;
  const cfg = match.config;
  if (op === "recon") {
    me.effects.recon.push({ x: at[0], y: at[1], radius: cfg.spy.reconVision, turnsLeft: cfg.spy.reconTurns });
    events.push({ t: "spy", side, op, result: "ok", at });
    void spy;
    return;
  }
  const b = match.buildings.find((x) => x.id === building);
  if (!b) {
    events.push({ t: "spy", side, op, result: "failed", at, building });
    return;
  }
  if (op === "sabotage") {
    b.sabotageTurns = Math.max(b.sabotageTurns, cfg.spy.sabotageTurns);
    b.active = false;
    b.disabled = "sabotaged";
    events.push({ t: "spy", side, op, result: "ok", at, building: b.id });
    events.push({ t: "sabotage", side, building: b.id, turns: cfg.spy.sabotageTurns, remaining: Math.max(0, b.sabotageTurns - 1), at: [b.x, b.y] });
    return;
  }
  const target = sideOf(match, b.owner);
  if (!target) {
    events.push({ t: "spy", side, op, result: "failed", at, building: b.id });
    return;
  }
  me.effects.intel = me.effects.intel.filter((x) => x.side !== target.id);
  me.effects.intel.push({
    side: target.id,
    supplies: target.supplies,
    fuel: target.fuel,
    research: target.research?.id ?? null,
    turnsLeft: cfg.spy.intelTurns,
  });
  events.push({ t: "spy", side, op, result: "ok", at, building: b.id });
}

function applyProduce(match: MatchState, side: SideId, role: UnitRole, events: MatchEvent[]): void {
  const me = sideOf(match, side)!;
  const turnsLeft = match.config.roles[role].buildTurns;
  me.queue.push({ role, turnsLeft });
  events.push({ t: "produce-start", side, role, turnsLeft });
}

function applyResearch(match: MatchState, side: SideId, id: ResearchId, events: MatchEvent[]): void {
  const me = sideOf(match, side)!;
  me.research = { id, turnsLeft: match.config.research[id].turns };
  events.push({ t: "research-start", side, id });
}

// ---------------------------------------------------------------------------------------------------------
// Бой: реакция и маршруты
// ---------------------------------------------------------------------------------------------------------

function applyReactions(match: MatchState, defenders: UnitId[], startPos: Map<UnitId, Point>, tactical: Ev[]): void {
  const cfg = match.config;
  const steps = tactical.filter((e) => e.t === "step" && e.to !== null);
  for (const id of defenders) {
    const d = unitOf(match, id);
    if (!d || d.dmg <= 0) continue;
    let chosen: { target: UnitId; at: Point } | null = null;
    for (const e of steps) {
      if (e.t !== "step" || !e.to) continue;
      const target = unitOf(match, e.unit);
      if (!target || target.owner === d.owner) continue;
      const from = startPos.get(e.unit) ?? e.from;
      if (!from) continue;
      const outsideBefore = dist2(from[0], from[1], d.x, d.y) > d.range * d.range;
      const insideAfter = dist2(e.to[0], e.to[1], d.x, d.y) <= d.range * d.range;
      if (outsideBefore && insideAfter) {
        chosen = { target: e.unit, at: e.to };
        break;
      }
    }
    if (!chosen) continue;
    const target = unitOf(match, chosen.target);
    if (!target) continue;
    const dmg = Math.max(1, Math.floor((d.dmg * cfg.reaction.factor) / 100));
    target.hp -= dmg;
    tactical.push({ t: "attack", tick: match.ticks + 1, attacker: d.id, target: target.id, from: [d.x, d.y], at: chosen.at, dmg });
    if (target.hp <= 0) {
      tactical.push({ t: "death", tick: match.ticks + 1, unit: target.id, at: [target.x, target.y] });
      match.units = match.units.filter((u) => u.id !== target.id);
      delete match.roles[target.id];
    }
  }
}

export function trimRoute(start: Point, end: Point, waypoints: readonly Point[], corridor: number): Point[] {
  if (waypoints.length === 0) return [];
  const pts: Point[] = [start, ...waypoints];
  let bestSeg = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestT = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((end[0] - a[0]) * dx + (end[1] - a[1]) * dy) / len2;
    t = clamp(t, 0, 1);
    const px = a[0] + dx * t - end[0];
    const py = a[1] + dy * t - end[1];
    const d2 = px * px + py * py;
    if (d2 < bestDist) {
      bestDist = d2;
      bestSeg = i;
      bestT = t;
    }
  }
  if (bestSeg < 0) return [...waypoints];
  if (isqrt(Math.round(bestDist)) > corridor) return [...waypoints];
  let consume = bestSeg;
  if (bestT >= 0.999) consume = bestSeg + 1;
  return waypoints.slice(Math.max(0, Math.min(consume, waypoints.length)));
}

// ---------------------------------------------------------------------------------------------------------
// Победа и ликвидация
// ---------------------------------------------------------------------------------------------------------

function strongestSide(units: readonly Unit[]): SideId {
  const counts = new Map<SideId, number>();
  for (const u of units) counts.set(u.owner, (counts.get(u.owner) ?? 0) + 1);
  let best = units[0]!.owner;
  let max = -1;
  for (const [side, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (count > max) {
      max = count;
      best = side;
    }
  }
  return best;
}

function eliminate(match: MatchState, side: SideId, cause: "hq-destroyed" | "hq-captured", at: Point, events: MatchEvent[]): void {
  const me = sideOf(match, side);
  if (!me || me.eliminated) return;
  me.eliminated = true;
  me.research = null;
  me.queue = [];
  me.dominanceStreak = 0;
  me.marketHold = 0;
  me.scienceHold = 0;
  me.expectedMaterials = 0;
  me.expectedFuel = 0;
  for (const u of match.units) {
    if (u.owner === side) {
      delete match.roles[u.id];
      clearRoute(match, u.id);
      clearHaul(match, u.id);
    }
  }
  match.units = match.units.filter((u) => u.owner !== side);
  match.buildings = match.buildings.filter((b) => b.owner !== side);
  match.pacts = (match.pacts ?? []).filter((p) => p.sides[0] !== side && p.sides[1] !== side);
  for (const p of match.points) if (p.owner === side) p.owner = -1;
  events.push({ t: "eliminated", side, cause, at });
}

export function scoreOf(match: MatchState, side: SideId): number {
  let score = 0;
  for (const p of match.points) if (p.owner === side) score += 3;
  for (const b of match.buildings) if (b.owner === side && b.active) score += 2;
  for (const h of match.hauls) {
    const u = unitOf(match, h.unit);
    if (u && u.owner === side && h.status === "active") score += 2;
  }
  return score;
}

function checkVictory(match: MatchState, executedTurn: number): MatchResult | null {
  const cfg = match.config.victory;
  const alive = sortedSides(match).filter((s) => !s.eliminated);

  if (cfg.military) {
    if (alive.length === 1) {
      return { type: "military", winners: [alive[0]!.id], round: executedTurn, reason: `military: side ${alive[0]!.id} is the last standing` };
    }
    if (alive.length === 0) {
      return { type: "draw", winners: [], round: executedTurn, reason: "draw: all sides eliminated" };
    }
  }

  if (cfg.scientific) {
    const sci = alive.filter((s) => s.scienceHold >= cfg.scienceHold);
    if (sci.length > 0) return resolveSimultaneous(match, "scientific", sci, executedTurn);
  }

  if (cfg.economic) {
    const eco = alive.filter((s) => s.marketUnlocked && s.marketHold >= cfg.marketHold);
    if (eco.length > 0) return resolveSimultaneous(match, "economic", eco, executedTurn);
  }

  if (cfg.points && executedTurn >= cfg.turnLimit) {
    return resolvePoints(match, alive, executedTurn);
  }

  return null;
}

function resolveSimultaneous(match: MatchState, type: VictoryType, candidates: MatchSide[], round: number): MatchResult {
  if (candidates.length === 1) {
    return { type, winners: [candidates[0]!.id], round, reason: `${type}: side ${candidates[0]!.id}` };
  }
  const scored = candidates.map((s) => ({ side: s.id, score: scoreOf(match, s.id) }));
  const top = Math.max(...scored.map((x) => x.score));
  const best = scored.filter((x) => x.score === top);
  if (best.length === 1) {
    return { type, winners: [best[0]!.side], round, reason: `${type}: side ${best[0]!.side} wins tiebreak by score ${top}` };
  }
  return { type: "draw", winners: [], round, reason: `draw: simultaneous ${type} conditions, equal scores` };
}

function resolvePoints(match: MatchState, alive: MatchSide[], round: number): MatchResult {
  if (alive.length === 0) return { type: "draw", winners: [], round, reason: "draw: no surviving sides at turn limit" };
  const rows = alive.map((s) => ({
    side: s.id,
    score: scoreOf(match, s.id),
    points: match.points.filter((p) => p.owner === s.id).length,
    victoryBuildings: match.buildings.filter((b) => b.owner === s.id && b.active && (b.kind === "lab" || b.kind === "market")).length,
  }));
  const bestScore = Math.max(...rows.map((r) => r.score));
  const top = rows.filter((r) => r.score === bestScore);
  if (top.length === 1) {
    return { type: "points", winners: [top[0]!.side], round, reason: `points: turn limit ${round}, side ${top[0]!.side} score ${bestScore}` };
  }
  const bestPoints = Math.max(...top.map((r) => r.points));
  const byPoints = top.filter((r) => r.points === bestPoints);
  if (byPoints.length === 1) {
    return { type: "points", winners: [byPoints[0]!.side], round, reason: `points: tied score ${bestScore}, side ${byPoints[0]!.side} holds more territory` };
  }
  const bestB = Math.max(...byPoints.map((r) => r.victoryBuildings));
  const byB = byPoints.filter((r) => r.victoryBuildings === bestB);
  if (byB.length === 1) {
    return { type: "points", winners: [byB[0]!.side], round, reason: `points: tied score ${bestScore}, side ${byB[0]!.side} holds more victory buildings` };
  }
  return { type: "draw", winners: [], round, reason: `draw: turn limit ${round}, tie at score ${bestScore}` };
}

// ---------------------------------------------------------------------------------------------------------
// Туман на логах и снабжение
// ---------------------------------------------------------------------------------------------------------

function inSupplyAt(match: MatchState, side: SideId, at: Point): boolean {
  const cfg = match.config;
  for (const u of match.units) {
    if (u.owner === side && match.roles[u.id] === "hq" && within(at, [u.x, u.y], cfg.supplyRange)) return true;
  }
  for (const b of match.buildings) {
    if (b.owner === side && b.active && b.kind === "depot" && within(at, [b.x, b.y], cfg.depotRange)) return true;
  }
  for (const p of match.points) {
    if (p.owner === side && within(at, [p.x, p.y], cfg.pointRadius)) return true;
  }
  return false;
}

function extraVision(match: MatchState, side: SideId): { x: number; y: number; r: number }[] {
  const cfg = match.config;
  const out: { x: number; y: number; r: number }[] = [];
  for (const b of match.buildings) {
    if (b.owner === side && b.active && cfg.buildings[b.kind].vision > 0) {
      out.push({ x: b.x, y: b.y, r: cfg.buildings[b.kind].vision });
    }
  }
  for (const p of match.points) {
    if (p.owner === side) out.push({ x: p.x, y: p.y, r: cfg.pointVision });
  }
  const me = sideOf(match, side);
  if (me) {
    for (const e of me.effects.recon) out.push({ x: e.x, y: e.y, r: e.radius });
  }
  return out;
}

function filterTactical(match: MatchState, preState: State, side: SideId, tactical: readonly Ev[]): Ev[] {
  const base = filterEventsFor(preState, tactical, side);
  const extras = extraVision(match, side);
  if (extras.length === 0) return base;
  const seen = (p: Point | null): boolean => !!p && extras.some((s) => dist2(s.x, s.y, p[0], p[1]) <= s.r * s.r);
  const owners = new Map<UnitId, SideId>(preState.units.map((u) => [u.id, u.owner]));
  const baseSet = new Set(base.map((e) => JSON.stringify(e)));
  const out = [...base];
  for (const e of tactical) {
    let added: Ev | null = null;
    if (e.t === "step" && owners.get(e.unit) !== side) {
      const a = seen(e.from);
      const b = seen(e.to);
      if (a || b) added = { ...e, from: a ? e.from : null, to: b ? e.to : null };
    } else if (e.t === "attack" && owners.get(e.attacker) !== side && owners.get(e.target) !== side) {
      if (seen(e.at) || seen(e.from)) added = { ...e, from: seen(e.from) ? e.from : null };
    } else if (e.t === "death" && owners.get(e.unit) !== side && seen(e.at)) {
      added = e;
    } else if (e.t === "miss" && owners.get(e.attacker) !== side && (seen(e.at) || seen(e.from))) {
      added = { ...e, from: seen(e.from) ? e.from : null };
    }
    if (added) {
      const key = JSON.stringify(added);
      if (!baseSet.has(key)) {
        baseSet.add(key);
        out.push(added);
      }
    }
  }
  return out;
}

function strategicVisible(match: MatchState, side: SideId, e: MatchEvent): boolean {
  switch (e.t) {
    case "control":
    case "eliminated":
    case "victory":
    case "market-unlocked":
      return true;
    case "income":
    case "power":
    case "research-start":
    case "research-done":
    case "produce-start":
    case "replenish":
    case "spy":
    case "hold":
    case "haul-assigned":
    case "haul-loaded":
    case "haul-delivered":
    case "haul-paused":
      return e.side === side;
    case "sabotage": {
      const target = match.buildings.find((b) => b.id === e.building);
      return e.side === side || target?.owner === side;
    }
    case "road":
      return e.side === side || visibleTo(match, side, e.from[0], e.from[1]) || visibleTo(match, side, e.to[0], e.to[1]);
    case "road-damaged":
      return e.side === side || visibleTo(match, side, e.at[0], e.at[1]);
    case "build-start":
    case "build-done":
    case "build-damaged":
    case "build-destroyed":
    case "unit-spawned":
    case "repair":
      return e.side === side || visibleTo(match, side, e.at[0], e.at[1]);
    case "build-captured":
      return e.side === side || e.from === side || visibleTo(match, side, e.at[0], e.at[1]);
    case "pressure":
      return e.side === side || e.by === side || visibleTo(match, side, e.at[0], e.at[1]);
    case "trade":
      return e.side === side || e.target === side;
    case "diplomacy":
      return e.accepted || e.side === side || e.target === side;
  }
}
