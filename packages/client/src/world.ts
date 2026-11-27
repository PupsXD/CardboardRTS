import { previewMove, SCALE, Terrain, TERRAIN_CELL, unitFootprintBlocked, unitTerrainSpeed } from "@cardboard/sim";
import type { Order, PlayerId, Point, State, Unit, UnitId } from "@cardboard/sim";

/** Пикселей на пункт симуляции: 1 единица длины (диаметр юнита) = 20 пикселей. */
export const PX = 0.2;
export const toPx = (v: number): number => v * PX;
export const toPt = (px: number): number => Math.round(px / PX);

/** Цвета картонных фракций (до 8 сторон). */
export const PEN = [0x174fae, 0xb83b2d, 0x26744e, 0x7040a2, 0xc46b1b, 0x187a82, 0x9e2d62, 0x647022] as const;
export const PEN_CSS = ["#174fae", "#b83b2d", "#26744e", "#7040a2", "#c46b1b", "#187a82", "#9e2d62", "#647022"] as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorldOptions {
  /** Сторона карты в единицах длины. */
  size: number;
  unitsPerPlayer: number;
  players: number;
  maxGroup: number;
  ap: number;
  seed: number;
  /** Радиус обзора в единицах длины. По умолчанию симметричные 9 для стартового столкновения. */
  vision?: number;
}

export const DEFAULT_WORLD: WorldOptions = { size: 60, unitsPerPlayer: 125, players: 4, maxGroup: 8, ap: 8, seed: 7, vision: 9 };

type ShapeKind = "wedge" | "arc" | "oval";
interface Formation {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  kind: ShapeKind;
  direction: -1 | 1;
}

const RESERVED_BLUE = 8;
const BODY_DIAMETER = 1;
const MIN_UNIT_SPACING = 1.06;
const MAX_FORMATION_TRIES = 360;

const point = (size: number, x: number, y: number, rx: number, ry: number, kind: ShapeKind, direction: -1 | 1): Formation => ({
  cx: size * x,
  cy: size * y,
  rx: size * rx,
  ry: size * ry,
  kind,
  direction,
});

function formationsFor(player: number, size: number): Formation[] {
  const side = player % 4;
  if (side === 0) {
    return [
      point(size, 0.37, 0.50, 0.13, 0.18, "wedge", 1),
      point(size, 0.46, 0.37, 0.075, 0.09, "arc", 1),
      point(size, 0.36, 0.57, 0.07, 0.06, "arc", 1),
    ];
  }
  if (side === 1) {
    return [
      point(size, 0.63, 0.50, 0.13, 0.18, "wedge", -1),
      point(size, 0.74, 0.32, 0.075, 0.09, "arc", -1),
      point(size, 0.64, 0.57, 0.07, 0.06, "arc", -1),
    ];
  }
  if (side === 2) {
    return [
      point(size, 0.09, 0.12, 0.085, 0.065, "arc", 1),
      point(size, 0.23, 0.14, 0.085, 0.065, "wedge", 1),
      point(size, 0.12, 0.22, 0.075, 0.055, "oval", 1),
    ];
  }
  return [
    point(size, 0.91, 0.12, 0.085, 0.065, "arc", -1),
    point(size, 0.77, 0.14, 0.085, 0.065, "wedge", -1),
    point(size, 0.88, 0.22, 0.075, 0.055, "oval", -1),
  ];
}

function formationCounts(count: number, weights: readonly number[]): number[] {
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const exact = weights.map((weight) => (count * weight) / totalWeight);
  const result = exact.map(Math.floor);
  let remaining = count - result.reduce((sum, n) => sum + n, 0);
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) })).sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remaining; i++) result[order[i % order.length]!.index]!++;
  return result;
}

