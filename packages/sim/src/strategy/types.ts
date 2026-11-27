// Публичный контракт стратегического матча поверх детерминированного ядра.
// Обновлённый ГДД: два ресурса (стройматериалы и топливо), явная добыча через добытчики и
// повторяемые рейсы сборщиков по дорожной сети, расширенный каталог зданий и войск (пехота,
// бронетехника, дроны, самолёты, морские юниты), 1–8 сторон.
// Все числа целые; всё, что зависит от порядка, сортируется по id.

import type { AttackTiming, Ev, Point, State, Unit, UnitDomain, UnitId } from "../types.ts";

export type SideId = number;

/** Виды добываемых ресурсов: стройматериалы (дороги, здания, пехота) и топливо (техника, авиация, флот). */
export type ResourceKind = "materials" | "fuel";

/** Роли юнитов: штаб, пехота, сборщик, бронетехника, авиация и морской флот. */
export type UnitRole =
  | "hq"
  | "engineer"
  | "harvester"
  | "scout"
  | "spy"
  | "line"
  | "armor"
  | "drone"
  | "aircraft"
  | "naval";

/**
 * Каталог построек: каждая постройка открывает реальную механику, юнит, технологию или путь к победе.
 * extractor — добыча у месторождения; depot — ближний приём грузов и снабжение;
 * power — энергия; radar — дальний обзор; factory — наземная техника;
 * airfield — дроны и самолёты; shipyard — морские юниты у берега;
 * lab — продвинутая технология и научная победа; market — экономическая победа.
 */
export type BuildingKind =
  | "extractor"
  | "depot"
  | "power"
  | "barracks"
  | "radar"
  | "factory"
  | "airfield"
  | "shipyard"
  | "lab"
  | "market";

export type ResearchId = "logistics" | "industry" | "science" | "warfare";
export type SpyOp = "recon" | "sabotage" | "infiltrate";
export type VictoryType = "military" | "economic" | "scientific" | "points";

/** Дипломатический пакт между двумя сторонами (перемирие на N раундов). */
export interface DiplomacyPact {
  sides: [SideId, SideId];
  status: "truce";
  turnsLeft: number;
}

/** Цель ремонта инженера: свой юнит или своё здание. */
export type RepairTarget = { kind: "unit"; id: UnitId } | { kind: "building"; id: number };

/** Пункт приёма груза для сборщика: штаб или склад. */
export type HaulDropoff = { kind: "hq"; id: UnitId } | { kind: "building"; id: number };

/** Причина остановки рейса сборщика — показывается в HUD и на карте. */
export type HaulPauseReason = "no-road" | "road-blocked" | "extractor-inactive" | "dropoff-inactive";

/** Повторяемый рейс доставки груза сборщиком от добытчика до штаба или склада. */
export interface HaulRoute {
  unit: UnitId;
  extractorId: number;
  dropoffKind: "hq" | "building";
  dropoffId: number;
  resource: ResourceKind;
  phase: "to-extractor" | "to-dropoff";
  /** Объём груза в кузове (0 — едет порожняком, >0 — везёт на базу). */
  carrying: number;
  status: "active" | "paused";
  pauseReason: HaulPauseReason | null;
  /** Актуальный дорожный путь текущего плеча (для отображения линии рейса). */
  roadPath: Point[];
}

/**
 * Команда стороны на раунд. Групповые команды повторяют ядро (1 ОД за группу).
 * Целевые способности отдаются одному юниту, чтобы у цели была однозначная семантика.
 */
