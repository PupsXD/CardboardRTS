import type { Front, General } from "./front.ts";
import { storageLimit } from "./front-economy.ts";

export const dispatches = [
  "🤝 Договорились",
  "👍 Принято",
  "👎 Не сейчас",
  "🕊 Давайте заключим мир",
  "⛽ Нуждаюсь в топливе",
  "📦 Могу поставить материалы",
  "🛡 Помоги удержать этот участок",
  "⚑ Встречаемся здесь через 20 секунд",
  "👁 Здесь чужой отряд",
  "🚧 Отведи войска от границы",
  "⏳ Лидер близок к победе",
  "💰 Открой торговлю",
  "👏 Спасибо!",
  "🏳 Готов платить за защиту",
];
export const pactNames = {
  alliance: "Союз",
  truce: "Перемирие",
  passage: "Транзит",
  intel: "Общий обзор",
  defense: "Взаимная оборона",
  coalition: "Коалиция",
  boycott: "Совместное эмбарго",
  trade: "Обмен",
  supply: "Регулярные поставки",
  bounty: "Заказ на захват",
  protection: "Протекторат",
  peace: "Мир с выплатой",
};
export type Proposal = keyof typeof pactNames;
export type Resource = "mat" | "fuel";
type Terms = { kind: Proposal; targets: number[]; area: number; give: Resource; price: number };
export type Offer = Terms & { id: number; from: number; to: number; end: number };
export type Pact = Terms & { id: number; a: number; b: number; end: number; next: number };
type Notice = { id: number; from: number; to: number; area: number; text: string; tick: number };
type Deal =
  | { action: "offer"; to: number; topic: Proposal; targets?: number[]; area?: number; give?: Resource }
  | { action: "reply"; id: number; accept: boolean }
  | { action: "withdraw"; id: number }
  | { action: "cancel"; id: number }
  | { action: "message"; to: number; phrase: number; area: number }
  | { action: "embargo"; to: number; enabled: boolean }
  | { action: "gift"; to: number; give: Resource }
  | { action: "mute"; to: number; enabled: boolean };
export type DiplomaticOrder = { kind: "diplomacy" } & Deal;
export const independent = (w: Front) => w.mode === "world" || w.mode === "private";
export function newDiplomacy(size: number) {
  return {
    seq: 0,
    pacts: [] as Pact[],
    offers: [] as Offer[],
    notes: [] as Notice[],
    embargo: Array.from({ length: size }, () => [] as number[]),
    muted: Array.from({ length: size }, () => [] as number[]),
    last: Array(size).fill(-100) as number[],
    reputation: Array(size).fill(0) as number[],
    price: 10,
  };
}
export function otherParty(p: Pact, id: number) {
  return p.a === id ? p.b : p.b === id ? p.a : -1;
}
const same = (w: Front, a: number, b: number) => a >= 0 && b >= 0 && w.generals[a].team === w.generals[b].team;
const has = (w: Front, a: number, b: number, types: Proposal[]) =>
  w.diplomacy.pacts.some((p) => otherParty(p, a) === b && types.includes(p.kind));
export const friendly = (w: Front, a: number, b: number) =>
  a >= 0 &&
  b >= 0 &&
  (same(w, a, b) || has(w, a, b, ["alliance", "truce", "defense", "passage", "protection", "coalition", "peace"]));
export const informed = (w: Front, a: number, b: number) =>
  a >= 0 && b >= 0 && (same(w, a, b) || has(w, a, b, ["alliance", "intel", "defense", "protection", "coalition"]));
export const access = (w: Front, a: number, b: number) =>
  a >= 0 && b >= 0 && (same(w, a, b) || has(w, a, b, ["alliance", "passage", "protection"]));
const allies = (w: Front, a: number) =>
  w.diplomacy.pacts.filter((p) => otherParty(p, a) >= 0 && p.kind === "alliance").length;
