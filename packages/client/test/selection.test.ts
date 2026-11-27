import { describe, expect, it } from "vitest";
import { TERRAIN_CELL } from "@cardboard/sim";
import type { State, Unit } from "@cardboard/sim";
import { analyzeRoute, pickAt, pickInBox, pickRadius } from "../src/world.ts";

const unit = (id: number, owner: number, x: number, y: number): Unit => ({
  id,
  owner,
  x,
  y,
  hp: 100,
  dmg: 40,
  defense: 20,
  speed: 50,
  radius: 50,
  range: 300,
  vision: 900,
  aoe: 25,
});

/** Плоская карта 2000×2000; стена — колонка ячеек рельефа. */
function field(units: Unit[], wallColumns: readonly number[] = []): State {
  const tw = 10;
  const terrain = new Uint8Array(tw * tw);
  for (const column of wallColumns) for (let y = 0; y < tw; y++) terrain[y * tw + column] = 3;
  return { turn: 1, w: 2000, h: 2000, terrain, tw, th: tw, ticks: 10, maxGroup: 8, players: [{ id: 0, ap: 8 }], units };
}

const all = (units: readonly Unit[]): Set<number> => new Set(units.map((u) => u.id));

describe("экранный допуск клика", () => {
  it("переводится из пикселей в пункты по зуму: на 0.35 шире, на 4 — не меньше половины бойца", () => {
    expect(pickRadius(14, 1)).toBe(70);
    expect(pickRadius(14, 0.35)).toBeGreaterThan(pickRadius(14, 1));
    expect(pickRadius(14, 4)).toBe(40);
    expect(pickRadius(14, 1)).toBeGreaterThanOrEqual(40);
  });
});

describe("клик ЛКМ: свой боец и чужой", () => {
  const own = unit(1, 0, 100, 100);
  const ownFar = unit(2, 0, 1000, 100);
  const enemy = unit(3, 1, 140, 100);
  const state = field([own, ownFar, enemy]);

  it("берёт ближайшего своего и предпочитает его чужому рядом", () => {
    expect(pickAt(state.units, all(state.units), 0, [104, 100], 70)).toEqual({ own: 1, enemy: 3 });
  });

  it("без своего под кликом отдаёт видимого чужого для подсказки", () => {
    expect(pickAt(state.units, all(state.units), 0, [140, 100], 40)).toEqual({ own: null, enemy: 3 });
  });

  it("не видит скрытых юнитов: чужой вне обзора не попадает в подсказку", () => {
    const visible = new Set([1, 2]);
    expect(pickAt(state.units, visible, 0, [140, 100], 30)).toEqual({ own: null, enemy: null });
  });
});

describe("рамка ЛКМ: лимит группы и резерв", () => {
  const ids = [1, 2, 3, 4, 5, 6];
  const units = [
    unit(1, 0, 400, 500),
    unit(2, 0, 600, 500),
    unit(3, 0, 500, 450),
    unit(4, 0, 500, 600),
    unit(5, 0, 500, 500),
    unit(6, 0, 480, 480),
    unit(7, 1, 500, 500),
  ];

  it("при переполнении оставляет ближайших к центру рамки и считает резерв", () => {
    const pick = pickInBox(units, new Set(ids), 0, [400, 400], [600, 600], 3);
    expect(pick.ids).toEqual([5, 6, 3]);
    expect(pick.overflow).toBe(3);
  });

  it("не берёт чужих и скрытых", () => {
    const pick = pickInBox(units, new Set([1, 2, 3]), 0, [450, 450], [550, 550], 8);
    expect(pick.ids).toEqual([3]);
    expect(pick.overflow).toBe(0);
  });

  it("лимит никогда не превышается, при равном расстоянии порядок по id", () => {
    const pair = [unit(9, 0, 460, 500), unit(8, 0, 540, 500)];
    const pick = pickInBox(pair, new Set([8, 9]), 0, [400, 400], [600, 600], 1);
    expect(pick.ids).toEqual([8]);
    expect(pick.overflow).toBe(1);
  });
});

describe("прогноз маршрута", () => {
  it("короткий маршрут достижим за ход без стены", () => {
    const state = field([unit(1, 0, 500, 1000)]);
    const forecast = analyzeRoute(state, state.units, [[1000, 1000], [1500, 1000]]);
    expect(forecast.wallHits).toBe(false);
    expect(forecast.reachAll).toBe(true);
    expect(forecast.stopAt).toBeNull();
  });

  it("длинный маршрут обрывается бюджетом движения и даёт долю пути", () => {
    const state = field([unit(1, 0, 500, 1000)]);
    const forecast = analyzeRoute(state, state.units, [[1000, 1000], [2500, 1000]]);
    expect(forecast.reachAll).toBe(false);
    expect(forecast.reachableRatio).toBeGreaterThan(0.2);
    expect(forecast.reachableRatio).toBeLessThan(1);
    expect(forecast.stopAt).not.toBeNull();
  });

  it("стена на линии видна сразу, даже если по бюджету путь короткий", () => {
    const state = field([unit(1, 0, 800, 1000)], [5]);
    const forecast = analyzeRoute(state, state.units, [[1000, 1000], [1400, 1000]]);
    expect(forecast.wallHits).toBe(true);
    expect(forecast.reachAll).toBe(false);
  });

  it("пустая группа или пустой маршрут ничего не обещают и не падают", () => {
    const state = field([]);
    expect(analyzeRoute(state, [], [[1000, 1000]])).toEqual({ reachAll: true, reachableRatio: 1, wallHits: false, stopAt: null });
    expect(analyzeRoute(state, [unit(1, 0, 500, 500)], [])).toEqual({ reachAll: true, reachableRatio: 1, wallHits: false, stopAt: null });
  });

  it("узкий проход на дороге предсказывается тем же способом, что и стена", () => {
    const state = field([unit(1, 0, 500, 500)], []);
    state.terrain[0] = 3;
    const forecast = analyzeRoute(state, state.units, [[100, 100], [300, 100]]);
    expect(forecast.wallHits).toBe(true);
  });
});
