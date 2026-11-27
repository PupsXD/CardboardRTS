// Процедурная раскладка стратегической карты: старты 2–8 сторон, месторождения стройматериалов
// и топлива, водоёмы с узким сухим проходом, запасной сухой обход и прибрежная вода для верфей.
// Генератор детерминирован по явному seed и не использует Math.random.

import { SCALE, TERRAIN_CELL, Terrain } from "../types.ts";
import type { Point } from "../types.ts";
import { blockingTerrain, clamp, dist2, terrainSpeed, terrainUnderFootprint } from "../geom.ts";
import type { MatchConfig, MatchState, ResourceKind, SideId } from "./types.ts";
import { seededRandom } from "./util.ts";

export interface DepositPlan {
  at: Point;
  resource: ResourceKind;
  yield: number;
}

/** Стартовые координаты сторон и месторождения — результат генератора. */
export interface MapLayout {
  /** Базовая точка штаба для каждой стороны, в пунктах. */
  starts: Point[];
  /** Месторождения (нейтральные и ближние) с ресурсом и объёмом партии. */
  deposits: DepositPlan[];
  /** Legacy-список нейтральных точек (координаты месторождений). */
  neutral: Point[];
  /** Все опорные стартовые точки симметрии карты. */
  corners: Point[];
}

const START_SPREAD_LIMIT = 0.04;
const START_MIN_FRACTION = 0.08;
const START_MAX_FRACTION = 0.92;
const NEUTRAL_START_CLEARANCE = 8;

const round = (v: number): number => Math.round(v);

/**
 * Старты и месторождения по seed для 2–8 сторон.
 * При 2–4 сторонах используется 4-сторонняя симметрия углов; при 5–8 — 8-точечное кольцо
 * (4 угла + 4 середины сторон) с равными расстояниями до ближайших месторождений.
 */
export function planProceduralLayout(config: MatchConfig, sides: number, seed: number): MapLayout {
  const W = round(config.size * SCALE);
  const random = seededRandom(seed >>> 0);
  const spread = Math.max(0, Math.min(START_SPREAD_LIMIT, config.startSpread));
  const jx = (random() * 2 - 1) * spread;
  const jy = (random() * 2 - 1) * spread;
  const lowX = Math.min(START_MAX_FRACTION, Math.max(START_MIN_FRACTION, 0.12 + jx));
  const lowY = Math.min(START_MAX_FRACTION, Math.max(START_MIN_FRACTION, 0.12 + jy));
  const highX = 1 - lowX;
  const highY = 1 - lowY;

  const cornerFractions: readonly (readonly [number, number])[] =
    sides <= 4
      ? [
          [lowX, highY],
          [highX, lowY],
          [highX, highY],
          [lowX, lowY],
        ]
      : [
          [lowX, highY],
          [highX, lowY],
          [highX, highY],
          [lowX, lowY],
          [0.5, highY],
          [0.5, lowY],
          [lowX, 0.5],
          [highX, 0.5],
        ];

  const corners = cornerFractions.map(([fx, fy]) => [round(fx * W), round(fy * W)] as Point);
  const starts = corners.slice(0, Math.max(2, Math.min(8, sides)));

  const deposits: DepositPlan[] = [];
  const matY = config.materialsYield;
  const fuelY = config.fuelYield;
  const rich = config.richBonus;

  // Центр карты: богатое спорное месторождение стройматериалов.
  deposits.push({ at: [round(W / 2), round(W / 2)], resource: "materials", yield: matY + rich });

  // Спорные фланговые месторождения (топливо на севере/юге и стройматериалы на западе/востоке).
  const northY = 0.14 + random() * 0.08;
  const eastX = 0.14 + random() * 0.08;
  if (sides <= 4) {
    deposits.push({ at: [round(W / 2), round(northY * W)], resource: "fuel", yield: fuelY + rich });
    deposits.push({ at: [round(W / 2), round(W - northY * W)], resource: "fuel", yield: fuelY + rich });
    deposits.push({ at: [round(eastX * W), round(W / 2)], resource: "materials", yield: matY + 1 });
    deposits.push({ at: [round(W - eastX * W), round(W / 2)], resource: "materials", yield: matY + 1 });
  } else {
    // При 5–8 сторонах середины сторон заняты штабами: спорные источники ближе к центральному кольцу.
    deposits.push({ at: [round(W * 0.5), round(W * 0.28)], resource: "fuel", yield: fuelY + rich });
    deposits.push({ at: [round(W * 0.5), round(W * 0.72)], resource: "fuel", yield: fuelY + rich });
    deposits.push({ at: [round(W * 0.28), round(W * 0.5)], resource: "fuel", yield: fuelY + rich });
    deposits.push({ at: [round(W * 0.72), round(W * 0.5)], resource: "fuel", yield: fuelY + rich });
  }

  // Ближние месторождения у каждого старта:
  // - ближнее месторождение топлива на подходе к центру (или стройматериалов — зависит от стороны:
  //   у каждого штаба уже есть ближний домашний источник стройматериалов, а этот — ближнее топливо!).
  for (const [x, y] of corners) {
    const dx = W / 2 - x;
    const dy = W / 2 - y;
    const dist = Math.hypot(dx, dy) || 1;
    const inset = Math.min(W * 0.155, 1450);
    const fx = round(x + (dx / dist) * inset);
    const fy = round(y + (dy / dist) * inset);
    deposits.push({ at: [fx, fy], resource: "fuel", yield: fuelY });
  }

  const cleared = keepClearOfStarts(
    deposits.map((d) => d.at),
    corners,
    NEUTRAL_START_CLEARANCE * SCALE,
    W,
  );
  const finalDeposits: DepositPlan[] = deposits.map((d, i) => ({ ...d, at: cleared[i]! }));
  return {
    corners,
    starts,
    deposits: finalDeposits,
    neutral: finalDeposits.map((d) => d.at),
  };
}