export function banned(w: Front, a: number, b: number) {
  const d = w.diplomacy;
  return (
    d.embargo[a].includes(b) ||
    d.embargo[b].includes(a) ||
    d.pacts.some(
      (p) =>
        p.kind === "boycott" &&
        ((otherParty(p, a) >= 0 && p.targets.includes(b)) || (otherParty(p, b) >= 0 && p.targets.includes(a))),
    )
  );
}
function notify(w: Front, from: number, to: number, text: string, area = -1) {
  const d = w.diplomacy;
  d.notes.push({ id: ++d.seq, from, to, text, area, tick: w.tick });
  if (d.notes.length > w.generals.length * 24) d.notes.splice(0, w.generals.length);
}
function report(w: Front, a: number, b: number, text: string, area = -1) {
  notify(w, a, b, text, area);
  notify(w, b, a, text, area);
}
function transfer(a: General, b: General, r: Resource, n: number) {
  if (a[r] < n || b[r] + n > storageLimit(b)[r]) return false;
  a[r] -= n;
  b[r] += n;
  return true;
}
export function tradeAmounts(give: Resource, price: number) {
  return give === "mat"
    ? { give: price, take: 3, receive: "fuel" as const }
    : { give: 3, take: price, receive: "mat" as const };
}
function swap(w: Front, a: General, b: General, t: Terms) {
  if (banned(w, a.id, b.id) || a.respawn || b.respawn) return false;
  const k = tradeAmounts(t.give, t.price);
  if (
    a[t.give] < k.give ||
    b[k.receive] < k.take ||
    b[t.give] + k.give > storageLimit(b)[t.give] ||
    a[k.receive] + k.take > storageLimit(a)[k.receive]
  )
    return false;
  a[t.give] -= k.give;
  b[t.give] += k.give;
  b[k.receive] -= k.take;
  a[k.receive] += k.take;
  w.diplomacy.price = Math.max(6, Math.min(16, w.diplomacy.price + (t.give === "mat" ? 1 : -1)));
  return true;
}
const durations: Record<Proposal, number> = {
  truce: 60,
  alliance: 0,
  defense: 120,
  coalition: 90,
  boycott: 90,
  passage: 120,
  intel: 90,
  trade: 0,
  supply: 61,
  bounty: 90,
  protection: 121,
  peace: 120,
};
export function bindFriends(w: Front, ids: number[]) {
  const d = w.diplomacy;
  for (const a of ids)
    for (const b of ids)
      if (a < b) {
        d.pacts.push({
          id: ++d.seq,
          a,
          b,
          end: w.duration + 1,
          next: 0,
          targets: [],
          area: -1,
          kind: "alliance",
          give: "mat",
          price: 0,
        });
      }
}
function allowed(w: Front, a: number, b: number, t: Terms): string | null {
  if (a === b || !Number.isInteger(b) || !w.generals[b]) return "Нужен другой игрок";
  if (!independent(w) && !["trade", "supply", "boycott"].includes(t.kind))
    return "В командном режиме составы постоянны";
  if (["trade", "supply", "bounty", "protection", "peace"].includes(t.kind) && banned(w, a, b))
    return "Действует эмбарго";
  if (has(w, a, b, [t.kind])) return "Уже действует";
  if (t.kind === "alliance" && (allies(w, a) >= 5 || allies(w, b) >= 5)) return "Максимум 5 прямых союзников";
  if (
    t.kind === "protection" &&
    w.diplomacy.pacts.some((p) => p.kind === "protection" && (p.a === a || otherParty(p, a) === b))
  )
    return "Уже есть покровитель";
  if (t.kind === "coalition" || t.kind === "boycott" || t.kind === "bounty") {
    if (
      !t.targets.length ||
      t.targets.length > 3 ||
      t.targets.some((i) => !Number.isInteger(i) || !w.generals[i] || same(w, i, a) || same(w, i, b))
    )
      return "Выберите до трёх соперников";
    if (t.kind !== "boycott" && t.targets.some((i) => friendly(w, i, a) || friendly(w, i, b)))
      return "Цель защищена договором";
    if (
      t.kind === "bounty" &&
      (!Number.isInteger(t.area) || w.areas[t.area]?.owner !== t.targets[0] || w.areas[t.area]?.home !== -1)
    )
      return "Нужен чужой участок вне штаба";
  }
  if (
    ["truce", "passage", "protection", "peace", "alliance", "defense", "coalition"].includes(t.kind) &&
    w.diplomacy.pacts.some(
      (p) =>
        (p.kind === "coalition" || p.kind === "bounty") &&
        ((otherParty(p, a) >= 0 && p.targets.includes(b)) || (otherParty(p, b) >= 0 && p.targets.includes(a))),
    )
  )
    return "Сначала завершите конфликт";
  return null;
}
function closePact(w: Front, p: Pact, why: string, breaker = -1) {
  const d = w.diplomacy;
  d.pacts = d.pacts.filter((x) => x.id !== p.id);
  if (p.kind === "bounty" && why !== "Выполнено") {
    const g = w.generals[p.a];
    g.mat = Math.min(storageLimit(g).mat, g.mat + 12);
  }
  if (breaker >= 0 && p.kind !== "boycott") {
    d.reputation[breaker] -= 2;
    if (
      ["alliance", "protection", "coalition", "defense", "truce", "passage", "peace"].includes(p.kind) &&
      p.end > w.tick
    ) {
      d.pacts.push({ ...p, kind: "truce", id: ++d.seq, end: Math.min(p.end, w.tick + 20), price: -1, targets: [] });
    }
  }
  report(w, p.a, p.b, why + " · " + pactNames[p.kind], p.area);
}
function accept(w: Front, o: Offer, b: number) {
  const d = w.diplomacy,
    a = o.from;
  const error = allowed(w, a, b, o);
  if (error) return error;
  const giver = w.generals[a],
    taker = w.generals[b];
  if (giver.respawn || taker.respawn) return "Штаб восстанавливается";
  if (o.kind === "trade" || o.kind === "supply") {
    if (!swap(w, giver, taker, o)) return "Не хватает товара или места на складе";
    d.reputation[a]++;
    d.reputation[b]++;
  } else if (o.kind === "peace" && !transfer(giver, taker, "mat", 12)) return "Платёж невозможен";
  else if (o.kind === "bounty") {
    if (giver.mat < 12) return "Заказчику не хватает материалов";
    giver.mat -= 12;
  }
  d.offers = d.offers.filter((x) => x.id !== o.id);
  if (o.kind !== "trade") {
    const p: Pact = {
      a,
      b,
      kind: o.kind,
      price: o.price,
      give: o.give,
      id: ++d.seq,
      area: o.area,
      targets: o.targets,
      end: durations[o.kind] ? w.tick + durations[o.kind] * 2 : w.duration + 1,
      next: w.tick + 40,
    };
    d.pacts.push(p);
  }
  report(w, a, b, "Принято · " + pactNames[o.kind], o.area);
  return null;
}

