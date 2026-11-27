import { describe, expect, it } from "vitest";
import {
  auditMatchMap,
  checkCommand,
  createMatch,
  DEFAULT_MATCH_CONFIG,
  effectiveQueueLimit,
  FAST_MATCH_CONFIG,
  findRoadRoute,
  findTerrainRoute,
  pathLength,
  planStrategicBot,
  PROCEDURAL_MATCH_CONFIG,
  projectMatch,
  resolveRound,
  SCALE,
  Terrain,
  TERRAIN_CELL,
  trimPathToLength,
  validatePlan,
} from "../src/index.ts";
import type { Building, MatchConfig, MatchState, Point, SideId, StrategicCommand, UnitRole } from "../src/index.ts";

const pt = (x: number, y: number): Point => [Math.round(x * SCALE), Math.round(y * SCALE)];

const idOf = (m: MatchState, side: SideId, role: UnitRole, nth = 0): number => {
  const list = m.units.filter((u) => u.owner === side && m.roles[u.id] === role).sort((a, b) => a.id - b.id);
  return list[nth]!.id;
};

function makeTestConfig(patch: (c: MatchConfig) => void = () => {}): MatchConfig {
  const c = structuredClone(DEFAULT_MATCH_CONFIG);
  c.sides = 2;
  c.victory.turnLimit = 25;
  patch(c);
  return c;
}

function addBuilding(m: MatchState, owner: SideId, kind: Building["kind"], x: number, y: number, depositId?: number): Building {
  const b: Building = {
    id: m.nextBuildingId++,
    owner,
    kind,
    x: Math.round(x * SCALE),
    y: Math.round(y * SCALE),
    hp: m.config.buildings[kind].hp,
    maxHp: m.config.buildings[kind].hp,
    progress: m.config.buildings[kind].buildTurns,
    buildTurns: m.config.buildings[kind].buildTurns,
    sabotageTurns: 0,
    active: true,
    disabled: null,
    contest: null,
    ...(depositId !== undefined ? { depositId } : {}),
  };
  m.buildings.push(b);
  return b;
}

