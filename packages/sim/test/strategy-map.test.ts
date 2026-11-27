import { describe, expect, it } from "vitest";
import {
  auditMatchMap,
  checkCommand,
  createMatch,
  DEFAULT_MATCH_CONFIG,
  nearestNeutralPoint,
  previewMove,
  PROCEDURAL_MATCH_CONFIG,
  SCALE,
  Terrain,
  TERRAIN_CELL,
  terrainSpeed,
  terrainUnderFootprint,
} from "../src/index.ts";
import type { MatchState, SideId } from "../src/index.ts";

const hqOf = (m: MatchState, side: SideId) => m.units.find((u) => u.owner === side && m.roles[u.id] === "hq")!;

/** Отпечаток карты: рельеф, старты и координаты точек. */
function mapSignature(m: MatchState): string {
  return JSON.stringify({
    seed: m.seed,
    terrain: [...m.terrain],
    hq: m.sideIds.map((side) => {
      const hq = hqOf(m, side);
      return [hq.x, hq.y];
    }),
    points: m.points.map((p) => [p.id, p.x, p.y, p.owner, p.income]),
  });
}

describe("процедурная карта: повторяемость и различие", () => {
  it("тот же явный seed даёт ту же карту, другой seed меняет рельеф и точки", () => {
    const a = createMatch(structuredClone(PROCEDURAL_MATCH_CONFIG), 12345);
    const b = createMatch(structuredClone(PROCEDURAL_MATCH_CONFIG), 12345);
    const c = createMatch(structuredClone(PROCEDURAL_MATCH_CONFIG), 54321);
    expect(mapSignature(a)).toBe(mapSignature(b));
    expect(a.seed).toBe(12345);

    const pointsA = a.points.map((p) => `${p.x},${p.y}`).join("|");
    const pointsC = c.points.map((p) => `${p.x},${p.y}`).join("|");
    expect(pointsC).not.toBe(pointsA);
    expect([...new Set(c.terrain)]).toEqual(expect.arrayContaining([Terrain.Water, Terrain.Hill, Terrain.Crest, Terrain.Lowland]));
    // Различие не только в декоре: реально меняется рельеф в клетках.
    const terrainDiff = a.terrain.filter((t, i) => t !== c.terrain[i]).length;
    expect(terrainDiff).toBeGreaterThan(0);
  });

  it("фиксированный профиль не зависит от seed", () => {
    const a = createMatch(structuredClone(DEFAULT_MATCH_CONFIG), 1);
    const b = createMatch(structuredClone(DEFAULT_MATCH_CONFIG), 999);
    expect(a.points.map((p) => [p.x, p.y])).toEqual(b.points.map((p) => [p.x, p.y]));
    expect(a.terrain).toEqual(b.terrain);
    const hq = hqOf(a, 0);
    expect([hq.x, hq.y]).toEqual([Math.round(0.12 * a.w), Math.round(0.88 * a.h)]);
    const center = a.points.find((p) => p.x === a.w / 2 && p.y === a.h / 2);
    expect(center).toBeDefined();
    expect(center!.owner).toBe(-1);
  });

  it("старты и точки симметричны: у всех сторон одинаковый набор расстояний", () => {
    for (const sides of [2, 3, 4]) {
      const m = createMatch({ ...structuredClone(PROCEDURAL_MATCH_CONFIG), sides }, 77);
      const distances = m.sideIds.map((side) => {
        const hq = hqOf(m, side);
        return m.points
          .filter((p) => p.owner === -1)
          .map((p) => Math.round(Math.hypot(p.x - hq.x, p.y - hq.y)))
          .sort((x, y) => x - y);
      });
      for (const list of distances) expect(list).toEqual(distances[0]);
    }
  });
});