function sampleFormation(form: Formation, expansion: number, random: () => number): [number, number] {
  const v = random() * 2 - 1;
  const width = Math.sqrt(Math.max(0, 1 - v * v));
  let halfWidth: number;
  let bow: number;
  switch (form.kind) {
    case "wedge":
      halfWidth = form.rx * expansion * (0.58 + 0.42 * width);
      bow = form.direction * form.rx * expansion * 0.42 * width;
      break;
    case "arc":
      halfWidth = form.rx * expansion * (0.28 + 0.72 * width);
      bow = form.direction * form.rx * expansion * 0.5 * width * width;
      break;
    default:
      halfWidth = form.rx * expansion * width;
      bow = 0;
      break;
  }
  const cx = form.cx + bow + (random() * 2 - 1) * halfWidth;
  const cy = form.cy + v * form.ry * expansion;
  // Small seeded variation breaks repeated silhouettes while leaving gaps, arcs, and wedges readable.
  return [cx + (random() - 0.5) * 0.32, cy + (random() - 0.5) * 0.32];
}

function setTerrainCell(terrain: Uint8Array, tw: number, x: number, y: number, value: number): void {
  if (x < 0 || y < 0 || x >= tw || y >= tw) return;
  const index = y * tw + x;
  if (value === Terrain.Blocked || terrain[index] !== Terrain.Blocked) terrain[index] = value;
}

function makeTerrain(size: number, random: () => number): { terrain: Uint8Array; tw: number } {
  const worldPoints = size * SCALE;
  const tw = Math.ceil(worldPoints / TERRAIN_CELL);
  const terrain = new Uint8Array(tw * tw);
  const cell = TERRAIN_CELL / SCALE;

  // Seeded patches give the open field a little variety without turning it into a grid puzzle.
  for (let i = 0; i < 8; i++) {
    const cx = random() * size;
    const cy = random() * size;
    const radius = size * (0.025 + random() * 0.025);
    for (let y = 0; y < tw; y++) {
      for (let x = 0; x < tw; x++) {
        const wx = (x + 0.5) * cell;
        const wy = (y + 0.5) * cell;
        const d = Math.hypot(wx - cx, wy - cy);
        if (d < radius * (0.75 + 0.5 * random())) setTerrainCell(terrain, tw, x, y, Terrain.Rough);
      }
    }
  }

  // A two-cell-thick diagonal cardboard wall. The deliberate center breach remains open and marked as road.
  const ax = size * 0.30;
  const ay = size * 0.70;
  const bx = size * 0.70;
  const by = size * 0.30;
  const vx = bx - ax;
  const vy = by - ay;
  const length = Math.hypot(vx, vy);
  const breachHalf = Math.min(size * 0.06, 3.4);
  const steps = Math.ceil(length / (cell * 0.42));
  let previous: [number, number] | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const along = t * length;
    if (Math.abs(along - length / 2) <= breachHalf) {
      previous = null;
      continue;
    }
    const wx = ax + vx * t;
    const wy = ay + vy * t;
    const cx = Math.floor(wx / cell);
    const cy = Math.floor(wy / cell);
    if (previous) {
      const px: number = previous[0];
      const py: number = previous[1];
      if (cx !== px && cy !== py) {
        // Join diagonal cell steps along an edge so a unit cannot slip through a corner crack.
        if ((cx + cy) % 2 === 0) setTerrainCell(terrain, tw, cx, py, Terrain.Blocked);
        else setTerrainCell(terrain, tw, px, cy, Terrain.Blocked);
      }
    }
    setTerrainCell(terrain, tw, cx, cy, Terrain.Blocked);
    previous = [cx, cy];
  }

  // A broad, clearly traversable paper trail marks the breach and the approach on both sides.
  for (let y = 0; y < tw; y++) {
    for (let x = 0; x < tw; x++) {
      const wx = (x + 0.5) * cell;
      const wy = (y + 0.5) * cell;
      const along = ((wx - ax) * vx + (wy - ay) * vy) / length;
      if (along < 0 || along > length) continue;
      const cross = Math.abs((wx - ax) * vy - (wy - ay) * vx) / length;
      if (Math.abs(along - length / 2) <= breachHalf + cell * 1.5 && cross <= cell * 1.35)
        setTerrainCell(terrain, tw, x, y, Terrain.Road);
    }
  }

  return { terrain, tw };
}

