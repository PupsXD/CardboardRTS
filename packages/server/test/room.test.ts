import { describe, expect, it } from "vitest";
import { RoomError } from "../src/errors.ts";
import { RoomManager } from "../src/manager.ts";
import type { MatchEngine, PlanReject, SeatId } from "../src/types.ts";

interface StubState {
  turn: number;
  applied: string[];
}
interface StubView {
  turn: number;
}
interface StubPlan {
  label: string;
  value: number;
}

/** Движок-пустышка: правила не нужны, проверяется транспорт. */
function stubEngine(opts: { finishAfter?: number } = {}) {
  let resolves = 0;
  const engine: MatchEngine<StubState, StubView, StubPlan> = {
    create: () => ({ turn: 1, applied: [] }),
    view: (state) => ({ turn: state.turn }),
    validate: (_state, seat, raw) => {
      if (typeof raw !== "object" || raw === null) {
        return { ok: false, rejects: [{ seat, units: [], reason: "bad-shape" }] };
      }
      const value = (raw as { value?: unknown }).value;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10) {
        return { ok: false, rejects: [{ seat, units: [], reason: "bad-value" }] };
      }
      const label = (raw as { label?: unknown }).label;
      return { ok: true, plan: { label: typeof label === "string" ? label : "", value } };
    },
    resolve: (state, plans) => {
      resolves++;
      const applied = [...state.applied, ...[...plans.entries()].map(([seat, plan]) => `${seat}:${plan.value}`)];
      const events = new Map<SeatId, unknown[]>();
      const rejects = new Map<SeatId, PlanReject[]>();
      for (const [seat, plan] of plans) events.set(seat, [{ seat, value: plan.value }]);
      const result =
        opts.finishAfter !== undefined && state.turn >= opts.finishAfter
          ? { winner: 0, kind: "points" as const }
          : null;
      return { state: { turn: state.turn + 1, applied }, events, rejects, result };
    },
    ai: (_state, seat) => ({ label: "bot", value: seat + 1 }),
  };
  return { engine, resolves: () => resolves };
}

function expectCode(fn: () => unknown, code: string): RoomError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(RoomError);
    const roomErr = err as RoomError;
    expect(roomErr.code).toBe(code);
    return roomErr;
  }
  throw new Error(`Expected RoomError ${code}, but the call succeeded`);
}

