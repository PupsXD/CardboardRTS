// Публичный контракт транспорта комнаты. Транспорт не знает правил игры: он держит места, токены,
// дедлайны и порядок хода, а состояние/приказы считает движок через MatchEngine.

export type SeatId = number;

/** Ход матча, который транспорт передаёт движку при создании партии. */
export interface MatchSetup {
  /** Сколько мест в комнате (2..4). */
  seats: number;
  /** Сид партии; движок волен его использовать или игнорировать. */
  seed: number;
  /** Длительность хода в секундах (дедлайн). */
  planSeconds: number;
}

/** Итог матча. Правила конечности — дело движка, транспорт только передаёт результат. */
export interface MatchResult {
  winner: SeatId | null;
  kind: "military" | "economic" | "scientific" | "points" | "draw";
  note?: string;
}

/** Отклонённый приказ/группа. Причина — строка движка: транспорт её не толкует. */
export interface PlanReject {
  seat: SeatId;
  units: number[];
  reason: string;
}

export type PlanCheck<P> =
  | { ok: true; plan: P }
  | { ok: false; rejects: PlanReject[] };

export interface ResolveOutcome<S> {
  /** Новое состояние движка. Входное состояние не мутируется. */
  state: S;
  /** События для анимации — уже отфильтрованные туманом по каждому месту. */
  events: Map<SeatId, unknown[]>;
  /** Отклонённые приказы по месту (ресурс за отказ не платится — это дело движка). */
  rejects: Map<SeatId, PlanReject[]>;
  /** Не null — партия закончена, транспорт перестаёт закрывать ходы. */
  result: MatchResult | null;
}

/**
 * Движок матча. Единственная точка, куда транспорт отдаёт состояние.
 *
 * Контракт вызова:
 *  - `create(setup)` создаёт состояние и НЕ отдаёт клиенту полное состояние;
 *  - `view(state, seat)` возвращает проекцию конкретного места (без чужих планов и скрытых данных);
 *  - `validate(state, seat, rawPlan)` проверяет форму приказа до сохранения; отказ не меняет состояние;
 *  - `resolve(state, plans)` получает только присланные планы (места без плана в карте отсутствуют) и
 *    планы ботов, посчитанные через `ai`; возвращает новое состояние, события по месту и итог;
 *  - `ai(state, seat)` нужен только в момент закрытия хода за бота.
 */
export interface MatchEngine<S, V = unknown, P = unknown> {
  create(setup: MatchSetup): S;
  view(state: S, seat: SeatId): V;
  validate(state: S, seat: SeatId, plan: unknown): PlanCheck<P>;
  resolve(state: S, plans: ReadonlyMap<SeatId, P>): ResolveOutcome<S>;
  ai(state: S, seat: SeatId): P;
}
