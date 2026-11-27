import { describe, expect, it } from "vitest";
import { Terrain, TERRAIN_CELL } from "../src/types.ts";
import {
  checkCommand,
  createScenarioMatch,
  planStrategicBot,
  projectMatch,
  resolveRound,
  SCENARIOS,
  validatePlan,
} from "../src/strategy/index.ts";
import type { StrategicCommand } from "../src/strategy/index.ts";

describe("Тестовые сценарии игровых механик", () => {
  it("все 6 сценариев детерминированы, валидны и боты отдают в них легальные планы", () => {
    expect(SCENARIOS).toHaveLength(6);
    for (const meta of SCENARIOS) {
      const m1 = createScenarioMatch(meta.id);
      const m2 = createScenarioMatch(meta.id);
      expect(m1.sideIds).toHaveLength(meta.sides);
      expect(m1.units.map((u) => [u.id, u.x, u.y, m1.roles[u.id]])).toEqual(
        m2.units.map((u) => [u.id, u.x, u.y, m2.roles[u.id]]),
      );
      const plans = m1.sideIds.map((side) => {
        const commands = planStrategicBot(m1, side);
        const checks = validatePlan(m1, side, commands);
        expect(checks.every((c) => c.ok)).toBe(true);
        return { side, commands };
      });
      const out = resolveRound(m1, plans);
      expect(out.rejections).toEqual([]);
      expect(out.match.turn).toBe(2);
    }
  });

  it("extraction: сборщик сразу назначается на готовый добытчик и доставляет стройматериалы", () => {
    let m = createScenarioMatch("extraction");
    const harv = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "harvester")!;
    const ext = m.buildings.find((b) => b.owner === 0 && b.kind === "extractor")!;
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const fuelDep = m.points.find((p) => p.resource === "fuel")!;

    // Инженер может сразу заложить добытчик топлива рядом с северным месторождением.
    const fuelBuild: StrategicCommand = { kind: "build", unit: eng.id, building: "extractor", at: [fuelDep.x, fuelDep.y + 200] };
    expect(checkCommand(m, 0, fuelBuild).ok).toBe(true);

    // Сборщик назначается на готовый добытчик и доставляет груз за 2–3 хода.
    let delivered = false;
    let out = resolveRound(m, [{ side: 0, commands: [{ kind: "haul", unit: harv.id, extractor: ext.id }, fuelBuild] }]);
    expect(out.rejections).toEqual([]);
    m = out.match;
    for (let i = 0; i < 4; i++) {
      out = resolveRound(m, []);
      if (out.events.some((e) => e.t === "haul-delivered" && e.side === 0 && e.resource === "materials")) {
        delivered = true;
        break;
      }
      m = out.match;
    }
    expect(delivered).toBe(true);
  });

  it("interruption: рейс стартует в паузе из-за врага, возобновляется обходной дорогой и работает залп по дороге", () => {
    let m = createScenarioMatch("interruption");
    const view0 = projectMatch(m, 0);
    expect(view0.hauls).toHaveLength(1);
    expect(view0.hauls[0]!.status).toBe("paused");
    expect(view0.hauls[0]!.pauseReason).toBe("road-blocked");

    // 1) Проверка залпа по пустой вражеской дороге (road-damaged).
    const shooter = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "line" && u.y < 4200)!;
    const roadShot = resolveRound(m, [{ side: 0, commands: [{ kind: "attack", units: [shooter.id], at: [2500, 3900] }] }]);
    expect(roadShot.rejections).toEqual([]);
    expect(roadShot.events.some((e) => e.t === "road-damaged")).toBe(true);

    // 2) Инженер прокладывает обходную дорогу южнее врага — рейс оживает без убийства врага.
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const bypass: StrategicCommand = {
      kind: "road",
      unit: eng.id,
      path: [
        [1400, 4600],
        [1400, 5000],
        [2400, 5000],
        [2400, 4600],
      ],
    };
    expect(checkCommand(m, 0, bypass).ok).toBe(true);
    const afterBypass = resolveRound(m, [{ side: 0, commands: [bypass] }]);
    expect(afterBypass.rejections).toEqual([]);
    const afterView = projectMatch(afterBypass.match, 0);
    expect(afterView.hauls[0]!.status).toBe("active");
    expect(afterView.hauls[0]!.pauseReason).toBeNull();
  });

  it("combined-arms: авиация и дрон летят над водой, доступны Тактика и производство бронетехники/авиации", () => {
    const m = createScenarioMatch("combined-arms");
    const hq = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "hq")!;
    const aircraft = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "aircraft")!;
    const drone = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "drone")!;

    // Целевой квадрат в центре озера действительно вода.
    expect(m.terrain[14 * m.tw + 14]).toBe(Terrain.Water);
    expect(checkCommand(m, 0, { kind: "research", unit: hq.id, id: "warfare" }).ok).toBe(true);
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "armor" }).ok).toBe(true);
    expect(checkCommand(m, 0, { kind: "produce", unit: hq.id, role: "aircraft" }).ok).toBe(true);

    const out = resolveRound(m, [
      {
        side: 0,
        commands: [
          { kind: "move", units: [aircraft.id, drone.id], path: [[14 * TERRAIN_CELL + 100, 14 * TERRAIN_CELL + 100]] },
          { kind: "research", unit: hq.id, id: "warfare" },
        ],
      },
    ]);
    expect(out.rejections).toEqual([]);
    const movedAir = out.match.units.find((u) => u.id === aircraft.id)!;
    expect(Math.hypot(movedAir.x - aircraft.x, movedAir.y - aircraft.y)).toBeGreaterThan(500);
    expect(out.match.sides[0]!.researched).toContain("warfare");
  });

  it("naval: катера на воде, верфь проверяет берег и выпускает новый катер на воду", () => {
    const m = createScenarioMatch("naval");
    const hq = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "hq")!;
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const ships = m.units.filter((u) => u.owner === 0 && m.roles[u.id] === "naval");
    expect(ships).toHaveLength(2);
    for (const s of ships) {
      const cx = Math.floor(s.x / TERRAIN_CELL);
      const cy = Math.floor(s.y / TERRAIN_CELL);
      expect(m.terrain[cy * m.tw + cx]).toBe(Terrain.Water);
    }

    // В глубине суши верфь запрещена (no-shore), у берега x=1750 — разрешена.
    const inland = checkCommand(m, 0, { kind: "build", unit: eng.id, building: "shipyard", at: [1100, 2500] });
    expect(inland.ok).toBe(false);
    if (!inland.ok) expect(inland.reason).toBe("no-shore");
    expect(checkCommand(m, 0, { kind: "build", unit: eng.id, building: "shipyard", at: [1750, 2450] }).ok).toBe(true);

    // Производство катера выпускает юнит прямо на воду.
    let state = resolveRound(m, [{ side: 0, commands: [{ kind: "produce", unit: hq.id, role: "naval" }] }]).match;
    state = resolveRound(state, []).match;
    const afterShips = state.units.filter((u) => u.owner === 0 && state.roles[u.id] === "naval");
    expect(afterShips.length).toBeGreaterThanOrEqual(3);
    for (const s of afterShips) {
      const cx = Math.floor(s.x / TERRAIN_CELL);
      const cy = Math.floor(s.y / TERRAIN_CELL);
      expect(state.terrain[cy * state.tw + cx]).toBe(Terrain.Water);
    }
  });

  it("victory-rush: позволяет закрыть экономическую (Рынок) или научную (2-я Лаборатория) победу за 2 хода", () => {
    // Ветка 1: Экономическая победа через Рынок.
    let eco = createScenarioMatch("victory-rush");
    const eng1 = eco.units.find((u) => u.owner === 0 && eco.roles[u.id] === "engineer")!;
    const buildMarket: StrategicCommand = { kind: "build", unit: eng1.id, building: "market", at: [1650, 4300] };
    expect(checkCommand(eco, 0, buildMarket).ok).toBe(true);
    eco = resolveRound(eco, [{ side: 0, commands: [buildMarket] }]).match;
    expect(eco.sides[0]!.marketHold).toBe(1);
    eco = resolveRound(eco, []).match;
    expect(eco.result?.type).toBe("economic");
    expect(eco.result?.winners).toEqual([0]);

    // Ветка 2: Научная победа через 2-ю Лабораторию.
    let sci = createScenarioMatch("victory-rush");
    const eng2 = sci.units.find((u) => u.owner === 0 && sci.roles[u.id] === "engineer")!;
    const buildLab: StrategicCommand = { kind: "build", unit: eng2.id, building: "lab", at: [1650, 4300] };
    expect(checkCommand(sci, 0, buildLab).ok).toBe(true);
    sci = resolveRound(sci, [{ side: 0, commands: [buildLab] }]).match;
    expect(sci.sides[0]!.scienceHold).toBe(1);
    sci = resolveRound(sci, []).match;
    expect(sci.result?.type).toBe("scientific");
    expect(sci.result?.winners).toEqual([0]);
  });
});
