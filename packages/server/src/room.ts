// Комната = места + токены + дедлайн + ровно один расчёт закрытого хода.
// Полное состояние живёт только здесь, на сервере; наружу уходит проекция места.
//
// Граница памяти: комнаты живут в Map процесса. Перезапуск процесса = потеря всех комнат
// (снимки и SQLite — дорожная стадия из ADR 0002, здесь их нет).

import {
  badRequest,
  forbidden,
  invalidPlan,
  notFull,
  planSealed,
  roomClosed,
  staleTurn,
  unauthorized,
} from "./errors.ts";
import { digestMatches, newRoomCode, newSeatToken, tokenDigest } from "./tokens.ts";
import type { MatchEngine, MatchResult, MatchSetup, PlanReject, SeatId } from "./types.ts";

export type RoomPhase = "lobby" | "planning" | "finished";
export type SeatKind = "human" | "bot";

export interface SeatSnapshot {
  seat: SeatId;
  kind: SeatKind;
  joined: boolean;
  ready: boolean;
}

export interface TurnSnapshot {
  number: number;
  /** Сколько ходов уже разрешено в комнате. Не арбитр: им остаётся number хода. */
  version: number;
  deadlineAt: number | null;
  secondsLeft: number | null;
}

export interface RoomSnapshot<V = unknown, P = unknown> {
  code: string;
  phase: RoomPhase;
  expectedPlayers: number;
  planSeconds: number;
  seats: SeatSnapshot[];
  you: { seat: SeatId; isHost: boolean; ready: boolean; submitted: boolean };
  turn: TurnSnapshot;
  plan: P | null;
  view: V | null;
  events: unknown[];
  eventsTurn: number | null;
  rejects: PlanReject[];
  result: MatchResult | null;
  revision: number;
}

export interface RoomSummary {
  code: string;
  phase: RoomPhase;
  expectedPlayers: number;
  planSeconds: number;
  seats: SeatSnapshot[];
}

export interface CreateRoomInput {
  expectedPlayers?: unknown;
  botsFill?: unknown;
  planSeconds?: unknown;
  seed?: unknown;
}

export interface CreateRoomResult {
  summary: RoomSummary;
  seat: SeatId;
  token: string;
}

export interface JoinResult extends CreateRoomResult {}

export interface PlanInput {
  turn?: unknown;
  nonce?: unknown;
  plan?: unknown;
}

export interface PlanResult {
  accepted: true;
  turn: number;
  nonce: string;
  version: number;
  noop: boolean;
}

export interface ReadyInput {
  turn?: unknown;
  ready?: unknown;
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
export const MIN_PLAN_SECONDS = 10;
export const MAX_PLAN_SECONDS = 600;
export const DEFAULT_PLAN_SECONDS = 60;
export const MAX_NONCE_LENGTH = 64;

interface Seat<P> {
  index: SeatId;
  kind: SeatKind;
  joined: boolean;
  digest: Buffer | null;
  readyTurn: number | null;
  plan: P | null;
  nonce: string | null;
}

/**
 * Одна комната. Все мутации — методы ниже; `close` хода вызывается только внутри,
 * поэтому второй расчёт закрытого хода невозможен (защита `closing` + сверка номера хода).
 */
export class Room<S, V, P> {
  readonly code: string;
  readonly expectedPlayers: number;
  readonly planSeconds: number;
  readonly botsFill: boolean;
  readonly seed: number;
  readonly createdAt: number;

  phase: RoomPhase = "lobby";
  revision = 0;
  turnNumber = 1;
  deadlineAt: number | null = null;
  result: MatchResult | null = null;
  lastActivity: number;

  private readonly engine: MatchEngine<S, V, P>;
  private readonly clock: () => number;
  private readonly seats: Seat<P>[];
  private state: S | null = null;
  private resolvedTurns = 0;
  private eventsTurn: number | null = null;
  private eventsBySeat: Map<SeatId, unknown[]> = new Map();
  private rejectsBySeat: Map<SeatId, PlanReject[]> = new Map();
  private closing = false;

  constructor(
    code: string,
    engine: MatchEngine<S, V, P>,
    clock: () => number,
    opts: { expectedPlayers: number; planSeconds: number; botsFill: boolean; seed: number },
  ) {
    this.code = code;
    this.engine = engine;
    this.clock = clock;
    this.expectedPlayers = opts.expectedPlayers;
    this.planSeconds = opts.planSeconds;
    this.botsFill = opts.botsFill;
    this.seed = opts.seed;
    this.createdAt = clock();
    this.lastActivity = this.createdAt;
    this.seats = Array.from({ length: opts.expectedPlayers }, (_, index) => ({
      index,
      kind: "human" as SeatKind,
      joined: false,
      digest: null,
      readyTurn: null,
      plan: null,
      nonce: null,
    }));
  }

