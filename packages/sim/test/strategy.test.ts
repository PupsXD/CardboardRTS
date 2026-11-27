import { describe, expect, it } from "vitest";
import {
  checkCommand,
  commandCost,
  createMatch,
  DEFAULT_MATCH_CONFIG,
  FAST_MATCH_CONFIG,
  projectMatch,
  resolveRound,
  SCALE,
  Terrain,
  unitActionHints,
  validatePlan,
} from "../src/index.ts";
import type {
  Building,
  CommandCost,
  MatchConfig,
  MatchState,
  Point,
  SideId,
  StrategicCommand,
  UnitRole,
} from "../src/index.ts";

const pt = (x: number, y: number): Point => [Math.round(x * SCALE), Math.round(y * SCALE)];

function baseConfig(patch: (c: MatchConfig) => void = () => {}): MatchConfig {
  const c = structuredClone(DEFAULT_MATCH_CONFIG);
  c.sides = 2;
  c.victory.turnLimit = 12;
  patch(c);
  return c;
}

const idOf = (m: MatchState, side: SideId, role: UnitRole, nth = 0): number => {
  const list = m.units.filter((u) => u.owner === side && m.roles[u.id] === role).sort((a, b) => a.id - b.id);
  return list[nth]!.id;
};

const unitAt = (m: MatchState, id: number): Point => {
  const u = m.units.find((x) => x.id === id)!;
  return [u.x, u.y];
};

const place = (m: MatchState, id: number, x: number, y: number): void => {
  const u = m.units.find((x2) => x2.id === id)!;
  u.x = Math.round(x * SCALE);
  u.y = Math.round(y * SCALE);
};

const setSupplies = (m: MatchState, side: SideId, value: number): void => {
  m.sides.find((s) => s.id === side)!.supplies = value;
};

const installBuilding = (m: MatchState, owner: SideId, kind: Building["kind"], x: number, y: number): Building => {
  const cfg = m.config;
  const b: Building = {
    id: m.nextBuildingId++,
    owner,
    kind,
    x: Math.round(x * SCALE),
    y: Math.round(y * SCALE),
    hp: cfg.buildings[kind].hp,
    maxHp: cfg.buildings[kind].hp,
    progress: cfg.buildings[kind].buildTurns,
    buildTurns: cfg.buildings[kind].buildTurns,
    sabotageTurns: 0,
    active: false,
    disabled: "building",
    contest: null,
  };
  m.buildings.push(b);
  return b;
};

const move = (units: number[], ...path: Point[]): StrategicCommand => ({ kind: "move", units, path });
const attack = (units: number[], at: Point): StrategicCommand => ({ kind: "attack", units, at });
const defend = (units: number[]): StrategicCommand => ({ kind: "defend", units });
const stop = (units: number[]): StrategicCommand => ({ kind: "stop", units });

const reasonOf = (check: ReturnType<typeof checkCommand>): string | undefined => (check.ok ? undefined : check.reason);

