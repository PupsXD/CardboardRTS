import {
  blockingTerrain,
  clamp,
  dist2,
  hasAdjacentWater,
  inMap,
  isqrt,
  terrainSpeed,
  terrainUnderFootprint,
  unitFootprintBlocked,
  unitTerrainSpeed,
} from "../geom.ts";
import { MAX_PATH_POINTS, SCALE, TERRAIN_CELL, Terrain } from "../types.ts";
import type { Point, State, Unit, UnitDomain, UnitId } from "../types.ts";
import type { Building, MatchConfig, MatchRejectReason, MatchSide, MatchState, SideId, TerritoryPoint, UnitRole } from "./types.ts";

export { clamp, dist2, hasAdjacentWater, inMap, isqrt, terrainSpeed, unitFootprintBlocked, unitTerrainSpeed };

/** Воспроизводимый ГПСЧ только для оформления карты; правила его не используют. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const sideOf = (match: MatchState, id: SideId): MatchSide | undefined =>
  match.sides.find((s) => s.id === id);

export const sortedSides = (match: MatchState): MatchSide[] => [...match.sides].sort((a, b) => a.id - b.id);

export const unitOf = (match: MatchState, id: UnitId): Unit | undefined => match.units.find((u) => u.id === id);

export const roleOf = (match: MatchState, id: UnitId): UnitRole | undefined => match.roles[id];

export const roleStats = (config: MatchConfig, role: UnitRole) => config.roles[role];

/** Юнит жив, если он есть в матче; hp ядра всегда > 0 после разрешения. */
export const isAlive = (match: MatchState, id: UnitId): boolean => unitOf(match, id) !== undefined;

export const within = (a: Point, b: Point, r: number): boolean => dist2(a[0], a[1], b[0], b[1]) <= r * r;

export const pointOfUnit = (u: Unit): Point => [u.x, u.y];

/** Есть ли у стороны хотя бы одно работающее здание нужного типа. */
export function hasActiveBuilding(match: MatchState, side: SideId, kind: Building["kind"]): boolean {
  return match.buildings.some((b) => b.owner === side && b.kind === kind && b.active);
}

/** Эффективный лимит очереди производства: базовый + 2 при наличии работающей Казармы. */
export function effectiveQueueLimit(match: MatchState, side: SideId): number {
  return match.config.queueLimit + (hasActiveBuilding(match, side, "barracks") ? 2 : 0);
}

/** Сколько ходов осталось до конца перемирия между двумя сторонами (0 — перемирия нет). */
export function truceTurnsBetween(match: Pick<MatchState, "pacts">, a: SideId, b: SideId): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const found = (match.pacts ?? []).find((p) => p.sides[0] === lo && p.sides[1] === hi && p.turnsLeft > 0);
  return found ? found.turnsLeft : 0;
}

/**
 * Источники обзора стороны: свои юниты, работающие здания с обзором, свои точки и эффект разведки шпиона.
 * Радиусы целые, проверка через квадраты расстояний.
 */
export function visionSources(match: MatchState, side: SideId): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (const u of match.units) {
    if (u.owner !== side) continue;
    out.push({ x: u.x, y: u.y, r: u.vision });
  }
  for (const b of match.buildings) {
    if (b.owner !== side || !b.active) continue;
    const vision = match.config.buildings[b.kind].vision;
    if (vision > 0) out.push({ x: b.x, y: b.y, r: vision });
  }
  for (const p of match.points) {
    if (p.owner === side) out.push({ x: p.x, y: p.y, r: match.config.pointVision });
  }
  const me = sideOf(match, side);
  if (me) {
    for (const e of me.effects.recon) out.push({ x: e.x, y: e.y, r: e.radius });
  }
  return out;
}

export function visibleTo(match: MatchState, side: SideId, x: number, y: number): boolean {
  for (const s of visionSources(match, side)) {
    if (dist2(s.x, s.y, x, y) <= s.r * s.r) return true;
  }
  return false;
}