describe("Обновлённый ГДД: добыча, дороги и повторяемые рейсы сборщика", () => {
  it("дорога + добытчик + сборщик доставляют стройматериалы и топливо на базу по факту прибытия", () => {
    const m = createMatch(
      makeTestConfig((c) => {
        c.baseIncome = 0;
      }),
      7,
    );
    const hq = m.units.find((u) => u.id === idOf(m, 0, "hq"))!;
    const eng = m.units.find((u) => u.id === idOf(m, 0, "engineer"))!;
    const harv = m.units.find((u) => u.id === idOf(m, 0, "harvester"))!;
    const dep = m.points.find((p) => p.owner === 0)!;
    expect(dep.resource).toBe("materials");
    // Инженер рядом с месторождением строит добытчик (снаружи радиуса основания 200 + 50).
    eng.x = dep.x - 300;
    eng.y = dep.y;
    const t1 = resolveRound(m, [
      { side: 0, commands: [{ kind: "build", unit: eng.id, building: "extractor", at: [dep.x, dep.y] }] },
    ]);
    expect(t1.rejections).toHaveLength(0);
    const ext = t1.match.buildings.find((b) => b.kind === "extractor")!;
    expect(ext.active).toBe(true);
    expect(ext.depositId).toBe(dep.id);

    // Пока дороги нет, назначенный рейс встаёт с причиной no-road, и ничего не начисляется.
    const t2 = resolveRound(t1.match, [
      { side: 0, commands: [{ kind: "haul", unit: harv.id, extractor: ext.id }] },
    ]);
    expect(t2.rejections).toHaveLength(0);
    expect(t2.match.hauls[0]!.status).toBe("paused");
    expect(t2.match.hauls[0]!.pauseReason).toBe("no-road");
    expect(t2.events.some((e) => e.t === "haul-paused" && e.reason === "no-road")).toBe(true);
    const stockBeforeRoad = t2.match.sides[0]!.supplies;

    // Инженер прокладывает связную дорогу от штаба до добытчика: рейс сразу оживает, сборщик едет, грузится и доставляет!
    const t3 = resolveRound(t2.match, [
      { side: 0, commands: [{ kind: "road", unit: eng.id, path: [[ext.x, ext.y], [hq.x, hq.y]] }] },
    ]);
    expect(t3.rejections).toHaveLength(0);
    expect(findRoadRoute(t3.match, 0, [ext.x, ext.y], [hq.x, hq.y]).connected).toBe(true);
    expect(t3.match.hauls[0]!.status).toBe("active");
    expect(t3.match.sides[0]!.expectedMaterials).toBe(dep.yield);

    let cur = t3.match;
    let delivered = false;
    for (let r = 0; r < 4; r++) {
      const out = resolveRound(cur, []);
      cur = out.match;
      if (out.events.some((e) => e.t === "haul-delivered" && e.resource === "materials")) {
        delivered = true;
        break;
      }
    }
    expect(delivered).toBe(true);
    expect(cur.sides[0]!.supplies).toBeGreaterThan(stockBeforeRoad - m.config.roadCost);
  });

  it("прерывание рейса (перерезание дороги залпом и блокада врагом) и восстановление обходным путём", () => {
    const m = createMatch(makeTestConfig((c) => { c.baseIncome = 0; }), 3);
    const hq = m.units.find((u) => u.id === idOf(m, 0, "hq"))!;
    const eng = m.units.find((u) => u.id === idOf(m, 0, "engineer"))!;
    const harv = m.units.find((u) => u.id === idOf(m, 0, "harvester"))!;
    const enemyLine = m.units.find((u) => u.id === idOf(m, 1, "line"))!;
    const dep = m.points.find((p) => p.owner === 0)!;

    // Ставим добытчик прямо на востоке от штаба, чтобы удобно перерезать середину дороги.
    dep.x = hq.x + 1000;
    dep.y = hq.y;
    const ext = addBuilding(m, 0, "extractor", dep.x / SCALE, dep.y / SCALE, dep.id);
    eng.x = hq.x + 500;
    eng.y = hq.y;
    harv.x = hq.x + 200;
    harv.y = hq.y;

    const r1 = resolveRound(m, [
      {
        side: 0,
        commands: [
          { kind: "road", unit: eng.id, path: [[hq.x, hq.y], [ext.x, ext.y]] },
          { kind: "haul", unit: harv.id, extractor: ext.id },
        ],
      },
    ]);
    expect(r1.match.hauls[0]!.status).toBe("active");

    // 1. Вражеский боец становится на дорогу -> рейс встаёт с road-blocked!
    const midX = hq.x + 500;
    const midY = hq.y;
    const mBlocked = structuredClone(r1.match);
    const bEnemy = mBlocked.units.find((u) => u.id === enemyLine.id)!;
    bEnemy.x = midX;
    bEnemy.y = midY;
    const rBlocked = resolveRound(mBlocked, []);
    expect(rBlocked.match.hauls[0]!.status).toBe("paused");
    expect(rBlocked.match.hauls[0]!.pauseReason).toBe("road-blocked");

    // 2. Инженер прокладывает запасной обход севернее врага (длина 380+1000+380=1760 <= 1800) -> рейс возобновляется!
    const mBypass = structuredClone(rBlocked.match);
    const engB = mBypass.units.find((u) => u.id === eng.id)!;
    engB.x = hq.x;
    engB.y = hq.y - 380;
    const rBypass = resolveRound(mBypass, [
      {
        side: 0,
        commands: [
          {
            kind: "road",
            unit: engB.id,
            path: [
              [hq.x, hq.y],
              [hq.x, hq.y - 380],
              [ext.x, ext.y - 380],
              [ext.x, ext.y],
            ],
          },
        ],
      },
    ]);
    expect(rBypass.rejections).toHaveLength(0);
    expect(rBypass.match.hauls[0]!.status).toBe("active");

    // 3. Залп по пустой дороге разрушает клетку -> рейс встаёт с no-road, запас не пропадает.
    const mCut = structuredClone(r1.match);
    const shooter = mCut.units.find((u) => u.id === enemyLine.id)!;
    shooter.x = midX;
    shooter.y = midY - 250;
    mCut.units.find((u) => u.id === eng.id)!.y = hq.y + 400;
    mCut.units.find((u) => u.id === harv.id)!.x = hq.x;
    const stockBeforeCut = mCut.sides[0]!.supplies;
    const rCut = resolveRound(mCut, [
      { side: 1, commands: [{ kind: "attack", units: [shooter.id], at: [midX, midY] }] },
    ]);
    expect(rCut.events.some((e) => e.t === "road-damaged")).toBe(true);
    expect(rCut.match.hauls[0]!.status).toBe("paused");
    expect(rCut.match.hauls[0]!.pauseReason).toBe("no-road");
    expect(rCut.match.sides[0]!.supplies).toBeGreaterThanOrEqual(stockBeforeCut);
  });

  it("путь дороги целиком по воде отклоняется без списания стройматериалов", () => {
    const m = createMatch(PROCEDURAL_MATCH_CONFIG, 2026);
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const waterIdx = m.terrain.findIndex((t) => t === Terrain.Water);
    expect(waterIdx).toBeGreaterThanOrEqual(0);
    const wx = Math.round(((waterIdx % m.tw) + 0.5) * TERRAIN_CELL);
    const wy = Math.round((Math.floor(waterIdx / m.tw) + 0.5) * TERRAIN_CELL);
    eng.x = wx - 300;
    eng.y = wy;
    const chk = checkCommand(m, 0, { kind: "road", unit: eng.id, path: [[wx - 20, wy], [wx + 20, wy]] });
    expect(chk.ok).toBe(false);
    if (!chk.ok) expect(chk.reason).toBe("water");
  });

  it("инженер-строитель не блокирует собственную постройку Добытчика и отступает к краю после закладки", () => {
    const m = createMatch(PROCEDURAL_MATCH_CONFIG, 2026);
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const dep = m.points.find((p) => p.owner === 0 && p.resource === "materials")!;
    // Воспроизводим кейс игрока: инженер подошёл прямо на месторождение.
    eng.x = dep.x;
    eng.y = dep.y;
    const cmd: StrategicCommand = { kind: "build", unit: eng.id, building: "extractor", at: [dep.x, dep.y] };
    expect(checkCommand(m, 0, cmd).ok).toBe(true);
    const out = resolveRound(m, [{ side: 0, commands: [cmd] }]);
    expect(out.rejections).toEqual([]);
    const ext = out.match.buildings.find((b) => b.owner === 0 && b.kind === "extractor")!;
    const engAfter = out.match.units.find((u) => u.id === eng.id)!;
    expect(ext).toBeDefined();
    // После закладки инженер мягко сдвинулся за пределы радиуса здания.
    expect(Math.hypot(engAfter.x - ext.x, engAfter.y - ext.y)).toBeGreaterThanOrEqual(
      out.match.config.buildingRadius + engAfter.radius - 1,
    );
  });
});