describe("стратегический матч: создание и контракт", () => {
  it("2–8 сторон, у каждой штаб, инженер, сборщик, разведчик, шпион и линейные юниты; старт детерминирован", () => {
    const m = createMatch(structuredClone(DEFAULT_MATCH_CONFIG), 7);
    expect(m.sides).toHaveLength(4);
    expect(m.sideIds).toEqual([0, 1, 2, 3]);
    expect(m.units).toHaveLength(28);
    for (const side of m.sideIds) {
      expect(idOf(m, side, "hq")).toBeGreaterThan(0);
      expect(idOf(m, side, "engineer")).toBeGreaterThan(0);
      expect(idOf(m, side, "harvester")).toBeGreaterThan(0);
      expect(idOf(m, side, "scout")).toBeGreaterThan(0);
      expect(idOf(m, side, "spy")).toBeGreaterThan(0);
      expect(m.units.filter((u) => u.owner === side && m.roles[u.id] === "line")).toHaveLength(2);
    }
    expect(m.points.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify(createMatch(structuredClone(DEFAULT_MATCH_CONFIG), 7))).toBe(JSON.stringify(m));
  });

  it("цены команд едины, а подсказки ролей не обещают лишнего", () => {
    const m = createMatch(baseConfig());
    const engineer = idOf(m, 0, "engineer");
    const line = idOf(m, 0, "line");
    expect(commandCost(move([line], pt(20, 10)), m.config)).toEqual({ ap: 1, supplies: 0, fuel: 0 });
    expect(commandCost(defend([line]), m.config)).toEqual({ ap: 0, supplies: 0, fuel: 0 });
    expect(commandCost({ kind: "build", unit: engineer, building: "radar", at: pt(10, 10) }, m.config)).toEqual({
      ap: 1,
      supplies: m.config.buildCosts.radar,
      fuel: 0,
    });
    const hints = unitActionHints(m, 0, engineer).map((h) => h.kind);
    expect(hints).toEqual(expect.arrayContaining(["move", "build", "road", "repair", "defend", "stop"]));
    expect(hints).not.toContain("attack");
    expect(hints).not.toContain("research");
    const lineHints = unitActionHints(m, 0, line).map((h) => h.kind);
    expect(lineHints).toEqual(expect.arrayContaining(["move", "attack", "defend", "stop"]));
    expect(lineHints).not.toContain("build");
  });
});

describe("план: цены, отказы и одно действие на юнита", () => {
  it("чужая роль, повтор юнита, слишком большая группа и плохой путь отклоняются", () => {
    const m = createMatch(baseConfig());
    const engineer = idOf(m, 0, "engineer");
    const lines = [idOf(m, 0, "line", 0), idOf(m, 0, "line", 1)];
    expect(reasonOf(checkCommand(m, 0, attack([engineer], pt(10, 52))))).toBe("wrong-role");
    expect(reasonOf(checkCommand(m, 0, { kind: "build", unit: lines[0]!, building: "depot", at: pt(10, 50) }))).toBe("wrong-role");
    expect(reasonOf(checkCommand(m, 0, move([lines[0]!], pt(999, 10))))).toBe("bad-path");
    const checks = validatePlan(m, 0, [move([lines[0]!], pt(10, 48)), attack([lines[0]!], pt(7, 52))]);
    expect(checks[0]!.ok).toBe(true);
    expect(checks[1]).toMatchObject({ ok: false, reason: "unit-busy" });
    const big = Array.from({ length: m.config.maxGroup + 1 }, () => lines[0]!);
    expect(reasonOf(checkCommand(m, 0, move(big, pt(10, 48))))).toBe("group-too-big");
  });

  it("отказ не списывает ресурс, а принятая команда списывает ровно цену", () => {
    const m = createMatch(baseConfig());
    setSupplies(m, 0, 30);
    const engineer = idOf(m, 0, "engineer");
    place(m, engineer, 12, 50);
    const before = m.sides[0]!.supplies;
    const out = resolveRound(m, [
      {
        side: 0,
        commands: [{ kind: "build", unit: engineer, building: "power", at: pt(45, 45) }],
      },
    ]);
    expect(out.rejections).toHaveLength(1);
    expect(out.rejections[0]!.reason).toBe("out-of-range");
    expect(out.match.sides[0]!.supplies).toBe(before + out.match.sides[0]!.income);

    const ok = resolveRound(m, [{ side: 0, commands: [{ kind: "build", unit: engineer, building: "depot", at: pt(12, 46) }] }]);
    expect(ok.rejections).toHaveLength(0);
    expect(ok.match.sides[0]!.supplies).toBe(before - m.config.buildCosts.depot + ok.match.sides[0]!.income);
  });

  it("нехватка ресурса и ОД отклоняет последние команды и не тратит", () => {
    const m = createMatch(baseConfig());
    const line = idOf(m, 0, "line");
    setSupplies(m, 0, 0);
    expect(reasonOf(checkCommand(m, 0, { kind: "produce", unit: idOf(m, 0, "hq"), role: "line" }))).toBe("no-supplies");
    const plan: StrategicCommand[] = [move([line], pt(10, 48)), defend([idOf(m, 0, "scout")])];
    m.sides[0]!.ap = 0;
    expect(validatePlan(m, 0, plan).map((c) => c.reason)).toEqual(["no-ap", undefined]);
  });
});