export type StrategicCommand =
  /** Проложить маршрут группе; маршрут продолжается в следующих раундах без новой команды. */
  | { kind: "move"; units: UnitId[]; path: Point[] }
  | { kind: "attack"; units: UnitId[]; at: Point }
  | { kind: "defend"; units: UnitId[] }
  /** Остановить группу и снять её маршрут/рейс. Бесплатно, но занимает действие юнита. */
  | { kind: "stop"; units: UnitId[] }
  | { kind: "build"; unit: UnitId; building: BuildingKind; at: Point }
  | { kind: "road"; unit: UnitId; path: Point[] }
  | { kind: "haul"; unit: UnitId; extractor: number; dropoff?: HaulDropoff }
  | { kind: "repair"; unit: UnitId; target: RepairTarget }
  | { kind: "spy"; unit: UnitId; op: SpyOp; at: Point; building?: number }
  | { kind: "produce"; unit: UnitId; role: UnitRole }
  | { kind: "research"; unit: UnitId; id: ResearchId }
  | {
      kind: "trade";
      unit: UnitId;
      target: SideId;
      giveResource: ResourceKind;
      giveAmount: number;
      wantResource: ResourceKind;
      wantAmount: number;
    }
  | { kind: "diplomacy"; unit: UnitId; target: SideId; action: "truce" | "war" };

export interface SidePlan {
  side: SideId;
  /** Порядок важен: при нехватке ОД/ресурса отклоняются последние команды. */
  commands: StrategicCommand[];
}

export interface CommandCost {
  ap: number;
  /** Расход стройматериалов (основной ресурс). */
  supplies: number;
  /** Расход топлива (техника, авиация, флот, продвинутые технологии). */
  fuel?: number;
}

export type MatchRejectReason =
  | "empty-group"
  | "group-too-big"
  | "unknown-unit"
  | "not-owner"
  | "duplicate"
  | "unit-busy"
  | "wrong-role"
  | "no-ap"
  | "no-supplies"
  | "no-fuel"
  | "bad-path"
  | "bad-target"
  | "out-of-range"
  | "no-target"
  | "occupied"
  | "map-edge"
  | "water"
  | "blocked-terrain"
  | "no-vision"
  | "no-territory"
  | "no-deposit"
  | "no-shore"
  | "not-unlocked"
  | "queue-full"
  | "already-researching"
  | "already-researched"
  | "bad-side"
  | "eliminated"
  | "match-over";

export interface MatchRejection {
  side: SideId;
  /** Индекс команды в плане стороны. */
  index: number;
  command: StrategicCommand;
  reason: MatchRejectReason;
}

export interface RoleStats {
  domain: UnitDomain;
  hp: number;
  dmg: number;
  defense: number;
  speed: number;
  range: number;
  vision: number;
  radius: number;
  aoe: number;
  /** Стоимость производства в стройматериалах. */
  cost: number;
  /** Стоимость производства в топливе. */
  fuelCost: number;
  /** Раундов до готовности в очереди. */
  buildTurns: number;
  /** Требуемое работающее здание для производства (если нужно). */
  requiresBuilding?: BuildingKind;
}

export interface BuildingStats {
  hp: number;
  buildTurns: number;
  /** Для kind "power" — выработка энергии, для остальных — потребление. */
  power: number;
  /** Меньше значение — раньше отключается при дефиците энергии. */
  priority: number;
  /** Пассивный доход стройматериалов (используется при выключенной extractionEconomy). */
  income: number;
  /** Радиус обзора работающего здания (радар). */
  vision: number;
  /** Стоимость постройки в топливе (обычно 0). */
  fuelCost?: number;
}

export interface ResearchStats {
  supplies: number;
  fuel?: number;
  turns: number;
  requiresBuilding?: BuildingKind;
}

export interface SpyConfig {
  range: number;
  reconTurns: number;
  sabotageTurns: number;
  intelTurns: number;
  reconVision: number;
  costRecon: number;
  costSabotage: number;
  costInfiltrate: number;
}

export interface VictoryConfig {
  military: boolean;
  economic: boolean;
  scientific: boolean;
  points: boolean;
  /** Лимит раундов для победы по очкам. */
  turnLimit: number;
  /** Доля дохода/доставки в процентах для экономического доминирования. */
  sharePercent: number;
  /** Доход должен быть не меньше gapRatio × дохода лучшего соперника. */
  gapRatio: number;
  /** Сколько раундов доминирования открывают экономическое здание. */
  dominanceHold: number;
  /** Сколько раундов удерживать работающее экономическое здание. */
  marketHold: number;
  /** Сколько работающих лабораторий нужно для науки. */
  scienceLabs: number;
  /** Сколько раундов удерживать лаборатории. */
  scienceHold: number;
}

