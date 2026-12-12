import { describe, expect, it } from "vitest";
import { diplomacyTick } from "../src/front-diplomacy.ts";
import {
  access,
  banned,
  bindFriends,
  createFront,
  frontView,
  frontOrder,
  friendly,
  stepFront,
  Terrain,
  TERRAIN_CELL,
  objective,
  type Front,
  type DiplomaticOrder,
  type Proposal,
} from "../src/index.ts";

const make = () => createFront("private", 4, 57);
function run(w: Front, n: number, bots = new Set<number>(), reserved?: Set<number>) {
  for (let i = 0; i < n; i++) stepFront(w, bots, reserved);
}
function send(w: Front, seat: number, c: Omit<DiplomaticOrder, "kind"> & Record<string, unknown>) {
  return frontOrder(w, seat, { kind: "diplomacy", ...c } as DiplomaticOrder);
}
function propose(w: Front, topic: Proposal, options: Record<string, unknown> = {}) {
  expect(send(w, 0, { action: "offer", topic, to: 1, ...options })).toBeNull();
  return w.diplomacy.offers.at(-1)!.id;
}
function sign(w: Front, topic: Proposal, options: Record<string, unknown> = {}) {
  const id = propose(w, topic, options);
  expect(send(w, 1, { action: "reply", id, accept: true })).toBeNull();
}
describe("Вольные земли", () => {
  it("starts 36 independent economies with real ridgelines even where the terrain seed was plain", () => {
    const w = createFront("world", 1, 100);
    expect(new Set(w.generals.map((g) => g.team)).size).toBe(36);
    expect(new Set(w.generals.map((g) => g.home)).size).toBe(36);
    expect(frontView(w, 0).goal).toBe(12);
    for (const d of w.areas.filter((d) => d.star)) {
      const i = (d.y / TERRAIN_CELL) * w.board.tw + d.x / TERRAIN_CELL;
      expect(w.board.terrain[i]).toBe(Terrain.Crest);
      expect(w.board.terrain[i - 3]).toBe(Terrain.Hill);
    }
    bindFriends(w, [0, 1, 2, 3, 4, 5]);
    expect(frontView(w, 2).diplomacy.allies).toEqual([0, 1, 3, 4, 5]);
    expect(send(w, 0, { action: "offer", topic: "alliance", to: 6 })).toBeTruthy();
  });
  it("protects only partners and restores hostilities after the withdrawal grace period", () => {
    const w = make();
    const id = propose(w, "alliance");
    expect(frontView(w, 2).diplomacy.offers).toHaveLength(0);
    expect(send(w, 2, { action: "reply", id, accept: true })).toBeTruthy();
    expect(send(w, 1, { action: "reply", id, accept: true })).toBeNull();
    expect(send(w, 1, { action: "reply", id, accept: true })).toBeTruthy();
    expect(frontView(w, 0).units.some((u) => u.seat === 1)).toBe(true);
    const ally = w.board.units.find((u) => u.owner === 1 && w.detail.get(u.id)!.role === "line")!;
    const mine = w.areas.find((d) => d.owner === 0 && d.building === "extractor")!;
    ally.x = mine.x;
    ally.y = mine.y;
    run(w, 5);
    expect(mine.owner).toBe(0);
    expect(w.effects).toEqual([]);
    expect(send(w, 1, { action: "cancel", id: w.diplomacy.pacts[0].id })).toBeNull();
    expect(w.diplomacy.reputation[1]).toBe(-2);
    expect(access(w, 0, 1)).toBe(false);
    run(w, 19);
    expect(friendly(w, 0, 1)).toBe(true);
    run(w, 4);
    expect(friendly(w, 0, 1)).toBe(false);
    expect(mine.owner).toBe(1);
  });
  it("keeps a neutral trade private, settles both balances once, and blocks both directions under embargo", () => {
    const w = make(),
      a = w.generals[0],
      b = w.generals[1];
    sign(w, "trade");
    expect([a.mat, a.fuel, b.mat, b.fuel]).toEqual([20, 7, 40, 1]);
    expect(w.diplomacy.price).toBe(11);
    expect(frontView(w, 2).diplomacy.notes).toHaveLength(0);
    expect(send(w, 0, { action: "embargo", to: 1, enabled: true })).toBeNull();
    expect(send(w, 1, { action: "gift", to: 0, give: "mat" })).toBeTruthy();
    expect(send(w, 1, { action: "offer", to: 0, topic: "supply" })).toBeTruthy();
    expect(b.mat).toBe(40);
  });
  it("settles a public order at its quoted price with no partial payments or self-dealing", () => {
    const w = make(),
      g = w.generals[2];
    const id = propose(w, "trade", { to: -1 });
    expect(frontView(w, 2).diplomacy.offers).toHaveLength(1);
    const buy = { action: "reply" as const, id, accept: true };
    expect(send(w, 0, buy)).toBeTruthy();
    g.mat = 59;
    expect(send(w, 2, buy)).toBeTruthy();
    expect(w.generals[0].mat).toBe(30);
    g.mat = 40;
    w.diplomacy.price = 16;
    expect(send(w, 2, buy)).toBeNull();
    expect(g.mat).toBe(50);
    expect(send(w, 3, buy)).toBeTruthy();
  });
  it("a free bot trades on the market while an absent player's bot cannot bid or fill orders", () => {
    const w = createFront("world", 1, 7);
    const bots = new Set([1, 2]),
      reserved = new Set([1]);
    const offer = propose(w, "trade", { to: -1 });
    w.tick = 6;
    diplomacyTick(w, bots, reserved);
    expect(w.diplomacy.offers.map((o) => o.from)).toEqual([0, 2]);
    expect(w.generals[0].fuel).toBe(4);
    send(w, 0, { action: "embargo", to: 2, enabled: true });
    w.tick = 22;
    diplomacyTick(w, bots, reserved);
    expect(w.generals[0].fuel).toBe(4);
    send(w, 0, { action: "embargo", to: 2, enabled: false });
    w.tick = 26;
    diplomacyTick(w, bots, reserved);
    expect(w.generals[0].fuel).toBe(7);
    expect(w.diplomacy.offers.some((o) => o.id === offer)).toBe(false);
    expect(w.generals[1].fuel).toBe(4);
  });
  it("honours four deliveries at fixed price and ends an embargoed route", () => {
    const w = make(),
      a = w.generals[0],
      b = w.generals[1];
    a.modules.push("depot");
    b.modules.push("depot");
    a.mat = 85;
    b.mat = 0;
    b.fuel = 15;
    sign(w, "supply");
    run(w, 122);
    expect([a.fuel, b.fuel]).toEqual([16, 3]);
    expect(w.diplomacy.pacts).toHaveLength(0);
    // Empty space for another shipment after the starting mines filled the warehouse.
    b.mat = 60;
    sign(w, "supply");
    send(w, 1, { action: "embargo", to: 0, enabled: true });
    expect(w.diplomacy.pacts).toHaveLength(0);
  });
  it("allows transit to an isolated mine without sharing other treaty partners or transferring land", () => {
    const w = make(),
      g = w.generals[0],
      mine = w.areas.find((d) => d.owner === 0 && d.building === "extractor")!;
    const far = w.areas[mine.id * 2 - g.home];
    far.owner = 0;
    mine.owner = 1;
    run(w, 1);
    expect(far.connected).toBe(false);
    sign(w, "passage");
    run(w, 1);
    expect(far.connected).toBe(true);
    expect(far.owner).toBe(0);
    run(w, 240);
    expect(far.connected).toBe(false);
  });
  it("targets a group without enabling a war on an existing partner and enforces a joint embargo", () => {
    const w = make();
    sign(w, "coalition", { targets: [2, 3] });
    expect([2, 3]).toContain(objective(w, 1)?.owner);
    run(w, 4);
    expect(send(w, 0, { action: "offer", to: 2, topic: "truce" })).toBeTruthy();
    sign(w, "boycott", { targets: [2, 3] });
    expect(banned(w, 1, 2) && banned(w, 0, 3)).toBe(true);
    expect(banned(w, 0, 1)).toBe(false);
    run(w, 180);
    expect(banned(w, 1, 2)).toBe(false);
  });
  it("reserves a capture reward, pays only the assignee and refunds a failed job", () => {
    const w = make(),
      d = w.areas.find((a) => a.owner === 2 && a.building === "extractor")!;
    sign(w, "bounty", { area: d.id, targets: [2] });
    expect(w.generals[0].mat).toBe(18);
    d.owner = 3;
    run(w, 1);
    expect(w.generals[1].mat).toBe(30);
    d.owner = 1;
    run(w, 1);
    expect(w.generals[1].mat).toBe(42);
    expect(w.diplomacy.pacts).toHaveLength(0);
    run(w, 3);
    d.owner = 2;
    const before = w.generals[0].mat;
    sign(w, "bounty", { area: d.id, targets: [2] });
    send(w, 1, { action: "cancel", id: w.diplomacy.pacts[0].id });
    expect(w.generals[0].mat).toBe(before);
  });
  it("bots respond to a truce but cannot sign for an absent human, and map dispatches can be muted", () => {
    const w = make();
    propose(w, "truce");
    run(w, 8, new Set([1]), new Set([1]));
    expect(friendly(w, 0, 1)).toBe(false);
    run(w, 1, new Set([1]));
    expect(friendly(w, 0, 1)).toBe(true);
    expect(send(w, 0, { action: "message", phrase: 0, to: 1, area: 0 })).toBeNull();
    expect(frontView(w, 1).diplomacy.notes.at(-1)?.area).toBe(0);
    expect(frontView(w, 2).diplomacy.notes).toEqual([]);
    send(w, 1, { action: "mute", to: 0, enabled: true });
    run(w, 4);
    expect(send(w, 0, { action: "message", phrase: 0, to: 1, area: 0 })).toBeTruthy();
  });
});

it("surveys frontiers consistently for all clients, preserving existing deposits, claims, construction and bases", () => {
  const w = createFront("world", 1, 500);
  w.tick = 239;
  const before = structuredClone(w.areas);
  run(w, 1);
  const a = frontView(w, 0),
    b = frontView(w, 15);
  expect(a.discoveries).toEqual(b.discoveries);
  expect(a.discoveries.length).toBeGreaterThan(0);
  expect(a.discoveries.length).toBeLessThanOrEqual(18);
  expect(new Set(a.discoveries).size).toBe(a.discoveries.length);
  for (const id of a.discoveries) {
    const d = w.areas[id];
    expect(before[id]).toMatchObject({
      home: -1,
      building: null,
      resource: null,
      star: false,
      survey: -1,
      owner: d.owner,
    });
    expect([1, 2]).toContain(a.control[id][9]);
    expect(d.reserves).toBe(d.resource === "fuel" ? 9 : 16);
  }
  const other = make();
  other.tick = 239;
  run(other, 1);
  expect(other.discoveries).toEqual([]);
});
