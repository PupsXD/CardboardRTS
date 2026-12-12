import { Terrain, TERRAIN_CELL, type State, type Point, type Unit, type Ev } from "./types.ts";
import {
  type DiplomaticOrder,
  newDiplomacy,
  negotiate,
  diplomacyTick,
  diplomacyView,
  friendly,
  informed,
  access,
  objective,
} from "./front-diplomacy.ts";
import { inMap } from "./geom.ts";
import { resolveTurn } from "./resolve.ts";
import { makeUnit } from "./strategy/create.ts";
import { DEFAULT_MATCH_CONFIG } from "./strategy/config.ts";
import { seededRandom, clamp } from "./strategy/util.ts";
import {
  canSettle,
  develop,
  draw,
  orderGoal,
  production,
  settle,
  storageLimit,
  supplyPower,
  troopLimit,
  type Module,
} from "./front-economy.ts";

// The tactical kernel treats an alliance as one army. A separate command roster
// keeps selection, production, orders and resources private to each seat.
export const STEP_MS = 500;
export const SECTOR = 1200;
export const LIMIT = 24;
export const PERIOD = 10;
export const HOLD = 50;
export const TINT = ["#3269b5", "#c44338", "#33805b", "#884ba1", "#d17b1c", "#168a96"];
export const FLAGS = ["Синие", "Красные", "Зелёные", "Фиолетовые", "Оранжевые", "Бирюзовые"];
// Separate, repeatable ink colors for the independent states.
TINT.push(
  "#913c35",
  "#436141",
  "#9d4c77",
  "#15566b",
  "#936515",
  "#5548bc",
  "#097264",
  "#d04b64",
  "#78581d",
  "#9651b2",
  "#294b94",
  "#779024",
  "#ca6830",
  "#224948",
  "#843567",
  "#546e9c",
  "#b5821e",
  "#5c4071",
  "#228875",
  "#ca4454",
  "#8c601c",
  "#15529a",
  "#603e26",
  "#7a8533",
  "#b76132",
  "#5d5492",
  "#1d6b43",
  "#9e5259",
  "#147c94",
  "#a78712",
);
for (let i = FLAGS.length; i < 36; i++) FLAGS.push("Дом " + (i + 1));
export const kit = {
  line: { name: "Пехота", amount: 4, mat: 8, fuel: 0, time: 8, desc: "Четыре бойца. Захватывают землю." },
  scout: { name: "Разведка", amount: 3, mat: 6, fuel: 1, time: 6, desc: "Три быстрых разведчика с широким обзором." },
  armor: {
    name: "Броня",
    amount: 2,
    mat: 14,
    fuel: 6,
    time: 12,
    desc: "Две бронемашины. Стреляют по площади. Нужен завод.",
  },
  aircraft: {
    name: "Авиация",
    amount: 2,
    mat: 12,
    fuel: 8,
    time: 10,
    desc: "Два самолёта. Быстро летят в обход, землю не берут. Нужен аэродром.",
  },
};
export const works = {
  extractor: { name: "Добытчик", mat: 8, fuel: 0, desc: "На залежи. Автоматический сборщик возит груз в штаб." },
  road: { name: "Тракт", mat: 3, fuel: 0, desc: "Удваивает скорость всех наземных отрядов вдоль осей участка." },
  factory: { name: "Завод", mat: 12, fuel: 2, desc: "Открывает бронемашины всему союзу." },
  airfield: { name: "Аэродром", mat: 14, fuel: 3, desc: "Открывает авиацию всему союзу." },
  fort: { name: "Редут", mat: 10, fuel: 1, desc: "Вдвое снижает урон по союзникам на участке." },
};
export type Recruit = keyof typeof kit;
export const support = {
  industry: { name: "Логистика", mat: 32, fuel: 6, desc: "До конца матча каждая доставка даёт ещё 2 ед. груза." },
  engines: { name: "Моторы", mat: 45, fuel: 10, desc: "До конца матча скорость всей армии выше на 20%." },
  heal: {
    name: "Медики",
    mat: 18,
    fuel: 4,
    desc: "Восстанавливают до 45 здоровья своим бойцам на снабжаемой союзной земле. Раз в 20 с.",
  },
  scan: {
    name: "Радар",
    mat: 10,
    fuel: 5,
    desc: "На 12 с открывает врагов в радиусе двух участков для всего союза. Раз в 25 с.",
  },
};
export type Support = keyof typeof support;
export type Build = keyof typeof works;
type Role = Recruit | "hq" | "harvester";
type Posture = "advance" | "rush" | "hold";
export type FrontMode = "world" | "open" | "private" | "coop";
export interface District {
  hub: number;
  active: boolean;
  survey: number;
  rich: boolean;
  reserves: number;
  id: number;
  x: number;
  y: number;
  owner: number;
  home: number;
  star: boolean;
  resource: "materials" | "fuel" | null;
  building: Exclude<Build, "road"> | null;
  road: boolean;
  connected: boolean;
  pressure: number;
  contender: number;
}
export interface General {
  modules: Module[];
  project: { job: Module; left: number } | null;
  expedition: { area: number; left: number } | null;
  power: number;
  load: number;
  shipment: number;
  contracts: number;
  founded: number;
  received: [number, number];
  id: number;
  home: number;
  team: number;
  mat: number;
  fuel: number;
  queue: { role: Recruit; left: number }[];
  kills: number;
  captures: number;
  respawn: number;
  lastPing: number;
  deliveries: number;
  industry: boolean;
  engines: boolean;
  heal: number;
  scan: number;
  scanAt: Point;
}
interface Detail {
  seat: number;
  role: Role;
  path: Point[];
  posture: Posture;
  cargo?: boolean;
  mine?: number;
  max: number;
}
export interface Front {
  mode: FrontMode;
  diplomacy: ReturnType<typeof newDiplomacy>;
  exports: number[];
  reason: "trade" | "land" | "points" | null;
  board: State;
  n: number;
  seed: number;
  generals: General[];
  areas: District[];
  detail: Map<number, Detail>;
  serial: number;
  discoveries: number[];
  tick: number;
  duration: number;
  scores: number[];
  streak: number[];
  winner: number | null;
  effects: Ev[];
  pings: { seat: number; at: Point; end: number }[];
}
export type FrontOrder =
  | DiplomaticOrder
  | { kind: "develop"; job: Module | "contract" }
  | { kind: "settle"; area: number }
  | { kind: "order"; units: number[]; path: Point[]; stance: Posture }
  | { kind: "build"; area: number; work: Build }
  | { kind: "train"; role: Recruit }
  | { kind: "support"; job: Support; at: Point }
  | { kind: "ping"; at: Point };