export interface MatchConfig {
  /** Сторона карты в единицах длины (SCALE пунктов). */
  size: number;
  /** Число сторон в матче (2–8, включая 1 человек + 1–7 ИИ). */
  sides: number;
  ticksPerRound: number;
  maxGroup: number;
  apPerRound: number;
  /** Стартовый запас стройматериалов. */
  startSupplies: number;
  /** Стартовый запас топлива. */
  startFuel: number;
  /** Базовый минимальный приток стройматериалов штаба (защита от полной блокировки). */
  baseIncome: number;
  /** Доход своей стартовой точки (в классическом пассивном режиме) / базовый выход месторождения. */
  homeIncome: number;
  /** Доход нейтральной точки (в классическом режиме) / базовый выход месторождения. */
  neutralIncome: number;
  /** Включена явная экономика ГДД: добытчик + связная дорога + рейсы сборщика. */
  extractionEconomy: boolean;
  /** Объём одной партии стройматериалов с обычного месторождения. */
  materialsYield: number;
  /** Объём одной партии топлива с обычного месторождения. */
  fuelYield: number;
  /** Надбавка богатого центрального месторождения. */
  richBonus: number;
  /** Макс. расстояние от месторождения до постройки Добытчика. */
  extractorRange: number;
  /** Макс. расстояние от Верфи до клетки воды. */
  shipyardWaterRange: number;
  /** Радиус загрузки у добытчика и выгрузки у штаба/склада. */
  haulLoadRange: number;
  /** Допуск привязки добытчика/базы к ближайшей клетке дороги. */
  haulRoadAttachRange: number;
  /** Радиус, в котором вражеский боевой юнит перекрывает клетку дороги для сборщиков. */
  roadBlockRadius: number;
  pointRadius: number;
  pointVision: number;
  /** Радиус снабжения от штаба и склада: здесь можно строить и пополняться. */
  supplyRange: number;
  depotRange: number;
  buildRange: number;
  roadRange: number;
  roadLength: number;
  repairRange: number;
  repairBuildingHp: number;
  repairUnitHp: number;
  replenishHp: number;
  queueLimit: number;
  /** Тело здания и минимальный зазор между зданиями. */
  buildingRadius: number;
  buildingSpacing: number;
  /** Допуск «юнит на маршруте»; за его пределами маршрут не укорачивается. */
  routeCorridor: number;
  /** Сколько пятен бездорожья добавить сидом (0 — чистая равнина). */
  roughPatches: number;
  /** Процедурная раскладка стартов и месторождений по seed; false — фиксированная карта. */
  procedural: boolean;
  /** Предел смещения стартов от классических углов, доля стороны карты (0–0.04). */
  startSpread: number;
  roles: Record<UnitRole, RoleStats>;
  buildings: Record<BuildingKind, BuildingStats>;
  buildCosts: Record<BuildingKind, number>;
  roadCost: number;
  repairCost: number;
  research: Record<ResearchId, ResearchStats>;
  spy: SpyConfig;
  victory: VictoryConfig;
  reaction: {
    /** Опциональный реакционный огонь обороны; по умолчанию выключен. */
    enabled: boolean;
    /** Процент урона ответного выстрела. */
    factor: number;
  };
  capture: {
    hqRadius: number;
    hqTurns: number;
    buildingRadius: number;
    buildingTurns: number;
  };
  /** Параметры боя, которые прокидываются в ядро без изменения правил. */
  resolve: {
    attackTiming: AttackTiming;
    staticYield: number;
  };
}

export interface ProductionItem {
  role: UnitRole;
  turnsLeft: number;
}

