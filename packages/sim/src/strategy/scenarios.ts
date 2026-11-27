import { SCALE, TERRAIN_CELL, Terrain } from "../types.ts";
import type { Ev, Point, Unit } from "../types.ts";
import { FAST_MATCH_CONFIG, PROCEDURAL_MATCH_CONFIG } from "./config.ts";
import { createMatch, makeUnit } from "./create.ts";
import type {
  Building,
  BuildingKind,
  HaulRoute,
  MatchConfig,
  MatchEvent,
  MatchSide,
  MatchState,
  ResearchId,
  ResourceKind,
  SideId,
  UnitRole,
} from "./types.ts";
import { clamp, findRoadRoute } from "./util.ts";

export type ScenarioId =
  | "extraction"
  | "interruption"
  | "combined-arms"
  | "naval"
  | "victory-rush"
  | "eight-sides";

export interface ScenarioMeta {
  id: ScenarioId;
  title: string;
  badge: string;
  summary: string;
  hint: string;
  sides: number;
}

export const SCENARIOS: readonly ScenarioMeta[] = [
  {
    id: "extraction",
    title: "Добыча и логистика",
    badge: "Экономика",
    summary: "Дорога, Добытчик и Сборщик у базы; рядом открытое месторождение топлива.",
    hint: "Сценарий «Добыча»: 1) нажмите «Рейс» и кликните по Добытчику стройматериалов; 2) протяните «Дорогу» к топливу севернее и поставьте второй Добытчик; 3) подтвердите 2–3 хода и смотрите доставку.",
    sides: 2,
  },
  {
    id: "interruption",
    title: "Перехват дороги и обход",
    badge: "Логистика",
    summary: "Рейс остановлен вражеским отрядом на тракте; рядом обход и вражеская дорога под залп.",
    hint: "Сценарий «Перехват»: рейс на паузе из-за красного бойца на дороге. Уничтожьте его бронетехникой ИЛИ проложите обходную «Дорогу» южнее инженером. Также проверьте Shift+ПКМ по пустой дороге красных.",
    sides: 2,
  },
  {
    id: "combined-arms",
    title: "Техника, дроны и авиация",
    badge: "Войска",
    summary: "Завод, Аэродром, Радар и Лаборатория уже работают; броня, дрон и самолёты перед озером.",
    hint: "Сценарий «Техника и авиация»: отправьте Дрон и Самолёты напрямик через озеро (игнорируют воду/горы), закажите технику в «Юниты» и изучите «Тактику» в «Науке».",
    sides: 2,
  },
  {
    id: "naval",
    title: "Верфь и морской бой",
    badge: "Флот",
    summary: "Прибрежная Верфь, 2 катера на проливе, вражеский флот и берег под вторую верфь.",
    hint: "Сценарий «Флот»: ведите Катера по воде в бой, закажите новый Катер в «Юниты» (выйдет прямо на воду) и проверьте постройку «Верфи» у берега (в глубине суши запрещено).",
    sides: 2,
  },
  {
    id: "victory-rush",
    title: "Экономическая и научная победа",
    badge: "Победа",
    summary: "Рынок открыт и 1/2 Лабораторий уже работает — закройте матч за 2 хода.",
    hint: "Сценарий «Пути победы»: откройте «Стройка» и поставьте «Рынок» (экономическая победа) ИЛИ 2-ю «Лабораторию» (научная победа), затем подтвердите 2 хода — следите за «Цели победы».",
    sides: 2,
  },
  {
    id: "eight-sides",
    title: "Большой матч: 8 сторон",
    badge: "8 игроков",
    summary: "Симметричная процедурная карта 112×112, 8 фракций и 7 одновременных ИИ-ботов.",
    hint: "Сценарий «8 сторон»: нажмите «Карта» (M) для обзора карты 112×112. Клавиши 1–8 переключают стороны (hotseat), «Подтвердить ход» рассчитывает сразу 7 ботов.",
    sides: 8,
  },
];

const SCENARIO_SET = new Set<string>(SCENARIOS.map((s) => s.id));

export function isScenarioId(raw: string | null | undefined): raw is ScenarioId {
  return typeof raw === "string" && SCENARIO_SET.has(raw);
}

export function getScenarioMeta(id: ScenarioId): ScenarioMeta {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]!;
}

// ------------------------------------------------------------------ конструктор базового поля сценария

