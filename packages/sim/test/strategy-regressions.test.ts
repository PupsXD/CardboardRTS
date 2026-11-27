import { describe, expect, it } from "vitest";
import { checkCommand, createMatch, DEFAULT_MATCH_CONFIG, projectMatch, resolveRound, SCALE, Terrain, validatePlan } from "../src/index.ts";
import type { Building, MatchConfig, MatchState, Point, SideId, StrategicCommand, UnitRole } from "../src/index.ts";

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

const place = (m: MatchState, id: number, x: number, y: number): void => {
  const u = m.units.find((x2) => x2.id === id)!;
  u.x = Math.round(x * SCALE);
  u.y = Math.round(y * SCALE);
};

const setSupplies = (m: MatchState, side: SideId, value: number): void => {
  m.sides.find((s) => s.id === side)!.supplies = value;
};

const installActive = (m: MatchState, owner: SideId, kind: Building["kind"], x: number, y: number): Building => {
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
    active: true,
    disabled: null,
    contest: null,
  };
  m.buildings.push(b);
  return b;
};

describe("стройка: поздний конфликт не ломает маршрут и не списывает ресурсы", () => {
  it("план резервирует площадку только для принятой стройки", () => {
    const m = createMatch(baseConfig());
    const first = idOf(m, 0, "engineer");
    const second = idOf(m, 0, "line");
    m.roles[second] = "engineer";
    place(m, first, 9.4, 47);
    place(m, second, 14.6, 47);
    const at = pt(12, 47);
    const a: StrategicCommand = { kind: "build", unit: first, building: "depot", at };
    const b: StrategicCommand = { kind: "build", unit: second, building: "depot", at };
    expect(checkCommand(m, 0, a).ok).toBe(true);
    expect(checkCommand(m, 0, b).ok).toBe(true);
    expect(validatePlan(m, 0, [a, b])).toMatchObject([{ ok: true }, { ok: false, reason: "occupied" }]);
    const impossible = { ...a, at: pt(0, 0) };
    expect(validatePlan(m, 0, [impossible, b])).toMatchObject([{ ok: false, reason: "map-edge" }, { ok: true }]);
  });

  it("скрытый противник не меняет подсказку до проверки разрешения хода", () => {
    const m = createMatch(baseConfig());
    const eng = idOf(m, 0, "engineer");
    const enemy = idOf(m, 1, "line");
    place(m, eng, 16, 52);
    place(m, enemy, 22, 52);
    const b: StrategicCommand = { kind: "build", unit: eng, building: "depot", at: pt(20, 52) };
    expect(projectMatch(m, 0).units.some((u) => u.id === enemy)).toBe(false);
    expect(checkCommand(m, 0, b).ok).toBe(true);
    const outcome = resolveRound(m, [{ side: 0, commands: [b] }]);
    expect(outcome.rejections).toMatchObject([{ reason: "occupied" }]);
    expect(outcome.match.buildings).toHaveLength(0);
    expect(outcome.match.sides[0]!.supplies).toBe(m.sides[0]!.supplies + outcome.match.sides[0]!.income);
  });

  it("проигравший спор инженер продолжает маршрут, победитель занят, снабжение платит только он", () => {
    const m = createMatch(baseConfig());
    const eng0 = idOf(m, 0, "engineer");
    const eng1 = idOf(m, 1, "engineer");
    place(m, eng0, 9.4, 47);
    place(m, eng1, 14.6, 47);
    // Обе стороны снабжаются: свой штаб у 0 и работающий склад у 1.
    installActive(m, 1, "depot", 20, 47);
    setSupplies(m, 0, 100);
    setSupplies(m, 1, 100);
    const at = pt(12, 47);
    const route = [pt(14.6, 40)];
    m.routes.push({ unit: eng1, waypoints: route });

    const out = resolveRound(m, [
      { side: 0, commands: [{ kind: "build", unit: eng0, building: "power", at }] },
      { side: 1, commands: [{ kind: "build", unit: eng1, building: "power", at }] },
    ]);

    expect(out.match.buildings.filter((b) => b.x === at[0] && b.y === at[1])).toHaveLength(1);
    expect(out.match.buildings.find((b) => b.x === at[0] && b.y === at[1])!.owner).toBe(0);
    expect(out.rejections.some((r) => r.side === 1 && r.reason === "occupied")).toBe(true);
    expect(out.match.sides.find((s) => s.id === 0)!.supplies).toBe(100 - m.config.buildCosts.power + out.match.sides[0]!.income);
    expect(out.match.sides.find((s) => s.id === 1)!.supplies).toBe(100 + out.match.sides[1]!.income);
    // Отклонённая стройка не снимает уже принятый маршрут проигравшего инженера.
    const continuing = out.match.routes.find((r) => r.unit === eng1);
    expect(continuing?.waypoints.length).toBeGreaterThan(0);
    expect(out.match.routes.some((r) => r.unit === eng0)).toBe(false);
  });
});

describe("дороги: проекция и память открытых клеток", () => {
  it("журнал поворота дороги считает только новые клетки каждого отрезка", () => {
    const match = createMatch(baseConfig());
    const engineer = idOf(match, 0, "engineer");
    place(match, engineer, 10, 10);
    const path = [pt(10, 10), pt(12, 10), pt(12, 12)];

    const out = resolveRound(match, [{ side: 0, commands: [{ kind: "road", unit: engineer, path }] }]);

    expect(out.rejections).toHaveLength(0);
    const loggedCells = out.events.filter((event) => event.t === "road").map((event) => event.cells);
    expect(loggedCells).toEqual([2, 1]);
    expect(projectMatch(out.match, 0).roads).toHaveLength(3);
  });

  it("владелец видит свою дорогу, скрытая дорога не утекает и не выдаёт инженера", () => {
    const m = createMatch(baseConfig());
    const eng = idOf(m, 0, "engineer");
    place(m, eng, 10, 10);
    setSupplies(m, 0, 100);
    const command: StrategicCommand = { kind: "road", unit: eng, path: [pt(10, 10), pt(14, 10)] };

    const out = resolveRound(m, [{ side: 0, commands: [command] }]);
    expect(out.rejections).toHaveLength(0);
    expect(out.match.terrain.some((t) => t === Terrain.Road)).toBe(true);

    const own = projectMatch(out.match, 0);
    const rival = projectMatch(out.match, 1);
    expect(own.roads.length).toBeGreaterThan(0);
    expect(own.roads).toContainEqual([5, 5]);
    expect(rival.roads).toHaveLength(0);
    expect(rival.units.some((u) => u.id === eng)).toBe(false);
    // В проекции нет полного рельефа: только список открытых дорог.
    expect("terrain" in (rival as unknown as Record<string, unknown>)).toBe(false);
  });

  it("замеченная дорога остаётся в памяти после ухода разведки", () => {
    const m = createMatch(baseConfig());
    const eng = idOf(m, 0, "engineer");
    const scout = idOf(m, 1, "scout");
    place(m, eng, 10, 10);
    setSupplies(m, 0, 100);
    const first = resolveRound(m, [
      { side: 0, commands: [{ kind: "road", unit: eng, path: [pt(10, 10), pt(14, 10)] }] },
    ]);
    expect(projectMatch(first.match, 1).roads).toHaveLength(0);

    place(first.match, scout, 11, 10);
    const seen = resolveRound(first.match, []);
    const remembered = projectMatch(seen.match, 1).roads;
    expect(remembered.length).toBeGreaterThan(0);

    place(seen.match, scout, 50, 50);
    const later = resolveRound(seen.match, []);
    expect(projectMatch(later.match, 1).roads).toEqual(remembered);
  });
});