/**
 * Рельеф процедурной карты: водоёмы (пригодные для верфей и флота), узкие сухие проходы и
 * запасные сухие обходы к центру и месторождениям, плюс высоты и низины.
 */
export function fillProceduralTerrain(terrain: Uint8Array, tw: number, th: number, width: number, layout: MapLayout, seed: number): void {
  const rng = seededRandom(seed ^ 0xa4732cd1);
  const relief = [
    { x: 0.30 + rng() * 0.035, y: 0.14 + rng() * 0.035, rx: 0.088 + rng() * 0.018, ry: 0.068 + rng() * 0.02, kind: Terrain.Water },
    { x: 0.36 + rng() * 0.035, y: 0.33 + rng() * 0.04, rx: 0.11, ry: 0.092, kind: Terrain.Hill },
    { x: 0.14 + rng() * 0.04, y: 0.35 + rng() * 0.035, rx: 0.087, ry: 0.105, kind: Terrain.Lowland },
  ];
  const phase = rng() * Math.PI * 2;
  const center: Point = [width / 2, width / 2];
  // Гарантируем два сухих пути: прямой проход к центру и фланговый обход между источниками.
  const dryRoutes: { from: Point; to: Point }[] = [
    ...layout.corners.map((from) => ({ from, to: center })),
    ...layout.neutral.map((from) => ({ from, to: center })),
  ];
  const corridor = Math.max(240, width * 0.032);
  const startClearance = Math.max(660, width * 0.078);
  for (let cy = 0; cy < th; cy++) {
    for (let cx = 0; cx < tw; cx++) {
      const x = Math.min(width, (cx + 0.5) * TERRAIN_CELL);
      const y = Math.min(width, (cy + 0.5) * TERRAIN_CELL);
      if (layout.corners.some(([sx, sy]) => dist2(x, y, sx, sy) <= startClearance ** 2)) continue;
      if (layout.neutral.some(([px, py]) => dist2(x, y, px, py) <= corridor ** 2)) continue;
      const fx = Math.min(x, width - x) / width;
      const fy = Math.min(y, width - y) / width;
      for (const layer of relief) {
        const dx = (fx - layer.x) / layer.rx;
        const dy = (fy - layer.y) / layer.ry;
        const angle = Math.atan2(dy, dx);
        const shore = 1 + 0.14 * Math.sin(angle * 3 + phase) + 0.09 * Math.cos(angle * 5 - phase);
        const depth = (dx * dx + dy * dy) / (shore * shore);
        if (depth > 1) continue;
        if (layer.kind === Terrain.Water && dryRoutes.some(({ from, to }) => distanceToSegmentSquared(x, y, from, to) <= corridor ** 2)) continue;
        terrain[cy * tw + cx] = layer.kind === Terrain.Hill && depth < 0.36 ? Terrain.Crest : layer.kind;
        break;
      }
    }
  }
}

function distanceToSegmentSquared(x: number, y: number, from: Point, to: Point): number {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = dx * dx + dy * dy;
  const t = length ? clamp(((x - from[0]) * dx + (y - from[1]) * dy) / length, 0, 1) : 0;
  return dist2(x, y, from[0] + t * dx, from[1] + t * dy);
}

/** Гарантия, что стартовая точка стороны действительно есть в состоянии. */
export function hqPointOf(match: MatchState, side: SideId): Point | null {
  for (let i = 0; i < match.units.length; i++) {
    const u = match.units[i]!;
    if (u.owner !== side || match.roles[u.id] !== "hq") continue;
    return [u.x, u.y];
  }
  return null;
}