describe("процедурная карта: валидность стартов и доступность", () => {
  it("для 2–4 сторон и диапазона seed все старты и точки годны и связаны", () => {
    const problems: string[] = [];
    for (const sides of [2, 3, 4]) {
      for (let seed = 0; seed < 30; seed++) {
        const m = createMatch({ ...structuredClone(PROCEDURAL_MATCH_CONFIG), sides }, seed);
        const issues = auditMatchMap(m);
        for (const issue of issues) problems.push(`sides=${sides} seed=${seed}: ${issue}`);

        expect(m.points.filter((p) => p.owner === -1)).toHaveLength(9);
        expect([...new Set(m.terrain)]).toEqual(expect.arrayContaining([Terrain.Water, Terrain.Hill, Terrain.Crest, Terrain.Lowland]));
        expect(m.sideIds).toHaveLength(sides);
        for (const side of m.sideIds) {
          const hq = hqOf(m, side);
          expect(hq.x).toBeGreaterThanOrEqual(hq.radius);
          expect(hq.y).toBeGreaterThanOrEqual(hq.radius);
          expect(hq.x).toBeLessThanOrEqual(m.w - hq.radius);
          expect(hq.y).toBeLessThanOrEqual(m.h - hq.radius);
          const home = m.points.find((p) => p.owner === side);
          expect(home).toBeDefined();
          expect(home!.resource).toBe("materials");
          expect(home!.yield).toBe(m.config.materialsYield);
          expect(nearestNeutralPoint(m, [hq.x, hq.y])?.distance).toBeLessThan(1800);
          expect(m.units.filter((u) => u.owner === side).map((u) => m.roles[u.id])).toEqual(["hq", "engineer", "harvester", "scout", "line"]);
        }
        // Стартовые тела не накладываются и не выходят за карту.
        const startUnits = m.units;
        for (const u of startUnits) {
          expect(u.x - u.radius).toBeGreaterThanOrEqual(0);
          expect(u.y - u.radius).toBeGreaterThanOrEqual(0);
          expect(u.x + u.radius).toBeLessThanOrEqual(m.w);
          expect(u.y + u.radius).toBeLessThanOrEqual(m.h);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("стартовая точка каждой стороны даёт месторождение стройматериалов и лежит в её углу", () => {
    for (const sides of [2, 3, 4]) {
      const m = createMatch({ ...structuredClone(PROCEDURAL_MATCH_CONFIG), sides }, 2026);
      for (const side of m.sideIds) {
        const home = m.points.find((p) => p.owner === side)!;
        const hq = hqOf(m, side);
        expect(Math.hypot(home.x - hq.x, home.y - hq.y)).toBeLessThan(m.config.pointRadius * 2);
        expect(home.resource).toBe("materials");
        expect(home.yield).toBe(m.config.materialsYield);
      }
    }
  });

  it("координаты стартов и точек целые и в пунктах карты", () => {
    const m = createMatch(structuredClone(PROCEDURAL_MATCH_CONFIG), 8);
    for (const p of m.points) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(m.w);
      expect(p.y).toBeLessThanOrEqual(m.h);
    }
    for (const u of m.units) {
      expect(u.x).toBe(Math.round(u.x));
      expect(u.y).toBe(Math.round(u.y));
    }
    expect(m.w).toBe(Math.round(m.config.size * SCALE));
  });

  it("берег блокирует движение и всё основание постройки, а высоты и низины замедляют", () => {
    const m = createMatch(PROCEDURAL_MATCH_CONFIG, 2026);
    const engineer = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const atCell = (index: number) => [(index % m.tw + 0.5) * TERRAIN_CELL, (Math.floor(index / m.tw) + 0.5) * TERRAIN_CELL] as const;
    for (const [terrain, speed] of [[Terrain.Water, 0], [Terrain.Hill, 80], [Terrain.Lowland, 70]] as const) {
      expect(terrainSpeed(m, ...atCell(m.terrain.indexOf(terrain)))).toBe(speed);
    }
    const shore = m.terrain.findIndex((t, i) => i % m.tw > 1 && t === Terrain.Water && m.terrain[i - 1] === Terrain.Plain && m.terrain[i - 2] === Terrain.Plain);
    expect(shore).toBeGreaterThan(0);
    const [x, y] = atCell(shore);
    expect(terrainSpeed(m, x - 101, y)).toBe(100);
    expect(checkCommand(m, 0, { kind: "build", unit: engineer.id, building: "depot", at: [x - 101, y] })).toMatchObject({ ok: false, reason: "water" });
    const traces = previewMove(mWithArmy(m), [{ ...engineer, x: x - 300, y }], [[x + 400, y]]);
    expect(traces[0]!.length).toBeGreaterThan(1);
    expect(traces[0]!.at(-1)![0]).toBeLessThan(x - TERRAIN_CELL / 2);
    for (const [px, py] of traces[0]!) expect(terrainUnderFootprint(m, px, py, engineer.radius)).toBeUndefined();
  });
});

function mWithArmy(m: MatchState) {
  return { ...m, players: m.sides.map(({ id, ap }) => ({ id, ap })) };
}