  get seatCount(): number {
    return this.seats.length;
  }

  summary(): RoomSummary {
    return {
      code: this.code,
      phase: this.phase,
      expectedPlayers: this.expectedPlayers,
      planSeconds: this.planSeconds,
      seats: this.seats.map((s) => this.seatSnapshot(s)),
    };
  }

  /** Первое свободное место; null — мест нет. */
  private freeSeat(): Seat<P> | null {
    return this.seats.find((s) => !s.joined) ?? null;
  }

  join(): { seat: SeatId; token: string } {
    if (this.phase !== "lobby") throw roomClosed("Match already started");
    const seat = this.freeSeat();
    if (!seat) throw roomClosed("All seats are taken");
    const token = newSeatToken();
    seat.digest = tokenDigest(token);
    seat.joined = true;
    seat.kind = "human";
    this.revision++;
    this.touch();
    if (this.seats.every((s) => s.joined)) this.begin();
    return { seat: seat.index, token };
  }

  /** Токен → место. Неизвестный/чужой токен — 401, чтобы не подтверждать существование места. */
  authSeat(token: string): SeatId {
    if (typeof token !== "string" || token.length === 0) throw unauthorized();
    const digest = tokenDigest(token);
    const seat = this.seats.find((s) => s.kind === "human" && s.digest && digestMatches(s.digest, digest));
    if (!seat) throw unauthorized();
    this.touch();
    return seat.index;
  }

  isHost(seat: SeatId): boolean {
    return seat === 0;
  }

  start(seat: SeatId): void {
    if (!this.isHost(seat)) throw forbidden("Only the room host can start the match");
    if (this.phase === "planning" || this.phase === "finished") return;
    const open = this.seats.filter((s) => !s.joined);
    if (open.length > 0) {
      if (!this.botsFill) throw notFull(this.expectedPlayers);
      for (const s of open) {
        s.kind = "bot";
        s.joined = true;
        s.digest = null;
      }
      this.revision++;
    }
    this.begin();
  }

  plan(seatId: SeatId, input: PlanInput): PlanResult {
    const turn = this.requireTurn(input.turn);
    const nonce = this.requireNonce(input.nonce);
    if (!("plan" in input) || input.plan === undefined) throw badRequest("Field plan is required");
    if (this.phase !== "planning") {
      throw roomClosed(this.phase === "lobby" ? "Match has not started" : "Match is finished");
    }
    if (turn < this.turnNumber) throw staleTurn(`Turn ${turn} is already closed`, this.turnNumber);
    if (turn > this.turnNumber) throw badRequest("Turn is ahead of the server", { currentTurn: this.turnNumber });

    const seat = this.seats[seatId]!;
    if (seat.readyTurn === this.turnNumber) throw planSealed(this.turnNumber);
    if (seat.nonce === nonce) {
      return { accepted: true, turn: this.turnNumber, nonce, version: this.resolvedTurns, noop: true };
    }

    const check = this.engine.validate(this.state as S, seatId, input.plan);
    if (!check.ok) throw invalidPlan(check.rejects);

    seat.plan = check.plan;
    seat.nonce = nonce;
    this.revision++;
    this.touch();
    return { accepted: true, turn: this.turnNumber, nonce, version: this.resolvedTurns, noop: false };
  }

  ready(seatId: SeatId, input: ReadyInput): void {
    const turn = this.requireTurn(input.turn);
    if (typeof input.ready !== "boolean") throw badRequest("Field ready must be a boolean");
    if (this.phase === "lobby") throw roomClosed("Match has not started");
    // Повтор ready уже закрытого хода — идемпотентен: клиент мог не получить ответ.
    if (this.phase === "finished") {
      if (turn === this.turnNumber) return;
      throw roomClosed("Match is finished");
    }
    if (turn < this.turnNumber) return;
    if (turn > this.turnNumber) throw badRequest("Turn is ahead of the server", { currentTurn: this.turnNumber });
    const seat = this.seats[seatId]!;

    if (!input.ready) {
      if (seat.readyTurn === this.turnNumber) {
        seat.readyTurn = null;
        this.revision++;
        this.touch();
      }
      return;
    }

    if (seat.readyTurn === this.turnNumber) return;
    seat.readyTurn = this.turnNumber;
    this.revision++;
    this.touch();
    if (this.seats.every((s) => s.kind === "bot" || s.readyTurn === this.turnNumber)) {
      this.closeTurn();
    }
  }

