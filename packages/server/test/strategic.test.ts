// Стратегический адаптер CRTS-009 на транспорте: настоящий MatchState, проекция и resolveRound,
// плюс комната с двумя клиентами по HTTP. Если этот файл красный — сначала чините ядро.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoomManager } from "../src/manager.ts";
import { createRoomServer } from "../src/server.ts";
import { createStrategicEngine, sideUnitIds } from "../src/strategic-adapter.ts";
import { FAST_MATCH_CONFIG } from "@cardboard/sim";
import type { StrategicCommand } from "@cardboard/sim";

const engine = createStrategicEngine();
const setup = { seats: 2, seed: 21, planSeconds: 60 };

describe("Стратегический адаптер", () => {
  it("создаёт матч на нужное число сторон и отдаёт проекцию своего места", () => {
    const match = engine.create({ ...setup, seats: 3 });
    expect(match.sideIds).toEqual([0, 1, 2]);
    expect(match.units.length).toBeGreaterThan(0);

    const view = engine.view(match, 1);
    expect(view.side.id).toBe(1);
    expect(view.rivals).toHaveLength(2);
    expect(view.units.every((u) => u.own === (u.owner === 1))).toBe(true);
    expect(view.rules.apPerRound).toBe(FAST_MATCH_CONFIG.apPerRound);
  });

  it("принимает пустой план и отклоняет чужого юнита до сохранения", () => {
    const match = engine.create(setup);
    expect(engine.validate(match, 0, { commands: [] }).ok).toBe(true);
    expect(engine.validate(match, 0, { commands: [{}] }).ok).toBe(false);

    const foreign = sideUnitIds(match, 1)[0]!;
    const bad = engine.validate(match, 0, {
      commands: [{ kind: "move", units: [foreign], path: [[500, 500]] } satisfies StrategicCommand],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.rejects[0]!.reason).toBe("not-owner");
  });

  it("планы ботов принимаются и разрешаются для 2–8 сторон", () => {
    for (const seats of [2, 3, 4, 6, 8]) {
      const match = engine.create({ seats, seed: seats + 10, planSeconds: 60 });
      expect(match.sideIds).toHaveLength(seats);
      const plans = new Map(
        match.sideIds.map((side) => {
          const plan = engine.ai(match, side);
          expect(engine.validate(match, side, plan).ok).toBe(true);
          return [side, plan] as const;
        }),
      );
      const out = engine.resolve(match, plans);
      expect(out.state.turn).toBe(match.turn + 1);
      for (const side of match.sideIds) expect(out.rejects.get(side)).toEqual([]);
    }
  });

  it("двигает раунд ровно по планам и отдаёт свои события каждому месту", () => {
    const match = engine.create(setup);
    const plans = new Map([
      [0, { commands: [] }],
      [1, { commands: [] }],
    ]);
    const out = engine.resolve(match, plans);

    expect(out.state.turn).toBe(match.turn + 1);
    expect(out.state.result).toBeNull();
    expect(out.events.get(0)).toEqual(expect.any(Array));
    expect(out.events.get(1)).toEqual(expect.any(Array));
    expect(out.rejects.get(0)).toEqual([]);
    // Боевой лог для анимации приходит в проекции, уже отфильтрованный по месту.
    const view = engine.view(out.state, 0);
    expect(Array.isArray(view.tactical)).toBe(true);
  });

  it("бот возвращает принятый движком план и действительно двигает армию", () => {
    const match = engine.create(setup);
    const plan = engine.ai(match, 1);
    expect(plan.commands.length).toBeGreaterThan(0);
    expect(engine.validate(match, 1, plan).ok).toBe(true);

    const before = new Map(match.units.filter((u) => u.owner === 1).map((u) => [u.id, [u.x, u.y] as const]));
    const out = engine.resolve(
      match,
      new Map([
        [0, { commands: [] }],
        [1, plan],
      ]),
    );
    expect(out.state.turn).toBe(match.turn + 1);
    const moved = out.state.units
      .filter((u) => u.owner === 1 && before.has(u.id))
      .some((u) => {
        const was = before.get(u.id)!;
        return (u.x - was[0]) ** 2 + (u.y - was[1]) ** 2 > 0;
      });
    expect(moved).toBe(true);
  });
});

describe("Стратегическая комната по HTTP", () => {
  let now = 1_700_000_000_000;
  const manager = new RoomManager({ engine, now: () => now });
  const app = createRoomServer({ manager });
  let base = "";

  beforeAll(async () => {
    const bound = await app.listen(0, "127.0.0.1");
    base = bound.url;
  });

  afterAll(async () => {
    await app.close();
  });

  async function call(method: string, path: string, token?: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let raw: string | undefined;
    if (body !== undefined) {
      raw = JSON.stringify(body);
      headers["content-type"] = "application/json";
    }
    const res = await fetch(`${base}${path}`, { method, headers, body: raw });
    const text = await res.text();
    const parsed: any = text.length > 0 ? JSON.parse(text) : null;
    return { status: res.status, body: parsed };
  }

  it("два клиента играют стратегический раунд", async () => {
    const created = await call("POST", "/api/rooms", undefined, { expectedPlayers: 2, planSeconds: 60, seed: 5 });
    expect(created.status).toBe(201);
    const code = created.body.summary.code;
    const tokenA = created.body.token;
    const joined = await call("POST", `/api/rooms/${code}/join`);
    const tokenB = joined.body.token;
    expect(joined.body.summary.phase).toBe("planning");

    const stateA = await call("GET", `/api/rooms/${code}/state`, tokenA);
    const stateB = await call("GET", `/api/rooms/${code}/state`, tokenB);
    expect(stateA.body.view.side.id).toBe(0);
    expect(stateB.body.view.side.id).toBe(1);
    expect(stateA.body.view.rivals).toHaveLength(1);
    expect(stateA.body.view.units.length).toBeGreaterThan(0);
    expect(stateA.body.view.rules.turnLimit).toBeGreaterThan(0);

    for (const [token, nonce] of [
      [tokenA, "a1"],
      [tokenB, "b1"],
    ] as const) {
      const submitted = await call("PUT", `/api/rooms/${code}/plan`, token, { turn: 1, nonce, plan: { commands: [] } });
      expect(submitted.status).toBe(200);
      expect(submitted.body.accepted).toBe(true);
    }

    await call("POST", `/api/rooms/${code}/ready`, tokenA, { turn: 1, ready: true });
    const advanced = await call("POST", `/api/rooms/${code}/ready`, tokenB, { turn: 1, ready: true });
    expect(advanced.status).toBe(200);
    expect(advanced.body.turn.number).toBe(2);
    expect(advanced.body.turn.version).toBe(1);
    expect(advanced.body.eventsTurn).toBe(1);
    expect(Array.isArray(advanced.body.events)).toBe(true);
    expect(advanced.body.result).toBeNull();

    const after = await call("GET", `/api/rooms/${code}/state`, tokenA);
    expect(after.body.turn.number).toBe(2);
    expect(after.body.plan).toBeNull();
    expect(after.body.view.side.supplies).toBeGreaterThan(0);
  });

  it("место-бот закрывает раунд без приказов", async () => {
    const created = await call("POST", "/api/rooms", undefined, { expectedPlayers: 2, botsFill: true });
    const code = created.body.summary.code;
    const started = await call("POST", `/api/rooms/${code}/start`, created.body.token);
    expect(started.body.seats[1].kind).toBe("bot");

    const advanced = await call("POST", `/api/rooms/${code}/ready`, created.body.token, { turn: 1, ready: true });
    expect(advanced.body.turn.number).toBe(2);
    expect(advanced.body.turn.version).toBe(1);
  });

  it("поддерживает комнату до 8 сторон с ботами и проекцией топлива/рейсов", async () => {
    const created = await call("POST", "/api/rooms", undefined, { expectedPlayers: 8, botsFill: true, seed: 88 });
    expect(created.status).toBe(201);
    const code = created.body.summary.code;
    const started = await call("POST", `/api/rooms/${code}/start`, created.body.token);
    expect(started.status).toBe(200);
    expect(started.body.seats).toHaveLength(8);
    expect(started.body.view.rivals).toHaveLength(7);
    expect(typeof started.body.view.side.fuel).toBe("number");
    expect(Array.isArray(started.body.view.hauls)).toBe(true);

    const advanced = await call("POST", `/api/rooms/${code}/ready`, created.body.token, { turn: 1, ready: true });
    expect(advanced.status).toBe(200);
    expect(advanced.body.turn.number).toBe(2);
  });
});