describe("маршрут: продолжение, остановка и отсутствие телепортов", () => {
  it("маршрут продолжается на следующем ходу без команды и не пропускает точки", () => {
    const m = createMatch(baseConfig());
    const line = idOf(m, 0, "line");
    place(m, line, 10, 10);
    const out1 = resolveRound(m, [{ side: 0, commands: [move([line], pt(15, 10), pt(15, 12))] }]);
    expect(unitAt(out1.match, line)).toEqual(pt(15, 10));
    const route = out1.match.routes.find((r) => r.unit === line)!;
    expect(route.waypoints).toEqual([pt(15, 12)]);

    const out2 = resolveRound(out1.match, []);
    expect(unitAt(out2.match, line)).toEqual(pt(15, 12));
    expect(out2.match.routes.find((r) => r.unit === line)).toBeUndefined();
    // ни одного скачка больше хода
    const p1 = unitAt(out1.match, line);
    const p2 = unitAt(out2.match, line);
    const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    expect(dist).toBeLessThanOrEqual(50 * 10 + 1);
  });

  it("stop снимает маршрут бесплатно, новая команда заменяет его", () => {
    const m = createMatch(baseConfig());
    const line = idOf(m, 0, "line");
    place(m, line, 10, 10);
    const out1 = resolveRound(m, [{ side: 0, commands: [move([line], pt(15, 10), pt(15, 12))] }]);
    const stopped = resolveRound(out1.match, [{ side: 0, commands: [stop([line])] }]);
    expect(stopped.rejections).toHaveLength(0);
    expect(stopped.match.routes.find((r) => r.unit === line)).toBeUndefined();
    const stay = resolveRound(stopped.match, []);
    expect(unitAt(stay.match, line)).toEqual(unitAt(stopped.match, line));

    const replanned = resolveRound(stay.match, [{ side: 0, commands: [move([line], pt(20, 10))] }]);
    expect(unitAt(replanned.match, line)).toEqual(pt(20, 10));
  });
});

