// Настоящие HTTP-запросы к настоящему серверу на 127.0.0.1:0 и настоящему ядру @cardboard/sim.
// Часы комнаты подменены: дедлайн проверяется sweep, без sleep.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoomManager } from "../src/manager.ts";
import { createRoomServer } from "../src/server.ts";
import { createTacticalEngine } from "../src/tactical-adapter.ts";

let now = 1_700_000_000_000;
const manager = new RoomManager({ engine: createTacticalEngine(), now: () => now });
const app = createRoomServer({ manager });
let base = "";

beforeAll(async () => {
  const bound = await app.listen(0, "127.0.0.1");
  base = bound.url;
});

afterAll(async () => {
  await app.close();
});

interface CallOptions {
  token?: string;
  body?: unknown;
  raw?: string;
}

async function call(method: string, path: string, opts: CallOptions = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.raw !== undefined) body = opts.raw;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  const res = await fetch(`${base}${path}`, { method, headers, body });
  const text = await res.text();
  const parsed: any = text.length > 0 ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, headers: res.headers };
}

async function twoClientRoom(extra: Record<string, unknown> = {}) {
  const created = await call("POST", "/api/rooms", { body: { expectedPlayers: 2, planSeconds: 60, seed: 11, ...extra } });
  expect(created.status).toBe(201);
  const code: string = created.body.summary.code;
  const joined = await call("POST", `/api/rooms/${code}/join`);
  expect(joined.status).toBe(200);
  return { code, host: created.body.token as string, guest: joined.body.token as string, created, joined };
}