export interface SideEffects {
  /** Раскрытые шпионом области; видит только владелец эффекта. */
  recon: { x: number; y: number; radius: number; turnsLeft: number }[];
  /** Снимки чужих ресурсов и исследований; видит только владелец эффекта. */
  intel: { side: SideId; supplies: number; fuel: number; research: ResearchId | null; turnsLeft: number }[];
}

export interface MatchSide {
  id: SideId;
  /** Запас стройматериалов. */
  supplies: number;
  /** Запас топлива. */
  fuel: number;
  /** Бюджет ОД на текущий раунд; не переносится. */
  ap: number;
  /** Суммарный приток стройматериалов/экономики за прошлый раунд (публичный показатель доминирования). */
  income: number;
  /** Доставлено топлива в прошлом раунде. */
  fuelIncome: number;
  /** Ожидаемое поступление стройматериалов с активных рейсов (для прогноза в HUD). */
  expectedMaterials: number;
  /** Ожидаемое поступление топлива с активных рейсов (для прогноза в HUD). */
  expectedFuel: number;
  researched: ResearchId[];
  research: { id: ResearchId; turnsLeft: number } | null;
  queue: ProductionItem[];
  /** Экономическая серия до открытия рынка. */
  dominanceStreak: number;
  /** Удержание работающего рынка. */
  marketHold: number;
  /** Право построить рынок после удержания доминирования. */
  marketUnlocked: boolean;
  /** Удержание нужного числа работающих лабораторий. */
  scienceHold: number;
  eliminated: boolean;
  effects: SideEffects;
}

/** Месторождение на карте (стройматериалы или топливо). */
export interface TerritoryPoint {
  id: number;
  x: number;
  y: number;
  owner: SideId | -1;
  /** Пассивный доход (при extractionEconomy=false) или размер партии добычи. */
  income: number;
  /** Тип ресурса месторождения. */
  resource: ResourceKind;
  /** Объём одной партии, которую добытчик выдаёт сборщику. */
  yield: number;
}

export type BuildingDisabled = "building" | "unpowered" | "sabotaged";

export interface BuildingContest {
  side: SideId;
  turns: number;
}

export interface Building {
  id: number;
  owner: SideId;
  kind: BuildingKind;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  /** Сколько раундов стройки уже прошло. */
  progress: number;
  buildTurns: number;
  sabotageTurns: number;
  /** Готово, не саботировано и обеспечено энергией. */
  active: boolean;
  disabled: BuildingDisabled | null;
  contest: BuildingContest | null;
  /** Для kind="extractor" — ID месторождения, на котором работает добытчик. */
  depositId?: number;
}

export interface UnitRoute {
  unit: UnitId;
  /** Оставшиеся точки маршрута в абсолютных координатах. */
  waypoints: Point[];
}

export interface HqPressure {
  /** id юнита-штаба. */
  unit: UnitId;
  /** Кто давит. */
  side: SideId;
  turns: number;
}

export interface MatchResult {
  type: VictoryType | "draw";
  winners: SideId[];
  round: number;
  /** Детерминированное объяснение для UI и логов. */
  reason: string;
}

export interface MatchState {
  turn: number;
  /** Ключ карты, с которым создан матч; повторный запуск с ним даёт ту же карту. */
  seed: number;
  config: MatchConfig;
  sideIds: SideId[];
  sides: MatchSide[];
  /** Юниты ядра; роли лежат в roles. */
  units: Unit[];
  roles: Record<number, UnitRole>;
  routes: UnitRoute[];
  /** Повторяемые рейсы доставки сборщиков. */
  hauls: HaulRoute[];
  buildings: Building[];
  points: TerritoryPoint[];
  pressure: HqPressure[];
  nextUnitId: number;
  nextBuildingId: number;
  result: MatchResult | null;
  /** Поля карты, совместимые с State ядра. */
  w: number;
  h: number;
  terrain: Uint8Array;
  /** Исходный рельеф, поверх которого построенные дороги меняют скорость. */
  relief?: Uint8Array;
  tw: number;
  th: number;
  /** Открытые дороги по сторонам: индексы клеток рельефа, которые сторона построила или видела. */
  roadMemory: Record<SideId, number[]>;
  ticks: number;
  maxGroup: number;
  /** События последнего раунда, уже отфильтрованные по каждой стороне. */
  lastTactical: Record<SideId, Ev[]>;
  lastEvents: Record<SideId, MatchEvent[]>;
  /** Активные дипломатические пакты (перемирия). */
  pacts?: DiplomacyPact[];
}