function makeSandboxMatch(config: MatchConfig, seed: number): MatchState {
  const cfg = structuredClone(config);
  const sides = clamp(Math.trunc(cfg.sides), 2, 8);
  cfg.sides = sides;
  const W = Math.round(cfg.size * SCALE);
  const tw = Math.ceil(W / TERRAIN_CELL);
  const th = Math.ceil(W / TERRAIN_CELL);
  const terrain = new Uint8Array(tw * th);
  const relief = new Uint8Array(tw * th);
  const sideIds: SideId[] = [];
  const matchSides: MatchSide[] = [];
  const roadMemory: Record<SideId, number[]> = {};
  const lastTactical: Record<SideId, Ev[]> = {};
  const lastEvents: Record<SideId, MatchEvent[]> = {};

  for (let side = 0; side < sides; side++) {
    sideIds.push(side);
    roadMemory[side] = [];
    lastTactical[side] = [];
    lastEvents[side] = [];
    matchSides.push({
      id: side,
      supplies: cfg.startSupplies,
      fuel: cfg.startFuel,
      ap: cfg.apPerRound,
      income: cfg.baseIncome,
      fuelIncome: 0,
      expectedMaterials: 0,
      expectedFuel: 0,
      researched: [],
      research: null,
      queue: [],
      dominanceStreak: 0,
      marketUnlocked: false,
      marketHold: 0,
      scienceHold: 0,
      eliminated: false,
      effects: { recon: [], intel: [] },
    });
  }

  return {
    turn: 1,
    seed,
    config: cfg,
    sideIds,
    sides: matchSides,
    units: [],
    roles: {},
    routes: [],
    hauls: [],
    buildings: [],
    points: [],
    pressure: [],
    nextUnitId: 1,
    nextBuildingId: 1,
    result: null,
    w: W,
    h: W,
    terrain,
    relief,
    tw,
    th,
    roadMemory,
    ticks: cfg.ticksPerRound,
    maxGroup: cfg.maxGroup,
    lastTactical,
    lastEvents,
  };
}

function paintCells(
  match: MatchState,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number,
  kind: number,
): void {
  const x0 = Math.max(0, Math.min(cx0, cx1));
  const x1 = Math.min(match.tw - 1, Math.max(cx0, cx1));
  const y0 = Math.max(0, Math.min(cy0, cy1));
  const y1 = Math.min(match.th - 1, Math.max(cy0, cy1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = y * match.tw + x;
      match.terrain[idx] = kind;
      if (match.relief) match.relief[idx] = kind;
    }
  }
}

function layRoad(match: MatchState, rememberedBy: readonly SideId[], from: Point, to: Point): void {
  let cx = clamp(Math.floor(from[0] / TERRAIN_CELL), 0, match.tw - 1);
  let cy = clamp(Math.floor(from[1] / TERRAIN_CELL), 0, match.th - 1);
  const tx = clamp(Math.floor(to[0] / TERRAIN_CELL), 0, match.tw - 1);
  const ty = clamp(Math.floor(to[1] / TERRAIN_CELL), 0, match.th - 1);
  const paint = (x: number, y: number): void => {
    const idx = y * match.tw + x;
    if (match.terrain[idx] === Terrain.Water) return;
    match.terrain[idx] = Terrain.Road;
    for (const side of rememberedBy) {
      if (!match.roadMemory[side]!.includes(idx)) match.roadMemory[side]!.push(idx);
    }
  };
  paint(cx, cy);
  while (cx !== tx || cy !== ty) {
    if (cx !== tx) {
      cx += Math.sign(tx - cx);
      paint(cx, cy);
    }
    if (cy !== ty) {
      cy += Math.sign(ty - cy);
      paint(cx, cy);
    }
  }
}

function addUnit(match: MatchState, owner: SideId, role: UnitRole, x: number, y: number): Unit {
  const side = match.sides.find((s) => s.id === owner)!;
  const u = makeUnit(match.nextUnitId++, owner, role, x, y, match.config, side.researched);
  match.units.push(u);
  match.roles[u.id] = role;
  return u;
}

function addDeposit(
  match: MatchState,
  x: number,
  y: number,
  owner: SideId | -1,
  resource: ResourceKind,
  yieldVal: number,
): number {
  const id = match.points.length + 1;
  match.points.push({ id, x, y, owner, income: yieldVal, resource, yield: yieldVal });
  return id;
}