describe("HTTP: комната и приватность", () => {
  it("health доступен без токена", async () => {
    const res = await call("GET", "/api/health");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.rooms).toBe("number");
  });

  it("создание выдаёт место, токен и адрес состояния", async () => {
    const res = await call("POST", "/api/rooms", { body: { expectedPlayers: 2 } });
    expect(res.status).toBe(201);
    expect(res.body.seat).toBe(0);
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.stateUrl).toBe(`/api/rooms/${res.body.summary.code}/state`);
    expect(res.body.summary.phase).toBe("lobby");
    expect(res.body.summary.seats).toHaveLength(2);
  });

  it("второй клиент стартует матч, каждый видит свою проекцию и не видит чужой план", async () => {
    const room = await twoClientRoom();
    expect(room.joined.body.summary.phase).toBe("planning");

    const hostState = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    const guestState = await call("GET", `/api/rooms/${room.code}/state`, { token: room.guest });

    expect(hostState.status).toBe(200);
    expect(hostState.body.view.me.seat).toBe(0);
    expect(guestState.body.view.me.seat).toBe(1);
    expect(hostState.body.turn.number).toBe(1);
    expect(hostState.body.turn.deadlineAt).toBe(now + 60_000);

    const hostUnits = hostState.body.view.units.filter((u: any) => u.owner === 0);
    const guestUnits = guestState.body.view.units.filter((u: any) => u.owner === 1);
    expect(hostUnits.length).toBeGreaterThan(0);
    expect(guestUnits.length).toBeGreaterThan(0);
    // Углы карты дальше обзора: чужие юниты в чужой проекции не видны.
    expect(hostState.body.view.units.some((u: any) => u.owner === 1)).toBe(false);
    expect(guestState.body.view.units.some((u: any) => u.owner === 0)).toBe(false);

    const plan = { orders: [{ kind: "move", units: hostUnits.slice(0, 4).map((u: any) => u.id), path: [[700, 700]] }] };
    const submitted = await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "host-1", plan },
    });
    expect(submitted.status).toBe(200);
    expect(submitted.body.accepted).toBe(true);
    expect(submitted.body.turn).toBe(1);

    const hostAgain = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    const guestAgain = await call("GET", `/api/rooms/${room.code}/state`, { token: room.guest });
    expect(hostAgain.body.plan).toEqual(plan);
    expect(hostAgain.body.you.submitted).toBe(true);
    expect(guestAgain.body.plan).toBeNull();
    expect(guestAgain.body.you.submitted).toBe(false);
  });

  it("один ready не двигает раунд, оба дают ровно один resolve и свои события", async () => {
    const room = await twoClientRoom();
    const hostState = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    const units = hostState.body.view.units.filter((u: any) => u.owner === 0).map((u: any) => u.id);
    await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "h1", plan: { orders: [{ kind: "move", units: units.slice(0, 4), path: [[800, 800]] }] } },
    });

    const oneReady = await call("POST", `/api/rooms/${room.code}/ready`, {
      token: room.host,
      body: { turn: 1, ready: true },
    });
    expect(oneReady.status).toBe(200);
    expect(oneReady.body.turn.number).toBe(1);
    expect(oneReady.body.turn.version).toBe(0);
    expect(oneReady.body.seats[0].ready).toBe(true);
    expect(oneReady.body.seats[1].ready).toBe(false);

    const bothReady = await call("POST", `/api/rooms/${room.code}/ready`, {
      token: room.guest,
      body: { turn: 1, ready: true },
    });
    expect(bothReady.status).toBe(200);
    expect(bothReady.body.turn.number).toBe(2);
    expect(bothReady.body.turn.version).toBe(1);
    expect(bothReady.body.eventsTurn).toBe(1);
    expect(bothReady.body.plan).toBeNull();
    expect(bothReady.body.events).toEqual([]);

    const hostAfter = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    expect(hostAfter.body.events.length).toBeGreaterThan(0);
    expect(hostAfter.body.events.every((e: any) => typeof e.t === "string")).toBe(true);
  });

  it("старый ход отвергается, повторный ready идемпотентен", async () => {
    const room = await twoClientRoom();
    await call("POST", `/api/rooms/${room.code}/ready`, { token: room.host, body: { turn: 1, ready: true } });
    await call("POST", `/api/rooms/${room.code}/ready`, { token: room.guest, body: { turn: 1, ready: true } });

    const stale = await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "late", plan: { orders: [] } },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("stale-turn");
    expect(stale.body.error.details.currentTurn).toBe(2);

    const retry = await call("POST", `/api/rooms/${room.code}/ready`, {
      token: room.guest,
      body: { turn: 1, ready: true },
    });
    expect(retry.status).toBe(200);
    expect(retry.body.turn.number).toBe(2);
    expect(retry.body.turn.version).toBe(1);
  });

  it("отказ ядра по ОД виден только своему месту и не отменяет остальные приказы", async () => {
    const room = await twoClientRoom();
    const hostState = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    const ids = hostState.body.view.units.filter((u: any) => u.owner === 0).map((u: any) => u.id);
    expect(ids.length).toBeGreaterThanOrEqual(9);

    const orders = ids.slice(0, 9).map((id: number) => ({ kind: "move", units: [id], path: [[720, 720]] }));
    const submitted = await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "ap", plan: { orders } },
    });
    expect(submitted.status).toBe(200);

    await call("POST", `/api/rooms/${room.code}/ready`, { token: room.host, body: { turn: 1, ready: true } });
    await call("POST", `/api/rooms/${room.code}/ready`, { token: room.guest, body: { turn: 1, ready: true } });

    const hostAfter = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    const guestAfter = await call("GET", `/api/rooms/${room.code}/state`, { token: room.guest });
    expect(hostAfter.body.rejects).toHaveLength(1);
    expect(hostAfter.body.rejects[0].reason).toBe("no-ap");
    expect(guestAfter.body.rejects).toEqual([]);
    expect(hostAfter.body.events.length).toBeGreaterThan(0);
  });

  it("дедлайн закрывает ход без второго клиента", async () => {
    const room = await twoClientRoom();
    now += 61_000;
    expect(app.sweep()).toBeGreaterThanOrEqual(1);
    const state = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    expect(state.body.turn.number).toBe(2);
    expect(state.body.turn.version).toBe(1);
    // Повторный заход планировщика без нового времени второй раз тот же ход не считает.
    expect(app.sweep()).toBe(0);
  });
});