export type MatchEvent =
  | { t: "income"; side: SideId; amount: number; fuel?: number }
  | { t: "control"; point: number; side: SideId | -1; previous: SideId | -1; at: Point }
  | { t: "build-start"; side: SideId; building: number; kind: BuildingKind; at: Point }
  | { t: "build-done"; side: SideId; building: number; kind?: BuildingKind; at: Point }
  | { t: "build-damaged"; side: SideId; building: number; hp: number; at: Point }
  | { t: "build-destroyed"; side: SideId; building: number; kind: BuildingKind; at: Point }
  | { t: "build-captured"; side: SideId; building: number; from: SideId; at: Point }
  | { t: "power"; side: SideId; capacity: number; demand: number; disabled: number[] }
  | { t: "research-start"; side: SideId; id: ResearchId }
  | { t: "research-done"; side: SideId; id: ResearchId }
  | { t: "produce-start"; side: SideId; role: UnitRole; turnsLeft: number }
  | { t: "unit-spawned"; side: SideId; unit: UnitId; role: UnitRole; at: Point }
  | { t: "replenish"; side: SideId; unit: UnitId; amount: number; at: Point }
  | { t: "road"; side: SideId; from: Point; to: Point; cells: number }
  | { t: "road-damaged"; side: SideId; at: Point; cells: number }
  | { t: "haul-assigned"; side: SideId; unit: UnitId; extractor: number; dropoffKind: "hq" | "building"; dropoffId: number; resource: ResourceKind }
  | { t: "haul-loaded"; side: SideId; unit: UnitId; extractor: number; resource: ResourceKind; amount: number; at: Point }
  | { t: "haul-delivered"; side: SideId; unit: UnitId; resource: ResourceKind; amount: number; at: Point }
  | { t: "haul-paused"; side: SideId; unit: UnitId; resource: ResourceKind; reason: HaulPauseReason; at: Point }
  | { t: "repair"; side: SideId; targetKind: "unit" | "building"; target: number; amount: number; at: Point }
  | { t: "spy"; side: SideId; op: SpyOp; result: "ok" | "failed"; at: Point; building?: number }
  | { t: "sabotage"; side: SideId; building: number; turns: number; remaining: number; at: Point }
  | { t: "pressure"; unit: UnitId; side: SideId; by: SideId; turns: number; needed: number; at: Point }
  | { t: "eliminated"; side: SideId; cause: "hq-destroyed" | "hq-captured"; at: Point }
  | { t: "hold"; side: SideId; victory: "economic" | "scientific"; counter: number; needed: number }
  | { t: "market-unlocked"; side: SideId }
  | {
      t: "trade";
      side: SideId;
      target: SideId;
      giveResource: ResourceKind;
      giveAmount: number;
      wantResource: ResourceKind;
      wantAmount: number;
      accepted: boolean;
      reason?: string;
    }
  | { t: "diplomacy"; side: SideId; target: SideId; action: "truce" | "war"; accepted: boolean; turns?: number }
  | { t: "victory"; result: MatchResult };

export interface MatchView {
  turn: number;
  // `side` — данные самой стороны; `rivals` — только публичное.
  side: SideView;
  rivals: RivalView[];
  units: UnitView[];
  buildings: BuildingView[];
  points: PointView[];
  /** Повторяемые рейсы доставки только своей стороны. */
  hauls: HaulRoute[];
  /** Клетки дорог, которые эта сторона построила или хотя бы раз видела. */
  roads: [number, number][];
  /** Активные дипломатические пакты, видимые этой стороне. */
  pacts?: DiplomacyPact[];
  tactical: Ev[];
  events: MatchEvent[];
  result: MatchResult | null;
  rules: PublicRules;
}