function addBuilding(
  match: MatchState,
  owner: SideId,
  kind: BuildingKind,
  x: number,
  y: number,
  depositId?: number,
): Building {
  const st = match.config.buildings[kind];
  const b: Building = {
    id: match.nextBuildingId++,
    owner,
    kind,
    x,
    y,
    hp: st.hp,
    maxHp: st.hp,
    progress: st.buildTurns,
    buildTurns: st.buildTurns,
    sabotageTurns: 0,
    active: true,
    disabled: null,
    contest: null,
    ...(depositId !== undefined ? { depositId } : {}),
  };
  match.buildings.push(b);
  return b;
}

function attachHaul(match: MatchState, unit: Unit, ext: Building, dropoffId: number, dropoffKind: "hq" | "building" = "hq"): HaulRoute {
  const dep = ext.depositId !== undefined ? match.points.find((p) => p.id === ext.depositId) : undefined;
  const resource: ResourceKind = dep?.resource ?? "materials";
  const dropAt: Point =
    dropoffKind === "hq"
      ? (() => {
          const hq = match.units.find((u) => u.id === dropoffId)!;
          return [hq.x, hq.y];
        })()
      : (() => {
          const b = match.buildings.find((x) => x.id === dropoffId)!;
          return [b.x, b.y];
        })();
  const route = findRoadRoute(match, unit.owner, [ext.x, ext.y], dropAt);
  const haul: HaulRoute = {
    unit: unit.id,
    extractorId: ext.id,
    dropoffKind,
    dropoffId,
    resource,
    phase: "to-extractor",
    carrying: 0,
    status: route.connected ? "active" : "paused",
    pauseReason: route.connected ? null : route.blockedByEnemy ? "road-blocked" : "no-road",
    roadPath: route.path,
  };
  match.hauls.push(haul);
  const me = match.sides.find((s) => s.id === unit.owner)!;
  if (haul.status === "active") {
    const batch = (dep?.yield ?? match.config.materialsYield) + (me.researched.includes("industry") ? 2 : 0);
    if (resource === "materials") me.expectedMaterials += batch;
    else me.expectedFuel += batch;
  }
  return haul;
}

function addStandardEnemyBase(match: MatchState, owner: SideId, x: number, y: number): Unit {
  const hq = addUnit(match, owner, "hq", x, y);
  addUnit(match, owner, "engineer", x - 200, y);
  addUnit(match, owner, "harvester", x - 200, y + 200);
  addUnit(match, owner, "scout", x, y + 200);
  addUnit(match, owner, "line", x + 200, y + 150);
  return hq;
}

// ------------------------------------------------------------------ 6 готовых сценариев

function createExtractionScenario(): MatchState {
  const cfg = structuredClone(FAST_MATCH_CONFIG);
  cfg.sides = 2;
  cfg.size = 60;
  cfg.procedural = false;
  cfg.startSupplies = 30;
  cfg.startFuel = 6;
  cfg.victory.turnLimit = 20;

  const m = makeSandboxMatch(cfg, 101);
  // Живописные озеро и холм в стороне от стартовой площадки добычи.
  paintCells(m, 14, 15, 19, 19, Terrain.Water);
  paintCells(m, 11, 10, 14, 13, Terrain.Hill);

  addUnit(m, 0, "hq", 1200, 4800);
  const depMat = addDeposit(m, 2100, 4800, 0, "materials", 6);
  addDeposit(m, 1200, 3600, -1, "fuel", 5);
  addDeposit(m, 3000, 2600, -1, "materials", 8);
  addDeposit(m, 4500, 1400, 1, "materials", 6);

  addBuilding(m, 0, "extractor", 1900, 4800, depMat);
  layRoad(m, [0], [1200, 4800], [1900, 4800]);

  addUnit(m, 0, "harvester", 1450, 4800);
  addUnit(m, 0, "engineer", 1300, 4150);
  addUnit(m, 0, "scout", 1650, 4350);
  addUnit(m, 0, "line", 950, 4500);

  addStandardEnemyBase(m, 1, 5000, 1000);
  return m;
}

