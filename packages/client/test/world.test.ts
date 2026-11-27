import { describe, expect, it } from "vitest";
import { resolveTurn, Terrain, visibleUnits } from "@cardboard/sim";
import { createWorld, DEFAULT_WORLD } from "../src/world.ts";

describe("createWorld: стартовое столкновение", () => {
  it("ставит четыре армии органичными массами и сохраняет отдельный синий резерв ID 1–8", () => {
    const state = createWorld();
    expect(state.units).toHaveLength(500);
    for (let player = 0; player < 4; player++) {
      expect(state.units.filter((unit) => unit.owner === player)).toHaveLength(125);
    }

    const reserve = state.units.slice(0, 8);
    expect(reserve.map((unit) => unit.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(reserve.every((unit) => unit.owner === 0 && unit.x < 2000 && unit.y > 3500)).toBe(true);

    const visible = visibleUnits(state, 0);
    expect(visible.filter((unit) => unit.owner === 0)).toHaveLength(125);
    expect(visible.filter((unit) => unit.owner === 1).length).toBeGreaterThanOrEqual(70);
    expect(visible.length).toBeGreaterThanOrEqual(200);
  });

  it("делает диагональную стену с реальным проходимым проломом", () => {
    const state = createWorld();
    const blocked = state.terrain.filter((cell) => cell === Terrain.Blocked).length;
    expect(blocked).toBeGreaterThan(10);
    const breach = Math.floor(30 / 2) * state.tw + Math.floor(30 / 2);
    expect(state.terrain[breach]).not.toBe(Terrain.Blocked);
    expect(state.units.every((unit) => Number.isInteger(unit.x) && Number.isInteger(unit.y))).toBe(true);
  });

  it("пропускает бойца через пролом в симуляции, а не только на рисунке", () => {
    const generated = createWorld();
    const unit = { ...generated.units[0]!, x: 2800, y: 3000, speed: 50 };
    const state = { ...generated, players: [{ id: 0, ap: 1 }], units: [unit] };
    const result = resolveTurn(state, [{ player: 0, orders: [{ kind: "move", units: [unit.id], path: [[2800, 3000], [3200, 3000]] }] }]);
    expect(result.state.units[0]!.x).toBeGreaterThan(3000);
    expect(result.state.units[0]!.y).toBe(3000);
  });

  it("уважает число юнитов, параметры сторон и seed при генерации", () => {
    const options = { ...DEFAULT_WORLD, unitsPerPlayer: 132, seed: 19 };
    const first = createWorld(options);
    const repeated = createWorld(options);
    const otherSeed = createWorld({ ...options, seed: 20 });
    expect(first.units).toHaveLength(132 * options.players);
    expect(first.players.map((player) => player.ap)).toEqual(Array(4).fill(options.ap));
    expect(first.units.map(({ x, y }) => [x, y])).toEqual(repeated.units.map(({ x, y }) => [x, y]));
    expect(first.units[0]!.x).not.toBe(otherSeed.units[0]!.x);
  });
});
