import { describe, expect, it } from "vitest";
import { attackCapableIds } from "../src/index.ts";

describe("залп: боеспособное подмножество по правилу дальности", () => {
  const candidates = [
    { id: 1, x: 0, y: 0, range: 250, dmg: 20 },
    { id: 2, x: 0, y: 0, range: 300, dmg: 40 },
    { id: 3, x: 0, y: 0, range: 300, dmg: 0 },
    { id: 4, x: 0, y: 300, range: 250, dmg: 20 },
  ];

  it("оставляет только дамажащих бойцов в собственной дальности", () => {
    expect(attackCapableIds(candidates, [1, 2, 3, 4], [200, 0])).toEqual([1, 2]);
    expect(attackCapableIds(candidates, [1, 2, 3, 4], [260, 0])).toEqual([2]);
    expect(attackCapableIds(candidates, [1, 2, 3, 4], [1000, 0])).toEqual([]);
  });

  it("не дублирует id и сохраняет порядок выбора", () => {
    expect(attackCapableIds(candidates, [2, 1, 2, 4, 1], [0, 100])).toEqual([2, 1, 4]);
  });

  it("дальность считается по той же метрике, что и в правилах (квадрат расстояния)", () => {
    // Ровно на границе 250: 3-4-5 треугольник, точка (150, 200) даёт ровно 250.
    expect(attackCapableIds(candidates, [1], [150, 200])).toEqual([1]);
    expect(attackCapableIds(candidates, [1], [151, 200])).toEqual([]);
  });
});