/** Территория снабжения: штаб, работающий склад или своя точка. */
export function inSupply(match: MatchState, side: SideId, p: Point): boolean {
  const cfg = match.config;
  for (const u of match.units) {
    if (u.owner !== side || match.roles[u.id] !== "hq") continue;
    if (within(p, pointOfUnit(u), cfg.supplyRange)) return true;
  }
  for (const b of match.buildings) {
    if (b.owner !== side || !b.active) continue;
    if (b.kind === "depot" && within(p, [b.x, b.y], cfg.depotRange)) return true;
  }
  for (const pt of match.points) {
    if (pt.owner === side && within(p, [pt.x, pt.y], cfg.pointRadius)) return true;
  }
  return false;
}

/** Рядом со своим добытчиком (для размещения ближнего склада у удалённого месторождения). */
export function nearOwnExtractor(match: MatchState, side: SideId, p: Point): boolean {
  const r = match.config.depotRange;
  return match.buildings.some((b) => b.owner === side && b.kind === "extractor" && within(p, [b.x, b.y], r));
}

/** Ближайшее свободное месторождение в пределах радиуса (без уже построенного на нём добытчика). */
export function freeDepositNear(match: MatchState, at: Point, range = match.config.extractorRange): TerritoryPoint | null {
  const taken = new Set(match.buildings.filter((b) => b.kind === "extractor" && b.depositId !== undefined).map((b) => b.depositId!));
  let best: TerritoryPoint | null = null;
  let bestD2 = range * range;
  for (const p of [...match.points].sort((a, b) => a.id - b.id)) {
    if (taken.has(p.id)) continue;
    const d = dist2(p.x, p.y, at[0], at[1]);
    if (d <= bestD2) {
      bestD2 = d;
      best = p;
    }
  }
  return best;
}

export function buildingGroundReason(match: MatchState, at: Point): MatchRejectReason | null {
  const cfg = match.config;
  const r = cfg.buildingRadius;
  if (!inMap(match, at) || at[0] < r || at[1] < r || at[0] > match.w - r || at[1] > match.h - r) return "map-edge";
  const terrain = terrainUnderFootprint(match, at[0], at[1], r);
  if (terrain === Terrain.Water) return "water";
  return terrain === undefined ? null : "blocked-terrain";
}

export function buildingOccupied(
  match: MatchState,
  at: Point,
  viewer?: SideId,
  allowDepositOverlap = false,
  ignoreUnitId?: UnitId,
): boolean {
  const cfg = match.config;
  const r = cfg.buildingRadius;
  const known = (owner: SideId, x: number, y: number) => viewer === undefined || owner === viewer || visibleTo(match, viewer, x, y);
  if (
    match.units.some(
      (u) =>
        u.id !== ignoreUnitId &&
        (u.domain ?? "land") === "land" &&
        dist2(u.x, u.y, at[0], at[1]) < (u.radius + r) ** 2 &&
        known(u.owner, u.x, u.y),
    )
  ) {
    return true;
  }
  for (const b of match.buildings) {
    if (dist2(b.x, b.y, at[0], at[1]) < cfg.buildingSpacing ** 2 && known(b.owner, b.x, b.y)) return true;
  }
  if (!allowDepositOverlap && cfg.procedural && match.points.some((p) => dist2(p.x, p.y, at[0], at[1]) < (r + 85) ** 2)) {
    return true;
  }
  return false;
}

export function buildingPlacementFree(
  match: MatchState,
  at: Point,
  allowDepositOverlap = false,
  ignoreUnitId?: UnitId,
): boolean {
  return !buildingGroundReason(match, at) && !buildingOccupied(match, at, undefined, allowDepositOverlap, ignoreUnitId);
}

/** Покрывает ли трасса дороги хотя бы одну проходимую сухопутную клетку. */
export function roadHasBuildableLand(match: MatchState, path: readonly Point[]): boolean {
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const len = isqrt(dist2(a[0], a[1], b[0], b[1]));
    const steps = Math.max(1, Math.ceil(len / (TERRAIN_CELL / 2)));
    for (let s = 0; s <= steps; s++) {
      const x = a[0] + Math.trunc(((b[0] - a[0]) * s) / steps);
      const y = a[1] + Math.trunc(((b[1] - a[1]) * s) / steps);
      const cx = clamp(Math.floor(x / TERRAIN_CELL), 0, match.tw - 1);
      const cy = clamp(Math.floor(y / TERRAIN_CELL), 0, match.th - 1);
      const tile = match.terrain[cy * match.tw + cx];
      if (!blockingTerrain(tile)) return true;
    }
  }
  return false;
}