export const areaAt = (n: number, x: number, y: number) =>
  clamp(Math.floor(y / SECTOR), 0, n - 1) * n + clamp(Math.floor(x / SECTOR), 0, n - 1);
const site = (w: Front, u: { x: number; y: number }) => w.areas[areaAt(w.n, u.x, u.y)];
const faction = (w: Front, id: number) => w.generals[id]?.team ?? -1;
const adjacent = (n: number, i: number) =>
  [i - n, i + n, ...(i % n ? [i - 1] : []), ...(i % n < n - 1 ? [i + 1] : [])].filter((j) => j >= 0 && j < n * n);
const point = (p: { x: number; y: number }): Point => [p.x, p.y];
const sq = (a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const battleConfig = { ...DEFAULT_MATCH_CONFIG, size: (21 * SECTOR) / 100 };

function spawn(w: Front, g: General, role: Role, i: number, mine?: number) {
  const base = w.areas[mine === undefined ? g.home : w.areas[mine].hub];
  const a = i * 2.4,
    radius = role === "hq" ? 0 : 180 + Math.floor(i / 5) * 103;
  const u = makeUnit(
    ++w.serial,
    g.team,
    role,
    base.x + radius * Math.cos(a),
    base.y + radius * Math.sin(a),
    battleConfig,
    [],
  );
  if (g.engines && Object.hasOwn(kit, role)) u.speed = Math.round(u.speed * 1.2);
  if (role === "hq") {
    u.hp = 580;
    u.range = 500;
  }
  if (role === "harvester") u.speed = 90;
  u.dmg = Math.round(u.dmg * 0.52);
  u.vision = Math.max(700, u.vision);
  w.detail.set(u.id, { seat: g.id, role, path: [], posture: "advance", max: u.hp, mine });
  w.board.units.push(u);
  return u;
}

function startArmy(w: Front, g: General) {
  spawn(w, g, "hq", 0);
  for (let i = 0; i < 10; i++) spawn(w, g, i < 8 ? "line" : "scout", i);
}

function setRoad(w: Front, d: District) {
  d.road = true;
  const { terrain, tw } = w.board;
  const x = d.x / TERRAIN_CELL,
    y = d.y / TERRAIN_CELL;
  for (let i = -3; i < 3; i++)
    for (const j of [-1, 0]) {
      terrain[(y + j) * tw + x + i] = terrain[(y + i) * tw + x + j] = Terrain.Road;
    }
}

export function createFront(mode: FrontMode, count: number, seed: number): Front {
  const open = mode === "open" || mode === "world",
    coop = mode === "coop";
  const players = open ? 36 : coop ? count * 2 : count;
  const teams = mode === "world" ? players : open ? 6 : coop ? 2 : count;
  const n = open ? 21 : coop ? Math.max(11, 3 * count + 1) : count <= 3 ? 9 : 11;
  const width = n * SECTOR,
    tw = width / TERRAIN_CELL;
  const random = seededRandom(seed);
  const terrain = new Uint8Array(tw * tw);
  for (let y = 0; y < tw; y++)
    for (let x = 0; x < tw; x++) {
      const v = Math.sin(x / 4 + (seed % 11)) + Math.cos(y / 3) + Math.sin((x + y) / 5) + random() * 0.5;
      terrain[y * tw + x] =
        v > 1.92 ? Terrain.Hill : v < -2.04 ? Terrain.Lowland : v < -1.2 ? Terrain.Rough : Terrain.Plain;
    }
  const board: State = {
    turn: 1,
    w: width,
    h: width,
    tw,
    th: tw,
    ticks: 2,
    terrain,
    maxGroup: LIMIT,
    players: Array.from({ length: teams }, (_, id) => ({ id, ap: 200 })),
    units: [],
  };
  const areas: District[] = Array.from({ length: n * n }, (_, id) => {
    const roll = random();
    return {
      id,
      x: ((id % n) + 0.5) * SECTOR,
      y: (Math.floor(id / n) + 0.5) * SECTOR,
      home: -1,
      hub: -1,
      survey: -1,
      active: false,
      rich: false,
      reserves: -1,
      owner: -1,
      star: false,
      road: false,
      connected: false,
      building: null,
      pressure: 0,
      contender: -1,
      resource: roll < 0.18 ? "materials" : roll < 0.25 ? "fuel" : null,
    };
  });
  const w: Front = {
    mode,
    diplomacy: newDiplomacy(players),
    seed,
    n,
    board,
    areas,
    generals: [],
    tick: 0,
    duration: mode === "world" ? 1440 : open ? 960 : 600,
    serial: 0,
    discoveries: [],
    detail: new Map(),
    scores: Array(teams).fill(0),
    exports: Array(teams).fill(0),
    reason: null,
    streak: Array(teams).fill(0),
    winner: null,
    effects: [],
    pings: [],
  };
  const mid = Math.floor(n / 2);
  const stars = open
    ? [
        [10, 10],
        [10, 3],
        [10, 17],
        [4, 7],
        [16, 7],
        [4, 13],
        [16, 13],
      ]
    : [
        [mid, mid],
        [mid, 2],
        [mid, n - 3],
        [2, mid],
        [n - 3, mid],
      ];
  for (const [x, y] of stars) {
    const d = areas[y * n + x];
    d.star = true;
    d.resource = null;
    // A strategic summit has a terraced slope and a real crown on the movement grid.
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) {
        const radius = Math.hypot(i - 2.5, j - 2.5);
        terrain[(y * 6 + j) * tw + x * 6 + i] =
          radius < 1.6 ? Terrain.Crest : radius < 3.1 ? Terrain.Hill : Terrain.Plain;
      }
  }
  for (let id = 0; id < players; id++) {
    const block = Math.floor(id / 6);
    const team = mode === "world" ? id : open ? block : coop ? Math.floor(id / count) : id;
    const pos = [2, 5, 8, 12, 15, 18];
    const a = (2 * Math.PI * id) / players + Math.PI * 0.75;
    const x = open
      ? pos[(block % 2) * 3 + (id % 3)]
      : coop
        ? team
          ? n - 2
          : 1
        : Math.round(mid + (mid - 0.8) * Math.cos(a));
    const y = open
      ? pos[Math.floor(block / 2) * 2 + Math.floor((id % 6) / 3)]
      : coop
        ? Math.round((((id % count) + 0.5) * n) / count)
        : Math.round(mid + (mid - 0.8) * Math.sin(a));
    const d = areas[y * n + x];
    d.owner = d.home = id;
    d.resource = null;
    d.star = false;
    setRoad(w, d);
    const g: General = {
      id,
      team,
      home: d.id,
      mat: 30,
      fuel: 4,
      power: 2,
      load: 0,
      modules: [],
      project: null,
      expedition: null,
      shipment: 0,
      contracts: 0,
      founded: 0,
      received: [0, 0],
      queue: [],
      kills: 0,
      captures: 0,
      respawn: 0,
      lastPing: -99,
      deliveries: 0,
      industry: false,
      engines: false,
      heal: 0,
      scan: 0,
      scanAt: [0, 0],
    };
    w.generals.push(g);
    startArmy(w, g);
  }
  for (const g of w.generals) {
    const base = areas[g.home];
    const ring = adjacent(n, g.home)
      .map((i) => areas[i])
      .filter((d) => d.home < 0 && !d.star && d.owner < 0)
      .sort((a, b) => sq(a, areas[mid * n + mid]) - sq(b, areas[mid * n + mid]));
    const mine = ring.find((d) => d.reserves < 0)!;
    mine.owner = g.id;
    mine.hub = g.home;
    mine.resource = "materials";
    mine.reserves = 16;
    mine.building = "extractor";
    setRoad(w, mine);
    spawn(w, g, "harvester", 10, mine.id);
    const oil = ring.find((d) => d !== mine && d.reserves < 0);
    if (oil) {
      oil.resource = "fuel";
      oil.reserves = 5;
    }
    base.connected = true;
  }
  // Rich fields sit on the approaches to the objectives, beyond the starting plots.
  for (const d of areas.filter((a) => a.star)) {
    const frontier = adjacent(n, d.id)
      .map((i) => areas[i])
      .filter((p) => p.home < 0 && !p.star && p.reserves < 0 && !p.rich);
    for (let i = 0; i < Math.min(2, frontier.length); i++) {
      frontier[i].rich = true;
      frontier[i].resource = i === 0 ? "fuel" : "materials";
    }
  }
  // Both duel bases can reach the same central belt without moving their garrisons.
  if (mode === "private" && count === 2)
    for (const side of [-1, 1]) {
      for (const [x, resource] of [
        [mid - side, "fuel"],
        [mid, "materials"],
      ] as const) {
        const field = areas[(mid + side) * n + x];
        field.rich = true;
        field.resource = resource;
      }
    }
  // Only the double-yield belts near the heights sustain a permanent economy.
  for (const d of areas) if (d.resource && !d.rich && d.reserves < 0) d.reserves = d.resource === "fuel" ? 4 : 9;
  supply(w);
  return w;
}

