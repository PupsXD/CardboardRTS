import type {
  BuildingKind,
  CommandCost,
  HaulPauseReason,
  MatchEvent,
  MatchRejectReason,
  MatchResult,
  ResearchId,
  ResourceKind,
  SideId,
  SpyOp,
  StrategicCommand,
  UnitRole,
  VictoryType,
} from "@cardboard/sim";

/** Имена фракций (до 8 сторон). */
export const FACTIONS = [
  "Синие",
  "Красные",
  "Зелёные",
  "Фиолетовые",
  "Оранжевые",
  "Бирюзовые",
  "Малиновые",
  "Оливковые",
] as const;

export function factionName(side: SideId): string {
  return FACTIONS[side] ?? `Сторона ${side + 1}`;
}

export const RESOURCE_LABEL: Record<ResourceKind, string> = {
  materials: "Стройматериалы",
  fuel: "Топливо",
};

export const RESOURCE_SHORT: Record<ResourceKind, string> = {
  materials: "мат.",
  fuel: "топл.",
};

export const ROLE_LABEL: Record<UnitRole, string> = {
  hq: "Штаб",
  engineer: "Инженер",
  harvester: "Сборщик",
  scout: "Разведчик",
  spy: "Шпион",
  line: "Линейный боец",
  armor: "Бронетехника",
  drone: "Дрон",
  aircraft: "Самолёт",
  naval: "Катер",
};

/** Короткая метка роли на фишке юнита. */
export const ROLE_MARK: Record<UnitRole, string> = {
  hq: "ШТ",
  engineer: "ИН",
  harvester: "СБ",
  scout: "РЗ",
  spy: "ШП",
  line: "",
  armor: "БТ",
  drone: "ДР",
  aircraft: "АВ",
  naval: "ФЛ",
};

export const ROLE_CATEGORY: Record<Exclude<UnitRole, "hq">, "infantry" | "armor" | "air" | "naval"> = {
  engineer: "infantry",
  harvester: "infantry",
  scout: "infantry",
  spy: "infantry",
  line: "infantry",
  armor: "armor",
  drone: "air",
  aircraft: "air",
  naval: "naval",
};

export const BUILDING_LABEL: Record<BuildingKind, string> = {
  extractor: "Добытчик",
  depot: "Склад",
  power: "Энергостанция",
  barracks: "Казарма",
  radar: "Радар",
  factory: "Завод",
  airfield: "Аэродром",
  shipyard: "Верфь",
  lab: "Лаборатория",
  market: "Рынок",
};

/** Что именно открывает каждая постройка (показывается в каталоге строительства). */
export const BUILDING_DESC: Record<BuildingKind, string> = {
  extractor: "Ставится у месторождения; открывает добычу и рейс сборщика",
  depot: "Ближний приём грузов сборщиков и зона снабжения на участке",
  power: "Даёт +4 энергии для заводов, радаров, аэродромов и лабораторий",
  barracks: "Параллельный выпуск пехоты, +2 слота очереди и точка выхода бойцов",
  radar: "Дальний обзор 14 ед. — раскрывает чужие рейсы и манёвры",
  factory: "Открывает производство наземной бронетехники (требует топливо)",
  airfield: "Открывает дронов-разведчиков и самолёты-штурмовики",
  shipyard: "Строится у берега воды; открывает выпуск морских катеров",
  lab: "Открывает исследование «Тактика» и продвигает к научной победе",
  market: "Ключевой объект экономической победы (открывается доминированием)",
};

export const RESEARCH_LABEL: Record<ResearchId, string> = {
  logistics: "Логистика",
  industry: "Индустрия",
  science: "Наука",
  warfare: "Тактика",
};

export const RESEARCH_EFFECT: Record<ResearchId, string> = {
  logistics: "+10 скорости всем подвижным юнитам и сборщикам",
  industry: "+2 к объёму каждой партии груза сборщика",
  science: "открывает строительство лабораторий",
  warfare: "+10 урона и +150 обзора боевым юнитам (нужна Лаборатория)",
};