  snapshot(seatId: SeatId): RoomSnapshot<V, P> {
    const seat = this.seats[seatId]!;
    const planning = this.phase === "planning";
    const state = this.state;
    return {
      code: this.code,
      phase: this.phase,
      expectedPlayers: this.expectedPlayers,
      planSeconds: this.planSeconds,
      seats: this.seats.map((s) => this.seatSnapshot(s)),
      you: {
        seat: seatId,
        isHost: this.isHost(seatId),
        ready: seat.readyTurn === this.turnNumber,
        submitted: planning && seat.plan !== null,
      },
      turn: {
        number: this.turnNumber,
        version: this.resolvedTurns,
        deadlineAt: this.deadlineAt,
        secondsLeft:
          this.deadlineAt === null ? null : Math.max(0, Math.ceil((this.deadlineAt - this.clock()) / 1000)),
      },
      plan: seat.plan,
      view: state === null ? null : this.engine.view(state, seatId),
      events: this.seatEvents(seatId),
      eventsTurn: this.eventsTurn,
      rejects: this.seatRejects(seatId),
      result: this.result,
      revision: this.revision,
    };
  }

  /** Один заход планировщика: закрыть ход по дедлайну, если он истёк. */
  tick(now: number): boolean {
    if (this.phase !== "planning" || this.deadlineAt === null) return false;
    if (now < this.deadlineAt) return false;
    this.closeTurn();
    return true;
  }

  /** Пора убирать комнату из памяти: давно не было запросов. */
  isExpired(now: number, ttlMs: number): boolean {
    return now - this.lastActivity >= ttlMs;
  }

  touch(): void {
    this.lastActivity = this.clock();
  }

  private begin(): void {
    const setup: MatchSetup = { seats: this.expectedPlayers, seed: this.seed, planSeconds: this.planSeconds };
    this.state = this.engine.create(setup);
    this.phase = "planning";
    this.turnNumber = 1;
    this.resolvedTurns = 0;
    this.deadlineAt = this.clock() + this.planSeconds * 1000;
    this.revision++;
    this.touch();
  }

  /**
   * Ровно один расчёт на закрытый ход. Гварды:
   *  - `closing` — реентерабельность движка;
   *  - номер хода сверяется до и после, поэтому повторный вызов после advance — no-op.
   */
  private closeTurn(): void {
    if (this.closing || this.phase !== "planning" || this.state === null) return;
    this.closing = true;
    const turn = this.turnNumber;
    try {
      const state = this.state;
      const plans = new Map<SeatId, P>();
      for (const seat of this.seats) {
        if (seat.kind === "bot") {
          plans.set(seat.index, this.engine.ai(state, seat.index));
        } else if (seat.plan !== null) {
          plans.set(seat.index, seat.plan);
        }
      }
      const outcome = this.engine.resolve(state, plans);
      this.state = outcome.state;
      this.eventsTurn = turn;
      // События и отказы храним по каждому месту отдельно: отдавать чужой лог нельзя.
      this.eventsBySeat = outcome.events;
      this.rejectsBySeat = outcome.rejects;
      this.result = outcome.result;
      this.resolvedTurns++;
      for (const seat of this.seats) {
        seat.readyTurn = null;
        seat.plan = null;
        seat.nonce = null;
      }
      this.revision++;
      this.touch();
      if (this.result !== null) {
        this.phase = "finished";
        this.deadlineAt = null;
      } else if (this.turnNumber === turn) {
        this.turnNumber = turn + 1;
        this.deadlineAt = this.clock() + this.planSeconds * 1000;
      }
    } finally {
      this.closing = false;
    }
  }

  private seatSnapshot(seat: Seat<P>): SeatSnapshot {
    return {
      seat: seat.index,
      kind: seat.kind,
      joined: seat.joined,
      ready: seat.kind === "bot" ? this.phase === "planning" : seat.readyTurn === this.turnNumber,
    };
  }

  private requireTurn(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw badRequest("Field turn must be a positive integer");
    }
    return value;
  }

  private requireNonce(value: unknown): string {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_NONCE_LENGTH) {
      throw badRequest(`Field nonce must be a string of 1..${MAX_NONCE_LENGTH} characters`);
    }
    return value;
  }

  /** Проекция конкретного места: свой лог и свои отказы, без чужих. */
  seatEvents(seat: SeatId): unknown[] {
    return this.eventsBySeat.get(seat) ?? [];
  }

  seatRejects(seat: SeatId): PlanReject[] {
    return this.rejectsBySeat.get(seat) ?? [];
  }
}
