import { describe, it, expect } from "vitest";
import { Fronts } from "../src/fronts.ts";
import { RoomManager } from "../src/manager.ts";
import { createRoomServer } from "../src/server.ts";
import { createTacticalEngine } from "../src/tactical-adapter.ts";
import type { FrontView } from "@cardboard/sim";

type Key = { code: string; token: string };
type Snapshot = { battle: string; view: FrontView; roster: { name: string; team: number; bot: boolean }[] };
describe("Front transport", () => {
  it("keeps six parties together across 36 authenticated HTTP sessions and overflows to a new map", async () => {
    const manager = new RoomManager({ engine: createTacticalEngine() });
    const app = createRoomServer({ manager });
    const { url } = await app.listen(0, "127.0.0.1");
    async function request<T>(path: string, body?: unknown, key?: Key): Promise<T> {
      const r = await fetch(url + "/api/front" + path, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key.token } : {}) },
      });
      expect(r.ok).toBe(true);
      return (await r.json()) as T;
    }
    try {
      const keys: Key[] = [];
      for (let i = 0; i < 6; i++) {
        const host = await request<Key>("", { mode: "open", capacity: 6, name: "host" + i });
        keys.push(
          host,
          ...(await Promise.all(
            Array.from({ length: 5 }, (_, j) => request<Key>("/" + host.code + "/join", { name: "p" + i + j })),
          )),
        );
        await request("/" + host.code + "/start", {}, host);
      }
      const states = await Promise.all(keys.map((k) => request<Snapshot>("/" + k.code + "/state", undefined, k)));
      expect(new Set(states.map((s) => s.battle)).size).toBe(1);
      expect(new Set(states.map((s) => s.view.me.id)).size).toBe(36);
      for (let i = 0; i < 36; i++) {
        expect(states[i].view.me.team).toBe(Math.floor(i / 6));
        expect(states[i].roster.every((r) => !r.bot)).toBe(true);
        expect(JSON.stringify(states[i])).not.toContain(keys[i].token);
      }
      const more = await request<Key>("", { mode: "open", capacity: 1 });
      expect((await request<Snapshot>("/" + more.code + "/state", undefined, more)).battle).not.toBe(states[0].battle);
      const bad = await fetch(url + "/api/front/" + more.code + "/state", {
        headers: { authorization: "Bearer " + keys[0].token },
      });
      expect(bad.status).toBe(401);
    } finally {
      await app.close();
    }
  }, 15000);
  it("handles late join, disconnects, resume, command replay, round finish and rematch", () => {
    let clock = 0;
    const fronts = new Fronts(() => clock);
    const h = fronts.create({ mode: "private", capacity: 2, name: "North" });
    const call = (key: Key, method: string, body = {}) => fronts.request(key.code, method, key.token, body);
    const state = (key: Key) => call(key, "state") as Snapshot;
    call(h, "start");
    const b = state(h);
    expect(b.roster[1].bot).toBe(true);
    const guest = call(h, "join", { name: "South" }) as Key;
    expect(state(guest).view.me.id).toBe(1);
    const cmd = { battle: b.battle, seq: 1, order: { kind: "train", role: "line" } };
    call(h, "command", cmd);
    expect(() => call(h, "command", cmd)).toThrow();
    expect(() => call(guest, "start")).toThrow();
    for (let i = 0; i < 32; i++) {
      clock += 500;
      state(guest);
      fronts.sweep();
    }
    expect(state(guest).roster[0].bot).toBe(true);
    expect(state(h).view.me.id).toBe(0);
    expect(state(guest).roster[0].bot).toBe(false);
    for (let i = 0; i < 600; i++) {
      clock += 500;
      if (i % 20 === 0) {
        state(h);
        state(guest);
      }
      fronts.sweep();
    }
    expect(state(h).view.winner).not.toBeNull();
    call(h, "start");
    expect(state(h).battle).not.toBe(b.battle);
    expect(state(h).battle).toBe(state(guest).battle);
    expect(() => call(h, "command", cmd)).toThrow();
    call(guest, "leave");
    expect(() => state(guest)).toThrow();
    clock += 16 * 60 * 1000;
    fronts.sweep();
    expect(() => state(h)).toThrow();
  });
});