export interface SideView {
  id: SideId;
  supplies: number;
  fuel: number;
  income: number;
  fuelIncome: number;
  expectedMaterials: number;
  expectedFuel: number;
  ap: number;
  researched: ResearchId[];
  research: { id: ResearchId; turnsLeft: number } | null;
  queue: ProductionItem[];
  dominanceStreak: number;
  marketHold: number;
  marketUnlocked: boolean;
  scienceHold: number;
  eliminated: boolean;
  effects: SideEffects;
}

export interface RivalView {
  id: SideId;
  eliminated: boolean;
  hqAlive: boolean;
  pointsControlled: number;
  workingBuildings: number;
  score: number;
  /** Сколько ходов осталось до конца перемирия с этой стороной (0 — война/нейтралитет). */
  truceTurns?: number;
}

export interface UnitView {
  id: UnitId;
  owner: SideId;
  role: UnitRole;
  domain: UnitDomain;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  own: boolean;
  /** Характеристики видны владельцу для инспектора отрядов и радиуса хода. */
  speed?: number;
  dmg?: number;
  range?: number;
  vision?: number;
  /** Маршрут виден только владельцу. */
  route?: Point[];
  /** Груз, который везёт сборщик (виден владельцу и наблюдателю в обзоре). */
  carrying?: { resource: ResourceKind; amount: number } | null;
}

export interface BuildingView {
  id: number;
  owner: SideId;
  kind: BuildingKind;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  progress: number;
  buildTurns: number;
  sabotageTurns: number;
  active: boolean;
  disabled: BuildingDisabled | null;
  own: boolean;
  /** Оспаривание видно владельцу и тому, кто давит. */
  contest: BuildingContest | null;
  depositId?: number;
}

export interface PointView {
  id: number;
  x: number;
  y: number;
  owner: SideId | -1;
  income: number;
  resource: ResourceKind;
  yield: number;
}

export interface PublicRules {
  turnLimit: number;
  apPerRound: number;
  extractionEconomy: boolean;
  victory: {
    military: boolean;
    economic: boolean;
    scientific: boolean;
    points: boolean;
    sharePercent: number;
    dominanceHold: number;
    marketHold: number;
    scienceLabs: number;
    scienceHold: number;
  };
  costs: {
    build: Record<BuildingKind, number>;
    buildFuel: Record<BuildingKind, number>;
    road: number;
    repair: number;
    produce: Record<UnitRole, number>;
    produceFuel: Record<UnitRole, number>;
    spy: { recon: number; sabotage: number; infiltrate: number };
    research: Record<ResearchId, number>;
    researchFuel: Record<ResearchId, number>;
  };
}

export type CommandCheck = { ok: true; cost: CommandCost } | { ok: false; reason: MatchRejectReason; cost: CommandCost };

export interface PlanCheck {
  index: number;
  ok: boolean;
  reason?: MatchRejectReason;
  cost: CommandCost;
}

export interface ActionHint {
  kind: StrategicCommand["kind"];
  cost: CommandCost;
  /** Роль, юнит и бюджет позволяют попробовать команду. */
  allowed: boolean;
  /** Нужны координаты/путь/цель от игрока. */
  needsTarget: boolean;
  reason?: MatchRejectReason;
}

export interface RoundOutcome {
  match: MatchState;
  /** Полный лог боя для сервера/тестов; клиент берёт отфильтрованный из projectMatch. */
  tactical: Ev[];
  /** Полный стратегический лог для сервера/тестов. */
  events: MatchEvent[];
  rejections: MatchRejection[];
}

/** Состояние ядра, собранное из матча; экспортировано для тестов и сервера. */
export type MatchCoreState = State;