function supply(w: Front) {
  const q: District[] = [];
  for (const d of w.areas) {
    d.connected = d.home >= 0 && !w.generals[d.home].respawn;
    d.hub = d.connected ? d.id : -1;
    if (d.connected) q.push(d);
  }
  for (const d of q)
    for (const i of adjacent(w.n, d.id)) {
      const c = w.areas[i];
      if (!c.connected && faction(w, c.owner) === faction(w, d.owner)) {
        c.connected = true;
        c.hub = d.hub;
        q.push(c);
      }
    }
  // A transit agreement opens a path through partner territory to one's own HQ.
  // Never chain permissions through partners of partners.
  for (const g of w.generals) {
    if (
      g.respawn ||
      !w.diplomacy.pacts.some(
        (p) => (p.a === g.id || p.b === g.id) && ["passage", "protection", "alliance"].includes(p.kind),
      )
    )
      continue;
    const queue = [g.home],
      seen = new Set(queue);
    for (const i of queue)
      for (const j of adjacent(w.n, i)) {
        if (seen.has(j)) continue;
        const d = w.areas[j];
        if (!access(w, g.id, d.owner)) continue;
        queue.push(j);
        seen.add(j);
        if (d.owner === g.id && !d.connected) {
          d.connected = true;
          d.hub = g.home;
        }
      }
  }
  supplyPower(w);
}