function createInterruptionScenario(): MatchState {
  const cfg = structuredClone(FAST_MATCH_CONFIG);
  cfg.sides = 2;
  cfg.size = 60;
  cfg.procedural = false;
  cfg.startSupplies = 32;
  cfg.startFuel = 12;
  cfg.victory.turnLimit = 20;

  const m = makeSandboxMatch(cfg, 102);
  paintCells(m, 17, 13, 21, 16, Terrain.Hill);

  const blueHq = addUnit(m, 0, "hq", 1000, 4600);
  const depMat = addDeposit(m, 2700, 4600, 0, "materials", 8);
  addDeposit(m, 1000, 3500, -1, "fuel", 5);
  const redDep = addDeposit(m, 4500, 1400, 1, "materials", 6);

  const ext = addBuilding(m, 0, "extractor", 2500, 4600, depMat);
  layRoad(m, [0], [1000, 4600], [2500, 4600]);

  const harv = addUnit(m, 0, "harvester", 1350, 4600);
  // Вражеский рейдер прямо у середины дороги: рейс немедленно уходит в паузу road-blocked!
  addUnit(m, 1, "line", 1800, 4520);

  // Отряд прикрытия и инженер южнее тракта (готов построить обходную дорогу или прикрыть тракт).
  addUnit(m, 0, "armor", 1550, 4320);
  addUnit(m, 0, "line", 1500, 4850);
  addUnit(m, 0, "engineer", 1650, 5050);
  addUnit(m, 0, "scout", 2150, 4250);

  // Видимая вражеская дорога чуть выше для теста залпа Shift+ПКМ по пустой дороге.
  layRoad(m, [0, 1], [2300, 3900], [3100, 3900]);
  addUnit(m, 0, "line", 2480, 4100);

  attachHaul(m, harv, ext, blueHq.id, "hq");

  const redHq = addStandardEnemyBase(m, 1, 5000, 1000);
  const redExt = addBuilding(m, 1, "extractor", 4650, 1400, redDep);
  layRoad(m, [1], [redHq.x, redHq.y], [redExt.x, redExt.y]);
  return m;
}

function createCombinedArmsScenario(): MatchState {
  const cfg = structuredClone(FAST_MATCH_CONFIG);
  cfg.sides = 2;
  cfg.size = 60;
  cfg.procedural = false;
  cfg.startSupplies = 45;
  cfg.startFuel = 30;
  cfg.victory.turnLimit = 20;

  const m = makeSandboxMatch(cfg, 103);
  m.sides[0]!.researched = ["science", "logistics"];

  // Центральное озеро и гряда холмов — авиация и дрон перелетают напрямую, наземные идут в обход.
  paintCells(m, 11, 11, 17, 17, Terrain.Water);
  paintCells(m, 7, 13, 10, 16, Terrain.Hill);
  paintCells(m, 18, 12, 21, 15, Terrain.Lowland);

  addUnit(m, 0, "hq", 1000, 4900);
  const depMat = addDeposit(m, 1850, 5300, 0, "materials", 6);
  addDeposit(m, 650, 3600, 0, "fuel", 5);
  addDeposit(m, 4400, 1500, 1, "materials", 6);

  // Полный комплекс базы с запасом энергии (+8 при потреблении 7).
  addBuilding(m, 0, "power", 550, 4900);
  addBuilding(m, 0, "power", 550, 4400);
  addBuilding(m, 0, "factory", 1000, 4350);
  addBuilding(m, 0, "airfield", 1500, 4900);
  addBuilding(m, 0, "radar", 1500, 4350);
  addBuilding(m, 0, "lab", 1000, 5400);
  addBuilding(m, 0, "extractor", 1650, 5350, depMat);

  addUnit(m, 0, "armor", 1900, 4400);
  addUnit(m, 0, "armor", 2050, 4650);
  addUnit(m, 0, "drone", 1900, 3950);
  addUnit(m, 0, "aircraft", 1850, 4900);
  addUnit(m, 0, "aircraft", 2050, 5050);
  addUnit(m, 0, "engineer", 1250, 4620);
  addUnit(m, 0, "scout", 2100, 3800);

  // Передовой пост красных за озером в зоне досягаемости авиации и бронетехники.
  addUnit(m, 1, "line", 3400, 2900);
  addUnit(m, 1, "line", 3650, 3150);
  addUnit(m, 1, "armor", 3600, 2650);
  addBuilding(m, 1, "radar", 3800, 2850);
  addBuilding(m, 1, "power", 4250, 2850);

  addStandardEnemyBase(m, 1, 5100, 950);
  return m;
}

