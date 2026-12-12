import { describe, it, expect } from "vitest";
import { createFront, frontOrder, frontView, stepFront, HOLD, SECTOR, type Front } from "../src/front.ts";

function advance(w: Front, count: number) {
  for (let i = 0; i < count; i++) stepFront(w, new Set());
}
describe("Общий фронт", () => {
  it("generates distinct bases, connected deposits and functioning convoys for every size", () => {
    for (const mode of ["open", "coop", "private"] as const)
      for (let size = 2; size <= 6; size++) {
        const w = createFront(mode, size, 123);
        expect(w.generals.length).toBe(mode === "open" ? 36 : mode === "coop" ? size * 2 : size);
        expect(new Set(w.generals.map((g) => g.home)).size).toBe(w.generals.length);
        expect(w.areas.filter((d) => d.star)).toHaveLength(mode === "open" ? 7 : 5);
        expect(w.areas.filter((d) => d.connected && d.building === "extractor")).toHaveLength(w.generals.length);
        expect(w.board.units).toHaveLength(w.generals.length * 12);
        expect(w.areas.filter((d) => d.resource === "fuel" && d.reserves === 5)).toHaveLength(w.generals.length);
        expect(w.areas.filter((d) => d.resource && !d.rich).every((d) => d.reserves > 0)).toBe(true);
        expect(w.areas.filter((d) => d.rich).every((d) => !!d.resource && d.reserves === -1)).toBe(true);
      }
    const w = createFront("open", 1, 9);
    advance(w, 28);
    expect(w.generals.every((g) => g.deliveries > 0)).toBe(true);
  });
  it("validates the whole formation, ignores enemy orders and captures on a drawn route", () => {
    const w = createFront("private", 2, 4);
    const base = w.areas[w.generals[0].home];
    const target = w.areas.find((d) => d.owner === -1 && Math.abs(d.x - base.x) + Math.abs(d.y - base.y) === SECTOR)!;
    const ids = w.board.units.filter((u) => w.detail.get(u.id)?.role === "line" && u.owner === 0).map((u) => u.id);
    const move = {
      kind: "order" as const,
      units: ids,
      stance: "advance" as const,
      path: [[target.x, target.y] as const],
    };
    expect(frontOrder(w, 1, move)).toBeTruthy();
    expect(frontOrder(w, 0, { ...move, units: [...ids, ids[0]] })).toBeTruthy();
    expect(frontOrder(w, 0, { ...move, path: [[1.2, -1]] })).toBeTruthy();
    expect(w.detail.get(ids[0])!.path).toEqual([]);
    expect(frontOrder(w, 0, move)).toBeNull();
    w.generals[0].modules.push("plant");
    w.generals[0].fuel = 9;
    advance(w, 30);
    expect(target.owner).toBe(0);
    expect(target.connected).toBe(true);
    expect(w.generals[0].captures).toBeGreaterThan(0);
    expect(frontOrder(w, 0, { kind: "train", role: "armor" })).toBeTruthy();
    expect(frontOrder(w, 0, { kind: "build", work: "factory", area: target.id })).toBeNull();
    expect(frontOrder(w, 0, { kind: "train", role: "armor" })).toBeNull();
    advance(w, 12);
    expect(frontView(w, 0).units.filter((u) => u.role === "armor")).toHaveLength(2);
  });
  it("a supply cut stops production, kills income from that land and can be reversed", () => {
    const w = createFront("private", 2, 8);
    const base = w.areas[w.generals[0].home];
    const mine = w.areas.find((d) => d.owner === 0 && d.building === "extractor")!;
    const depot = w.areas[mine.id + (mine.id - base.id)];
    w.generals[0].modules.push("plant");
    w.generals[0].fuel = 8;
    depot.owner = 0;
    depot.building = "factory";
    advance(w, 1);
    expect(depot.connected).toBe(true);
    mine.owner = 1;
    advance(w, 1);
    expect(depot.connected).toBe(false);
    expect(frontOrder(w, 0, { kind: "train", role: "armor" })).toBeTruthy();
    mine.owner = 0;
    advance(w, 1);
    expect(depot.connected).toBe(true);
    expect(frontOrder(w, 0, { kind: "train", role: "armor" })).toBeNull();
  });
  it("shares allied vision without giving control, scans expire and pings stay private", () => {
    const w = createFront("coop", 2, 1);
    const friendly = frontView(w, 1).units.find((u) => u.seat === 0 && u.role === "line")!;
    expect(friendly.path).toBeUndefined();
    expect(frontOrder(w, 1, { kind: "order", units: [friendly.id], path: [], stance: "hold" })).toBeTruthy();
    const enemy = w.areas[w.generals[2].home];
    const at = [enemy.x, enemy.y] as const;
    w.generals[0].fuel = 5;
    expect(frontView(w, 1).units.some((u) => u.seat === 2)).toBe(false);
    expect(frontOrder(w, 0, { kind: "support", job: "scan", at })).toBeNull();
    expect(frontOrder(w, 0, { kind: "ping", at })).toBeNull();
    expect(frontView(w, 1).units.some((u) => u.seat === 2)).toBe(true);
    expect(frontView(w, 1).pings).toHaveLength(1);
    expect(frontView(w, 2).pings).toHaveLength(0);
    advance(w, 25);
    expect(frontView(w, 1).units.some((u) => u.seat === 2)).toBe(false);
  });
  it("allied garrisons cannot damage each other and enemy contact produces combat events", () => {
    const w = createFront("coop", 2, 2);
    const units = w.board.units.filter((u) => w.detail.get(u.id)!.role === "line");
    const a = units[0],
      ally = units[8],
      enemy = units[16];
    ally.x = a.x + 120;
    ally.y = a.y;
    advance(w, 1);
    expect(w.effects).toEqual([]);
    const e = w.board.units.find((u) => u.id === enemy.id)!;
    e.x = a.x;
    e.y = a.y + 120;
    advance(w, 1);
    expect(w.effects.some((e) => e.t === "attack")).toBe(true);
    advance(w, 10);
    expect(w.detail.has(enemy.id)).toBe(false);
  });
  it("shares allied industry, respects stockpile capacity and debits upgrades only once", () => {
    const w = createFront("coop", 2, 3);
    const g = w.generals[0],
      partner = w.generals[1];
    g.modules.push("depot");
    partner.fuel = 6;
    g.mat = 119;
    g.fuel = 60;
    advance(w, 25);
    expect([g.mat, g.fuel]).toEqual([120, 60]);
    const plot = w.areas.find((d) => d.owner === 0 && d.home === -1)!;
    plot.building = "factory";
    advance(w, 1);
    expect(frontOrder(w, 1, { kind: "train", role: "armor" })).toBeNull();
    expect(partner.fuel).toBeLessThan(6);
    const up = { kind: "support", job: "industry", at: [0, 0] } as const;
    expect(frontOrder(w, 0, up)).toBeNull();
    expect(frontOrder(w, 0, up)).toBeTruthy();
    expect(g.mat).toBe(88);
  });
  it("restores a defeated commander and keeps a stable personal roster", () => {
    const w = createFront("private", 2, 3);
    const g = w.generals[0];
    const hq = w.board.units.find((u) => u.owner === 0 && w.detail.get(u.id)?.role === "hq")!;
    hq.hp = 1;
    // Leave the HQ exposed. Otherwise the shot correctly hits its closer garrison.
    for (const u of w.board.units) if (u.owner === 0 && u !== hq) u.x -= 700;
    const foe = w.board.units.find((u) => u.owner === 1 && w.detail.get(u.id)?.role === "line")!;
    foe.x = hq.x + 150;
    foe.y = hq.y;
    advance(w, 1);
    expect(g.respawn).toBe(32);
    expect(w.scores[1]).toBe(70);
    expect(frontOrder(w, 0, { kind: "train", role: "line" })).toBeTruthy();
    advance(w, 32);
    expect(g.respawn).toBe(0);
    expect(frontView(w, 0).units.filter((u) => u.role === "hq" && u.seat === 0)).toHaveLength(1);
  });
  it("requires sustained control, freezes the result, and breaks no time-limit ties arbitrarily", () => {
    let w = createFront("private", 2, 1);
    for (const d of w.areas) if (d.home < 0) d.owner = 0;
    advance(w, HOLD - 1);
    expect(w.winner).toBeNull();
    advance(w, 2);
    expect(w.tick).toBe(HOLD);
    expect(w.winner).toBe(0);
    expect(frontOrder(w, 0, { kind: "train", role: "line" })).toBeTruthy();
    w = createFront("private", 2, 2);
    w.duration = 10;
    advance(w, 11);
    expect(w.winner).toBe(-1);
  });
});

