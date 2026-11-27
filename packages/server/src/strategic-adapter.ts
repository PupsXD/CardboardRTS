// Адаптер транспорта к стратегическому матчу CRTS-009 (@cardboard/sim, src/strategy).
//
// Это и есть «настоящий» движок комнаты: тот же матч, что играет клиент, с экономикой,
// туманом и условиями победы. Транспорт по-прежнему не знает правил: план — это набор
// StrategicCommand, проекция — MatchView, итог — MatchResult движка.
//
// Бот места считает план в ядре (`planStrategicBot`: проекция стороны + общая карта) и
// возвращает его как обычный StrategicPlan; транспорт лишь передаёт план в resolveRound.

import {
  FAST_MATCH_CONFIG,
  commandUnits,
  createMatch,
  planStrategicBot,
  projectMatch,
  resolveRound,
  validatePlan,
} from "@cardboard/sim";
import type {
  MatchConfig,
  MatchState,
  MatchView,
  PlanCheck as SimPlanCheck,
  StrategicCommand,
  UnitId,
} from "@cardboard/sim";
import type { MatchEngine, MatchResult, PlanCheck, PlanReject, ResolveOutcome, SeatId } from "./types.ts";

export const STRATEGIC_PROFILE = "fast";

const MAX_COMMANDS_PER_PLAN = 64;

export interface StrategicPlan {
  commands: StrategicCommand[];
}

export function createStrategicEngine(config: MatchConfig = FAST_MATCH_CONFIG): MatchEngine<MatchState, MatchView, StrategicPlan> {
  return {
    create(setup) {
      const sides = Math.max(2, Math.min(8, setup.seats));
      return createMatch({ ...config, sides }, setup.seed);
    },

    view(state, seat) {
      return projectMatch(state, seat);
    },

    validate(state, seat, raw) {
      return parsePlan(state, seat, raw);
    },

    resolve(state, plans) {
      // Отдаём движку все стороны: не приславшее место = пустой план, а не пропуск раунда.
      const entries = state.sideIds.map((side) => ({ side, commands: plans.get(side)?.commands ?? [] }));
      const out = resolveRound(state, entries);
      const events = new Map<SeatId, unknown[]>();
      const rejects = new Map<SeatId, PlanReject[]>();
      for (const side of state.sideIds) {
        // Боевой лог для анимации лежит в проекции (view.tactical); здесь — события раунда по месту.
        events.set(side, out.match.lastEvents[side] ?? []);
        rejects.set(
          side,
          (out.rejections ?? [])
            .filter((r) => r.side === side)
            .map((r) => ({ seat: r.side, units: unitsOf(r.command), reason: r.reason })),
        );
      }
      const outcome: ResolveOutcome<MatchState> = {
        state: out.match,
        events,
        rejects,
        result: mapResult(out.match.result),
      };
      return outcome;
    },

    ai(state, seat) {
      // Стратегический бот ядра: план уже проверен validatePlan внутри planStrategicBot.
      return { commands: planStrategicBot(state, seat) };
    },
  };
}

function parsePlan(state: MatchState, seat: SeatId, raw: unknown): PlanCheck<StrategicPlan> {
  const reject = (reason: string, units: number[] = []): PlanCheck<StrategicPlan> => ({
    ok: false,
    rejects: [{ seat, units, reason }],
  });

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return reject("bad-shape");
  const rawCommands = (raw as { commands?: unknown }).commands;
  if (!Array.isArray(rawCommands)) return reject("bad-shape");
  if (rawCommands.length > MAX_COMMANDS_PER_PLAN) return reject("too-many-commands");

  const commands: StrategicCommand[] = [];
  for (const rawCommand of rawCommands) {
    if (typeof rawCommand !== "object" || rawCommand === null || Array.isArray(rawCommand)) return reject("bad-shape");
    if (typeof (rawCommand as { kind?: unknown }).kind !== "string") return reject("bad-shape");
    commands.push(rawCommand as StrategicCommand);
  }

  let checks: SimPlanCheck[];
  try {
    checks = validatePlan(state, seat, commands);
  } catch {
    // Кривая форма команды — отказ адаптера, а не падение сервера.
    return reject("bad-shape");
  }

  const rejects: PlanReject[] = [];
  for (const check of checks) {
    if (check.ok) continue;
    const command = commands[check.index];
    rejects.push({
      seat,
      units: command ? unitsOf(command) : [],
      reason: check.reason ?? "rejected",
    });
  }
  if (rejects.length > 0) return { ok: false, rejects };
  return { ok: true, plan: { commands } };
}

function unitsOf(command: StrategicCommand | undefined): number[] {
  if (!command) return [];
  try {
    return [...commandUnits(command)];
  } catch {
    return [];
  }
}

function mapResult(result: MatchState["result"]): MatchResult | null {
  if (result === null) return null;
  const kind = result.type === "draw" ? "draw" : result.type;
  return {
    winner: result.winners.length === 1 ? result.winners[0]! : null,
    kind,
    note: result.reason,
  };
}

/** Для тестов и отладки: список юнитов стороны из полного состояния (не для клиента). */
export function sideUnitIds(state: MatchState, side: SeatId): UnitId[] {
  return state.units.filter((u) => u.owner === side).map((u) => u.id);
}
