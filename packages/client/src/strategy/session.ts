import type {
  MatchRejectReason,
  MatchState,
  MatchView,
  PlanCheck,
  RoundOutcome,
  ScenarioId,
  SideId,
  StrategicCommand,
} from "@cardboard/sim";

/** Настройки партии с экрана старта. Числа профилей — тестовые (см. config.ts симуляции). */
export interface StrategySetup {
  profile: "normal" | "fast";
  /** Готовый учебно-тестовый сценарий; если задан, матч создаётся через createScenarioMatch. */
  scenario?: ScenarioId | null;
  /** Принудительно открыть пошаговый интерактивный онбординг при старте партии. */
  tutorial?: boolean;
  /** 2–8 сторон. */
  sides: number;
  /** Ключ карты этого матча. Повторный запуск с ним воспроизводит карту байт-в-байт. */
  seed: number;
  /** true — ключ задан явно и сохраняется при новой партии; иначе обычный старт берёт новый. */
  seedPinned?: boolean;
  /** Секунд на планирование; 0 — без таймера. */
  planSeconds: number;
  /** Переопределение лимита ходов для коротких сценариев; null — из профиля. */
  turnLimit: number | null;
  victory: { military: boolean; economic: boolean; scientific: boolean; points: boolean };
}

export const DEFAULT_SETUP: StrategySetup = {
  profile: "normal",
  sides: 4,
  seed: 7,
  seedPinned: false,
  planSeconds: 60,
  turnLimit: null,
  victory: { military: true, economic: true, scientific: true, points: true },
};

/** Новый ключ карты. Сам выбор случаен, но генератор по этому ключу уже детерминирован. */
export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 2_147_483_646);
}

/**
 * Настройки для следующей обычной партии. Явно заданный ключ сохраняется (та же карта),
 * иначе выбирается новый. Тестовый профиль с фиксированной картой ключ не меняет.
 */
export function nextMatchSetup(setup: StrategySetup, makeSeed: () => number = randomSeed): StrategySetup {
  if (setup.scenario || setup.seedPinned || setup.profile === "fast") return setup;
  return { ...setup, seed: makeSeed() };
}

export interface AddResult {
  /** Проверка добавляемой команды в контексте всего плана (бюджет последовательный). */
  check: PlanCheck;
  /** Сколько бойцов снято с прежних приказов и сколько приказов опустело (замена). */
  replaced: { removed: number; emptied: number };
}

/**
 * План без указанных бойцов. Прежние приказы не меняются: возвращается копия,
 * поэтому вызывающий код сначала проверяет кандидата и только потом заменяет настоящий план.
 */
export function detachUnits(
  plan: readonly StrategicCommand[],
  units: readonly number[],
): { kept: StrategicCommand[]; removed: number; emptied: number } {
  const out = withdrawUnits(plan, units);
  return { kept: out.kept, removed: out.removed, emptied: out.emptied };
}

/**
 * Снять только выбранных бойцов с их приказов: групповой приказ остаётся у остальных,
 * одиночный приказ выбранного бойца исчезает целиком. Возвращает число изменённых приказов.
 */
export function withdrawUnits(
  plan: readonly StrategicCommand[],
  units: readonly number[],
): { kept: StrategicCommand[]; removed: number; emptied: number; commands: number } {
  const s = new Set(units);
  let removed = 0;
  let emptied = 0;
  let commands = 0;
  const kept: StrategicCommand[] = [];
  for (const cmd of plan) {
    if ("units" in cmd) {
      const before = cmd.units.length;
      const rest = cmd.units.filter((id) => !s.has(id));
      const gone = before - rest.length;
      if (gone === 0) {
        kept.push(cmd);
        continue;
      }
      removed += gone;
      commands++;
      if (rest.length === 0) {
        emptied++;
        continue;
      }
      kept.push({ ...cmd, units: rest } as StrategicCommand);
    } else {
      if (s.has(cmd.unit)) {
        removed++;
        emptied++;
        commands++;
        continue;
      }
      kept.push(cmd);
    }
  }
  return { kept, removed, emptied, commands };
}

/**
 * `waiting` — сетевой ход отправлен и ждёт остальных (или дедлайна);
 * локальная партия его не использует.
 */
export type MatchPhase = "planning" | "waiting" | "resolving" | "finished";

/** Причина отказа из ядра. Для сетевой игры — пришедшая от сервера. */
export interface RejectNote {
  reason: MatchRejectReason;
}

/**
 * Единый интерфейс партии для сцены. Локальная реализация — MatchController с полным
 * состоянием; сетевая — NetSession, которая видит только проекцию своего места.
 * Сцена не решает, кто считает правила: она только показывает и передаёт приказы.
 */
export interface StrategySession {
  readonly kind: "local" | "net";
  readonly setup: StrategySetup;
  /** Локально — настоящее состояние; в сети — собранное из собственной проекции для отрисовки. */
  match: MatchState;
  phase: MatchPhase;
  /** Стороны, за которые в этом раунде доиграл бот (локально). */
  botSides: SideId[];
  view(side: SideId): MatchView;
  planOf(side: SideId): readonly StrategicCommand[];
  checks(side: SideId): PlanCheck[];
  spent(side: SideId): { ap: number; supplies: number; fuel: number };
  addCommand(side: SideId, cmd: StrategicCommand): AddResult;
  withdraw(side: SideId, index: number): StrategicCommand | null;
  /** Снять только выбранных бойцов; групповой приказ остаётся у остальных. */
  withdrawUnits(side: SideId, units: readonly number[]): { commands: number; removed: number; emptied: number };
  clearPlan(side: SideId): void;
  /** Явное человеческое решение за сторону (локальный hotseat). */
  confirm(side: SideId): void;
  /** Локально — закрыть раунд; в сети — отправить план и готовность, вернуть null. */
  closeRound(forTurn?: number): RoundOutcome | null;
  rejectionsOf(side: SideId): readonly RejectNote[];
  /** Локально — новый матч; в сети сцена уходит в меню. */
  restart(): void;
}