describe("Обновлённый ГДД: здания-разблокировки, техника, авиация, флот и 1–8 сторон", () => {
  it("Завод, Аэродром и Верфь открывают технику, дронов/самолёты и корабли; авиация летает над водой, флот ходит по воде", () => {
    const m = createMatch(makeTestConfig(), 1);
    const hq = m.units.find((u) => u.id === idOf(m, 0, "hq"))!;
    const eng = m.units.find((u) => u.id === idOf(m, 0, "engineer"))!;
    m.sides[0]!.supplies = 200;
    m.sides[0]!.fuel = 200;

    // Без зданий техника/авиация/флот заблокированы.
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "armor" })).toMatchObject({ ok: false, reason: "not-unlocked" });
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "drone" })).toMatchObject({ ok: false, reason: "not-unlocked" });
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "aircraft" })).toMatchObject({ ok: false, reason: "not-unlocked" });
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "naval" })).toMatchObject({ ok: false, reason: "not-unlocked" });

    // Верфь без берега воды отклоняется.
    eng.x = hq.x + 300;
    eng.y = hq.y;
    expect(checkCommand(m, 0, { kind: "build", unit: eng.id, building: "shipyard", at: [hq.x + 400, hq.y] })).toMatchObject({
      ok: false,
      reason: "no-shore",
    });

    // Рисуем небольшой пролив воды рядом со штабом для верфи и флота.
    for (let cy = 22; cy <= 25; cy++) {
      for (let cx = 6; cx <= 11; cx++) {
        m.terrain[cy * m.tw + cx] = Terrain.Water;
      }
    }
    const shoreAt: Point = [4 * TERRAIN_CELL + 150, 23 * TERRAIN_CELL + 100];
    eng.x = shoreAt[0] - 300;
    eng.y = shoreAt[1];
    expect(checkCommand(m, 0, { kind: "build", unit: eng.id, building: "shipyard", at: shoreAt }).ok).toBe(true);

    addBuilding(m, 0, "power", 10, 44);
    addBuilding(m, 0, "power", 15, 44);
    addBuilding(m, 0, "factory", 10, 40);
    addBuilding(m, 0, "airfield", 15, 40);
    addBuilding(m, 0, "shipyard", shoreAt[0] / SCALE, shoreAt[1] / SCALE);

    // Без топлива техника/авиация/флот отклоняются кодом no-fuel.
    m.sides[0]!.fuel = 0;
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "armor" })).toMatchObject({ ok: false, reason: "no-fuel" });

    // С топливом производим бронетехнику, самолёт и катер.
    m.sides[0]!.fuel = 100;
    m.config.roles.armor.buildTurns = 1;
    m.config.roles.aircraft.buildTurns = 1;
    m.config.roles.naval.buildTurns = 1;
    const p1 = resolveRound(m, [{ side: 0, commands: [{ kind: "produce", unit: hq.id, role: "aircraft" }] }]);
    expect(p1.rejections).toHaveLength(0);
    const plane = p1.match.units.find((u) => u.owner === 0 && p1.match.roles[u.id] === "aircraft")!;
    expect(plane.domain).toBe("air");

    const p2 = resolveRound(p1.match, [{ side: 0, commands: [{ kind: "produce", unit: hq.id, role: "naval" }] }]);
    const ship = p2.match.units.find((u) => u.owner === 0 && p2.match.roles[u.id] === "naval")!;
    expect(ship.domain).toBe("naval");

    // Самолёт перелетает прямо через воду; катер плывёт по воде и упирается в сушу!
    const acrossWater: Point = [10 * TERRAIN_CELL + 100, 23 * TERRAIN_CELL + 100];
    const moved = resolveRound(p2.match, [
      {
        side: 0,
        commands: [
          { kind: "move", units: [plane.id], path: [acrossWater] },
          { kind: "move", units: [ship.id], path: [acrossWater] },
        ],
      },
    ]);
    const planeAfter = moved.match.units.find((u) => u.id === plane.id)!;
    const shipAfter = moved.match.units.find((u) => u.id === ship.id)!;
    expect(Math.hypot(planeAfter.x - plane.x, planeAfter.y - plane.y)).toBeGreaterThan(200);
    expect(Math.hypot(shipAfter.x - ship.x, shipAfter.y - ship.y)).toBeGreaterThan(100);
    expect(moved.match.terrain[Math.floor(shipAfter.y / TERRAIN_CELL) * moved.match.tw + Math.floor(shipAfter.x / TERRAIN_CELL)]).toBe(
      Terrain.Water,
    );
  });

  it("процедурная карта и боты поддерживают 2–8 сторон без ошибок и нелегальных команд", () => {
    for (const sides of [2, 4, 6, 8]) {
      const m = createMatch({ ...structuredClone(PROCEDURAL_MATCH_CONFIG), sides }, 2026 + sides);
      expect(m.sideIds).toHaveLength(sides);
      expect(auditMatchMap(m)).toEqual([]);
      const plans = m.sideIds.map((side) => ({ side, commands: planStrategicBot(m, side) }));
      for (const p of plans) {
        expect(validatePlan(m, p.side, p.commands).every((c) => c.ok)).toBe(true);
      }
      const out = resolveRound(m, plans);
      expect(out.rejections).toEqual([]);
    }
  });

  it("бот сам строит добытчик, дорогу, назначает сборщика и получает реальную доставку", () => {
    let cur = createMatch({ ...structuredClone(FAST_MATCH_CONFIG), sides: 2 }, 7);
    let sawExtractor = false;
    let sawRoad = false;
    let sawHaul = false;
    let sawDelivered = false;
    for (let r = 0; r < 10 && !cur.result; r++) {
      const plans = cur.sideIds.map((side) => ({ side, commands: planStrategicBot(cur, side) }));
      const out = resolveRound(cur, plans);
      expect(out.rejections).toEqual([]);
      cur = out.match;
      if (cur.buildings.some((b) => b.kind === "extractor")) sawExtractor = true;
      if (out.events.some((e) => e.t === "road")) sawRoad = true;
      if (cur.hauls.length > 0) sawHaul = true;
      if (out.events.some((e) => e.t === "haul-delivered")) sawDelivered = true;
    }
    expect(sawExtractor).toBe(true);
    expect(sawRoad).toBe(true);
    expect(sawHaul).toBe(true);
    expect(sawDelivered).toBe(true);
  });

  it("проекция скрывает чужие рейсы и топливо соперников", () => {
    const m = createMatch(makeTestConfig(), 5);
    m.sides[1]!.fuel = 99;
    const dep1 = m.points.find((p) => p.owner === 1)!;
    const ext1 = addBuilding(m, 1, "extractor", dep1.x / SCALE, dep1.y / SCALE, dep1.id);
    const out = resolveRound(m, [{ side: 1, commands: [{ kind: "haul", unit: idOf(m, 1, "harvester"), extractor: ext1.id }] }]);
    const view0 = projectMatch(out.match, 0);
    const view1 = projectMatch(out.match, 1);
    expect(view1.hauls).toHaveLength(1);
    expect(view0.hauls).toHaveLength(0);
    expect("fuel" in view0.rivals[0]!).toBe(false);
  });

  it("Казарма расширяет очередь производства (+2) и ведёт параллельный выпуск пехоты, не конфликтуя с наукой", () => {
    const m = createMatch(makeTestConfig(), 9);
    const hq = m.units.find((u) => u.id === idOf(m, 0, "hq"))!;
    m.sides[0]!.supplies = 100;
    m.config.roles.harvester.buildTurns = 1;
    m.config.roles.line.buildTurns = 1;

    // В один ход можно поставить 2 юнита в очередь И запустить исследование!
    const plan: StrategicCommand[] = [
      { kind: "produce", unit: hq.id, role: "harvester" },
      { kind: "produce", unit: hq.id, role: "line" },
      { kind: "research", unit: hq.id, id: "industry" },
    ];
    expect(validatePlan(m, 0, plan).every((c) => c.ok)).toBe(true);

    // Добавляем работающую Казарму: лимит очереди 3 -> 5, оба юнита (сборщик + пехотинец) выйдут за 1 ход параллельно!
    addBuilding(m, 0, "barracks", hq.x / SCALE + 4, hq.y / SCALE);
    expect(effectiveQueueLimit(m, 0)).toBe(5);
    const out = resolveRound(m, [{ side: 0, commands: plan }]);
    expect(out.rejections).toEqual([]);
    const spawned = out.events.filter((e) => e.t === "unit-spawned" && e.side === 0);
    expect(spawned).toHaveLength(2);
    expect(out.match.sides[0]!.research?.id).toBe("industry");
  });

  it("дипломатия и торговля: перемирие удерживает бота от атаки, обмен переводит ресурсы, удар рвёт перемирие", () => {
    const m = createMatch(makeTestConfig(), 12);
    const hq0 = idOf(m, 0, "hq");
    m.sides[0]!.supplies = 30;
    m.sides[0]!.fuel = 2;
    m.sides[1]!.supplies = 20;
    m.sides[1]!.fuel = 20;

    // 1. Заключаем перемирие и обмениваем 6 материалов на 5 топлива в один ход (0 ОД).
    const r1 = resolveRound(m, [
      {
        side: 0,
        commands: [
          { kind: "diplomacy", unit: hq0, target: 1, action: "truce" },
          { kind: "trade", unit: hq0, target: 1, giveResource: "materials", giveAmount: 6, wantResource: "fuel", wantAmount: 5 },
        ],
      },
    ]);
    expect(r1.rejections).toEqual([]);
    expect(r1.events.some((e) => e.t === "diplomacy" && e.action === "truce" && e.accepted)).toBe(true);
    expect(r1.events.some((e) => e.t === "trade" && e.accepted)).toBe(true);
    expect(r1.match.sides[0]!.fuel).toBe(7);
    expect(r1.match.sides[1]!.fuel).toBe(15);
    expect(projectMatch(r1.match, 0).rivals[0]!.truceTurns).toBeGreaterThan(0);

    // 2. Бот стороны 1 в перемирии не атакует юнит стороны 0, даже стоящий в упор.
    const u0 = r1.match.units.find((u) => u.id === idOf(r1.match, 0, "line"))!;
    const u1 = r1.match.units.find((u) => u.id === idOf(r1.match, 1, "line"))!;
    u1.x = u0.x + 150;
    u1.y = u0.y;
    const botPlan = planStrategicBot(r1.match, 1);
    expect(botPlan.some((c) => c.kind === "attack")).toBe(false);

    // 3. Явный залп по партнёру разрывает перемирие.
    const r2 = resolveRound(r1.match, [{ side: 0, commands: [{ kind: "attack", units: [u0.id], at: [u1.x, u1.y] }] }]);
    expect(projectMatch(r2.match, 0).rivals[0]!.truceTurns).toBe(0);
    expect(r2.events.some((e) => e.t === "diplomacy" && e.action === "war")).toBe(true);
  });

  it("trimPathToLength укладывает дорогу в лимит, а findTerrainRoute обходит озеро по суше", () => {
    const trimmed = trimPathToLength([[0, 0], [3000, 0]], 1800);
    expect(trimmed.trimmed).toBe(true);
    expect(pathLength(trimmed.path)).toBeLessThanOrEqual(1800);
    expect(pathLength(trimmed.path)).toBeGreaterThanOrEqual(1750);

    const m = createMatch(makeTestConfig(), 1);
    // Создаём озеро посередине между (10, 20) и (30, 20).
    for (let cy = 8; cy <= 12; cy++) {
      for (let cx = 8; cx <= 11; cx++) {
        m.terrain[cy * m.tw + cx] = Terrain.Water;
      }
    }
    const route = findTerrainRoute(m, pt(10, 20), pt(30, 20), "land", 50);
    expect(route.length).toBeGreaterThan(1);
    // Каждая точка маршрута должна быть на суше (не в воде).
    for (const [x, y] of route) {
      const cx = Math.floor(x / TERRAIN_CELL);
      const cy = Math.floor(y / TERRAIN_CELL);
      expect(m.terrain[cy * m.tw + cx]).not.toBe(Terrain.Water);
    }
  });
});
