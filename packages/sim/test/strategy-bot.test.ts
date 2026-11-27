// CRTS-013: общий проекционный бот. Проверяем не «ум», а контракт: легальность, детерминизм,
// независимость от скрытых данных, движение и реальный захват точки, отсутствие команд после финала.

import { describe, expect, it } from "vitest";
import {
  commandUnits,
  createMatch,
  FAST_MATCH_CONFIG,
  makeUnit,
  planStrategicBot,
  planStrategicBotFromView,
  projectMatch,
  resolveRound,
  SCALE,
  validatePlan,
} from "../src/index.ts";
import type { MatchState, Point, SideId, StrategicCommand } from "../src/index.ts";

const pt = (x: number, y: number): Point => [Math.round(x * SCALE), Math.round(y * SCALE)];

const roleOf = (m: MatchState, id: number) => m.roles[id];

function planFor(match: MatchState, side: SideId): StrategicCommand[] {
  return planStrategicBot(match, side);
}

/** Несколько раундов: приказы бота для перечисленных сторон, остальные места молчат. */
function playRounds(match: MatchState, rounds: number, botSides: readonly SideId[]): MatchState {
  let current = match;
  for (let i = 0; i < rounds && !current.result; i++) {
    const plans = botSides.map((side) => ({ side, commands: planFor(current, side) }));
    current = resolveRound(current, plans).match;
  }
  return current;
}

const positions = (m: MatchState, ids: readonly number[]): Map<number, Point> =>
  new Map(m.units.filter((u) => ids.includes(u.id)).map((u) => [u.id, [u.x, u.y] as Point]));