function harness(opts: { finishAfter?: number; roomTtlMs?: number; planSeconds?: number } = {}) {
  let now = 1_700_000_000_000;
  let codes = 0;
  const stub = stubEngine({ finishAfter: opts.finishAfter });
  const manager = new RoomManager<StubState, StubView, StubPlan>({
    engine: stub.engine,
    now: () => now,
    roomTtlMs: opts.roomTtlMs ?? 3_600_000,
    codeFactory: () => `R${String(++codes).padStart(5, "0")}`,
  });

  const create = (expectedPlayers = 2, extra: Record<string, unknown> = {}) =>
    manager.createRoom({ expectedPlayers, planSeconds: opts.planSeconds ?? 60, ...extra });

  const twoHumans = () => {
    const host = create();
    const guest = manager.join(host.summary.code);
    return { code: host.summary.code, host, guest, manager };
  };

  return {
    manager,
    create,
    twoHumans,
    resolves: stub.resolves,
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("RoomManager: места и токены", () => {
  it("выдаёт разные токены на место и не отдаёт токен в состоянии", () => {
    const h = harness();
    const host = h.create();
    const guest = h.manager.join(host.summary.code);

    expect(host.token).not.toBe(guest.token);
    expect(host.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const snap = h.manager.snapshot(host.summary.code, host.token);
    expect(JSON.stringify(snap)).not.toContain(host.token);
    expect(JSON.stringify(snap)).not.toContain(guest.token);
  });

  it("не пускает токен одной комнаты в другую", () => {
    const h = harness();
    const roomA = h.twoHumans();
    const roomB = h.twoHumans();

    expectCode(() => h.manager.snapshot(roomB.code, roomA.host.token), "unauthorized");
    expectCode(() => h.manager.snapshot(roomA.code, "not-a-token"), "unauthorized");
  });

  it("стартует, когда занято последнее место, и не принимает вход после старта", () => {
    const h = harness();
    const host = h.twoHumans();
    const snap = h.manager.snapshot(host.code, host.host.token);
    expect(snap.phase).toBe("planning");
    expect(snap.turn.number).toBe(1);
    expect(snap.turn.deadlineAt).toBe(h.now() + 60_000);

    expectCode(() => h.manager.join(host.code), "room-closed");
  });

  it("старт хоста идемпотентен", () => {
    const h = harness();
    const host = h.twoHumans();
    const first = h.manager.start(host.code, host.host.token);
    const second = h.manager.start(host.code, host.host.token);
    expect(first.phase).toBe("planning");
    expect(second.turn.number).toBe(first.turn.number);
    expect(second.revision).toBe(first.revision);
  });

  it("не-хост не может стартовать комнату", () => {
    const h = harness();
    const host = h.create(3, { botsFill: true });
    const guest = h.manager.join(host.summary.code);
    expectCode(() => h.manager.start(host.summary.code, guest.token), "forbidden");
  });
});

describe("RoomManager: планы и готовность", () => {
  it("план одного места не виден другому, своё место видит свой план", () => {
    const h = harness();
    const { code, host, guest } = h.twoHumans();
    h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { label: "a", value: 3 } });

    const snapHost = h.manager.snapshot(code, host.token);
    const snapGuest = h.manager.snapshot(code, guest.token);

    expect(snapHost.plan).toEqual({ label: "a", value: 3 });
    expect(snapHost.you.submitted).toBe(true);
    expect(snapGuest.plan).toBeNull();
    expect(snapGuest.you.submitted).toBe(false);
  });

  it("ready одного места не двигает раунд и не считает ход", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { value: 1 } });
    const snap = h.manager.ready(code, host.token, { turn: 1, ready: true });

    expect(snap.turn.number).toBe(1);
    expect(snap.turn.version).toBe(0);
    expect(snap.you.ready).toBe(true);
    expect(snap.seats[0]!.ready).toBe(true);
    expect(snap.seats[1]!.ready).toBe(false);
    expect(h.resolves()).toBe(0);
  });

  it("оба ready дают ровно один resolve и свои события у каждого места", () => {
    const h = harness();
    const { code, host, guest } = h.twoHumans();
    h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { value: 4 } });
    h.manager.plan(code, guest.token, { turn: 1, nonce: "g1", plan: { value: 7 } });
    h.manager.ready(code, host.token, { turn: 1, ready: true });
    const after = h.manager.ready(code, guest.token, { turn: 1, ready: true });

    expect(h.resolves()).toBe(1);
    expect(after.turn.number).toBe(2);
    expect(after.turn.version).toBe(1);
    expect(after.eventsTurn).toBe(1);
    expect(after.plan).toBeNull();
    expect(after.you.ready).toBe(false);
    expect(after.turn.deadlineAt).toBe(h.now() + 60_000);

    const hostView = h.manager.snapshot(code, host.token);
    expect(hostView.events).toEqual([{ seat: 0, value: 4 }]);
    expect(after.events).toEqual([{ seat: 1, value: 7 }]);
  });

  it("повторный ready закрытого хода идемпотентен, повторный план — нет", () => {
    const h = harness();
    const { code, host, guest } = h.twoHumans();
    h.manager.ready(code, host.token, { turn: 1, ready: true });
    const after = h.manager.ready(code, guest.token, { turn: 1, ready: true });
    expect(after.turn.number).toBe(2);

    const again = h.manager.ready(code, guest.token, { turn: 1, ready: true });
    expect(again.turn.number).toBe(2);
    expect(h.resolves()).toBe(1);

    expectCode(() => h.manager.plan(code, host.token, { turn: 1, nonce: "old", plan: { value: 1 } }), "stale-turn");
  });

  it("ход из будущего — ошибка, а не молчаливое ожидание", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    const err = expectCode(() => h.manager.plan(code, host.token, { turn: 2, nonce: "n", plan: { value: 1 } }), "bad-request");
    expect(err.details).toEqual({ currentTurn: 1 });
  });

  it("ready запечатывает план; повторный nonce — идемпотентная замена", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { value: 2 } });
    const repeat = h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { value: 2 } });
    expect(repeat.noop).toBe(true);

    h.manager.ready(code, host.token, { turn: 1, ready: true });
    expectCode(
      () => h.manager.plan(code, host.token, { turn: 1, nonce: "n2", plan: { value: 5 } }),
      "plan-sealed",
    );

    h.manager.ready(code, host.token, { turn: 1, ready: false });
    const replaced = h.manager.plan(code, host.token, { turn: 1, nonce: "n2", plan: { value: 5 } });
    expect(replaced.accepted).toBe(true);
  });

  it("невалидный план отклоняется и не сохраняется", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    const err = expectCode(() => h.manager.plan(code, host.token, { turn: 1, nonce: "n", plan: { value: 99 } }), "invalid-plan");
    expect(err.status).toBe(422);
    expect(h.manager.snapshot(code, host.token).plan).toBeNull();
  });

  it("требует nonce и номер хода", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    expectCode(() => h.manager.plan(code, host.token, { turn: 1, plan: { value: 1 } }), "bad-request");
    expectCode(() => h.manager.plan(code, host.token, { turn: 1, nonce: "", plan: { value: 1 } }), "bad-request");
  });
});

