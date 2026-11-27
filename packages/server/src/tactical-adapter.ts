// Эталонный адаптер транспорта к существующему ядру @cardboard/sim.
//
// Это НЕ стратегический матч CRTS-009 и не финальная карта: маленький эталонный сценарий
// (плоская карта, по 12 бойцов в углах), нужный, чтобы доказать реальными HTTP-запросами
// create/view/validate/resolve/ai на настоящем resolve и настоящем фильтре тумана.
// Когда API стратегической симуляции готов, адаптер заменяется целиком — HTTP не меняется.

import {
  MAX_PATH_POINTS,
  SCALE,
  TERRAIN_CELL,
  botOrders,
  filterEventsFor,
  resolveTurn,
  visibleUnits,
} from "@cardboard/sim";
import type { Order, Point, State, Unit } from "@cardboard/sim";
import type { MatchEngine, MatchSetup, PlanCheck, PlanReject, ResolveOutcome, SeatId } from "./types.ts";

export const MAP_SIZE = 40;
export const UNITS_PER_PLAYER = 12;
const MAX_ORDERS_PER_PLAN = 32;
const MAX_GROUP_UNITS = 64;
const FORMATION_COLUMNS = 4;
const FORMATION_GAP = 140;

const UNIT_STATS = {
  hp: 100,
  dmg: 40,
  defense: 20,
  speed: 50,
  radius: 50,
  range: 300,
  vision: 900,
  aoe: 100,
} as const;

export interface TacticalPlan {
  orders: Order[];
}

export interface TacticalUnitView {
  id: number;
  owner: SeatId;
  x: number;
  y: number;
  hp: number;
  dmg: number;
  defense: number;
  speed: number;
  radius: number;
  range: number;
  vision: number;
  aoe: number;
}

export interface TacticalView {
  turn: number;
  map: { width: number; height: number; cell: number; tw: number; th: number; terrain: string };
  me: { seat: SeatId; ap: number; maxGroup: number; ticks: number };
  units: TacticalUnitView[];
}