describe("экономика: территории, доход, стройка, дороги и энергия", () => {
  it("точка переходит по большинству своих юнитов и приносит доход", () => {
    const m = createMatch(baseConfig());
    const center = m.points.find((p) => p.x === m.w / 2 && p.y === m.h / 2)!;
    center.owner = -1;
    const line = idOf(m, 0, "line");
    place(m, line, center.x / SCALE, center.y / SCALE);
    const out = resolveRound(m, []);
    expect(out.match.points.find((p) => p.id === center.id)!.owner).toBe(0);
    const income = out.match.sides[0]!.income;
    expect(income).toBe(m.config.baseIncome + m.config.homeIncome + m.config.neutralIncome);
  });

  it("склад строится за раунд и добавляет доход", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.buildings.depot.buildTurns = 1;
      }),
    );
    setSupplies(m, 0, 100);
    const engineer = idOf(m, 0, "engineer");
    place(m, engineer, 12, 50);
    const out = resolveRound(m, [
      { side: 0, commands: [{ kind: "build", unit: engineer, building: "depot", at: pt(12, 46) }] },
    ]);
    expect(out.rejections).toHaveLength(0);
    const depot = out.match.buildings.find((b) => b.kind === "depot")!;
    expect(depot.progress).toBe(1);
    expect(depot.active).toBe(true);
    expect(out.match.sides[0]!.income).toBe(m.config.baseIncome + m.config.homeIncome + m.config.buildings.depot.income);
  });

  it("дорога реально меняет рельеф и ускоряет движение в тот же раунд", () => {
    const m = createMatch(baseConfig());
    setSupplies(m, 0, 100);
    const engineer = idOf(m, 0, "engineer");
    const line = idOf(m, 0, "line");
    place(m, engineer, 9, 9);
    place(m, line, 10, 10);
    const out = resolveRound(m, [
      { side: 0, commands: [{ kind: "road", unit: engineer, path: [pt(10, 10), pt(18, 10)] }] },
      { side: 0, commands: [move([line], pt(20, 10))] },
    ]);
    expect(out.rejections).toHaveLength(0);
    expect(out.match.terrain[5 * out.match.tw + 9]).toBe(Terrain.Road);
    expect(unitAt(out.match, line)).toEqual(pt(20, 10));
  });

  it("очередь производства идёт в upkeep, а раненые пополняются в снабжении", () => {
    const m = createMatch(baseConfig());
    setSupplies(m, 0, 100);
    const hq = idOf(m, 0, "hq");
    const line = idOf(m, 0, "line");
    m.units.find((u) => u.id === line)!.hp = 50;
    const first = resolveRound(m, [{ side: 0, commands: [{ kind: "produce", unit: hq, role: "line" }] }]);
    expect(first.rejections).toHaveLength(0);
    expect(first.match.sides[0]!.queue[0]).toMatchObject({ role: "line", turnsLeft: m.config.roles.line.buildTurns - 1 });
    expect(first.match.sides[0]!.supplies).toBe(100 - m.config.roles.line.cost + first.match.sides[0]!.income);
    expect(first.match.units.find((u) => u.id === line)!.hp).toBe(65);

    const second = resolveRound(first.match, []);
    expect(second.match.sides[0]!.queue).toHaveLength(0);
    expect(second.match.units).toHaveLength(first.match.units.length + 1);
    const spawned = second.match.units.find((u) => !first.match.units.some((x) => x.id === u.id))!;
    expect(second.match.roles[spawned.id]).toBe("line");
  });

  it("здание оспаривается присутствием и переходит без чтения скрытых данных", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.capture.buildingTurns = 1;
        c.buildings.depot.buildTurns = 2;
      }),
    );
    const depot = installBuilding(m, 1, "depot", 30, 30);
    place(m, idOf(m, 0, "line"), 31, 30);
    const out = resolveRound(m, []);
    const taken = out.match.buildings.find((b) => b.id === depot.id)!;
    expect(taken.owner).toBe(0);
    expect(taken.progress).toBe(1);
    expect(out.events.some((e) => e.t === "build-captured" && e.building === depot.id)).toBe(true);
  });

  it("при дефиците энергии отключается радар, а лаборатории и рынок остаются", () => {
    const m = createMatch(baseConfig());
    installBuilding(m, 0, "power", 20, 20);
    installBuilding(m, 0, "radar", 30, 20);
    installBuilding(m, 0, "lab", 40, 20);
    installBuilding(m, 0, "market", 50, 20);
    installBuilding(m, 0, "lab", 20, 40);
    const out = resolveRound(m, []);
    const radar = out.match.buildings.find((b) => b.kind === "radar")!;
    const labs = out.match.buildings.filter((b) => b.kind === "lab");
    const market = out.match.buildings.find((b) => b.kind === "market")!;
    expect(radar.active).toBe(false);
    expect(radar.disabled).toBe("unpowered");
    expect(labs.every((b) => b.active)).toBe(true);
    expect(market.active).toBe(true);
    expect(out.events.some((e) => e.t === "power")).toBe(true);
  });
});