/**
 * Поиск связного дорожного маршрута (BFS по клеткам Terrain.Road) между двумя точками.
 * Если checkBlockade=true, клетки рядом с вражескими боевыми юнитами исключаются.
 */
export interface RoadRouteResult {
  connected: boolean;
  blockedByEnemy: boolean;
  path: Point[];
}

export function findRoadRoute(
  match: MatchState,
  side: SideId,
  from: Point,
  to: Point,
  attachRange = match.config.haulRoadAttachRange,
): RoadRouteResult {
  const bfs = (avoidEnemies: boolean): Point[] | null => {
    const startCells: number[] = [];
    const goalCells = new Set<number>();
    const blockedCells = new Set<number>();
    const blockR2 = match.config.roadBlockRadius ** 2;

    if (avoidEnemies) {
      const enemies = match.units.filter((u) => u.owner !== side && u.dmg > 0 && (u.domain ?? "land") !== "air");
      if (enemies.length > 0) {
        for (let cy = 0; cy < match.th; cy++) {
          for (let cx = 0; cx < match.tw; cx++) {
            const idx = cy * match.tw + cx;
            if (match.terrain[idx] !== Terrain.Road) continue;
            const wx = (cx + 0.5) * TERRAIN_CELL;
            const wy = (cy + 0.5) * TERRAIN_CELL;
            if (enemies.some((e) => dist2(e.x, e.y, wx, wy) <= blockR2)) blockedCells.add(idx);
          }
        }
      }
    }

    const r2 = attachRange * attachRange;
    for (let cy = 0; cy < match.th; cy++) {
      for (let cx = 0; cx < match.tw; cx++) {
        const idx = cy * match.tw + cx;
        if (match.terrain[idx] !== Terrain.Road || blockedCells.has(idx)) continue;
        const wx = (cx + 0.5) * TERRAIN_CELL;
        const wy = (cy + 0.5) * TERRAIN_CELL;
        if (dist2(wx, wy, from[0], from[1]) <= r2) startCells.push(idx);
        if (dist2(wx, wy, to[0], to[1]) <= r2) goalCells.add(idx);
      }
    }
    if (startCells.length === 0 || goalCells.size === 0) return null;

    // Сортируем стартовые клетки по близости к from для детерминизма.
    startCells.sort((a, b) => {
      const ax = (a % match.tw + 0.5) * TERRAIN_CELL;
      const ay = (Math.floor(a / match.tw) + 0.5) * TERRAIN_CELL;
      const bx = (b % match.tw + 0.5) * TERRAIN_CELL;
      const by = (Math.floor(b / match.tw) + 0.5) * TERRAIN_CELL;
      return dist2(ax, ay, from[0], from[1]) - dist2(bx, by, from[0], from[1]) || a - b;
    });

    const parent = new Int32Array(match.tw * match.th).fill(-1);
    const seen = new Uint8Array(match.tw * match.th);
    const queue: number[] = [];
    for (const s of startCells) {
      seen[s] = 1;
      queue.push(s);
    }

    let hit = -1;
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head]!;
      if (goalCells.has(cur)) {
        hit = cur;
        break;
      }
      const x = cur % match.tw;
      const y = (cur - x) / match.tw;
      const neighbors = [
        x > 0 ? cur - 1 : -1,
        x + 1 < match.tw ? cur + 1 : -1,
        y > 0 ? cur - match.tw : -1,
        y + 1 < match.th ? cur + match.tw : -1,
      ];
      for (const n of neighbors) {
        if (n < 0 || seen[n] || match.terrain[n] !== Terrain.Road || blockedCells.has(n)) continue;
        seen[n] = 1;
        parent[n] = cur;
        queue.push(n);
      }
    }
    if (hit < 0) return null;

    const cells: number[] = [];
    for (let cur = hit; cur >= 0; cur = parent[cur]!) cells.push(cur);
    cells.reverse();

    const raw: Point[] = cells.map((idx) => [
      Math.round(((idx % match.tw) + 0.5) * TERRAIN_CELL),
      Math.round((Math.floor(idx / match.tw) + 0.5) * TERRAIN_CELL),
    ]);
    raw.push([Math.round(to[0]), Math.round(to[1])]);
    return simplifyRoadPoints(raw, MAX_PATH_POINTS);
  };

  const clear = bfs(true);
  if (clear) return { connected: true, blockedByEnemy: false, path: clear };
  const ignoringEnemies = bfs(false);
  if (ignoringEnemies) return { connected: false, blockedByEnemy: true, path: ignoringEnemies };
  return { connected: false, blockedByEnemy: false, path: [] };
}