describe("HTTP: боты, ошибки, лимиты", () => {
  it("хост добивает комнату ботом и играет с ним", async () => {
    const created = await call("POST", "/api/rooms", { body: { expectedPlayers: 2, botsFill: true } });
    const code = created.body.summary.code;
    const started = await call("POST", `/api/rooms/${code}/start`, { token: created.body.token });
    expect(started.status).toBe(200);
    expect(started.body.seats[1].kind).toBe("bot");
    expect(started.body.seats[1].ready).toBe(true);

    const advanced = await call("POST", `/api/rooms/${code}/ready`, {
      token: created.body.token,
      body: { turn: 1, ready: true },
    });
    expect(advanced.status).toBe(200);
    expect(advanced.body.turn.number).toBe(2);
    expect(advanced.body.turn.version).toBe(1);
  });

  it("не-хост не стартует, пустая комната без ботов не стартует", async () => {
    const created = await call("POST", "/api/rooms", { body: { expectedPlayers: 3 } });
    const code = created.body.summary.code;
    const guest = await call("POST", `/api/rooms/${code}/join`);
    const forbidden = await call("POST", `/api/rooms/${code}/start`, { token: guest.body.token });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("forbidden");

    const notFull = await call("POST", `/api/rooms/${code}/start`, { token: created.body.token });
    expect(notFull.status).toBe(409);
    expect(notFull.body.error.code).toBe("not-full");
  });

  it("плохой токен, неизвестная комната, чужой метод и мусор в теле", async () => {
    const room = await twoClientRoom();
    const noToken = await call("GET", `/api/rooms/${room.code}/state`);
    expect(noToken.status).toBe(401);
    expect(noToken.body.error.code).toBe("unauthorized");

    const badToken = await call("GET", `/api/rooms/${room.code}/state`, { token: "x".repeat(43) });
    expect(badToken.status).toBe(401);

    const missing = await call("GET", "/api/rooms/ZZZZZZ/state", { token: room.host });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not-found");

    const wrongMethod = await call("GET", "/api/rooms");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.body.error.code).toBe("method-not-allowed");

    const garbage = await call("PUT", `/api/rooms/${room.code}/plan`, { token: room.host, raw: "{oops" });
    expect(garbage.status).toBe(400);
    expect(garbage.body.error.code).toBe("bad-request");

    const unknown = await call("GET", "/api/nope");
    expect(unknown.status).toBe(404);
  });

  it("невалидный приказ ядра отклоняется до сохранения", async () => {
    const room = await twoClientRoom();
    const bad = await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "n", plan: { orders: [{ kind: "move", units: [999999], path: [[100, 100]] }] } },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("invalid-plan");
    expect(bad.body.error.details.rejects[0].reason).toBe("unknown-unit");

    const state = await call("GET", `/api/rooms/${room.code}/state`, { token: room.host });
    expect(state.body.plan).toBeNull();
  });

  it("ограничивает размер запроса", async () => {
    const room = await twoClientRoom();
    const big = await call("PUT", `/api/rooms/${room.code}/plan`, {
      token: room.host,
      body: { turn: 1, nonce: "big", pad: "x".repeat(200_000) },
    });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe("too-large");
  });

  it("отдаёт CORS только локальным источникам", async () => {
    const local = await call("OPTIONS", "/api/rooms");
    expect(local.status).toBe(204);
    const withLocal = await fetch(`${base}/api/rooms`, {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:5173", "access-control-request-method": "POST" },
    });
    expect(withLocal.status).toBe(204);
    expect(withLocal.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");

    const withRemote = await fetch(`${base}/api/rooms`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(withRemote.status).toBe(204);
    expect(withRemote.headers.get("access-control-allow-origin")).toBeNull();
  });
});