export const SPY_OP_LABEL: Record<SpyOp, string> = {
  recon: "Разведка",
  sabotage: "Диверсия",
  infiltrate: "Инфильтрация",
};

export const HAUL_PAUSE_LABEL: Record<HaulPauseReason, string> = {
  "no-road": "нет связной дороги до штаба или склада",
  "road-blocked": "дорога перекрыта вражеским отрядом",
  "extractor-inactive": "добытчик строится, повреждён или потерян",
  "dropoff-inactive": "склад или штаб неактивен",
};

export const VICTORY_LABEL: Record<VictoryType | "draw", string> = {
  military: "Военная победа",
  economic: "Экономическая победа",
  scientific: "Научная победа",
  points: "Победа по очкам",
  draw: "Ничья",
};

export const REJECT_LABEL: Record<MatchRejectReason, string> = {
  "empty-group": "Группа пуста",
  "group-too-big": "Группа больше лимита одного приказа",
  "unknown-unit": "Боец не найден",
  "not-owner": "Это чужой боец",
  duplicate: "Боец указан дважды",
  "unit-busy": "У бойца уже есть приказ на этот ход",
  "wrong-role": "Эта роль не умеет такого действия",
  "no-ap": "Не хватает очков действий",
  "no-supplies": "Не хватает стройматериалов",
  "no-fuel": "Не хватает топлива — наладьте добычу топлива",
  "bad-path": "Маршрут невозможен или слишком длинный",
  "bad-target": "Цель недопустима",
  "out-of-range": "Слишком далеко — подведите юнит ближе (см. пунктирный круг)",
  "no-target": "Нет подходящей цели",
  occupied: "Место занято",
  "map-edge": "Площадка выходит за границу карты",
  water: "Участок попадает в воду — нужен сухой берег",
  "blocked-terrain": "Основание заходит на непроходимый рельеф",
  "no-vision": "Площадка вне обзора",
  "no-territory": "Вне зоны снабжения: стройте рядом со штабом, складом или своей точкой",
  "no-deposit": "Добытчик ставится рядом со свободным месторождением",
  "no-shore": "Верфь строится на суше вплотную к воде",
  "not-unlocked": "Ещё не открыто нужным зданием или исследованием",
  "queue-full": "Очередь производства полна",
  "already-researching": "Исследование уже идёт",
  "already-researched": "Уже исследовано",
  "bad-side": "Неизвестная сторона",
  eliminated: "Сторона выбыла из матча",
  "match-over": "Матч завершён",
};

/** Подпись команды в списке плана. */
export function commandLabel(cmd: StrategicCommand): string {
  switch (cmd.kind) {
    case "move":
      return "Маршрут";
    case "attack":
      return "Атака";
    case "defend":
      return "Оборона";
    case "stop":
      return "Остановка";
    case "build":
      return `Стройка: ${BUILDING_LABEL[cmd.building].toLowerCase()}`;
    case "road":
      return "Дорога";
    case "haul":
      return "Рейс сборщика";
    case "repair":
      return cmd.target.kind === "unit" ? "Ремонт бойца" : "Ремонт здания";
    case "spy":
      return `Шпион: ${SPY_OP_LABEL[cmd.op].toLowerCase()}`;
    case "produce":
      return `Производство: ${ROLE_LABEL[cmd.role].toLowerCase()}`;
    case "research":
      return `Исследование: ${RESEARCH_LABEL[cmd.id].toLowerCase()}`;
    case "trade":
      return `Обмен с ${factionName(cmd.target)}: ${cmd.giveAmount} ${RESOURCE_SHORT[cmd.giveResource]} → ${cmd.wantAmount} ${RESOURCE_SHORT[cmd.wantResource]}`;
    case "diplomacy":
      return cmd.action === "truce" ? `Перемирие: ${factionName(cmd.target)}` : `Разрыв мира: ${factionName(cmd.target)}`;
  }
}

export function commandUnitCount(cmd: StrategicCommand): number {
  if ("units" in cmd) return cmd.units.length;
  if (cmd.kind === "produce" || cmd.kind === "research" || cmd.kind === "trade" || cmd.kind === "diplomacy") return 0;
  return 1;
}