export function frontOrder(w: Front, seat: number, cmd: FrontOrder): string | null {
  const g = w.generals[seat];
  if (!g || w.winner !== null || !cmd) return "Матч закрыт";
  if (cmd.kind === "diplomacy") return negotiate(w, g, cmd);
  const valid = (p: Point) => Array.isArray(p) && p.length === 2 && inMap(w.board, p);
  if (cmd.kind === "ping") {
    if (!valid(cmd.at) || w.tick - g.lastPing < 4) return "Метка недоступна";
    g.lastPing = w.tick;
    w.pings.push({ seat, at: cmd.at, end: w.tick + 14 });
    return null;
  }
  if (cmd.kind === "order") {
    if (
      !Array.isArray(cmd.units) ||
      !cmd.units.length ||
      cmd.units.length > LIMIT ||
      new Set(cmd.units).size !== cmd.units.length ||
      !Array.isArray(cmd.path) ||
      cmd.path.length > 16 ||
      !cmd.path.every(valid) ||
      !["hold", "advance", "rush"].includes(cmd.stance) ||
      (!cmd.path.length && cmd.stance !== "hold")
    )
      return "Проверьте маршрут и выбор отряда";
    const ids = new Set(cmd.units);
    const group = w.board.units.filter(
      (u) => ids.has(u.id) && w.detail.get(u.id)?.seat === seat && Object.hasOwn(kit, w.detail.get(u.id)!.role),
    );
    if (group.length !== ids.size) return "Выберите живых бойцов своей армии";
    // Compact the formation around each waypoint even for scattered reinforcements.
    const cols = Math.ceil(Math.sqrt(group.length));
    group.sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i < group.length; i += cols) {
      const row = group.slice(i, i + cols).sort((a, b) => a.x - b.x);
      row.forEach((u, j) => {
        const m = w.detail.get(u.id)!;
        m.posture = cmd.stance;
        m.path =
          cmd.stance === "hold"
            ? []
            : cmd.path.map(([x, y]) => [
                clamp(x + Math.round((j - (row.length - 1) / 2) * 135), 80, w.board.w - 80),
                clamp(y + Math.round((i / cols - (Math.ceil(group.length / cols) - 1) / 2) * 135), 80, w.board.h - 80),
              ]);
      });
    }
    return null;
  }
  if (g.respawn) return "Штаб восстанавливается";
  if (cmd.kind === "develop") return develop(w, g, cmd.job);
  if (cmd.kind === "settle") return settle(w, g, cmd.area);
  if (cmd.kind === "support" && typeof cmd.job === "string" && Object.hasOwn(support, cmd.job) && valid(cmd.at)) {
    const job = cmd.job,
      cost = support[job];
    if (g.mat < cost.mat || g.fuel < cost.fuel) return "Не хватает ресурсов";
    if (job === "industry" || job === "engines") {
      if (g[job]) return "Улучшение уже действует";
      g[job] = true;
      if (job === "engines")
        for (const u of w.board.units) {
          const m = w.detail.get(u.id)!;
          if (m.seat === seat && Object.hasOwn(kit, m.role)) u.speed = Math.round(u.speed * 1.2);
        }
    } else if (job === "heal") {
      if (g.heal > w.tick) return "Медики заняты";
      let restored = 0;
      for (const u of w.board.units) {
        const m = w.detail.get(u.id)!,
          d = site(w, u);
        if (
          m.seat === seat &&
          Object.hasOwn(kit, m.role) &&
          u.hp < m.max &&
          d.connected &&
          faction(w, d.owner) === g.team
        ) {
          u.hp = Math.min(m.max, u.hp + 45);
          restored++;
        }
      }
      if (!restored) return "На снабжаемой земле нет раненых бойцов";
      g.heal = w.tick + 40;
    } else {
      if (g.scan > w.tick) return "Радар перезаряжается";
      g.scan = w.tick + 50;
      g.scanAt = cmd.at;
    }
    g.mat -= cost.mat;
    g.fuel -= cost.fuel;
    return null;
  }
  if (cmd.kind === "build" && typeof cmd.work === "string" && Object.hasOwn(works, cmd.work)) {
    const d = Number.isInteger(cmd.area) ? w.areas[cmd.area] : null,
      cost = works[cmd.work];
    if (!d || d.owner !== seat || !d.connected) return "Нужна своя земля со связью со штабом";
    if (cmd.work === "road" ? d.road : !!d.building || d.home >= 0 || d.star) return "Здесь уже занято";
    if (cmd.work === "extractor" && !d.resource) return "Нужно месторождение";
    if (draw[cmd.work] + g.load > g.power) return "Недостаточно энергии. Постройте электростанцию";
    if (g.mat < cost.mat || g.fuel < cost.fuel) return "Не хватает ресурсов";
    if (cmd.work === "road") setRoad(w, d);
    else d.building = cmd.work;
    supplyPower(w);
    g.mat -= cost.mat;
    g.fuel -= cost.fuel;
    return null;
  }
  if (cmd.kind === "train" && typeof cmd.role === "string" && Object.hasOwn(kit, cmd.role)) {
    const role = cmd.role,
      cost = kit[role];
    if (g.queue.length >= 3) return "В очереди уже три отряда";
    const needs = role === "armor" ? "factory" : role === "aircraft" ? "airfield" : null;
    if (needs && !w.areas.some((d) => faction(w, d.owner) === g.team && d.active && d.building === needs))
      return "Нужна постройка «" + works[needs].name + "»";
    const army = [...w.detail.values()].filter((m) => m.seat === seat && Object.hasOwn(kit, m.role)).length;
    if (army + g.queue.reduce((s, p) => s + kit[p.role].amount, 0) + cost.amount > troopLimit(g))
      return "Лимит армии " + troopLimit(g) + ". Развивайте базу";
    if (g.mat < cost.mat || g.fuel < cost.fuel) return "Не хватает ресурсов";
    g.mat -= cost.mat;
    g.fuel -= cost.fuel;
    g.queue.push({ role, left: g.modules.includes("barracks") ? cost.time / 2 : cost.time });
    return null;
  }
  return "Неизвестный приказ";
}