describe("Стратегический бот: контракт", () => {
  it("на старте отдаёт принятый движком план и двигает армию к чужой точке", () => {
    const match = createMatch(FAST_MATCH_CONFIG, 7);
    const plan = planFor(match, 0);

    expect(plan.length).toBeGreaterThan(0);
    expect(validatePlan(match, 0, plan).every((c) => c.ok)).toBe(true);

    const army = match.units
      .filter((u) => u.owner === 0 && ["line", "scout", "spy"].includes(roleOf(match, u.id)!))
      .map((u) => u.id);
    const march = plan.find((c) => c.kind === "move");
    expect(march).toBeDefined();
    if (march?.kind === "move") {
      expect(march.units.length).toBeGreaterThan(0);
      expect(march.units.every((id) => army.includes(id))).toBe(true);
    }

    const before = positions(match, army);
    const after = playRounds(match, 1, [0]);
    const moved = army.filter((id) => {
      const was = before.get(id);
      const u = after.units.find((x) => x.id === id);
      if (!was || !u) return false;
      return (u.x - was[0]) ** 2 + (u.y - was[1]) ** 2 > 200 * 200;
    });
    expect(moved.length).toBeGreaterThan(0);
  });

  it("не просит новый маршрут каждый раунд: продолжение идёт без команды", () => {
    const first = playRounds(createMatch(FAST_MATCH_CONFIG, 7), 1, [0]);
    const second = planFor(first, 0);
    expect(second.some((c) => c.kind === "move")).toBe(false);
    expect(second.every((c) => c.kind !== "stop")).toBe(true);
  });

  it("за несколько раундов действительно забирает нейтральную точку, а не стоит у стены", () => {
    const match = createMatch(FAST_MATCH_CONFIG, 7);
    const before = match.points.filter((p) => p.owner === 0).length;
    const army = match.units
      .filter((u) => u.owner === 0 && ["line", "scout", "spy"].includes(roleOf(match, u.id)!))
      .map((u) => u.id);
    const start = positions(match, army);
    const after = playRounds(match, 8, [0]);
    const mine = after.points.filter((p) => p.owner === 0);
    expect(mine.length).toBeGreaterThan(before);
    expect(mine.some((p) => p.yield >= FAST_MATCH_CONFIG.fuelYield)).toBe(true);
    // Армия реально ушла от стартового угла, а не осталась у своей точки.
    const travelled = army.some((id) => {
      const was = start.get(id);
      const u = after.units.find((x) => x.id === id);
      return !!was && !!u && (u.x - was[0]) ** 2 + (u.y - was[1]) ** 2 > 1500 * 1500;
    });
    expect(travelled).toBe(true);
  });

  it("одинаковый видимый вход даёт одинаковый план (детерминизм)", () => {
    const a = createMatch(FAST_MATCH_CONFIG, 3);
    const b = createMatch(FAST_MATCH_CONFIG, 3);
    expect(planStrategicBot(a, 0)).toEqual(planStrategicBot(b, 0));
    expect(planStrategicBot(a, 0)).toEqual(planStrategicBot(a, 0));

    const ma = playRounds(createMatch(FAST_MATCH_CONFIG, 3), 4, [0, 1]);
    const mb = playRounds(createMatch(FAST_MATCH_CONFIG, 3), 4, [0, 1]);
    expect(ma.units.map((u) => [u.id, u.x, u.y])).toEqual(mb.units.map((u) => [u.id, u.x, u.y]));
    expect(ma.points.map((p) => p.owner)).toEqual(mb.points.map((p) => p.owner));
  });

  it("не зависит от скрытых чужих ресурсов, очередей, приказов и невидимых юнитов", () => {
    const base = createMatch(FAST_MATCH_CONFIG, 11);
    const clone = structuredClone(base);

    // Всё, чего сторона 0 не должна видеть: чужие деньги, исследования, очередь, маршрут.
    for (const side of clone.sides) {
      if (side.id === 0) continue;
      side.supplies = 999;
      side.researched.push("industry");
      side.research = { id: "science", turnsLeft: 1 };
      side.queue.push({ role: "line", turnsLeft: 2 });
    }
    const hiddenEnemy = clone.units.find((u) => u.owner === 1)!;
    clone.routes.push({ unit: hiddenEnemy.id, waypoints: [pt(2, 2)] });
    // И ещё один невидимый юнит в чужом углу: в проекцию стороны 0 он не попадает.
    const extra = makeUnit(clone.nextUnitId++, 1, "line", pt(55, 5)[0], pt(55, 5)[1], clone.config, []);
    clone.units.push(extra);
    clone.roles[extra.id] = "line";

    expect(JSON.stringify(projectMatch(clone, 0))).toBe(JSON.stringify(projectMatch(base, 0)));
    expect(planStrategicBot(clone, 0)).toEqual(planStrategicBot(base, 0));
  });

  it("атакует видимую цель в пределах роли и не тратит на неё лишнее", () => {
    const match = createMatch(FAST_MATCH_CONFIG, 9);
    const ownLine = match.units.filter((u) => u.owner === 0 && roleOf(match, u.id) === "line")[0]!;
    const enemyLine = match.units.filter((u) => u.owner === 1 && roleOf(match, u.id) === "line")[0]!;
    enemyLine.x = ownLine.x + 200;
    enemyLine.y = ownLine.y;

    const plan = planFor(match, 0);
    const attacks = plan.filter((c) => c.kind === "attack");
    expect(attacks.length).toBeGreaterThan(0);
    expect(attacks.length).toBeLessThanOrEqual(3);
    for (const attack of attacks) {
      if (attack.kind !== "attack") continue;
      expect(attack.at).toEqual([enemyLine.x, enemyLine.y]);
    }
    expect(validatePlan(match, 0, plan).every((c) => c.ok)).toBe(true);
  });

  it("команды принадлежат стороне и укладываются в её бюджет", () => {
    const match = createMatch(FAST_MATCH_CONFIG, 5);
    const plan = planFor(match, 0);
    const checks = validatePlan(match, 0, plan);
    const spent = checks.reduce((sum, c) => sum + c.cost.supplies, 0);
    expect(spent).toBeLessThanOrEqual(match.sides[0]!.supplies);
    for (const command of plan) {
      for (const id of commandUnits(command)) {
        expect(match.units.find((u) => u.id === id)?.owner).toBe(0);
      }
    }
  });

  it("молчит после финала и для выбывшей стороны", () => {
    const finished = createMatch(FAST_MATCH_CONFIG, 2);
    finished.result = { type: "points", winners: [1], round: 12, reason: "test" };
    expect(planStrategicBot(finished, 0)).toEqual([]);

    const eliminated = createMatch(FAST_MATCH_CONFIG, 2);
    eliminated.sides[0]!.eliminated = true;
    expect(planStrategicBot(eliminated, 0)).toEqual([]);
  });

  it("та же политика работает на одной проекции (клиентская точка входа)", () => {
    const match = createMatch(FAST_MATCH_CONFIG, 4);
    const map = { terrain: match.terrain, tw: match.tw, th: match.th, w: match.w, h: match.h };
    const fromView = planStrategicBotFromView(projectMatch(match, 0), map);
    expect(fromView).toEqual(planStrategicBot(match, 0));
  });
});