export function costText(cost: CommandCost): string {
  const parts: string[] = [];
  parts.push(cost.ap === 0 ? "0 ОД" : `${cost.ap} ОД`);
  if (cost.supplies > 0) parts.push(`${cost.supplies} мат.`);
  if ((cost.fuel ?? 0) > 0) parts.push(`${cost.fuel} топл.`);
  return parts.join(" · ");
}

function sideName(side: SideId | -1): string {
  return side === -1 ? "никто" : factionName(side);
}

/** Строка журнала раунда для события стратегического слоя. */
export function eventLine(e: MatchEvent, self: SideId): string {
  switch (e.t) {
    case "income": {
      const fuel = (e.fuel ?? 0) > 0 ? `, +${e.fuel} топл.` : "";
      return `Поступление: +${e.amount} мат.${fuel}`;
    }
    case "control":
      return `Месторождение ${e.point}: ${sideName(e.previous)} → ${sideName(e.side)}`;
    case "build-start":
      return `${sideName(e.side)} начали стройку: ${BUILDING_LABEL[e.kind].toLowerCase()}`;
    case "build-done":
      return `${sideName(e.side)} достроили ${e.kind ? BUILDING_LABEL[e.kind].toLowerCase() : "здание"}`;
    case "build-damaged":
      return `Здание ${sideName(e.side)} повреждено (${e.hp} hp)`;
    case "build-destroyed":
      return `${BUILDING_LABEL[e.kind]} (${sideName(e.side)}) разрушено`;
    case "build-captured":
      return `Здание захвачено: ${sideName(e.from)} → ${sideName(e.side)}`;
    case "power":
      return `Дефицит энергии: ${e.demand} при ёмкости ${e.capacity}, отключено зданий: ${e.disabled.length}`;
    case "research-start":
      return `Начато исследование: ${RESEARCH_LABEL[e.id].toLowerCase()}`;
    case "research-done":
      return `Исследование завершено: ${RESEARCH_LABEL[e.id].toLowerCase()}`;
    case "produce-start":
      return `В производстве: ${ROLE_LABEL[e.role].toLowerCase()} (ещё ${e.turnsLeft} ход.)`;
    case "unit-spawned":
      return `Готов юнит: ${ROLE_LABEL[e.role].toLowerCase()} (${sideName(e.side)})`;
    case "replenish":
      return `Пополнение: боец ${e.unit} +${e.amount} hp`;
    case "road":
      return `${sideName(e.side)} проложили дорогу (${e.cells} кл.)`;
    case "road-damaged":
      return `Дорога повреждена залпом (${sideName(e.side)}) — проверьте маршруты сборщиков`;
    case "haul-assigned":
      return `Сборщик назначен на рейс (${RESOURCE_LABEL[e.resource].toLowerCase()})`;
    case "haul-loaded":
      return `Сборщик погрузил ${e.amount} ${RESOURCE_SHORT[e.resource]} и везёт на базу`;
    case "haul-delivered":
      return `Доставлен груз: +${e.amount} ${RESOURCE_SHORT[e.resource]} (${RESOURCE_LABEL[e.resource].toLowerCase()})`;
    case "haul-paused":
      return `Рейс остановлен (${RESOURCE_LABEL[e.resource].toLowerCase()}): ${HAUL_PAUSE_LABEL[e.reason]}`;
    case "repair":
      return `Ремонт: +${e.amount} hp`;
    case "spy":
      return e.result === "ok" ? `Шпион: ${SPY_OP_LABEL[e.op].toLowerCase()} успешна` : `Шпион: ${SPY_OP_LABEL[e.op].toLowerCase()} не удалась`;
    case "sabotage": {
      const left = Math.max(0, e.remaining);
      const total = `${e.turns} ${e.turns === 1 ? "ход" : e.turns < 5 ? "хода" : "ходов"}`;
      if (left === 0) return `Диверсия: здание отключено на ${total}; в следующем ходу снова работает.`;
      return `Диверсия: здание отключено на ${total}; после этого хода останется ещё ${left} ${left === 1 ? "ход" : "хода"}.`;
    }
    case "pressure":
      return `Штаб ${sideName(e.side)} под давлением ${sideName(e.by)}: ${e.turns}/${e.needed}`;
    case "eliminated":
      return `${sideName(e.side)} выбывают: ${e.cause === "hq-destroyed" ? "штаб уничтожен" : "штаб захвачен"}`;
    case "hold":
      return e.victory === "economic"
        ? `Удержание рынка: ${e.counter}/${e.needed}`
        : `Удержание лабораторий: ${e.counter}/${e.needed}`;
    case "market-unlocked":
      return e.side === self ? "Экономическое доминирование: рынок открыт для стройки" : `${sideName(e.side)} открыли рынок`;
    case "trade": {
      const partner = e.side === self ? factionName(e.target) : factionName(e.side);
      const give = `${e.giveAmount} ${RESOURCE_SHORT[e.giveResource]}`;
      const want = `${e.wantAmount} ${RESOURCE_SHORT[e.wantResource]}`;
      if (e.accepted) {
        return e.side === self
          ? `Торговля с ${partner}: отдано ${give}, получено ${want}`
          : `Торговля с ${partner}: получено ${give}, отдано ${want}`;
      }
      return `Обмен с ${partner} отклонён${e.reason ? `: ${e.reason}` : ""}`;
    }
    case "diplomacy": {
      const a = factionName(e.side);
      const b = factionName(e.target);
      if (e.action === "war") return `Перемирие разорвано: ${a} ↔ ${b}`;
      if (e.accepted) return `Перемирие заключено: ${a} и ${b} (${e.turns ?? 5} ход.)`;
      return `${b} отклонили предложение о перемирии`;
    }
    case "victory":
      return VICTORY_LABEL[e.result.type];
  }
}