describe("Control and matchmaking", () => {
  it("takes over even a polling idle tab, supports explicit delegation, and returns the same economy", () => {
    let now = 1000;
    const server = new Fronts(() => now);
    const human = server.create({ mode: "private", capacity: 2, minutes: 12 });
    const guest = server.request(human.code, "join", "", { name: "Guest" }) as Key;
    const call = (op: string, payload = {}) => server.request(human.code, op, human.token, payload);
    call("start");
    const state = () => call("state") as Snapshot & { control: string; idleLeft: number };
    const { battle } = state();
    const change = (mode: string) => call("control", { battle, mode });
    for (let i = 0; i < 180; i++) {
      now += 500;
      state();
      if (i % 16 === 0) server.request(human.code, "control", guest.token, { battle, mode: "active" });
      server.sweep();
      if (i === 149) expect(state().idleLeft).toBe(15);
    }
    expect(state().control).toBe("idle");
    change("active");
    expect(state().control).toBe("idle");
    expect(() => call("command", { battle, seq: 1, order: { kind: "train", role: "line" } })).toThrow();
    for (let i = 0; i < 24; i++) {
      now += 500;
      state();
      server.sweep();
    }
    const s = state();
    expect(s.view.me.modules).toContain("plant");
    change("resume");
    expect(state().control).toBe("player");
    expect(state().view.me.id).toBe(0);
    expect(state().view.me.modules).toContain("plant");
    change("delegate");
    expect(state().roster[0].bot).toBe(true);
    change("resume");
    expect(state().roster[0].bot).toBe(false);
    expect(() => call("control", { battle: "stale", mode: "delegate" })).toThrow();
  });
  it("matches the chosen clock and mode, keeps a party together and releases the seat on exit", () => {
    const server = new Fronts();
    const make = (minutes: number, capacity = 1) => server.create({ mode: "world", capacity, minutes });
    const state = (key: Key) => server.request(key.code, "state", key.token, {}) as Snapshot;
    expect(() => make(120)).toThrow();
    const h = make(12, 2),
      guest = server.request(h.code, "join", "", { name: "Guest" }) as Key;
    server.request(h.code, "start", h.token, {});
    const a = state(h),
      b = state(guest);
    expect(a.view.duration).toBe(1440);
    expect(a.view.diplomacy.allies).toEqual([b.view.me.id]);
    expect(a.view.me.team).not.toBe(b.view.me.team);
    expect(state(make(5)).battle).not.toBe(a.battle);
    const newcomer = make(12);
    expect(state(newcomer).battle).toBe(a.battle);
    server.request(guest.code, "leave", guest.token, {});
    expect(state(h).roster[b.view.me.id].bot).toBe(true);
    expect(() => state(guest)).toThrow();
  });
});

it("replaces a departed commander without sharing their correspondence or pending proposals", () => {
  const s = new Fronts();
  const host = s.create({ mode: "private", capacity: 2 });
  const join = () => s.request(host.code, "join", "", {}) as Key;
  const old = join();
  s.request(host.code, "start", host.token, {});
  const state = (p: Key) => s.request(host.code, "state", p.token, {}) as Snapshot;
  const battle = state(host).battle;
  const send = (p: Key, order: object) =>
    s.request(host.code, "command", p.token, { battle, seq: 1, order: { kind: "diplomacy", ...order } });
  send(host, { action: "message", phrase: 1, to: 1, area: -1 });
  send(old, { action: "offer", topic: "alliance", to: 0 });
  expect(state(old).view.diplomacy.notes).toHaveLength(1);
  expect(state(host).view.diplomacy.offers).toHaveLength(1);
  s.request(host.code, "leave", old.token, {});
  expect(state(host).view.diplomacy.offers).toEqual([]);
  const fresh = state(join());
  expect(fresh.view.me.id).toBe(1);
  expect(fresh.view.diplomacy.notes).toEqual([]);
});