function createPlacementGrid(size: number, tw: number, terrain: Uint8Array) {
  const cell = TERRAIN_CELL / SCALE;
  const binSize = MIN_UNIT_SPACING;
  const buckets = new Map<string, [number, number][]>();
  const key = (x: number, y: number) => `${x},${y}`;
  const points: [number, number][] = [];

  const terrainClear = (x: number, y: number): boolean => {
    const minX = Math.floor((x - BODY_DIAMETER / 2) / cell);
    const maxX = Math.floor((x + BODY_DIAMETER / 2) / cell);
    const minY = Math.floor((y - BODY_DIAMETER / 2) / cell);
    const maxY = Math.floor((y + BODY_DIAMETER / 2) / cell);
    for (let cy = minY; cy <= maxY; cy++) {
      for (let cx = minX; cx <= maxX; cx++) {
        if (cx < 0 || cy < 0 || cx >= tw || cy >= tw || terrain[cy * tw + cx] !== Terrain.Blocked) continue;
        const closestX = Math.max(cx * cell, Math.min(x, (cx + 1) * cell));
        const closestY = Math.max(cy * cell, Math.min(y, (cy + 1) * cell));
        if ((closestX - x) ** 2 + (closestY - y) ** 2 < BODY_DIAMETER * BODY_DIAMETER / 4) return false;
      }
    }
    return true;
  };

  const canPlace = (x: number, y: number): boolean => {
    if (x < BODY_DIAMETER / 2 || y < BODY_DIAMETER / 2 || x > size - BODY_DIAMETER / 2 || y > size - BODY_DIAMETER / 2) return false;
    if (!terrainClear(x, y)) return false;
    const bx = Math.floor(x / binSize);
    const by = Math.floor(y / binSize);
    const minDistance2 = MIN_UNIT_SPACING * MIN_UNIT_SPACING;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        for (const [px, py] of buckets.get(key(bx + ox, by + oy)) ?? []) {
          if ((px - x) ** 2 + (py - y) ** 2 < minDistance2) return false;
        }
      }
    }
    return true;
  };

  const insert = (x: number, y: number): void => {
    const bx = Math.floor(x / binSize);
    const by = Math.floor(y / binSize);
    const bucketKey = key(bx, by);
    const bucket = buckets.get(bucketKey);
    if (bucket) bucket.push([x, y]);
    else buckets.set(bucketKey, [[x, y]]);
    points.push([x, y]);
  };

  // Last resort for unusually large option values: deterministically use any remaining walkable map space.
  const findFreeMapPoint = (random: () => number): [number, number] | null => {
    const step = MIN_UNIT_SPACING;
    const startX = random();
    const startY = random();
    const cols = Math.max(1, Math.floor((size - BODY_DIAMETER) / step));
    const rows = Math.max(1, Math.floor((size - BODY_DIAMETER) / step));
    for (let row = 0; row < rows; row++) {
      const gy = (row + startY) % rows;
      for (let col = 0; col < cols; col++) {
        const gx = (col + startX) % cols;
        const x = BODY_DIAMETER / 2 + gx * step;
        const y = BODY_DIAMETER / 2 + gy * step;
        if (canPlace(x, y)) return [x, y];
      }
    }
    return null;
  };

  return { canPlace, insert, findFreeMapPoint, points };
}

/**
 * First battle: two organic fronts meet around a diagonal breach. The blue reserve remains the first eight unit IDs.
 * Positions are continuous coordinates; only the narrow terrain strip uses the simulation's coarse terrain cells.
 */