export function resultSummary(result: MatchResult): string {
  if (result.type === "draw") return "Ничья";
  const names = result.winners.map(factionName).join(" и ");
  return `${VICTORY_LABEL[result.type]}: ${names}`;
}

export function resultReason(result: MatchResult): string {
  const r = result.reason;
  let m = /^military: side (\d+) is the last standing$/.exec(r);
  if (m) return `Военная: ${factionName(Number(m[1]))} — единственная уцелевшая сторона`;
  if (r === "draw: all sides eliminated") return "Ничья: все стороны уничтожены";
  m = /^points: turn limit (\d+), side (\d+) score (\d+)$/.exec(r);
  if (m) return `Очки: лимит ${m[1]} ходов, ${factionName(Number(m[2]))} набрали ${m[3]}`;
  m = /^points: tied score (\d+), side (\d+) holds more territory$/.exec(r);
  if (m) return `Очки: равенство ${m[1]}, у ${factionName(Number(m[2]))} больше территории`;
  m = /^points: tied score (\d+), side (\d+) holds more victory buildings$/.exec(r);
  if (m) return `Очки: равенство ${m[1]}, у ${factionName(Number(m[2]))} больше победных зданий`;
  m = /^draw: turn limit (\d+), tie at score (\d+)$/.exec(r);
  if (m) return `Ничья: лимит ${m[1]} ходов, равный счёт ${m[2]}`;
  m = /^(military|economic|scientific|points): side (\d+)$/.exec(r);
  if (m) return `${VICTORY_LABEL[m[1] as VictoryType]}: условие выполнили ${factionName(Number(m[2]))}`;
  m = /^(military|economic|scientific|points): side (\d+) wins tiebreak by score (\d+)$/.exec(r);
  if (m) return `${VICTORY_LABEL[m[1] as VictoryType]}: равные условия, у ${factionName(Number(m[2]))} больше очков (${m[3]})`;
  m = /^draw: simultaneous (military|economic|scientific|points) conditions, equal scores$/.exec(r);
  if (m) return `Ничья: условие «${VICTORY_LABEL[m[1] as VictoryType].toLowerCase()}» выполнили несколько сторон с равным счётом`;
  return r;
}