/** Упрощает ломаную по углам и укладывает в лимит MAX_PATH_POINTS. */
function simplifyRoadPoints(pts: readonly Point[], maxPoints: number): Point[] {
  if (pts.length <= 2) return [...pts];
  const corners: Point[] = [pts[0]!];
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = corners[corners.length - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    const dx1 = b[0] - a[0];
    const dy1 = b[1] - a[1];
    const dx2 = c[0] - b[0];
    const dy2 = c[1] - b[1];
    if (dx1 * dy2 !== dy1 * dx2) corners.push(b);
  }
  corners.push(pts[pts.length - 1]!);
  if (corners.length <= maxPoints) return corners;
  const out: Point[] = [corners[0]!];
  const inner = maxPoints - 2;
  for (let i = 1; i <= inner; i++) {
    const idx = Math.min(corners.length - 2, Math.max(1, Math.round((i * (corners.length - 1)) / (maxPoints - 1))));
    out.push(corners[idx]!);
  }
  out.push(corners[corners.length - 1]!);
  return out;
}

/** Ближайшее свободное место рядом с точкой с учётом среды юнита (суша, воздух, вода). */
export function freeSpotNear(
  match: MatchState,
  x: number,
  y: number,
  radius: number,
  domain: UnitDomain = "land",
): Point | null {
  const base: Point = [clamp(Math.round(x), radius + 1, match.w - radius - 1), clamp(Math.round(y), radius + 1, match.h - radius - 1)];
  for (let ring = 0; ring <= 14; ring++) {
    const step = Math.max(120, ring * 120);
    for (let i = -ring; i <= ring; i++) {
      const candidates: Point[] = [
        [base[0] + i * 120, base[1] - step],
        [base[0] + i * 120, base[1] + step],
        [base[0] - step, base[1] + i * 120],
        [base[0] + step, base[1] + i * 120],
      ];
      for (const c of candidates) {
        const p: Point = [clamp(c[0], radius + 1, match.w - radius - 1), clamp(c[1], radius + 1, match.h - radius - 1)];
        if (!inMap(match, p)) continue;
        if (unitTerrainSpeed(match, p[0], p[1], domain) === 0) continue;
        if (unitFootprintBlocked(match, p[0], p[1], radius, domain)) continue;
        if (match.units.some((u) => (u.domain ?? "land") === domain && dist2(u.x, u.y, p[0], p[1]) < (u.radius + radius + 10) ** 2)) continue;
        if (
          domain === "land" &&
          match.buildings.some(
            (b) => dist2(b.x, b.y, p[0], p[1]) < (match.config.buildingRadius + 60) ** 2,
          )
        )
          continue;
        return p;
      }
    }
  }
  return null;
}

/** Состояние для ядра: ОД проверяет стратегический слой, ядру передаётся большой бюджет. */
export function coreState(match: MatchState): State {
  return {
    turn: match.turn,
    w: match.w,
    h: match.h,
    terrain: match.terrain,
    tw: match.tw,
    th: match.th,
    ticks: match.ticks,
    maxGroup: match.maxGroup,
    players: match.sideIds.map((id) => ({ id, ap: 1_000_000 })),
    units: match.units,
  };
}

/** Длина ломаной в пунктах (целая, как в ядре). */
export function pathLength(path: readonly Point[]): number {
  let total = 0;
  let prev: Point | null = null;
  for (const p of path) {
    if (prev) total += isqrt(dist2(prev[0], prev[1], p[0], p[1]));
    prev = p;
  }
  return total;
}