describe("исследования и наука", () => {
  it("исследование даёт измеримый эффект: логистика ускоряет юнитов, включая будущих", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.research.logistics.turns = 1;
        c.research.logistics.supplies = 0;
      }),
    );
    const hq = idOf(m, 0, "hq");
    const line = idOf(m, 0, "line");
    const before = m.units.find((u) => u.id === line)!.speed;
    const out = resolveRound(m, [{ side: 0, commands: [{ kind: "research", unit: hq, id: "logistics" }] }]);
    expect(out.rejections).toHaveLength(0);
    expect(out.match.sides[0]!.researched).toContain("logistics");
    expect(out.match.units.find((u) => u.id === line)!.speed).toBe(before + 10);
    expect(out.match.units.find((u) => u.id === idOf(out.match, 0, "hq"))!.speed).toBe(0);
  });

  it("полный научный цикл: исследование открывает лабораторию, стройка даёт победу", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.research.science.turns = 1;
        c.research.science.supplies = 0;
        c.buildings.lab.buildTurns = 1;
        c.buildings.lab.power = 0;
        c.victory.scienceLabs = 1;
        c.victory.scienceHold = 1;
      }),
    );
    setSupplies(m, 0, 100);
    const hq = idOf(m, 0, "hq");
    const engineer = idOf(m, 0, "engineer");
    place(m, engineer, 12, 50);
    const researched = resolveRound(m, [{ side: 0, commands: [{ kind: "research", unit: hq, id: "science" }] }]);
    expect(researched.rejections).toHaveLength(0);
    expect(researched.match.sides[0]!.researched).toContain("science");
    const built = resolveRound(researched.match, [
      { side: 0, commands: [{ kind: "build", unit: engineer, building: "lab", at: pt(12, 46) }] },
    ]);
    expect(built.rejections).toHaveLength(0);
    expect(built.match.result).toMatchObject({ type: "scientific", winners: [0] });
  });

  it("лаборатория требует исследования, а работающая лаборатория даёт научную победу", () => {
    const blocked = createMatch(baseConfig());
    const engineer = idOf(blocked, 0, "engineer");
    place(blocked, engineer, 12, 50);
    setSupplies(blocked, 0, 100);
    expect(reasonOf(checkCommand(blocked, 0, { kind: "build", unit: engineer, building: "lab", at: pt(12, 46) }))).toBe(
      "not-unlocked",
    );

    const m = createMatch(
      baseConfig((c) => {
        c.victory.scienceLabs = 1;
        c.victory.scienceHold = 1;
        c.buildings.lab.power = 0;
      }),
    );
    m.sides[0]!.researched.push("science");
    installBuilding(m, 0, "lab", 30, 30);
    const out = resolveRound(m, []);
    expect(out.match.result).toMatchObject({ type: "scientific", winners: [0] });
  });
});