function convoyRoute(w: Front, g: General, u: Unit, m: Detail) {
  const d = w.areas[m.mine!];
  if (d.owner !== g.id || d.building !== "extractor") return false;
  if (!d.active || g.respawn || d.pressure) {
    m.path = [];
    return true;
  }
  const target = m.cargo ? w.areas[d.hub] : d;
  if (sq(u, target) < 270 ** 2) {
    if (m.cargo) {
      const bonus = (g.industry ? 2 : 0) + (g.modules.includes("depot") ? 1 : 0);
      const amount = ((d.resource === "fuel" ? 2 : 3) + bonus) * (d.rich ? 2 : 1);
      if (d.resource === "fuel") {
        g.fuel += amount;
        g.received[1] += amount;
      } else {
        g.mat += amount;
        g.received[0] += amount;
      }
      g.deliveries++;
      if (d.reserves > 0 && --d.reserves === 0) {
        d.building = null;
        d.resource = null;
        return false;
      }
    }
    m.cargo = !m.cargo;
    m.path = [];
    return true;
  }
  if (m.path.length && w.tick % 6 !== 0) return true;
  const start = site(w, u).id;
  const prev = new Map([[start, -1]]),
    q = [start];
  for (const i of q) {
    if (i === target.id) break;
    for (const j of adjacent(w.n, i))
      if (!prev.has(j) && access(w, g.id, w.areas[j].owner)) {
        prev.set(j, i);
        q.push(j);
      }
  }
  m.path = [];
  if (!prev.has(target.id)) return false;
  if (start === target.id) m.path.push(point(target));
  else for (let j = target.id; j !== start; j = prev.get(j)!) m.path.unshift(point(w.areas[j]));
  return true;
}

// In the large free-for-all survey the borders of each region, away from home bases.
// Both resources are announced publicly. Ownership and roads remain unchanged.
export const SURVEY_PERIOD = 240;
function prospect(w: Front) {
  const rng = seededRandom(w.seed ^ Math.imul(w.tick, 2654435761));
  const regions = Array.from({ length: 9 }, () => [] as { d: District; weight: number }[]);
  for (const d of w.areas) {
    if (d.home >= 0 || d.star || d.resource || d.building || d.survey >= 0 || d.contender >= 0) continue;
    const ring = adjacent(w.n, d.id).map((i) => w.areas[i]);
    if (ring.some((a) => a.home >= 0)) continue;
    const neighbours = new Set(ring.filter((a) => a.owner >= 0 && a.connected).map((a) => a.owner));
    if (!neighbours.size || (d.owner >= 0 && ![...neighbours].some((id) => id !== d.owner))) continue;
    const region = Math.floor((d.id % w.n) / 7) + 3 * Math.floor(d.id / w.n / 7);
    const weight = (d.owner < 0 ? 2 : 0) + Math.min(neighbours.size, 2) + rng();
    regions[region].push({ d, weight });
  }
  w.discoveries = [];
  for (const cells of regions) {
    cells.sort((a, b) => b.weight - a.weight);
    for (let i = 0; i < Math.min(cells.length, 2); i++) {
      const { d } = cells[i];
      d.resource = i ? "fuel" : "materials";
      d.reserves = i ? 9 : 16;
      w.discoveries.push(d.id);
    }
  }
}