/** Обрезает ломаную так, чтобы её целочисленная длина не превышала maxLength. */
export function trimPathToLength(
  path: readonly Point[],
  maxLength: number,
): { path: Point[]; trimmed: boolean; totalLength: number } {
  const totalLength = pathLength(path);
  if (path.length < 2 || totalLength <= maxLength) {
    return { path: path.map((p) => [Math.round(p[0]), Math.round(p[1])] as Point), trimmed: false, totalLength };
  }
  const out: Point[] = [[Math.round(path[0]![0]), Math.round(path[0]![1])]];
  let used = 0;
  for (let i = 1; i < path.length; i++) {
    const a = out[out.length - 1]!;
    const b: Point = [Math.round(path[i]![0]), Math.round(path[i]![1])];
    const seg = isqrt(dist2(a[0], a[1], b[0], b[1]));
    if (seg === 0) continue;
    if (used + seg <= maxLength) {
      out.push(b);
      used += seg;
      continue;
    }
    const rem = Math.max(0, maxLength - used);
    if (rem > 0) {
      let nx = a[0] + Math.trunc(((b[0] - a[0]) * rem) / seg);
      let ny = a[1] + Math.trunc(((b[1] - a[1]) * rem) / seg);
      while (used + isqrt(dist2(a[0], a[1], nx, ny)) > maxLength && (nx !== a[0] || ny !== a[1])) {
        if (nx !== a[0]) nx += nx > a[0] ? -1 : 1;
        if (ny !== a[1]) ny += ny > a[1] ? -1 : 1;
      }
      if (nx !== a[0] || ny !== a[1]) out.push([nx, ny]);
    }
    break;
  }
  return { path: out, trimmed: true, totalLength };
}

/**
 * Поиск обходного маршрута по сетке рельефа (A*) с учётом среды и радиуса основания юнита.
 * Используется для обхода воды и стен при клике-маршруте; детерминирован и укладывается в MAX_PATH_POINTS.
 */