describe("Промышленность и торговля", () => {
  it("only credits fuel on a real delivery, then retires the exhausted well and its truck", () => {
    const w = createFront("private", 2, 123),
      g = w.generals[0];
    const oil = w.areas[g.home + 1];
    advance(w, 28);
    expect(g.fuel).toBe(4);
    expect(g.received[0]).toBeGreaterThan(0);
    expect(frontOrder(w, 0, { kind: "settle", area: oil.id })).toBeNull();
    advance(w, 14);
    expect(oil.building).toBe("extractor");
    expect(g.received[1]).toBe(0);
    expect(g.load).toBe(2);
    advance(w, 250);
    expect(g.fuel).toBe(14);
    expect(g.received[1]).toBe(10);
    expect(oil.reserves).toBe(0);
    expect(oil.building).toBeNull();
    expect(oil.resource).toBeNull();
    expect([...w.detail.values()].some((m) => m.mine === oil.id)).toBe(false);
  });
  it("blocks double spending, refunds disrupted surveys and transfers the field to the occupying side", () => {
    const w = createFront("private", 2, 1),
      g = w.generals[0];
    const d = w.areas[g.home + 1];
    const survey = { kind: "settle", area: d.id } as const;
    expect(frontOrder(w, 0, survey)).toBeNull();
    expect(frontOrder(w, 0, survey)).toBeTruthy();
    expect(g.mat).toBe(18);
    const enemy = w.board.units.find((u) => u.owner === 1 && w.detail.get(u.id)?.role === "line")!;
    enemy.x = d.x;
    enemy.y = d.y;
    advance(w, 1);
    expect(g.mat).toBe(30);
    expect(d.survey).toBe(-1);
    expect(g.expedition).toBeNull();
    advance(w, 3);
    expect(d.owner).toBe(1);
    expect(d.building).toBeNull();
    expect(frontOrder(w, 0, survey)).toBeTruthy();
  });
  it("paves neutral land, rejects remote or starred claims, and enforces power limits", () => {
    const w = createFront("private", 2, 11),
      g = w.generals[0],
      d = w.areas[g.home - 1];
    d.resource = null;
    for (const area of [g.home, 0, w.areas.find((a) => a.star)!.id, -1]) {
      expect(frontOrder(w, 0, { kind: "settle", area })).toBeTruthy();
    }
    expect(frontOrder(w, 0, { kind: "settle", area: d.id })).toBeNull();
    expect(g.mat).toBe(26);
    advance(w, 8);
    expect(d.road && d.connected && d.owner === 0).toBe(true);
    const factory = { kind: "build", work: "factory", area: d.id } as const;
    expect(frontOrder(w, 0, factory)).toContain("энергии");
    expect(frontOrder(w, 0, { kind: "develop", job: "plant" })).toBeNull();
    advance(w, 12);
    expect(frontOrder(w, 0, factory)).toBeNull();
    expect(g.power).toBe(8);
    expect(g.load).toBe(3);
  });
  it("halts cargo when the only route is taken and resumes on reconnection", () => {
    const w = createFront("private", 2, 1),
      g = w.generals[0],
      d = w.areas[g.home - w.n + 1],
      bridge = w.areas[g.home - w.n];
    expect(d.rich && d.resource === "fuel").toBe(true);
    expect(frontOrder(w, 0, { kind: "settle", area: d.id })).toBeNull();
    advance(w, 80);
    const delivered = g.received[1];
    expect(delivered).toBeGreaterThan(0);
    bridge.owner = 1;
    advance(w, 80);
    expect(d.active).toBe(false);
    expect(g.received[1]).toBe(delivered);
    bridge.owner = 0;
    advance(w, 80);
    expect(g.received[1]).toBeGreaterThan(delivered);
  });
  it("wins a duel entirely through expansion, construction and four shipments, without grants or troop orders", () => {
    const w = createFront("private", 2, 121),
      g = w.generals[0];
    const sites = [g.home + 1, g.home - w.n + 1, g.home - w.n + 2];
    const jobs = ["plant", "depot", "market", "contract", "contract", "contract", "contract"] as const;
    let job = 0;
    expect(frontOrder(w, 0, { kind: "develop", job: "market" })).toBeTruthy();
    expect(frontOrder(w, 0, { kind: "develop", job: "contract" })).toBeTruthy();
    for (let i = 0; i < w.duration && w.winner === null; i++) {
      if (sites.length && !frontOrder(w, 0, { kind: "settle", area: sites[0] })) sites.shift();
      if (job < jobs.length && !frontOrder(w, 0, { kind: "develop", job: jobs[job] })) job++;
      advance(w, 1);
    }
    expect([w.winner, w.reason, g.contracts, g.captures]).toEqual([0, "trade", 4, 0]);
    expect(g.founded).toBe(3);
    expect(w.tick).toBeLessThan(w.duration);
  });
});