describe("шпионаж и туман", () => {
  it("работающий радар раскрывает ограниченную область, дальше — снова туман", () => {
    const m = createMatch(baseConfig());
    installBuilding(m, 0, "power", 25, 30);
    installBuilding(m, 0, "radar", 30, 30);
    const enemy = idOf(m, 1, "line");
    place(m, enemy, 36, 30);
    const active = resolveRound(m, []);
    expect(active.match.buildings.find((b) => b.kind === "radar")!.active).toBe(true);
    expect(projectMatch(active.match, 0).units.some((u) => u.id === enemy)).toBe(true);
    const far = active.match.units.find((u) => u.id === enemy)!;
    far.x = pt(48, 30)[0];
    far.y = pt(48, 30)[1];
    const later = resolveRound(active.match, []);
    expect(projectMatch(later.match, 0).units.some((u) => u.id === enemy)).toBe(false);
  });

  it("разведка раскрывает ограниченную область и истекает", () => {
    const m = createMatch(baseConfig());
    const spy = idOf(m, 0, "spy");
    const enemy = idOf(m, 1, "line");
    place(m, spy, 10, 10);
    place(m, enemy, 22, 10);
    setSupplies(m, 0, 100);
    expect(projectMatch(m, 0).units.some((u) => u.id === enemy)).toBe(false);
    const out = resolveRound(m, [{ side: 0, commands: [{ kind: "spy", unit: spy, op: "recon", at: pt(22, 10) }] }]);
    expect(out.rejections).toHaveLength(0);
    expect(projectMatch(out.match, 0).units.some((u) => u.id === enemy)).toBe(true);
    expect(projectMatch(out.match, 0).side.effects.recon[0]).toMatchObject({ turnsLeft: 1 });
    const later = resolveRound(out.match, []);
    expect(projectMatch(later.match, 0).units.some((u) => u.id === enemy)).toBe(false);
    expect(projectMatch(later.match, 0).side.effects.recon).toHaveLength(0);
  });

  it("диверсия выключает здание на срок и не видна третьим сторонам", () => {
    const m = createMatch(baseConfig());
    const spy = idOf(m, 0, "spy");
    const building = installBuilding(m, 1, "depot", 30, 30);
    place(m, spy, 24, 30);
    setSupplies(m, 0, 100);
    const out = resolveRound(m, [
      { side: 0, commands: [{ kind: "spy", unit: spy, op: "sabotage", at: [building.x, building.y], building: building.id }] },
    ]);
    expect(out.rejections).toHaveLength(0);
    const hit = out.match.buildings.find((b) => b.id === building.id)!;
    expect(hit.sabotageTurns).toBe(1);
    expect(hit.active).toBe(false);
    expect(out.events.find((e) => e.t === "sabotage")).toMatchObject({ turns: 2, remaining: 1 });
    expect(projectMatch(out.match, 1).buildings.find((b) => b.id === building.id)).toMatchObject({
      own: true,
      disabled: "sabotaged",
    });
    const later = resolveRound(out.match, []);
    expect(later.match.buildings.find((b) => b.id === building.id)!.active).toBe(true);
  });

  it("инфильтрация даёт снимок ресурсов цели только своему владельцу", () => {
    const m = createMatch(baseConfig());
    const spy = idOf(m, 0, "spy");
    const building = installBuilding(m, 1, "depot", 30, 30);
    setSupplies(m, 1, 77);
    place(m, spy, 24, 30);
    setSupplies(m, 0, 100);
    const out = resolveRound(m, [
      { side: 0, commands: [{ kind: "spy", unit: spy, op: "infiltrate", at: [building.x, building.y], building: building.id }] },
    ]);
    expect(out.rejections).toHaveLength(0);
    expect(projectMatch(out.match, 0).side.effects.intel[0]).toMatchObject({ side: 1, supplies: 77, turnsLeft: 1 });
    expect(projectMatch(out.match, 1).side.effects.intel).toHaveLength(0);
    expect((projectMatch(out.match, 1).rivals[0] as unknown as { supplies?: number }).supplies).toBeUndefined();
  });

  it("проекция не содержит чужих ресурсов, приказов и маршрутов", () => {
    const m = createMatch(baseConfig());
    const ownLine = idOf(m, 0, "line");
    const enemyLine = idOf(m, 1, "line");
    place(m, ownLine, 10, 10);
    place(m, enemyLine, 40, 40);
    const view = projectMatch(m, 0);
    expect(view.units.every((u) => u.own || u.owner !== 0)).toBe(true);
    expect(view.units.some((u) => u.id === enemyLine)).toBe(false);
    expect(view.rivals[0]!.id).toBe(1);
    expect("supplies" in view.rivals[0]!).toBe(false);
    const enemyRoute = resolveRound(m, [{ side: 1, commands: [move([enemyLine], pt(41, 40))] }]);
    expect(projectMatch(enemyRoute.match, 0).units.find((u) => u.id === enemyLine)?.route).toBeUndefined();
  });
});

