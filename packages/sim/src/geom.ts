import type { Point, State, UnitDomain, UnitId } from "./types.ts";
import { Terrain, TERRAIN_CELL, TERRAIN_SPEED } from "./types.ts";

export const dist2 = (ax: number, ay: number, bx: number, by: number): number =>
  (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

/** Целый корень (floor). Math.sqrt даёт приближение, поэтому результат проверяется целочисленно. */
export function isqrt(n: number): number {
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export const inMap = (s: Pick<State, "w" | "h">, p: Point): boolean =>
  Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= 0 && p[1] >= 0 && p[0] <= s.w && p[1] <= s.h;

/** Юнит, пригодный для залпа: у него есть урон и цель в его собственной дальности. */
export interface AttackCandidate {
  id: UnitId;
  x: number;
  y: number;
  range: number;
  dmg: number;
}

/**
 * Боеспособное подмножество списка юнитов, реально достающее до точки. Тот же критерий, что
 * проверяют правила залпа в ядре и стратегическом слое: урон > 0 и расстояние ≤ range.
 * Порядок ids сохраняется, дубликаты отбрасываются. Общий примитив для обеих сцен и валидации.
 */
export function attackCapableIds(
  units: readonly AttackCandidate[],
  ids: readonly UnitId[],
  at: Point,
): UnitId[] {
  const byId = new Map(units.map((u) => [u.id, u]));
  const seen = new Set<UnitId>();
  const out: UnitId[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const u = byId.get(id);
    if (!u || u.dmg <= 0) continue;
    if (dist2(u.x, u.y, at[0], at[1]) > u.range * u.range) continue;
    out.push(id);
  }
  return out;
}

/** Скорость движения (проценты) в точке; вне карты — 0. */
export function terrainSpeed(s: Pick<State, "terrain" | "tw" | "th" | "w" | "h">, x: number, y: number): number {
  const cx = Math.floor(x / TERRAIN_CELL);
  const cy = Math.floor(y / TERRAIN_CELL);
  if (x < 0 || y < 0 || x > s.w || y > s.h) return 0;
  const ix = Math.min(cx, s.tw - 1);
  const iy = Math.min(cy, s.th - 1);
  return TERRAIN_SPEED[s.terrain[iy * s.tw + ix]!] ?? 0;
}

export function blockingTerrain(terrain: number | undefined): boolean {
  return terrain === Terrain.Blocked || terrain === Terrain.Water;
}

/** Тип твёрдого рельефа под круглым основанием. Касание береговой линии разрешено. */
export function terrainUnderFootprint(
  s: Pick<State, "terrain" | "tw" | "th">, x: number, y: number, radius: number, waterOnly = false,
): number | undefined {
  const cell = TERRAIN_CELL;
  for (let cy = Math.max(0, Math.floor((y - radius) / cell)); cy <= Math.min(s.th - 1, Math.floor((y + radius) / cell)); cy++) {
    for (let cx = Math.max(0, Math.floor((x - radius) / cell)); cx <= Math.min(s.tw - 1, Math.floor((x + radius) / cell)); cx++) {
      const terrain = s.terrain[cy * s.tw + cx];
      if (waterOnly ? terrain !== Terrain.Water : !blockingTerrain(terrain)) continue;
      const nearestX = clamp(x, cx * cell, (cx + 1) * cell);
      const nearestY = clamp(y, cy * cell, (cy + 1) * cell);
      if (dist2(x, y, nearestX, nearestY) < radius * radius) return terrain;
    }
  }
  return undefined;
}

/** Скорость движения с учётом среды юнита (суша, воздух, вода). */
export function unitTerrainSpeed(
  s: Pick<State, "terrain" | "tw" | "th" | "w" | "h">,
  x: number,
  y: number,
  domain: UnitDomain = "land",
): number {
  if (x < 0 || y < 0 || x > s.w || y > s.h) return 0;
  if (domain === "air") return 100;
  const cx = Math.min(Math.floor(x / TERRAIN_CELL), s.tw - 1);
  const cy = Math.min(Math.floor(y / TERRAIN_CELL), s.th - 1);
  const tile = s.terrain[cy * s.tw + cx]!;
  if (domain === "naval") return tile === Terrain.Water ? 100 : 0;
  return TERRAIN_SPEED[tile] ?? 0;
}

/** Проверка непроходимости под круглым основанием юнита для его среды. */
export function unitFootprintBlocked(
  s: Pick<State, "terrain" | "tw" | "th">,
  x: number,
  y: number,
  radius: number,
  domain: UnitDomain = "land",
): boolean {
  if (domain === "air") return false;
  if (domain === "land") return terrainUnderFootprint(s, x, y, radius, true) !== undefined;
  const cell = TERRAIN_CELL;
  for (let cy = Math.max(0, Math.floor((y - radius) / cell)); cy <= Math.min(s.th - 1, Math.floor((y + radius) / cell)); cy++) {
    for (let cx = Math.max(0, Math.floor((x - radius) / cell)); cx <= Math.min(s.tw - 1, Math.floor((x + radius) / cell)); cx++) {
      const tile = s.terrain[cy * s.tw + cx];
      if (tile === Terrain.Water) continue;
      const nearestX = clamp(x, cx * cell, (cx + 1) * cell);
      const nearestY = clamp(y, cy * cell, (cy + 1) * cell);
      if (dist2(x, y, nearestX, nearestY) < radius * radius) return true;
    }
  }
  return false;
}

/** Есть ли клетка воды в пределах радиуса (для размещения верфи у берега). */
export function hasAdjacentWater(
  s: Pick<State, "terrain" | "tw" | "th">,
  x: number,
  y: number,
  radius: number,
): boolean {
  const cell = TERRAIN_CELL;
  for (let cy = Math.max(0, Math.floor((y - radius) / cell)); cy <= Math.min(s.th - 1, Math.floor((y + radius) / cell)); cy++) {
    for (let cx = Math.max(0, Math.floor((x - radius) / cell)); cx <= Math.min(s.tw - 1, Math.floor((x + radius) / cell)); cx++) {
      if (s.terrain[cy * s.tw + cx] !== Terrain.Water) continue;
      const nearestX = clamp(x, cx * cell, (cx + 1) * cell);
      const nearestY = clamp(y, cy * cell, (cy + 1) * cell);
      if (dist2(x, y, nearestX, nearestY) <= radius * radius) return true;
    }
  }
  return false;
}

/**
 * Пройти по ломаной не больше `budget` пунктов. Только целочисленная арифметика (деление затем trunc —
 * детерминированно по IEEE 754). Возвращает новую позицию и индекс следующей точки маршрута.
 */
export function advance(
  x: number,
  y: number,
  wps: readonly Point[],
  wi: number,
  budget: number,
): [x: number, y: number, wi: number] {
  while (budget > 0 && wi < wps.length) {
    const [tx, ty] = wps[wi]!;
    const dx = tx - x;
    const dy = ty - y;
    const d = isqrt(dx * dx + dy * dy);
    if (d <= budget) {
      x = tx;
      y = ty;
      budget -= d;
      wi++;
    } else {
      x += Math.trunc((dx * budget) / d);
      y += Math.trunc((dy * budget) / d);
      budget = 0;
    }
  }
  return [x, y, wi];
}
