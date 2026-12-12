/** Local live HTTP load. Isolated process and port, no existing matches are touched. */
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { RoomManager } from "../packages/server/src/manager.ts";
import { createRoomServer } from "../packages/server/src/server.ts";
import { createStrategicEngine } from "../packages/server/src/strategic-adapter.ts";
import { SECTOR } from "@cardboard/sim";

const mode = process.argv.includes("--world") ? "world" : "open";
const app = createRoomServer({ manager: new RoomManager({ engine: createStrategicEngine() }) });
const { url } = await app.listen(0, "127.0.0.1");
const clients = [],
  times = [];
let bytes = 0;
async function request(path, data, key) {
  const t = performance.now();
  const response = await fetch(url + "/api/front" + path, {
    method: data ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key.token } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error.message);
  if (key) {
    times.push(performance.now() - t);
    bytes += Number(response.headers.get("content-length"));
  }
  return result;
}
try {
  for (let i = 0; i < 6; i++) {
    const host = await request("", { capacity: 6, name: "Captain" + i, mode });
    clients.push(
      host,
      ...(await Promise.all(
        Array.from({ length: 5 }, (_, j) => request("/" + host.code + "/join", { name: "Guest" + i + "-" + j })),
      )),
    );
    await request("/" + host.code + "/start", {}, host);
  }
  const start = performance.now();
  const expected = new Set(),
    moved = new Set(),
    ticks = [];
  const initial = new Map();
  for (let seq = 1; seq <= 18; seq++) {
    await Promise.all(
      clients.map(async (key) => {
        const { view, battle, roster } = await request("/" + key.code + "/state", undefined, key);
        const seat = view.me.id;
        expected.add(battle);
        if (mode === "world") assert.equal(view.diplomacy.allies.length, 5);
        assert.equal(roster.filter((p) => !p.bot).length, 36);
        const army = view.units.filter((u) => u.seat === seat && u.role === "line");
        if (seq === 1) initial.set(seat, army[0].x);
        if (seq === 18) {
          ticks.push(view.tick);
          if (army.some((u) => u.x !== initial.get(seat) && u.id === army[0].id)) moved.add(seat);
        }
        if (seq % 3 === 1) {
          const x = roster[seat].home % 21,
            y = Math.floor(roster[seat].home / 21);
          const to = [(x + 0.5 + (x < 10 ? 0.76 : -0.76)) * SECTOR, (y + 0.5) * SECTOR].map(Math.round);
          const order = { kind: "order", stance: "advance", units: army.map((u) => u.id), path: [to] };
          await request("/" + key.code + "/command", { seq, battle, order }, key);
        }
      }),
    );
    await wait(Math.max(0, start + seq * 500 - performance.now()));
  }
  times.sort((a, b) => a - b);
  console.log({
    mode,
    rooms: expected.size,
    uniqueSeats: initial.size,
    moved: moved.size,
    requests: times.length,
    p50: times[Math.floor(times.length * 0.5)].toFixed(1),
    p95: times[Math.floor(times.length * 0.95)].toFixed(1),
    max: times.at(-1).toFixed(1),
    seconds: ((performance.now() - start) / 1000).toFixed(2),
    bytes,
    ticks: [Math.min(...ticks), Math.max(...ticks)],
  });
  assert.equal(expected.size, 1);
  assert.equal(initial.size, 36);
  assert.equal(moved.size, 36);
  assert.ok(Math.min(...ticks) >= 15);
} finally {
  await app.close();
}