export function negotiate(w: Front, g: General, c: DiplomaticOrder): string | null {
  const d = w.diplomacy,
    a = g.id;
  if (c.action === "reply" || c.action === "withdraw") {
    const o = d.offers.find((x) => x.id === c.id);
    if (!o || o.end <= w.tick) return "Предложение истекло";
    if (c.action === "withdraw") {
      if (o.from !== a) return "Чужое предложение";
    } else {
      if (o.from === a || (o.to !== a && o.to !== -1) || typeof c.accept !== "boolean") return "Чужое предложение";
      if (c.accept) return accept(w, o, a);
      if (o.to === -1) return "Общие заявки можно только принять";
      notify(w, a, o.from, "Отклонено · " + pactNames[o.kind]);
    }
    d.offers = d.offers.filter((x) => x.id !== o.id);
    return null;
  }
  if (c.action === "cancel") {
    const p = d.pacts.find((p) => p.id === c.id && otherParty(p, a) >= 0);
    if (!p || p.price === -1) return "Нельзя отменить";
    closePact(w, p, "Договор расторгнут", a);
    return null;
  }
  if (!("to" in c)) return "Неизвестный приказ";
  const b = c.to;
  const market = c.action === "offer" && b === -1 && c.topic === "trade";
  if (!market && (!Number.isInteger(b) || !w.generals[b] || b === a)) return "Выберите другого командира";
  if (c.action === "mute" || c.action === "embargo") {
    if (typeof c.enabled !== "boolean") return "Укажите действие";
    const list = c.action === "mute" ? d.muted : d.embargo;
    if (list[a].includes(b) === c.enabled) return null;
    list[a] = c.enabled ? [...list[a], b] : list[a].filter((i) => i !== b);
    if (c.action === "embargo") {
      if (c.enabled) {
        d.offers = d.offers.filter(
          (o) =>
            !((o.to === a && o.from === b) || (o.from === a && o.to === b)) ||
            !["trade", "supply", "bounty", "protection", "peace"].includes(o.kind),
        );
        for (const p of d.pacts.slice())
          if (otherParty(p, a) === b && ["supply", "protection", "bounty"].includes(p.kind))
            closePact(w, p, "Эмбарго", a);
      }
      notify(w, a, b, c.enabled ? "Объявлено эмбарго" : "Эмбарго снято");
    }
    return null;
  }
  if (w.tick - d.last[a] < 4) return "Следующее обращение через 2 секунды";
  if (!market && d.muted[b].includes(a)) return "Игрок закрыл входящие";
  if (c.action === "message") {
    if (
      !Number.isInteger(c.phrase) ||
      !dispatches[c.phrase] ||
      !Number.isInteger(c.area) ||
      (c.area !== -1 && !w.areas[c.area])
    )
      return "Неизвестная депеша";
    notify(w, a, b, dispatches[c.phrase], c.area);
    notify(w, b, a, "Вы → " + dispatches[c.phrase], c.area);
  } else if (c.action === "gift") {
    if (banned(w, a, b)) return "Действует эмбарго";
    if (c.give !== "mat" && c.give !== "fuel") return "Неизвестный груз";
    const n = c.give === "mat" ? 8 : 3;
    if (!transfer(g, w.generals[b], c.give, n)) return "Не хватает товара или места";
    report(w, a, b, "Поставка · " + (c.give === "mat" ? "8 материалов" : "3 топлива"));
  } else if (c.action === "offer") {
    if (typeof c.topic !== "string" || !Object.hasOwn(pactNames, c.topic)) return "Неизвестный договор";
    if (c.give !== undefined && c.give !== "mat" && c.give !== "fuel") return "Укажите товар";
    if (c.targets !== undefined && (!Array.isArray(c.targets) || c.targets.length > 3)) return "Слишком много целей";
    if (c.area !== undefined && (!Number.isInteger(c.area) || (c.area !== -1 && !w.areas[c.area])))
      return "Неверный участок";
    const terms: Terms = {
      kind: c.topic,
      targets: ["coalition", "boycott", "bounty"].includes(c.topic) ? [...new Set(c.targets ?? [])] : [],
      price: d.price,
      area: c.topic === "bounty" ? (c.area ?? -1) : -1,
      give: c.give ?? "mat",
    };
    if (!market) {
      const error = allowed(w, a, b, terms);
      if (error) return error;
    }
    if (
      d.offers.filter((o) => o.from === a).length >= 6 ||
      d.offers.some((o) => o.from === a && o.to === b && o.kind === terms.kind)
    )
      return "Сначала дождитесь ответа";
    if (terms.kind === "bounty" && g.mat < 12) return "Нужны 12 материалов";
    d.offers.push({ ...terms, id: ++d.seq, from: a, to: b, end: w.tick + 90 });
  } else return "Неизвестное действие";
  d.last[a] = w.tick;
  return null;
}