function createNavalScenario(): MatchState {
  const cfg = structuredClone(FAST_MATCH_CONFIG);
  cfg.sides = 2;
  cfg.size = 60;
  cfg.procedural = false;
  cfg.startSupplies = 40;
  cfg.startFuel = 28;
  cfg.victory.turnLimit = 20;

  const m = makeSandboxMatch(cfg, 104);
  // Широкий пролив по центру карты (x: 2000..4000, y: 800..5200) с сухими перешейками сверху и снизу.
  paintCells(m, 10, 4, 19, 25, Terrain.Water);
  paintCells(m, 5, 6, 7, 10, Terrain.Hill);
  paintCells(m, 22, 19, 24, 23, Terrain.Hill);

  addUnit(m, 0, "hq", 1100, 3000);
  addDeposit(m, 1100, 3850, 0, "materials", 6);
  addDeposit(m, 1100, 2150, 0, "fuel", 5);
  addDeposit(m, 4900, 2150, 1, "materials", 6);
  addDeposit(m, 4900, 3850, 1, "fuel", 5);

  addBuilding(m, 0, "power", 1100, 3450);
  // Верфь стоит на суше у кромки x=2000 (центр 1750 + радиус 200 = 1950 < 2000, до воды 250 <= 450).
  addBuilding(m, 0, "shipyard", 1750, 3000);

  // Два синих катера на воде + инженер у берега для проверки постройки второй верфи.
  addUnit(m, 0, "naval", 2300, 2850);
  addUnit(m, 0, "naval", 2300, 3180);
  addUnit(m, 0, "engineer", 1400, 2450);
  addUnit(m, 0, "scout", 1700, 3450);
  addUnit(m, 0, "line", 1450, 3250);

  // Противник на противоположном берегу и 2 вражеских катера в проливе.
  addUnit(m, 1, "hq", 4900, 3000);
  addBuilding(m, 1, "power", 4900, 3450);
  addBuilding(m, 1, "shipyard", 4250, 3000);
  addUnit(m, 1, "naval", 2850, 2900);
  addUnit(m, 1, "naval", 2900, 3220);
  addUnit(m, 1, "engineer", 4400, 2500);
  addUnit(m, 1, "line", 4500, 3300);
  return m;
}

function createVictoryRushScenario(): MatchState {
  const cfg = structuredClone(FAST_MATCH_CONFIG);
  cfg.sides = 2;
  cfg.size = 60;
  cfg.procedural = false;
  cfg.startSupplies = 55;
  cfg.startFuel = 20;
  cfg.buildings.market.buildTurns = 1;
  cfg.buildings.lab.buildTurns = 1;
  cfg.victory.turnLimit = 15;
  cfg.victory.dominanceHold = 1;
  cfg.victory.marketHold = 2;
  cfg.victory.scienceLabs = 2;
  cfg.victory.scienceHold = 2;

  const m = makeSandboxMatch(cfg, 105);
  const blue = m.sides[0]!;
  blue.researched = ["science", "industry"];
  blue.marketUnlocked = true;
  blue.dominanceStreak = 1;

  const blueHq = addUnit(m, 0, "hq", 1200, 4800);
  const depMat = addDeposit(m, 2100, 4800, 0, "materials", 8);
  addDeposit(m, 1200, 3700, 0, "fuel", 5);
  addDeposit(m, 4800, 1200, 1, "materials", 4);

  addBuilding(m, 0, "power", 750, 4800);
  addBuilding(m, 0, "power", 750, 4300);
  addBuilding(m, 0, "lab", 1200, 4300);
  const ext = addBuilding(m, 0, "extractor", 1900, 4800, depMat);
  layRoad(m, [0], [1200, 4800], [1900, 4800]);

  const harv = addUnit(m, 0, "harvester", 1500, 4800);
  attachHaul(m, harv, ext, blueHq.id, "hq");

  // Инженер рядом со свободным местом [1650, 4300] и [1200, 5300] для мгновенной стройки Рынка или 2-й Лаборатории.
  addUnit(m, 0, "engineer", 1500, 4500);
  addUnit(m, 0, "line", 1650, 5150);
  addUnit(m, 0, "scout", 1950, 4300);

  addStandardEnemyBase(m, 1, 5000, 1000);
  return m;
}

function createEightSidesScenario(): MatchState {
  const cfg = structuredClone(PROCEDURAL_MATCH_CONFIG);
  cfg.sides = 8;
  return createMatch(cfg, 88);
}

/** Создаёт детерминированный матч выбранного тестового сценария. */
export function createScenarioMatch(id: ScenarioId): MatchState {
  switch (id) {
    case "extraction":
      return createExtractionScenario();
    case "interruption":
      return createInterruptionScenario();
    case "combined-arms":
      return createCombinedArmsScenario();
    case "naval":
      return createNavalScenario();
    case "victory-rush":
      return createVictoryRushScenario();
    case "eight-sides":
      return createEightSidesScenario();
  }
}