/** Создание состояния: без IO, без Math.random, координаты — целые пункты. */
export function createTacticalState(setup: MatchSetup): State {
  const seats = Math.max(2, Math.min(4, setup.seats));
  const W = MAP_SIZE * SCALE;
  const tw = Math.ceil(W / TERRAIN_CELL);
  const terrain = new Uint8Array(tw * tw);
  const corners: ReadonlyArray<readonly [number, number]> = [
    [0.16, 0.16],
    [0.84, 0.16],
    [0.16, 0.84],
    [0.84, 0.84],
  ];
  const units: Unit[] = [];
  let id = 1;
  for (let seat = 0; seat < seats; seat++) {
    const [fx, fy] = corners[seat]!;
    const cx = Math.round(W * fx);
    const cy = Math.round(W * fy);
    for (let n = 0; n < UNITS_PER_PLAYER; n++) {
      const col = n % FORMATION_COLUMNS;
      const row = Math.floor(n / FORMATION_COLUMNS);
      units.push({
        id: id++,
        owner: seat,
        x: cx + Math.round((col - (FORMATION_COLUMNS - 1) / 2) * FORMATION_GAP),
        y: cy + Math.round(row * FORMATION_GAP),
        ...UNIT_STATS,
      });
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
    maxGroup: 8,
    players: Array.from({ length: seats }, (_, seat) => ({ id: seat, ap: 8 })),
    units,
  };
}

export function createTacticalEngine(): MatchEngine<State, TacticalView, TacticalPlan> {
  return {
    create(setup) {
      return createTacticalState(setup);
    },

    view(state, seat) {
      return {
        turn: state.turn,
        map: {
          width: state.w,
          height: state.h,
          cell: TERRAIN_CELL,
          tw: state.tw,
          th: state.th,
          terrain: Buffer.from(state.terrain).toString("base64"),
        },
        me: {
          seat,
          ap: state.players.find((p) => p.id === seat)?.ap ?? 0,
          maxGroup: state.maxGroup,
          ticks: state.ticks,
        },
        units: visibleUnits(state, seat).map(toUnitView),
      };
    },

    validate(state, seat, plan) {
      return parsePlan(state, seat, plan);
    },

    resolve(state, plans) {
      const orders = state.players.map((p) => {
        const plan = plans.get(p.id);
        return { player: p.id, orders: plan?.orders ?? [] };
      });
      const out = resolveTurn(state, orders);
      const events = new Map<SeatId, unknown[]>();
      const rejects = new Map<SeatId, PlanReject[]>();
      for (const p of state.players) {
        events.set(p.id, filterEventsFor(state, out.events, p.id));
        rejects.set(
          p.id,
          out.rejected
            .filter((r) => r.player === p.id)
            .map((r) => ({ seat: r.player, units: [...r.units], reason: r.reason })),
        );
      }
      const outcome: ResolveOutcome<State> = { state: out.state, events, rejects, result: null };
      return outcome;
    },

    ai(state, seat) {
      const ap = state.players.find((p) => p.id === seat)?.ap ?? 8;
      const batch = botOrders(state, { players: [seat], ap });
      const mine = batch.find((b) => b.player === seat);
      return { orders: mine ? mine.orders : [] };
    },
  };
}

function toUnitView(u: Unit): TacticalUnitView {
  return {
    id: u.id,
    owner: u.owner,
    x: u.x,
    y: u.y,
    hp: u.hp,
    dmg: u.dmg,
    defense: u.defense,
    speed: u.speed,
    radius: u.radius,
    range: u.range,
    vision: u.vision,
    aoe: u.aoe,
  };
}

/**
 * Проверка формы приказа до сохранения. Отказ не мутирует состояние.
 * Смысловые отказы (ОД, дальность, дубликат группы) остаются за resolve и приходят в `rejects`.
 */
function parsePlan(state: State, seat: SeatId, raw: unknown): PlanCheck<TacticalPlan> {
  const reject = (reason: string, units: number[] = []): PlanCheck<TacticalPlan> => ({
    ok: false,
    rejects: [{ seat, units, reason }],
  });

  if (!isRecord(raw)) return reject("bad-shape");
  const rawOrders = raw.orders;
  if (!Array.isArray(rawOrders)) return reject("bad-shape");
  if (rawOrders.length > MAX_ORDERS_PER_PLAN) return reject("too-many-orders");

  const byId = new Map(state.units.map((u) => [u.id, u]));
  const orders: Order[] = [];

  for (const rawOrder of rawOrders) {
    if (!isRecord(rawOrder)) return reject("bad-shape");
    const kind = rawOrder.kind;
    const rawUnits = rawOrder.units;
    if (typeof kind !== "string") return reject("bad-shape");
    if (!Array.isArray(rawUnits)) return reject("bad-shape");
    if (rawUnits.length === 0) return reject("empty-group");
    if (rawUnits.length > MAX_GROUP_UNITS) return reject("group-too-big");
    const units: number[] = [];
    for (const value of rawUnits) {
      if (typeof value !== "number" || !Number.isInteger(value)) return reject("bad-shape");
      const unit = byId.get(value);
      if (!unit) return reject("unknown-unit", [...units, value]);
      if (unit.owner !== seat) return reject("not-owner", [...units, value]);
      units.push(value);
    }

    if (kind === "move") {
      const rawPath = rawOrder.path;
      if (!Array.isArray(rawPath) || rawPath.length === 0 || rawPath.length > MAX_PATH_POINTS) {
        return reject("bad-path", units);
      }
      const path: Point[] = [];
      for (const point of rawPath) {
        const parsed = parsePoint(point, state);
        if (!parsed) return reject("bad-path", units);
        path.push(parsed);
      }
      orders.push({ kind: "move", units, path });
    } else if (kind === "attack") {
      const at = parsePoint(rawOrder.at, state);
      if (!at) return reject("bad-target", units);
      orders.push({ kind: "attack", units, at });
    } else if (kind === "defend") {
      orders.push({ kind: "defend", units });
    } else {
      return reject("bad-shape", units);
    }
  }

  return { ok: true, plan: { orders } };
}

function parsePoint(value: unknown, state: State): Point | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [x, y] = value;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x > state.w || y > state.h) return null;
  return [x, y];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
