import { describe, expect, it } from "vitest";
import { checkCommand, createMatch, FAST_MATCH_CONFIG, planStrategicBot, projectMatch, resolveRound, Terrain, validatePlan } from "@cardboard/sim";
import type { MatchState, StrategicCommand } from "@cardboard/sim";
import { buildMatchFromView } from "../src/strategy/netSession.ts";

/** Короткий матч ядра: несколько раундов с ботом, чтобы в проекции были здания и события. */
function played(rounds: number): MatchState {
  let match = createMatch({ ...FAST_MATCH_CONFIG, sides: 2 }, 7);
  for (let round = 0; round < rounds && !match.result; round++) {
    const plans = match.sideIds.map((side) => ({ side, commands: planStrategicBot(match, side) }));
    match = resolveRound(match, plans).match;
  }
  return match;
}

describe("buildMatchFromView: сетевая проекция без скрытых данных", () => {
  it("собирает состояние только из проекции своего места", () => {
    const match = played(4);
    const view = projectMatch(match, 0);
    const rebuilt = buildMatchFromView(view, 0);

    expect(rebuilt.turn).toBe(view.turn);
    expect(rebuilt.units.map((u) => u.id).sort((a, b) => a - b)).toEqual(view.units.map((u) => u.id).sort((a, b) => a - b));
    expect(rebuilt.buildings.map((b) => b.id).sort((a, b) => a - b)).toEqual(view.buildings.map((b) => b.id).sort((a, b) => a - b));
    // Свои ресурсы и наука переносятся, чужие остаются нулями: их в проекции нет.
    const me = rebuilt.sides.find((s) => s.id === 0)!;
    const rival = rebuilt.sides.find((s) => s.id === 1)!;
    expect(me.supplies).toBe(view.side.supplies);
    expect(me.ap).toBe(view.side.ap);
    expect(me.researched).toEqual(view.side.researched);
    expect(rival.supplies).toBe(0);
    expect(rival.researched).toEqual([]);
    expect(rival.queue).toEqual([]);
  });

  it("не добавляет бойцов и здания, которых нет в собственной проекции", () => {
    const match = played(0);
    const view = projectMatch(match, 0);
    const hiddenUnits = match.units.filter((u) => !view.units.some((v) => v.id === u.id));
    const hiddenBuildings = match.buildings.filter((b) => !view.buildings.some((v) => v.id === b.id));
    const rebuilt = buildMatchFromView(view, 0);
    expect(hiddenUnits.length).toBeGreaterThan(0);
    for (const u of hiddenUnits) expect(rebuilt.units.some((x) => x.id === u.id)).toBe(false);
    for (const b of hiddenBuildings) expect(rebuilt.buildings.some((x) => x.id === b.id)).toBe(false);
    // Карта публична и совпадает по размеру, туман не выдаёт точки соперника скрытыми.
    expect(rebuilt.w).toBe(match.w);
    expect(rebuilt.h).toBe(match.h);
  });

  it("собственные приказы проверяются тем же ядром на собранном состоянии", () => {
    const match = played(2);
    const view = projectMatch(match, 0);
    const rebuilt = buildMatchFromView(view, 0);
    const engineer = view.units.find((u) => u.own && u.role === "engineer");
    expect(engineer).toBeDefined();
    const offsets: [number, number][] = [[300, 0], [0, 300], [0, -300], [-300, 0], [0, 600], [600, 0]];
    let command: StrategicCommand | null = null;
    for (const [dx, dy] of offsets) {
      const candidate: StrategicCommand = { kind: "build", unit: engineer!.id, building: "power", at: [engineer!.x + dx, engineer!.y + dy] };
      if (checkCommand(match, 0, candidate).ok) {
        command = candidate;
        break;
      }
    }
    expect(command).not.toBeNull();
    const real = validatePlan(match, 0, [command!]);
    const net = validatePlan(rebuilt, 0, [command!]);
    expect(real[0]!.ok).toBe(true);
    expect(net.map((c) => [c.ok, c.reason])).toEqual(real.map((c) => [c.ok, c.reason]));
  });

  it("переносит только открытые дороги проекции и не рисует скрытые", () => {
    const match = played(0);
    const index = 5 * match.tw + 5;
    match.terrain[index] = Terrain.Road;
    match.roadMemory[0] = [index];
    match.roadMemory[1] = [];
    const own = buildMatchFromView(projectMatch(match, 0), 0);
    const rival = buildMatchFromView(projectMatch(match, 1), 1);
    expect(own.terrain[index]).toBe(Terrain.Road);
    expect(rival.terrain[index]).not.toBe(Terrain.Road);
  });
});