describe("оборона и реакция", () => {
  it("opt-in реакция бьёт вошедшего в радиус один раз и не срабатывает, если он уже внутри", () => {
    const cfg = baseConfig((c) => {
      c.reaction.enabled = true;
    });
    const m = createMatch(cfg);
    const attacker = idOf(m, 0, "line");
    const defender = idOf(m, 1, "line");
    place(m, attacker, 14, 10);
    place(m, defender, 20, 10);
    const out = resolveRound(m, [
      { side: 0, commands: [move([attacker], pt(18, 10))] },
      { side: 1, commands: [defend([defender])] },
    ]);
    expect(out.match.units.find((u) => u.id === attacker)!.hp).toBe(110 - 20);
    expect(out.match.units.find((u) => u.id === attacker)).toBeDefined();

    const inside = createMatch(cfg);
    const a2 = idOf(inside, 0, "line");
    const d2 = idOf(inside, 1, "line");
    place(inside, a2, 18, 10);
    place(inside, d2, 20, 10);
    const out2 = resolveRound(inside, [
      { side: 0, commands: [move([a2], pt(17, 10))] },
      { side: 1, commands: [defend([d2])] },
    ]);
    expect(out2.match.units.find((u) => u.id === a2)!.hp).toBe(110);
  });

  it("оборона и атака/движение одного юнита взаимоисключающи", () => {
    const m = createMatch(baseConfig());
    const line = idOf(m, 0, "line");
    const checks = validatePlan(m, 0, [defend([line]), move([line], pt(10, 48))]);
    expect(checks[1]).toMatchObject({ ok: false, reason: "unit-busy" });
  });
});