function bot(w: Front, g: General, army: Unit[]) {
  if (g.respawn) return;
  const land = w.areas.filter((d) => d.owner === g.id && d.connected);
  const teams = w.generals.map((p) => p.team);
  const hasOil = land.some((d) => d.resource === "fuel" && d.building === "extractor");
  const hasOre = land.some((d) => d.resource === "materials" && d.building === "extractor");
  const wanted = !hasOre ? "materials" : !hasOil ? "fuel" : null;
  const mine = land.find((d) => !d.building && d.resource && (d.rich || d.resource === wanted));
  if (!g.project) {
    const plan: Module[] = ["plant", "depot", g.id % 2 ? "barracks" : "market", g.id % 2 ? "market" : "barracks"];
    const job = plan.find((key) => !g.modules.includes(key));
    if (job && (job === "plant" || (job === "depot" && hasOre && hasOil) || g.mat >= 24)) develop(w, g, job);
  }
  if (!g.shipment && g.modules.includes("market") && g.mat >= (g.id % 2 ? 25 : 18) && g.fuel >= 6)
    develop(w, g, "contract");
  if (!g.expedition && wanted && !mine && g.mat >= 12 && g.load < g.power) {
    const target = w.areas
      .filter((d) => d.resource === wanted && canSettle(w.areas, w.n, teams, g.id, d))
      .sort((a, b) => sq(a, w.areas[g.home]) - sq(b, w.areas[g.home]))[0];
    if (target) settle(w, g, target.id);
  }
  const plot = land.find((d) => d.home < 0 && !d.star && !d.building && !d.resource);
  const shared = w.areas.filter((d) => d.active && faction(w, d.owner) === g.team);
  const factory = shared.some((d) => d.building === "factory");
  const airfield = shared.some((d) => d.building === "airfield");
  const border = land.find(
    (d) =>
      !d.building &&
      d.home < 0 &&
      !d.star &&
      !d.resource &&
      adjacent(w.n, d.id).some((i) => {
        const other = w.areas[i];
        return other.star || (other.owner >= 0 && faction(w, other.owner) !== g.team);
      }),
  );
  if (mine && g.load < g.power) frontOrder(w, g.id, { kind: "build", work: "extractor", area: mine.id });
  else if (plot && !factory && army.length > 6 && g.mat >= 24)
    frontOrder(w, g.id, { kind: "build", work: "factory", area: plot.id });
  else if (plot && !airfield && g.mat > 32 && g.fuel >= 8)
    frontOrder(w, g.id, { kind: "build", work: "airfield", area: plot.id });
  else if (border && g.mat > 26 && land.filter((d) => d.building === "fort").length < 2)
    frontOrder(w, g.id, { kind: "build", work: "fort", area: border.id });
  // Alternate commanders keep a reserve for development and shipments.
  const merchant = g.id % 2 === 0;
  // Avoid spending every eighth material on infantry while the last mine runs dry.
  const reserve = !hasOre || mine || !g.modules.includes("depot") ? 12 : !hasOil ? 8 : 0;
  if (
    g.mat >= reserve + kit.line.mat &&
    army.length < (merchant ? 12 : troopLimit(g) - 1) &&
    !g.queue.length &&
    (!merchant || army.length < 6 || g.mat >= 34)
  ) {
    const aircraft =
      airfield && army.length >= 6 && g.fuel >= 10 && g.mat >= 12 && !army.some((u) => u.domain === "air");
    frontOrder(w, g.id, {
      kind: "train",
      role: aircraft ? "aircraft" : factory && g.fuel >= 6 && g.mat >= 14 ? "armor" : "line",
    });
  }
  if (!army.length) return;
  const base = w.areas[g.home];
  if (g.mat > 60 && !g.engines && (!merchant || g.fuel >= 20))
    frontOrder(w, g.id, { kind: "support", job: "engines", at: point(base) });
  const center = army.reduce((a, u) => ({ x: a.x + u.x / army.length, y: a.y + u.y / army.length }), { x: 0, y: 0 });
  let best = Infinity,
    goal = base;
  const ping = w.pings.find(
    (p) => informed(w, g.id, p.seat) && sq(base, { x: p.at[0], y: p.at[1] }) < (5 * SECTOR) ** 2,
  );
  for (const d of w.areas) {
    if (d.home >= 0 || friendly(w, g.id, d.owner) || friendly(w, g.id, d.survey)) continue;
    const dist = Math.sqrt(sq(center, d)) / SECTOR;
    const border = adjacent(w.n, d.id).some((i) => faction(w, w.areas[i].owner) === g.team);
    const value =
      dist +
      (Math.sqrt(sq(base, d)) / SECTOR) * 0.14 +
      (border ? 0 : 1.6) -
      (d.star ? 1.95 : 0) -
      (d.resource && d.resource === wanted ? 2.0 : 0) -
      (d.rich ? 1.4 : 0) -
      (d.building === "extractor" ? 0.7 : 0) +
      0.4 * Math.sin(d.id * 58 + g.id * 33 + w.seed);
    if (value < best) {
      best = value;
      goal = d;
    }
  }
  const danger = w.board.units.some((u) => sq(u, base) < 1000 ** 2 && !friendly(w, g.id, w.detail.get(u.id)!.seat));
  const target = danger ? point(base) : (ping?.at ?? point(objective(w, g.id) ?? goal));
  const chosen = army.filter((u) => {
    const d = site(w, u);
    return !d.star || !d.connected || army.length < 6 || u.id % 4 !== 0;
  });
  if (chosen.length)
    frontOrder(w, g.id, { kind: "order", units: chosen.map((u) => u.id), path: [target], stance: "advance" });
}