export function createWorld(opt: WorldOptions = DEFAULT_WORLD): State {
  const random = mulberry32(opt.seed);
  const size = Math.max(12, opt.size);
  const W = size * SCALE;
  const { terrain, tw } = makeTerrain(size, random);
  const placement = createPlacementGrid(size, tw, terrain);
  const units: Unit[] = [];
  const expansion = Math.max(1, Math.sqrt(opt.unitsPerPlayer / DEFAULT_WORLD.unitsPerPlayer));
  const vision = Math.max(1, opt.vision ?? DEFAULT_WORLD.vision ?? 9) * SCALE;
  let id = 1;

  const placeInFormation = (formation: Formation, baseExpansion: number): [number, number] | null => {
    // If a dense shape fills, widen its wings in measured steps before spilling beyond the faction's deployment area.
    for (const growth of [1, 1.12, 1.26, 1.42, 1.62, 1.85, 2.15]) {
      const scale = baseExpansion * growth;
      for (let attempt = 0; attempt < MAX_FORMATION_TRIES; attempt++) {
        const [x, y] = sampleFormation(formation, scale, random);
        if (placement.canPlace(x, y)) return [x, y];
      }
    }
    return null;
  };

  for (let player = 0; player < opt.players; player++) {
    const reserveCount = player === 0 ? Math.min(RESERVED_BLUE, opt.unitsPerPlayer) : 0;
    if (reserveCount > 0) {
      const reserve = point(size, 0.22, 0.62, 0.045, 0.035, "oval", 1);
      for (let n = 0; n < reserveCount; n++) {
        let placed = placeInFormation(reserve, 1);
        if (!placed) placed = placement.findFreeMapPoint(random);
        if (!placed) throw new Error(`Map has no free space for reserve unit ${n + 1}`);
        placement.insert(...placed);
        units.push(makeUnit(id++, player, placed[0], placed[1], vision));
      }
    }

    const remaining = opt.unitsPerPlayer - reserveCount;
    const counts = formationCounts(remaining, [0.47, 0.27, 0.26]);
    const formations = formationsFor(player, size);
    for (let formationIndex = 0; formationIndex < formations.length; formationIndex++) {
      const formation = formations[formationIndex]!;
      for (let n = 0; n < counts[formationIndex]!; n++) {
        let placed = placeInFormation(formation, expansion);
        // The formation grows naturally with unit count; if it still fills, use the remaining safe map area.
        if (!placed) placed = placement.findFreeMapPoint(random);
        if (!placed) throw new Error(`Map has no free space for player ${player + 1} unit ${n + 1}`);
        placement.insert(...placed);
        units.push(makeUnit(id++, player, placed[0], placed[1], vision));
      }
    }
  }

  return {
    turn: 1,
    w: W,
    h: W,
    terrain,
    tw,
    th: tw,
    ticks: 10,
    maxGroup: opt.maxGroup,
    players: Array.from({ length: opt.players }, (_, player) => ({ id: player, ap: opt.ap })),
    units,
  };
}

// ---------------------------------------------------------------------------------------------
// Выбор бойцов и прогноз маршрута. Чистые функции для клиента: их проверяют тесты без Phaser и DOM.
// ---------------------------------------------------------------------------------------------

/** Экранный допуск клика. В пункты симуляции переводится через зум, поэтому клик удобен на любом масштабе. */
export const TAP_PX = 14;
/** Минимальный радиус выбора: даже на максимальном отдалении попадание не меньше половины диаметра бойца. */
export const MIN_PICK_RADIUS = 40;

/** Экранные пиксели → радиус выбора в пунктах симуляции при текущем зуме камеры. */
export function pickRadius(tapPx: number, zoom: number): number {
  return Math.max(MIN_PICK_RADIUS, Math.round(tapPx / (PX * Math.max(0.05, zoom))));
}

export interface PointPick {
  own: UnitId | null;
  /** Видимый чужой боец под кликом: выбирать его нельзя, но интерфейс должен объяснить почему. */
  enemy: UnitId | null;
}

/** Минимальные поля юнита для выбора: подходят и ядровый Unit, и проекция UnitView. */
export interface PickUnit {
  id: UnitId;
  owner: PlayerId;
  x: number;
  y: number;
}

/** Ближайший свой боец под точкой; если своих нет — ближайший видимый чужой для внятной подсказки. */
export function pickAt(
  units: readonly PickUnit[],
  visible: ReadonlySet<UnitId>,
  player: PlayerId,
  at: Point,
  radius: number,
): PointPick {
  let own: UnitId | null = null;
  let enemy: UnitId | null = null;
  let ownBest = radius * radius;
  let enemyBest = radius * radius;
  for (const u of units) {
    if (!visible.has(u.id)) continue;
    const d = (u.x - at[0]) ** 2 + (u.y - at[1]) ** 2;
    if (u.owner === player) {
      if (d < ownBest) {
        ownBest = d;
        own = u.id;
      }
    } else if (d < enemyBest) {
      enemyBest = d;
      enemy = u.id;
    }
  }
  return { own, enemy };
}

