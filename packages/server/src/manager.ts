// Реестр комнат: создание, вход, состояние, план, готовность, старт, дедлайны.
// Часы и генератор кодов внедряются: проверки не спят реальное время и не зависят от сети.

import { randomInt } from "node:crypto";
import { badRequest, notFound, serverBusy } from "./errors.ts";
import { DEFAULT_PLAN_SECONDS, MAX_PLAN_SECONDS, MAX_PLAYERS, MIN_PLAN_SECONDS, MIN_PLAYERS, Room } from "./room.ts";
import type {
  CreateRoomInput,
  CreateRoomResult,
  JoinResult,
  PlanInput,
  PlanResult,
  ReadyInput,
  RoomSnapshot,
} from "./room.ts";
import { newRoomCode } from "./tokens.ts";
import type { MatchEngine, SeatId } from "./types.ts";

export interface RoomManagerOptions<S, V, P> {
  engine: MatchEngine<S, V, P>;
  /** Часы комнаты, мс. По умолчанию Date.now. */
  now?: () => number;
  /** Генератор кода комнаты; по умолчанию 6 символов из node:crypto. */
  codeFactory?: () => string;
  /** Сколько молчащая комната живёт в памяти. По умолчанию 2 часа. */
  roomTtlMs?: number;
  /** Потолок комнат в процессе. По умолчанию 64. */
  maxRooms?: number;
}

const MAX_CODE_ATTEMPTS = 32;
const MAX_SEED = 2_147_483_647;

export class RoomManager<S, V, P> {
  private readonly engine: MatchEngine<S, V, P>;
  private readonly clock: () => number;
  private readonly codeFactory: () => string;
  private readonly ttlMs: number;
  private readonly maxRooms: number;
  private readonly rooms = new Map<string, Room<S, V, P>>();

  constructor(opts: RoomManagerOptions<S, V, P>) {
    this.engine = opts.engine;
    this.clock = opts.now ?? Date.now;
    this.codeFactory = opts.codeFactory ?? newRoomCode;
    this.ttlMs = opts.roomTtlMs ?? 2 * 60 * 60 * 1000;
    this.maxRooms = opts.maxRooms ?? 64;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** Текущее время комнат, мс (тот же источник, что у дедлайнов). */
  nowMs(): number {
    return this.clock();
  }

  createRoom(input: CreateRoomInput): CreateRoomResult {
    if (this.rooms.size >= this.maxRooms) throw serverBusy(this.maxRooms);
    const expectedPlayers = readInt(input.expectedPlayers, "expectedPlayers", MIN_PLAYERS, MAX_PLAYERS, MIN_PLAYERS);
    const planSeconds = readInt(input.planSeconds, "planSeconds", MIN_PLAN_SECONDS, MAX_PLAN_SECONDS, DEFAULT_PLAN_SECONDS);
    const seed = readInt(input.seed, "seed", 0, MAX_SEED, randomInt(MAX_SEED + 1));
    const botsFill = input.botsFill === undefined ? false : input.botsFill;
    if (typeof botsFill !== "boolean") throw badRequest("Field botsFill must be a boolean");

    const code = this.allocateCode();
    const room = new Room<S, V, P>(code, this.engine, this.clock, { expectedPlayers, planSeconds, botsFill, seed });
    this.rooms.set(code, room);
    const seat = room.join();
    return { summary: room.summary(), seat: seat.seat, token: seat.token };
  }

  join(code: string): JoinResult {
    const room = this.get(code);
    const seat = room.join();
    return { summary: room.summary(), seat: seat.seat, token: seat.token };
  }

  snapshot(code: string, token: string): RoomSnapshot<V, P> {
    const room = this.get(code);
    const seat = room.authSeat(token);
    return room.snapshot(seat);
  }

  plan(code: string, token: string, input: PlanInput): PlanResult {
    const room = this.get(code);
    const seat = room.authSeat(token);
    return room.plan(seat, input);
  }

  ready(code: string, token: string, input: ReadyInput): RoomSnapshot<V, P> {
    const room = this.get(code);
    const seat = room.authSeat(token);
    room.ready(seat, input);
    return room.snapshot(seat);
  }

  start(code: string, token: string): RoomSnapshot<V, P> {
    const room = this.get(code);
    const seat: SeatId = room.authSeat(token);
    room.start(seat);
    return room.snapshot(seat);
  }

  /** Закрыть просроченные ходы и убрать давно молчащие комнаты. Возвращает число закрытых ходов. */
  sweep(now: number = this.clock()): number {
    let closed = 0;
    for (const [code, room] of this.rooms) {
      if (room.tick(now)) closed++;
      if (room.isExpired(now, this.ttlMs)) this.rooms.delete(code);
    }
    return closed;
  }

  /** Освободить память (тесты, остановка процесса). */
  clear(): void {
    this.rooms.clear();
  }

  private get(code: string): Room<S, V, P> {
    const room = this.rooms.get(normalizeCode(code));
    if (!room) throw notFound("Room is not in this process (memory is lost on restart)");
    return room;
  }

  private allocateCode(): string {
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
      const code = normalizeCode(this.codeFactory());
      if (!this.rooms.has(code)) return code;
    }
    throw serverBusy(this.maxRooms);
  }
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function readInt(value: unknown, field: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`Field ${field} must be an integer in ${min}..${max}`, { field, min, max });
  }
  return value;
}
