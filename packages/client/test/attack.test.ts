import { describe, expect, it } from "vitest";
import { attackCapableUnits } from "@cardboard/sim";
import type { MatchState, Point } from "@cardboard/sim";
import { MatchController, DEFAULT_SETUP } from "../src/strategy/matchController.ts";
import type { StrategySetup } from "../src/strategy/matchController.ts";

const setup = (over: Partial<StrategySetup> = {}): StrategySetup => ({
  ...DEFAULT_SETUP,
  profile: "fast",
  sides: 2,
  seed: 7,
  planSeconds: 0,
  ...over,
});

const place = (m: MatchState, id: number, x: number, y: number): void => {
  const u = m.units.find((x2) => x2.id === id)!;
  u.x = Math.round(x * 100);
  u.y = Math.round(y * 100);
};

const unitOf = (m: MatchState, side: number, role: string): number =>
  m.units.find((u) => u.owner === side && m.roles[u.id] === role)!.id;

const enemyAt = (m: MatchState): { id: number; at: Point } => {
  const e = m.units.find((u) => u.owner === 1)!;
  return { id: e.id, at: [e.x, e.y] };
};

describe("групповой залп: подмножество в дальности и сохранение чужого приказа", () => {
  it("в залп идут только достающие; дальний боец сохраняет прежний маршрут", () => {
    const ctl = new MatchController(setup());
    const m = ctl.match;
    const enemy = enemyAt(m);
    place(m, enemy.id, 20, 20);
    const line = unitOf(m, 0, "line");
    const scout = unitOf(m, 0, "scout");
    place(m, line, 17.5, 20); // 250 пунктов: в дальности 300
    place(m, scout, 16, 20); // 400 пунктов: вне дальности 250
    const at: Point = [20 * 100, 20 * 100];

    const capable = attackCapableUnits(m, 0, [scout, line], at);
    expect(capable).toEqual([line]);

    const move = ctl.addCommand(0, { kind: "move", units: [scout], path: [[18 * 100, 20 * 100]] });
    expect(move.check.ok).toBe(true);
    const attack = ctl.addCommand(0, { kind: "attack", units: capable, at });
    expect(attack.check.ok).toBe(true);
    expect(attack.check.cost.ap).toBe(1);

    const plan = ctl.planOf(0);
    const moveOrder = plan.find((c) => c.kind === "move");
    const attackOrder = plan.find((c) => c.kind === "attack");
    expect(moveOrder && "units" in moveOrder ? moveOrder.units : []).toEqual([scout]);
    expect(attackOrder && "units" in attackOrder ? attackOrder.units : []).toEqual([line]);
  });

  it("если не достаёт никто, авторитетная проверка отклоняет всю группу и план не меняется", () => {
    const ctl = new MatchController(setup());
    const m = ctl.match;
    const enemy = enemyAt(m);
    place(m, enemy.id, 40, 40);
    const line = unitOf(m, 0, "line");
    const scout = unitOf(m, 0, "scout");
    place(m, line, 20, 20);
    place(m, scout, 20, 22);
    const at: Point = [40 * 100, 40 * 100];

    expect(attackCapableUnits(m, 0, [line, scout], at)).toEqual([]);
    const result = ctl.addCommand(0, { kind: "attack", units: [line, scout], at });
    expect(result.check.ok).toBe(false);
    expect(result.check.reason).toBe("out-of-range");
    expect(ctl.planOf(0)).toHaveLength(0);
  });

  it("участники залпа заменяют своё пересечение с общим приказом, остальные остаются", () => {
    const ctl = new MatchController(setup());
    const m = ctl.match;
    const enemy = enemyAt(m);
    place(m, enemy.id, 20, 20);
    const line = unitOf(m, 0, "line");
    const scout = unitOf(m, 0, "scout");
    const spy = unitOf(m, 0, "spy");
    place(m, line, 18, 20);
    place(m, scout, 16, 20);
    place(m, spy, 16, 21);
    const at: Point = [20 * 100, 20 * 100];

    ctl.addCommand(0, { kind: "move", units: [line, scout, spy], path: [[18 * 100, 21 * 100]] });
    const capable = attackCapableUnits(m, 0, [line, scout, spy], at);
    expect(capable).toEqual([line]);
    const res = ctl.addCommand(0, { kind: "attack", units: capable, at });
    expect(res.check.ok).toBe(true);
    expect(res.replaced.removed).toBe(1);
    const plan = ctl.planOf(0);
    const move = plan.find((c) => c.kind === "move");
    expect(move && "units" in move ? [...move.units].sort() : []).toEqual([scout, spy].sort());
    const attack = plan.find((c) => c.kind === "attack");
    expect(attack && "units" in attack ? attack.units : []).toEqual([line]);
  });
});