export interface BoxPick {
  /** Не больше `limit` ближайших к центру рамки своих бойцов, порядок — от ближнего к дальнему. */
  ids: UnitId[];
  /** Сколько подходящих бойцов не попало в лимит и осталось в резерве. */
  overflow: number;
}

/**
 * Выбор рамкой. Лимит группы не превышается никогда: при переполнении берутся ближайшие к центру рамки
 * (детерминированно, при равном расстоянии — меньший id), остальные считаются резервом.
 */
export function pickInBox(
  units: readonly PickUnit[],
  visible: ReadonlySet<UnitId>,
  player: PlayerId,
  a: Point,
  b: Point,
  limit: number,
): BoxPick {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const inside: PickUnit[] = [];
  for (const u of units) {
    if (u.owner !== player || !visible.has(u.id)) continue;
    if (u.x >= x0 && u.x <= x1 && u.y >= y0 && u.y <= y1) inside.push(u);
  }
  inside.sort((p, q) => (p.x - cx) ** 2 + (p.y - cy) ** 2 - ((q.x - cx) ** 2 + (q.y - cy) ** 2) || p.id - q.id);
  const cap = Math.max(1, limit | 0);
  return { ids: inside.slice(0, cap).map((u) => u.id), overflow: Math.max(0, inside.length - cap) };
}

export interface RouteForecast {
  /** Успевают ли все до конца маршрута за этот ход. */
  reachAll: boolean;
  /** Доля пути, которую группа проходит за текущий ход (0..1). */
  reachableRatio: number;
  /** Линия маршрута пересекает непроходимую стену: движение оборвётся. */
  wallHits: boolean;
  /** Последняя доступная точка, если маршрут за этот ход не закончен. */
  stopAt: Point | null;
}

const segmentLength = (pts: readonly Point[]): number => {
  let sum = 0;
  for (let i = 0; i < pts.length - 1; i++) sum += Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
  return sum;
};

/**
 * Прогноз маршрута до приказа: достижимая часть за ход и стены на линии.
 * Скрытые юниты не участвуют — прогноз строится только по своим бойцам группы, как и превью ядра.
 */
export function analyzeRoute(state: State, group: readonly Unit[], path: readonly Point[]): RouteForecast {
  if (group.length === 0 || path.length === 0) return { reachAll: true, reachableRatio: 1, wallHits: false, stopAt: null };
  let wallHits = false;
  const leadUnit = group[0]!;
  const domain = leadUnit.domain ?? "land";
  const radius = leadUnit.radius ?? 50;
  const fullPts: Point[] = [[leadUnit.x, leadUnit.y], ...path];
  const step = Math.max(25, Math.trunc(TERRAIN_CELL / 4));
  for (let i = 0; i < fullPts.length - 1 && !wallHits; i++) {
    const [ax, ay] = fullPts[i]!;
    const [bx, by] = fullPts[i + 1]!;
    const length = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.ceil(length / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const px = Math.round(ax + (bx - ax) * t);
      const py = Math.round(ay + (by - ay) * t);
      if (unitTerrainSpeed(state, px, py, domain) === 0 || unitFootprintBlocked(state, px, py, radius, domain)) {
        wallHits = true;
        break;
      }
    }
  }
  const total = segmentLength(path);
  const lead = previewMove(state, group, path)[0] ?? path;
  const travelled = segmentLength(lead);
  const reachAll = total === 0 || travelled >= total - 1;
  return {
    reachAll,
    reachableRatio: total === 0 ? 1 : Math.min(1, travelled / total),
    wallHits,
    stopAt: reachAll ? null : (lead[lead.length - 1] ?? null),
  };
}

/** Короткая подпись приказа для списка плана и подсказок. */
export function orderKindLabel(kind: Order["kind"]): string {
  return kind === "move" ? "маршрут" : kind === "attack" ? "атака" : "оборона";
}

function makeUnit(id: number, owner: number, x: number, y: number, vision: number): Unit {
  return {
    id,
    owner,
    x: Math.round(x * SCALE),
    y: Math.round(y * SCALE),
    hp: 100,
    dmg: 40,
    defense: 20,
    speed: 50,
    radius: 50,
    range: 300,
    vision,
    aoe: 25,
  };
}