function capture(w: Front) {
  const presence = new Map<number, Map<number, number>>();
  for (const u of w.board.units) {
    const m = w.detail.get(u.id)!;
    if (m.role === "harvester" || m.role === "hq" || u.domain === "air") continue;
    const d = site(w, u);
    if (d.home >= 0) continue;
    let counts = presence.get(d.id);
    if (!counts) presence.set(d.id, (counts = new Map()));
    counts.set(m.seat, 1 + (counts.get(m.seat) ?? 0));
  }
  for (const d of w.areas) {
    const counts = presence.get(d.id);
    if (!counts || new Set([...counts.keys()].map((id) => faction(w, id))).size !== 1) {
      d.pressure = 0;
      d.contender = -1;
      continue;
    }
    const [seat] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (friendly(w, d.owner, seat) || friendly(w, d.survey, seat)) {
      d.pressure = 0;
      d.contender = -1;
      continue;
    }
    if (faction(w, d.contender) !== faction(w, seat)) d.pressure = 0;
    d.contender = seat;
    if (++d.pressure >= (d.star ? 6 : 3)) {
      d.owner = seat;
      d.pressure = 0;
      d.contender = -1;
      w.generals[seat].captures++;
    }
  }
  supply(w);
  production(w, setRoad);
  supply(w);
  if (w.winner !== null) return;
  if (w.tick % PERIOD === 0) {
    for (const g of w.generals)
      if (!g.respawn) {
        g.mat++;
      }
    for (const d of w.areas)
      if (d.connected) {
        w.scores[faction(w, d.owner)] += d.star ? 13 : 1;
      }
  }
  const stars = w.areas.filter((d) => d.star);
  for (let i = 0; i < w.scores.length; i++) {
    const owned = stars.filter((d) => d.connected && faction(w, d.owner) === i).length;
    w.streak[i] = owned >= (w.mode === "world" ? 3 : Math.ceil((stars.length * 2) / 3)) ? w.streak[i] + 1 : 0;
    if (w.streak[i] >= HOLD) {
      w.winner = i;
      w.reason = "land";
    }
  }
  if (w.tick >= w.duration && w.winner === null) {
    const top = Math.max(...w.scores);
    w.winner = w.scores.filter((s) => s === top).length === 1 ? w.scores.indexOf(top) : -1;
    w.reason = "points";
  }
}

/** Fixed half-second server step. All shots and movement resolve simultaneously. */
export function stepFront(w: Front, bots: ReadonlySet<number>, reserved?: { has(id: number): boolean }) {
  if (w.winner !== null) return;
  w.tick++;
  if (w.mode === "world" && w.tick % SURVEY_PERIOD === 0 && w.tick < w.duration) prospect(w);
  diplomacyTick(w, bots, reserved);
  w.pings = w.pings.filter((p) => p.end > w.tick);
  const troops = w.generals.map(() => [] as Unit[]);
  const miners = new Set<number>();
  w.board.units = w.board.units.filter((u) => {
    const m = w.detail.get(u.id)!;
    if (m.role === "harvester") {
      if (!convoyRoute(w, w.generals[m.seat], u, m)) {
        w.detail.delete(u.id);
        return false;
      }
      miners.add(m.mine!);
    } else if (m.role !== "hq") troops[m.seat].push(u);
    return true;
  });
  for (const g of w.generals) {
    const army = troops[g.id];
    if (g.respawn && --g.respawn === 0) {
      spawn(w, g, "hq", 0);
      for (let i = army.length; i < 5; i++) spawn(w, g, "line", i);
      g.mat += 10;
    }
    if (g.respawn) continue;
    if (bots.has(g.id) && (w.tick + g.id * 3) % 9 === 0) bot(w, g, army);
    const item = g.queue[0];
    if (item && --item.left <= 0) {
      for (let i = 0; i < kit[item.role].amount; i++) spawn(w, g, item.role, (army.length + i) % 16);
      g.queue.shift();
    } else if (!army.length && !item && w.tick % 16 === 0) {
      for (let i = 0; i < 4; i++) spawn(w, g, "line", i);
    }
  }
  if (w.tick % PERIOD === 0)
    for (const d of w.areas) {
      if (d.building === "extractor" && d.active && !miners.has(d.id) && !w.generals[d.owner].respawn)
        spawn(w, w.generals[d.owner], "harvester", 10, d.id);
    }

  const orders = w.board.players.map((p) => ({ player: p.id, orders: [] as import("./types.ts").Order[] }));
  const buckets = new Map<number, Unit[]>();
  for (const u of w.board.units) {
    const k = site(w, u).id;
    let list = buckets.get(k);
    if (!list) buckets.set(k, (list = []));
    list.push(u);
  }
  const protectedUnits = new Set<number>();
  for (const u of w.board.units) {
    const m = w.detail.get(u.id)!;
    const d = site(w, u);
    const list = orders[u.owner].orders;
    while (m.path.length && Math.hypot(u.x - m.path[0][0], u.y - m.path[0][1]) < 90) m.path.shift();
    if (d.connected && faction(w, d.owner) === u.owner && d.home >= 0 && w.tick % 4 === 0)
      u.hp = Math.min(m.max, u.hp + 6);
    if ((d.active && d.building === "fort" && faction(w, d.owner) === u.owner) || m.posture === "hold") {
      protectedUnits.add(u.id);
      u.hp *= 2;
    }
    let enemy: Unit | undefined;
    let near = u.range ** 2;
    if (u.dmg && (m.posture !== "rush" || !m.path.length)) {
      const cx = Math.floor(u.x / SECTOR),
        cy = Math.floor(u.y / SECTOR);
      for (let x = cx - 1; x <= cx + 1; x++)
        for (let y = cy - 1; y <= cy + 1; y++) {
          if (x < 0 || y < 0 || x >= w.n || y >= w.n) continue;
          for (const v of buckets.get(y * w.n + x) ?? []) {
            if (v.owner === u.owner || friendly(w, m.seat, w.detail.get(v.id)!.seat)) continue;
            const dist = sq(u, v);
            if (dist <= near) {
              enemy = v;
              near = dist;
            }
          }
        }
    }
    if (enemy) list.push({ kind: "attack", units: [u.id], at: point(enemy) });
    else if (m.path.length) list.push({ kind: "move", units: [u.id], path: m.path.slice(0, 1) });
  }
  const result = resolveTurn(w.board, orders, {
    attackTiming: "start",
    staticYield: 0,
    protectedPair: (a, b) => friendly(w, w.detail.get(a.id)!.seat, w.detail.get(b.id)!.seat),
  });
  w.board = result.state;
  for (const u of w.board.units) if (protectedUnits.has(u.id)) u.hp = Math.ceil(u.hp / 2);
  w.effects = result.events.filter((e) => e.t === "attack" || e.t === "death");
  const attackers = new Map<number, number>();
  for (const e of w.effects) {
    if (e.t === "attack") attackers.set(e.target, w.detail.get(e.attacker)!.seat);
    if (e.t !== "death") continue;
    const m = w.detail.get(e.unit)!;
    const killer = attackers.get(e.unit);
    if (killer !== undefined) w.generals[killer].kills++;
    if (m.role === "hq") {
      const g = w.generals[m.seat];
      g.respawn = 32;
      g.mat = Math.floor(g.mat / 2);
      if (killer !== undefined) w.scores[faction(w, killer)] += 70;
    }
    w.detail.delete(e.unit);
  }
  capture(w);
  for (const g of w.generals) {
    const cap = storageLimit(g);
    g.mat = Math.min(g.mat, cap.mat);
    g.fuel = Math.min(g.fuel, cap.fuel);
  }
}