/** Нейтральное месторождение, ближайшее к указанной позиции. */
export function nearestNeutralPoint(match: MatchState, from: Point): { point: MatchState["points"][number]; distance: number } | null {
  let best: MatchState["points"][number] | null = null;
  let bestD2 = Infinity;
  for (const p of match.points) {
    if (p.owner !== -1) continue;
    const d = dist2(from[0], from[1], p.x, p.y);
    if (d < bestD2) {
      bestD2 = d;
      best = p;
    }
  }
  return best ? { point: best, distance: Math.round(Math.sqrt(bestD2)) } : null;
}

/**
 * Проверка карты после создания: старты и месторождения в границах и на проходимом рельефе,
 * тела не перекрываются, у каждой стороны есть штаб, сухой путь между стартами и источниками.
 */
export function auditMatchMap(match: MatchState): string[] {
  const issues: string[] = [];
  const W = match.w;
  const H = match.h;
  const inside = (x: number, y: number, r: number): boolean => x - r >= 0 && y - r >= 0 && x + r <= W && y + r <= H;

  for (const u of match.units) {
    if (!inside(u.x, u.y, u.radius)) issues.push(`unit ${u.id}: вне границ карты`);
    if (terrainSpeed(match, u.x, u.y) === 0 || terrainUnderFootprint(match, u.x, u.y, u.radius) !== undefined) {
      issues.push(`unit ${u.id}: на непроходимом рельефе`);
    }
  }
  for (let i = 0; i < match.units.length; i++) {
    const a = match.units[i]!;
    for (let j = i + 1; j < match.units.length; j++) {
      const b = match.units[j]!;
      if (dist2(a.x, a.y, b.x, b.y) < (a.radius + b.radius) * (a.radius + b.radius)) {
        issues.push(`units ${a.id}/${b.id}: тела перекрываются`);
      }
    }
  }
  for (const p of match.points) {
    if (!inside(p.x, p.y, 0)) issues.push(`point ${p.id}: вне границ карты`);
    if (terrainSpeed(match, p.x, p.y) === 0) issues.push(`point ${p.id}: на непроходимом рельефе`);
  }

  const origin = hqPointOf(match, match.sideIds[0]!);
  const reachable = origin ? reachableCells(match, origin) : new Uint8Array(match.tw * match.th);
  const connected = (x: number, y: number) => !!reachable[cellIndex(match, x, y)];
  for (const point of match.points) {
    if (!connected(point.x, point.y)) issues.push(`point ${point.id}: нет сухого маршрута от старта`);
  }
  for (const side of match.sideIds) {
    const hq = hqPointOf(match, side);
    if (!hq) {
      issues.push(`side ${side}: нет штаба`);
      continue;
    }
    const home = match.points.find((p) => p.owner === side);
    if (!home) issues.push(`side ${side}: нет своего стартового месторождения`);
    if (!connected(hq[0], hq[1])) issues.push(`side ${side}: штаб отрезан от остальных стартов`);
  }

  return issues;
}

/** Двигает слишком близкие к стартам месторождения по детерминированному кольцу. */
function keepClearOfStarts(points: Point[], starts: readonly Point[], clearance: number, worldWidth: number): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    let point: Point = [p[0], p[1]];
    if (starts.some((s) => dist2(s[0], s[1], point[0], point[1]) < clearance * clearance)) {
      for (let ring = 0; ring < 12; ring++) {
        const candidate: Point = [
          round(point[0] + (ring % 2 === 0 ? 1 : -1) * (ring + 1) * TERRAIN_CELL),
          round(point[1] + (ring % 4 < 2 ? 1 : -1) * (ring + 1) * TERRAIN_CELL),
        ];
        const c: Point = [
          Math.min(worldWidth - 1, Math.max(1, candidate[0])),
          Math.min(worldWidth - 1, Math.max(1, candidate[1])),
        ];
        if (!starts.some((s) => dist2(s[0], s[1], c[0], c[1]) < clearance * clearance)) {
          point = c;
          break;
        }
      }
    }
    out.push(point);
  }
  return out;
}

function cellIndex(match: MatchState, x: number, y: number): number {
  return Math.min(match.th - 1, Math.floor(y / TERRAIN_CELL)) * match.tw + Math.min(match.tw - 1, Math.floor(x / TERRAIN_CELL));
}

function reachableCells(match: MatchState, from: Point): Uint8Array {
  const start = cellIndex(match, from[0], from[1]);
  const seen = new Uint8Array(match.tw * match.th);
  if (match.terrain[start] === undefined || blockingTerrain(match.terrain[start])) return seen;
  const queue: number[] = [start];
  seen[start] = 1;
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const x = index % match.tw;
    const y = (index - x) / match.tw;
    const next = [
      x > 0 ? index - 1 : -1,
      x + 1 < match.tw ? index + 1 : -1,
      y > 0 ? index - match.tw : -1,
      y + 1 < match.th ? index + match.tw : -1,
    ];
    for (const n of next) {
      if (n < 0 || seen[n] || blockingTerrain(match.terrain[n])) continue;
      seen[n] = 1;
      queue.push(n);
    }
  }
  return seen;
}