describe("RoomManager: дедлайн", () => {
  it("закрывает ход по дедлайну один раз и не берёт план опоздавшего", () => {
    const h = harness();
    const { code, host, guest } = h.twoHumans();
    h.manager.plan(code, host.token, { turn: 1, nonce: "n1", plan: { value: 6 } });

    h.advance(59_000);
    expect(h.manager.sweep()).toBe(0);
    h.advance(1_000);
    expect(h.manager.sweep()).toBe(1);
    expect(h.resolves()).toBe(1);

    const snap = h.manager.snapshot(code, host.token);
    expect(snap.turn.number).toBe(2);
    expect(snap.turn.version).toBe(1);
    expect(snap.events).toEqual([{ seat: 0, value: 6 }]);

    const emptyGuest = h.manager.snapshot(code, guest.token);
    expect(emptyGuest.events).toEqual([]);

    expect(h.manager.sweep()).toBe(0);
    expect(h.resolves()).toBe(1);
  });

  it("дедлайн наступает и после того, как один игрок готов", () => {
    const h = harness();
    const { code, host } = h.twoHumans();
    h.manager.ready(code, host.token, { turn: 1, ready: true });
    h.advance(60_000);
    expect(h.manager.sweep()).toBe(1);
    expect(h.manager.snapshot(code, host.token).turn.number).toBe(2);
  });
});

describe("RoomManager: боты и финал", () => {
  it("добивает пустые места ботами и считает их план при закрытии хода", () => {
    const h = harness();
    const host = h.create(2, { botsFill: true });
    const started = h.manager.start(host.summary.code, host.token);

    expect(started.phase).toBe("planning");
    expect(started.seats[1]!.kind).toBe("bot");
    expect(started.seats[1]!.ready).toBe(true);

    h.manager.plan(host.summary.code, host.token, { turn: 1, nonce: "n1", plan: { value: 1 } });
    const after = h.manager.ready(host.summary.code, host.token, { turn: 1, ready: true });
    expect(after.turn.number).toBe(2);
    expect(h.resolves()).toBe(1);
    expect(after.events).toEqual([{ seat: 0, value: 1 }]);
  });

  it("не стартует с пустыми местами без botsFill", () => {
    const h = harness();
    const host = h.create(3);
    expectCode(() => h.manager.start(host.summary.code, host.token), "not-full");
  });

  it("фиксирует результат и перестаёт принимать планы и готовность", () => {
    const h = harness({ finishAfter: 1 });
    const { code, host, guest } = h.twoHumans();
    h.manager.ready(code, host.token, { turn: 1, ready: true });
    const finished = h.manager.ready(code, guest.token, { turn: 1, ready: true });

    expect(finished.phase).toBe("finished");
    expect(finished.result).toEqual({ winner: 0, kind: "points" });
    expect(finished.turn.deadlineAt).toBeNull();
    // Финальный раунд закрывается на том же номере хода, но версия растёт — клиент
    // отличает финал от обычного снимка планирования по version, а не по number.
    expect(finished.turn.number).toBe(1);
    expect(finished.turn.version).toBe(1);
    expect(finished.eventsTurn).toBe(1);

    expectCode(() => h.manager.plan(code, host.token, { turn: 2, nonce: "n", plan: { value: 1 } }), "room-closed");
    expectCode(() => h.manager.ready(code, host.token, { turn: 2, ready: true }), "room-closed");
    expect(h.manager.sweep(h.now() + 120_000)).toBe(0);
    expect(h.resolves()).toBe(1);
  });
});

describe("RoomManager: границы процесса", () => {
  it("убирает молчащую комнату по TTL", () => {
    const h = harness({ roomTtlMs: 1_000 });
    const host = h.create();
    expect(h.manager.roomCount).toBe(1);
    h.manager.sweep(h.now() + 2_000);
    expect(h.manager.roomCount).toBe(0);
    expectCode(() => h.manager.snapshot(host.summary.code, host.token), "not-found");
  });

  it("держит потолок комнат", () => {
    const h = harness();
    const manager = new RoomManager<StubState, StubView, StubPlan>({
      engine: stubEngine().engine,
      now: h.now,
      maxRooms: 1,
      codeFactory: () => "ONLY1",
    });
    manager.createRoom({});
    expectCode(() => manager.createRoom({}), "server-busy");
  });
});