export function findTerrainRoute(
  state: Pick<State, "terrain" | "tw" | "th" | "w" | "h">,
  from: Point,
  to: Point,
  domain: UnitDomain = "land",
  radius = 50,
): Point[] {
  const goal: Point = [clamp(Math.round(to[0]), radius, state.w - radius), clamp(Math.round(to[1]), radius, state.h - radius)];
  if (domain === "air") return [goal];

  const step = Math.max(25, Math.trunc(TERRAIN_CELL / 4));
  const clearPoint = (x: number, y: number): boolean =>
    unitTerrainSpeed(state, x, y, domain) > 0 && !unitFootprintBlocked(state, x, y, radius, domain);

  const segmentClear = (a: Point, b: Point): boolean => {
    const len = isqrt(dist2(a[0], a[1], b[0], b[1]));
    const steps = Math.max(1, Math.ceil(len / step));
    for (let i = 1; i <= steps; i++) {
      const x = a[0] + Math.trunc(((b[0] - a[0]) * i) / steps);
      const y = a[1] + Math.trunc(((b[1] - a[1]) * i) / steps);
      if (!clearPoint(x, y)) return false;
    }
    return true;
  };

  if (segmentClear(from, goal)) return [goal];

  const tw = state.tw;
  const th = state.th;
  const total = tw * th;
  const cellCenter = (cx: number, cy: number): Point => [
    Math.round((cx + 0.5) * TERRAIN_CELL),
    Math.round((cy + 0.5) * TERRAIN_CELL),
  ];
  const cellWalkable = new Uint8Array(total);
  for (let cy = 0; cy < th; cy++) {
    for (let cx = 0; cx < tw; cx++) {
      const [wx, wy] = cellCenter(cx, cy);
      if (clearPoint(wx, wy)) cellWalkable[cy * tw + cx] = 1;
    }
  }

  const nearestWalkableCell = (p: Point): number => {
    const sx = clamp(Math.floor(p[0] / TERRAIN_CELL), 0, tw - 1);
    const sy = clamp(Math.floor(p[1] / TERRAIN_CELL), 0, th - 1);
    if (cellWalkable[sy * tw + sx]) return sy * tw + sx;
    for (let ring = 1; ring <= 4; ring++) {
      let best = -1;
      let bestD = Number.POSITIVE_INFINITY;
      for (let oy = -ring; oy <= ring; oy++) {
        for (let ox = -ring; ox <= ring; ox++) {
          const nx = sx + ox;
          const ny = sy + oy;
          if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
          const idx = ny * tw + nx;
          if (!cellWalkable[idx]) continue;
          const [wx, wy] = cellCenter(nx, ny);
          const d = dist2(wx, wy, p[0], p[1]);
          if (d < bestD) {
            bestD = d;
            best = idx;
          }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  };

  const startIdx = nearestWalkableCell(from);
  const goalIdx = nearestWalkableCell(goal);
  if (startIdx < 0 || goalIdx < 0) return [goal];
  if (startIdx === goalIdx) {
    const c = cellCenter(goalIdx % tw, Math.floor(goalIdx / tw));
    return [clearPoint(goal[0], goal[1]) ? goal : c];
  }

  const gx = goalIdx % tw;
  const gy = Math.floor(goalIdx / tw);
  const gScore = new Float64Array(total).fill(Number.POSITIVE_INFINITY);
  const fScore = new Float64Array(total).fill(Number.POSITIVE_INFINITY);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const inOpen = new Uint8Array(total);
  const open: number[] = [startIdx];
  gScore[startIdx] = 0;
  fScore[startIdx] = Math.hypot(gx - (startIdx % tw), gy - Math.floor(startIdx / tw)) * 10;
  inOpen[startIdx] = 1;

  const dirs: readonly [number, number, number][] = [
    [1, 0, 10],
    [-1, 0, 10],
    [0, 1, 10],
    [0, -1, 10],
    [1, 1, 14],
    [-1, 1, 14],
    [1, -1, 14],
    [-1, -1, 14],
  ];

  let reached = false;
  while (open.length > 0) {
    let bestPos = 0;
    for (let i = 1; i < open.length; i++) {
      if (fScore[open[i]!]! < fScore[open[bestPos]!]!) bestPos = i;
    }
    const cur = open.splice(bestPos, 1)[0]!;
    inOpen[cur] = 0;
    if (cur === goalIdx) {
      reached = true;
      break;
    }
    closed[cur] = 1;
    const cx = cur % tw;
    const cy = (cur - cx) / tw;
    for (const [ox, oy, baseCost] of dirs) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
      const nIdx = ny * tw + nx;
      if (closed[nIdx] || !cellWalkable[nIdx]) continue;
      // Не срезаем углы воды/стен по диагонали.
      if (ox !== 0 && oy !== 0) {
        if (!cellWalkable[cy * tw + nx] || !cellWalkable[ny * tw + cx]) continue;
      }
      const [wx, wy] = cellCenter(nx, ny);
      const spd = Math.max(20, unitTerrainSpeed(state, wx, wy, domain));
      const tentative = gScore[cur]! + (baseCost * 100) / spd;
      if (tentative < gScore[nIdx]!) {
        parent[nIdx] = cur;
        gScore[nIdx] = tentative;
        fScore[nIdx] = tentative + Math.hypot(gx - nx, gy - ny) * 8;
        if (!inOpen[nIdx]) {
          open.push(nIdx);
          inOpen[nIdx] = 1;
        }
      }
    }
  }

  if (!reached) return [goal];

  const raw: Point[] = [];
  for (let cur = goalIdx; cur >= 0; cur = parent[cur]!) {
    raw.push(cellCenter(cur % tw, Math.floor(cur / tw)));
  }
  raw.reverse();
  if (clearPoint(goal[0], goal[1])) raw.push(goal);

  // Сглаживание по прямой видимости, чтобы маршрут был чистым и не дрожал зигзагами.
  const smoothed: Point[] = [];
  let anchor: Point = from;
  let i = 0;
  while (i < raw.length) {
    let farthest = i;
    for (let j = raw.length - 1; j > i; j--) {
      if (segmentClear(anchor, raw[j]!)) {
        farthest = j;
        break;
      }
    }
    const nextPt = raw[farthest]!;
    if (smoothed.length === 0 || smoothed[smoothed.length - 1]![0] !== nextPt[0] || smoothed[smoothed.length - 1]![1] !== nextPt[1]) {
      smoothed.push(nextPt);
    }
    anchor = nextPt;
    i = farthest + 1;
  }

  if (smoothed.length === 0) return [goal];
  if (smoothed.length <= MAX_PATH_POINTS) return smoothed;
  return simplifyRoadPoints(smoothed, MAX_PATH_POINTS);
}

/** Точка на карте; координаты целые. */
export const validPoint = (match: MatchState, p: Point): boolean => inMap(match, p) && Number.isInteger(p[0]) && Number.isInteger(p[1]);

/** Единицы длины в пункты. */
export const unitsToPoints = (v: number): number => Math.round(v * SCALE);

/** Размер клетки рельефа в единицах длины. */
export const terrainCellUnits = TERRAIN_CELL / SCALE;
