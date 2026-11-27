import {
  commandUnits,
  createMatch,
  createScenarioMatch,
  FAST_MATCH_CONFIG,
  PROCEDURAL_MATCH_CONFIG,
  planStrategicBot,
  projectMatch,
  resolveRound,
  validatePlan,
} from "@cardboard/sim";
import type {
  MatchConfig,
  MatchRejection,
  MatchState,
  MatchView,
  PlanCheck,
  RoundOutcome,
  SideId,
  StrategicCommand,
} from "@cardboard/sim";
import { DEFAULT_SETUP, detachUnits, withdrawUnits as withdrawUnitsFromPlan } from "./session";
import type { AddResult, MatchPhase, StrategySession, StrategySetup } from "./session";

export { DEFAULT_SETUP } from "./session";
export type { AddResult, MatchPhase, StrategySetup } from "./session";

export function buildConfig(setup: StrategySetup): MatchConfig {
  // Обычная партия играет на процедурной карте; быстрый профиль остаётся фиксированным
  // контрольным кейсом для тестов, ручных сценариев и сетевых комнат.
  const base = structuredClone(setup.profile === "fast" ? FAST_MATCH_CONFIG : PROCEDURAL_MATCH_CONFIG);
  base.sides = Math.max(2, Math.min(8, Math.trunc(setup.sides)));
  base.victory = { ...base.victory, ...setup.victory };
  if (setup.turnLimit !== null) base.victory.turnLimit = Math.max(1, Math.trunc(setup.turnLimit));
  return base;
}

/**
 * Владеет MatchState и планами сторон: единственная точка, через которую сцена меняет матч.
 * Закрытие хода идемпотентно: повторный вызов closeRound в том же раунде ничего не делает,
 * поэтому одновременные «Подтвердить» и истёкший таймер не двигают раунд дважды.
 */
export class MatchController implements StrategySession {
  readonly kind = "local" as const;
  match: MatchState;
  phase: MatchPhase = "planning";
  lastOutcome: RoundOutcome | null = null;
  /** За какие стороны в этом раунде доиграл бот (для строки HUD). */
  botSides: SideId[] = [];
  private plans = new Map<SideId, StrategicCommand[]>();
  /** Стороны, по которым человек в этом раунде принял решение (приказ или явное подтверждение). */
  private humanDecided = new Set<SideId>();

  constructor(readonly setup: StrategySetup) {
    this.match = setup.scenario ? createScenarioMatch(setup.scenario) : createMatch(buildConfig(setup), setup.seed);
  }

  view(side: SideId): MatchView {
    return projectMatch(this.match, side);
  }

  planOf(side: SideId): readonly StrategicCommand[] {
    return this.plans.get(side) ?? [];
  }

  /** Проверка текущего плана стороны целиком (последовательный бюджет ОД и снабжения). */
  checks(side: SideId): PlanCheck[] {
    return validatePlan(this.match, side, this.planOf(side));
  }

  spent(side: SideId): { ap: number; supplies: number; fuel: number } {
    let ap = 0;
    let supplies = 0;
    let fuel = 0;
    for (const c of this.checks(side)) {
      if (!c.ok) continue;
      ap += c.cost.ap;
      supplies += c.cost.supplies;
      fuel += c.cost.fuel ?? 0;
    }
    return { ap, supplies, fuel };
  }