// Open listings settle through the same inventory and embargo checks as direct trades.
function marketTick(w: Front, available: (id: number) => boolean) {
  const d = w.diplomacy;
  const traders = w.generals.filter((g) => available(g.id) && !g.respawn);
  if (!traders.length) return;
  const book = d.offers.filter((o) => o.to === -1 && o.end > w.tick);
  for (const o of book) {
    // Allow people ten seconds to take a human listing first.
    if (available(o.from) || w.tick < o.end - 70) continue;
    const k = tradeAmounts(o.give, o.price);
    for (const g of traders) {
      if (g[k.receive] < k.take + (k.receive === "mat" ? 6 : 1) || banned(w, o.from, g.id)) continue;
      if (!accept(w, o, g.id)) break;
    }
  }
  if (w.tick % 40 !== 6 || book.filter((o) => available(o.from)).length >= 3) return;
  const offset = Math.floor(w.tick / 40);
  for (let i = 0; i < traders.length; i++) {
    const g = traders[(i + offset) % traders.length];
    const give = g.fuel >= 4 && (offset % 2 === 0 || g.mat < d.price + 6) ? "fuel" : "mat";
    const k = tradeAmounts(give, d.price);
    if (g[give] < k.give || g[k.receive] + k.take > storageLimit(g)[k.receive]) continue;
    if (!negotiate(w, g, { kind: "diplomacy", action: "offer", topic: "trade", to: -1, give })) break;
  }
}
export function diplomacyTick(w: Front, bots: ReadonlySet<number>, reserved?: { has(id: number): boolean }) {
  const d = w.diplomacy;
  if (w.mode === "world" && w.tick % 4 === 2) marketTick(w, (id) => bots.has(id) && !reserved?.has(id));
  for (const o of d.offers.slice()) {
    if (w.tick >= o.end) {
      d.offers = d.offers.filter((x) => x !== o);
      notify(w, o.to, o.from, "Истекло · " + pactNames[o.kind]);
      continue;
    }
    if (o.to < 0 || !bots.has(o.to) || reserved?.has(o.to) || w.tick < o.end - 84) continue;
    const refuse =
      d.reputation[o.from] < -3 || o.kind === "protection" || (o.kind === "alliance" && allies(w, o.to) >= 3);
    if (refuse || accept(w, o, o.to)) {
      d.offers = d.offers.filter((x) => x !== o);
      notify(w, o.to, o.from, "Отклонено · " + pactNames[o.kind]);
    }
  }
  for (const p of d.pacts.slice()) {
    const a = w.generals[p.a],
      b = w.generals[p.b];
    if (p.kind === "bounty" && w.areas[p.area].owner === p.b) {
      b.mat = Math.min(storageLimit(b).mat, b.mat + 12);
      d.reputation[p.b] += 2;
      closePact(w, p, "Выполнено");
      continue;
    }
    if (w.tick >= p.end) {
      closePact(w, p, "Срок истёк");
      continue;
    }
    if (["supply", "protection", "bounty"].includes(p.kind) && banned(w, p.a, p.b)) {
      closePact(w, p, "Эмбарго");
      continue;
    }
    if (w.tick >= p.next && (p.kind === "supply" || p.kind === "protection")) {
      p.next += 40;
      const ok = p.kind === "supply" ? swap(w, a, b, p) : !a.respawn && !b.respawn && transfer(a, b, "mat", 4);
      report(w, a.id, b.id, ok ? "Поставка выполнена" : "Поставка пропущена · склад или запасы");
    }
  }
  // Unclaimed states occasionally offer a real exchange to a human neighbour.
  if (w.mode === "world" && w.tick % 120 === 50) {
    for (const g of w.generals) {
      if (bots.has(g.id) || d.offers.some((o) => o.to === g.id)) continue;
      const home = w.areas[g.home];
      const near = w.generals.filter(
        (p) => bots.has(p.id) && !reserved?.has(p.id) && !d.muted[g.id].includes(p.id) && !banned(w, p.id, g.id),
      );
      const dist = (i: number) => Math.hypot(w.areas[i].x - home.x, w.areas[i].y - home.y);
      const trader = near.sort((a, b) => dist(a.home) - dist(b.home))[
        Math.floor(w.tick / 120) % Math.min(3, near.length)
      ];
      if (trader && !trader.respawn)
        negotiate(w, trader, {
          kind: "diplomacy",
          action: "offer",
          topic: w.tick === 50 ? "truce" : trader.fuel >= 3 ? "trade" : "intel",
          to: g.id,
          give: "fuel",
        });
    }
  }
}
export function diplomacyView(w: Front, id: number) {
  const d = w.diplomacy;
  return {
    price: d.price,
    reputation: d.reputation,
    muted: d.muted[id],
    embargo: d.embargo[id],
    blocked: w.generals.filter((g) => banned(w, id, g.id)).map((g) => g.id),
    offers: d.offers.filter(
      (o) => o.from === id || o.to === id || (o.to === -1 && !banned(w, o.from, id) && !d.muted[id].includes(o.from)),
    ),
    notes: d.notes.filter((n) => n.to === id).slice(-12),
    pacts: d.pacts.filter((p) => otherParty(p, id) >= 0),
    allies: w.generals.filter((g) => has(w, id, g.id, ["alliance"])).map((g) => g.id),
    peaceful: w.generals.filter((g) => friendly(w, id, g.id)).map((g) => g.id),
  };
}
export function objective(w: Front, id: number) {
  for (const p of w.diplomacy.pacts) {
    const ally = otherParty(p, id);
    if (ally < 0) continue;
    if (p.kind === "bounty" && id === p.b) return w.areas[p.area];
    if (p.kind === "defense" || (p.kind === "protection" && p.b === id) || p.kind === "alliance") {
      const base = w.areas[w.generals[ally].home];
      if (
        w.board.units.some(
          (u) => !friendly(w, id, w.detail.get(u.id)!.seat) && Math.hypot(base.x - u.x, base.y - u.y) < 1200,
        )
      )
        return base;
    }
    if (p.kind === "coalition") {
      const home = w.areas[w.generals[id].home];
      const dist = (d: typeof home) => Math.hypot(d.x - home.x, d.y - home.y);
      return w.areas
        .filter((d) => p.targets.includes(d.owner) && !friendly(w, id, d.owner))
        .sort((a, b) => dist(a) - dist(b))[0];
    }
  }
}