describe("условия победы", () => {
  it("уничтожение штаба выводит сторону и даёт военную победу; после финала состояние заморожено", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.resolve.attackTiming = "start";
      }),
    );
    const hq1 = m.units.find((u) => u.owner === 1 && m.roles[u.id] === "hq")!;
    hq1.hp = 30;
    const line = idOf(m, 0, "line");
    place(m, line, hq1.x / SCALE - 2.8, hq1.y / SCALE);
    const out = resolveRound(m, [{ side: 0, commands: [attack([line], [hq1.x, hq1.y])] }]);
    expect(out.match.result).toMatchObject({ type: "military", winners: [0] });
    expect(out.match.sides[1]!.eliminated).toBe(true);
    const frozen = resolveRound(out.match, [{ side: 0, commands: [defend([line])] }]);
    expect(frozen.match).toBe(out.match);
    expect(frozen.rejections[0]!.reason).toBe("match-over");
  });

  it("захват штаба присутствием выводит сторону", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.capture.hqTurns = 1;
      }),
    );
    const hq1 = m.units.find((u) => u.owner === 1 && m.roles[u.id] === "hq")!;
    for (const u of m.units.filter((x) => x.owner === 1 && x.id !== hq1.id)) {
      u.x = 500;
      u.y = 500;
    }
    const attacker = idOf(m, 0, "line");
    place(m, attacker, hq1.x / SCALE + 2, hq1.y / SCALE);
    const out = resolveRound(m, []);
    expect(out.match.sides[1]!.eliminated).toBe(true);
    expect(out.match.result).toMatchObject({ type: "military", winners: [0] });
  });

  it("экономическая победа: доминирование открывает рынок, работающий рынок удерживается", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.extractionEconomy = false;
        c.victory.dominanceHold = 1;
        c.victory.marketHold = 1;
        c.buildings.market.buildTurns = 1;
        c.buildings.market.power = 0;
        c.victory.scienceLabs = 99;
        c.baseIncome = 0;
        c.homeIncome = 6;
        c.neutralIncome = 6;
      }),
    );
    const center = m.points.find((p) => p.x === m.w / 2 && p.y === m.h / 2)!;
    place(m, idOf(m, 0, "line"), center.x / SCALE, center.y / SCALE);
    setSupplies(m, 0, 100);
    const engineer = idOf(m, 0, "engineer");
    place(m, engineer, 12, 50);
    const unlocked = resolveRound(m, []);
    expect(unlocked.match.sides[0]!.marketUnlocked).toBe(true);
    const built = resolveRound(unlocked.match, [
      { side: 0, commands: [{ kind: "build", unit: engineer, building: "market", at: pt(12, 46) }] },
    ]);
    expect(built.rejections).toHaveLength(0);
    expect(built.match.result).toMatchObject({ type: "economic", winners: [0] });
  });

  it("срыв доминирования до открытия сбрасывает серию", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.extractionEconomy = false;
        c.victory.dominanceHold = 2;
        c.victory.scienceLabs = 99;
        c.baseIncome = 0;
        c.homeIncome = 6;
        c.neutralIncome = 6;
      }),
    );
    const center = m.points.find((p) => p.x === m.w / 2 && p.y === m.h / 2)!;
    const line = idOf(m, 0, "line");
    place(m, line, center.x / SCALE, center.y / SCALE);
    const first = resolveRound(m, []);
    expect(first.match.sides[0]!.dominanceStreak).toBe(1);
    const moved = first.match.units.find((u) => u.id === line)!;
    moved.x = 1000;
    moved.y = 1000;
    const second = resolveRound(first.match, []);
    expect(second.match.sides[0]!.dominanceStreak).toBe(0);
  });

  it("виды победы настраиваемы: выключенные условия не срабатывают", () => {
    const m = createMatch(
      baseConfig((c) => {
        c.victory.turnLimit = 1;
        c.victory.points = false;
      }),
    );
    const out = resolveRound(m, []);
    expect(out.match.result).toBeNull();
  });

  it("лимит раундов даёт победу по очкам, а равенство — явную ничью", () => {
    const drawConfig = baseConfig((c) => {
      c.victory.turnLimit = 1;
    });
    const draw = resolveRound(createMatch(drawConfig), []);
    expect(draw.match.result).toMatchObject({ type: "draw", winners: [] });

    const win = createMatch(
      baseConfig((c) => {
        c.victory.turnLimit = 1;
      }),
    );
    const center = win.points.find((p) => p.x === win.w / 2)!;
    place(win, idOf(win, 0, "line"), center.x / SCALE, center.y / SCALE);
    const out = resolveRound(win, []);
    expect(out.match.result).toMatchObject({ type: "points", winners: [0] });
  });
});

describe("профили и детерминизм", () => {
  it("нормальный и ускоренный профили проходят цикл без прямой модификации состояния", () => {
    for (const cfg of [structuredClone(DEFAULT_MATCH_CONFIG), structuredClone(FAST_MATCH_CONFIG)]) {
      let match = createMatch(cfg, 5);
      const limit = cfg.victory.turnLimit + 2;
      for (let round = 0; round < limit && !match.result; round++) {
        const view = projectMatch(match, 0);
        expect(view.turn).toBe(match.turn);
        const out = resolveRound(match, []);
        expect(out.match.turn).toBe(match.turn + 1);
        match = out.match;
      }
      expect(match.result).not.toBeNull();
    }
  });

  it("порядок планов сторон не меняет результат бит в бит", () => {
    const m = createMatch(baseConfig(), 11);
    const a = idOf(m, 0, "line");
    const b = idOf(m, 1, "line");
    place(m, a, 10, 10);
    place(m, b, 14, 10);
    const p0 = { side: 0, commands: [move([a], pt(13, 10))] };
    const p1 = { side: 1, commands: [move([b], pt(11, 10))] };
    const left = resolveRound(m, [p0, p1]);
    const right = resolveRound(m, [p1, p0]);
    expect(JSON.stringify(left.match)).toBe(JSON.stringify(right.match));
    expect(JSON.stringify(left.tactical)).toBe(JSON.stringify(right.tactical));
  });
});