export interface Contact {
  id: number;
  x: number;
  y: number;
  hp: number;
  max: number;
  seat: number;
  role: Role;
  cargo?: boolean;
  posture?: Posture;
  path?: Point[];
}
export function frontView(w: Front, seat: number) {
  const me = w.generals[seat];
  const visible = new Set<number>();
  const units: Contact[] = [];
  // Territory is public, only a team sees its own roads' traffic and its scouts' contacts.
  const shared = new Set(w.generals.filter((g) => informed(w, seat, g.id)).map((g) => g.id));
  const sight = w.board.units.filter((u) => shared.has(w.detail.get(u.id)!.seat));
  const observers = sight.map((v) => ({ x: v.x, y: v.y, reach: (v.vision + 340 + (site(w, v).star ? 600 : 0)) ** 2 }));
  const scans = w.generals.filter((g) => shared.has(g.id) && g.scan - w.tick > 26).map((g) => g.scanAt);
  for (const u of w.board.units) {
    const m = w.detail.get(u.id)!;
    if (
      !shared.has(m.seat) &&
      !shared.has(site(w, u).owner) &&
      !observers.some((v) => sq(u, v) <= v.reach) &&
      !scans.some(([x, y]) => sq(u, { x, y }) <= (2 * SECTOR) ** 2)
    )
      continue;
    visible.add(u.id);
    units.push({
      id: u.id,
      x: u.x,
      y: u.y,
      hp: u.hp,
      max: m.max,
      seat: m.seat,
      role: m.role,
      cargo: m.cargo,
      ...(m.seat === seat ? { path: m.path, posture: m.posture } : {}),
    });
  }
  const fx = w.effects.filter(
    (e) =>
      (e.t === "attack" && visible.has(e.attacker) && visible.has(e.target)) ||
      (e.t === "death" && sight.some((v) => (v.x - e.at[0]) ** 2 + (v.y - e.at[1]) ** 2 < 1500 ** 2)),
  );
  return {
    tick: w.tick,
    duration: w.duration,
    me,
    scores: w.scores,
    exports: w.exports,
    goal: orderGoal(w),
    reason: w.reason,
    bases: w.generals.map((g) => g.modules),
    streak: w.streak,
    winner: w.winner,
    discoveries: w.discoveries,
    scans,
    units,
    fx,
    diplomacy: diplomacyView(w, seat),
    pings: w.pings.filter((p) => shared.has(p.seat)),
    // The client regenerates the static geometry and relief from the seed.
    control: w.areas.map(
      (d) =>
        [
          d.owner,
          d.connected ? 1 : 0,
          d.road ? 1 : 0,
          d.building,
          d.pressure,
          d.contender,
          d.reserves,
          d.survey,
          d.active ? 1 : 0,
          d.resource === "fuel" ? 2 : d.resource ? 1 : 0,
        ] as const,
    ),
  };
}
export type FrontView = ReturnType<typeof frontView>;