  /**
   * Добавить команду в план. Сначала собирается и проверяется кандидат без изменения
   * настоящего плана; прежние приказы заменяются только после успешной проверки.
   * Отказ не снимает бойцов с действующего маршрута и не меняет бюджет.
   */
  addCommand(side: SideId, cmd: StrategicCommand): AddResult {
    if (this.phase !== "planning") {
      return { check: { index: -1, ok: false, reason: "match-over", cost: { ap: 0, supplies: 0 } }, replaced: { removed: 0, emptied: 0 } };
    }
    const current = this.planOf(side);
    let kept: StrategicCommand[];
    let replaced = { removed: 0, emptied: 0 };
    if (cmd.kind === "produce") {
      // Производство добавляется в очередь, не затирая прошлые заказы и науку.
      kept = [...current];
    } else if (cmd.kind === "research") {
      kept = current.filter((c) => c.kind !== "research");
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else if (cmd.kind === "trade") {
      kept = current.filter((c) => !(c.kind === "trade" && c.target === cmd.target));
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else if (cmd.kind === "diplomacy") {
      kept = current.filter((c) => !(c.kind === "diplomacy" && c.target === cmd.target));
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else {
      const detached = detachUnits(current, commandUnits(cmd));
      kept = detached.kept;
      replaced = { removed: detached.removed, emptied: detached.emptied };
    }
    const candidate = [...kept, cmd];
    const checks = validatePlan(this.match, side, candidate);
    const check = checks[checks.length - 1]!;
    if (check.ok) {
      this.plans.set(side, candidate);
      return { check, replaced };
    }
    return { check, replaced: { removed: 0, emptied: 0 } };
  }

  /** Отозвать команду из плана; ОД и снабжение не тратились, поэтому бюджет просто пересчитывается. */
  withdraw(side: SideId, index: number): StrategicCommand | null {
    if (this.phase !== "planning") return null;
    const list = [...this.planOf(side)];
    const [cmd] = list.splice(index, 1);
    if (!cmd) return null;
    this.plans.set(side, list);
    return cmd;
  }

  /** Снять выбранных бойцов: из смешанной группы уходит только выбор, остальные сохраняют приказ. */
  withdrawUnits(side: SideId, units: readonly number[]): { commands: number; removed: number; emptied: number } {
    if (this.phase !== "planning") return { commands: 0, removed: 0, emptied: 0 };
    const out = withdrawUnitsFromPlan(this.planOf(side), units);
    this.plans.set(side, out.kept);
    return { commands: out.commands, removed: out.removed, emptied: out.emptied };
  }

  clearPlan(side: SideId): void {
    if (this.phase !== "planning") return;
    this.plans.delete(side);
  }

  /** Явное решение человека за сторону (в том числе «пропуск» с пустым планом). */
  confirm(side: SideId): void {
    if (this.phase !== "planning") return;
    this.humanDecided.add(side);
  }

  /**
   * Закрыть раунд ровно один раз: планы решённых людьми сторон — как есть,
   * остальные живые стороны доигрывает бот. После финала состояние не меняется.
   * `forTurn` — защита от устаревших триггеров: таймер, запланированный на раунд N,
   * не закроет раунд N+1, если подтверждение уже сработало.
   */
  closeRound(forTurn?: number): RoundOutcome | null {
    if (this.phase !== "planning") return null;
    if (forTurn !== undefined && forTurn !== this.match.turn) return null;
    if (this.match.result) {
      this.phase = "finished";
      return null;
    }
    this.phase = "resolving";
    const plans: { side: SideId; commands: StrategicCommand[] }[] = [];
    this.botSides = [];
    for (const side of this.match.sideIds) {
      const me = this.match.sides.find((s) => s.id === side);
      if (!me || me.eliminated) {
        this.plans.delete(side);
        continue;
      }
      if (this.humanDecided.has(side) || (this.plans.get(side)?.length ?? 0) > 0) {
        plans.push({ side, commands: [...this.planOf(side)] });
      } else {
        plans.push({ side, commands: planStrategicBot(this.match, side) });
        this.botSides.push(side);
      }
    }
    const outcome = resolveRound(this.match, plans);
    this.match = outcome.match;
    this.lastOutcome = outcome;
    this.plans.clear();
    this.humanDecided.clear();
    this.phase = this.match.result ? "finished" : "planning";
    return outcome;
  }

  /** Отклонённые ядром/слоем команды конкретной стороны в последнем раунде. */
  rejectionsOf(side: SideId): MatchRejection[] {
    return (this.lastOutcome?.rejections ?? []).filter((r) => r.side === side);
  }

  /** Новый матч с теми же настройками и сидом без перезагрузки страницы. */
  restart(): void {
    this.match = this.setup.scenario ? createScenarioMatch(this.setup.scenario) : createMatch(buildConfig(this.setup), this.setup.seed);
    this.phase = "planning";
    this.lastOutcome = null;
    this.botSides = [];
    this.plans.clear();
    this.humanDecided.clear();
  }
}
