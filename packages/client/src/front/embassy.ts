import { dispatches, otherParty, pactNames, tradeAmounts, TINT } from "@cardboard/sim";
import type { DiplomaticOrder, Offer, Pact, Proposal, Resource } from "@cardboard/sim";
import type { Field } from "./field";
import "./embassy.css";
const descriptions: Record<Proposal, string> = {
  alliance: "Бессрочный мир, обзор и транзит. До пяти союзников. Победа личная.",
  truce: "60 с без боёв и захватов друг у друга.",
  defense: "120 с мира и обзора. Бот придёт на защиту штаба.",
  passage: "120 с мира. Сборщики смогут проезжать через земли друг друга.",
  intel: "90 с взаимного обзора. Боевые действия остаются возможными.",
  protection: "Вы платите 4 материала каждые 20 с за мир, защиту, транзит и обзор на 2 минуты.",
  peace: "Вы платите 12 материалов за 120 с мира.",
  trade: "Одновременный обмен при принятии.",
  supply: "Обмен сразу и ещё трижды через 20 с по той же цене. При дефиците рейс пропускается.",
  coalition: "90 с мира и общего обзора. Бот направит отряды против выбранных соперников.",
  boycott: "Оба прекращают обмен и поставки указанным странам на 90 с.",
  bounty:
    "Вы резервируете 12 материалов за захват выбранного участка за 90 с. Если заказ не выполнен, резерв возвращается в пределах склада.",
};
const status: Record<string, string> = {
  player: "в игре",
  bot: "бот",
  delegate: "автопилот",
  idle: "отошёл",
  offline: "нет связи",
};
const amount = (r: Resource, n: number) => n + (r === "mat" ? " мат." : " топл.");
const player = (f: Field, id: number) =>
  id < 0 ? "Рынок" : f.roster[id].name + (f.roster[id].control === "bot" ? "" : " · №" + (id + 1));
const sec = (f: Field, end: number) => Math.max(0, Math.ceil((end - f.v.tick) / 2)) + " с";
const button = (act: string, text: string, val = "", css = "") =>
  `<button data-act="${act}" data-val="${val}" class="${css}">${text}</button>`;
const dot = (f: Field, id: number) => `<i style="background:${TINT[f.roster[id].team]}"></i>`;
function summary(f: Field, o: Offer | Pact) {
  const k = tradeAmounts(o.give, o.price);
  const targets = o.targets.map((id) => player(f, id)).join(", ");
  const bilateral = o.kind === "trade" || o.kind === "supply";
  const sender = "from" in o ? o.from : o.a;
  const me = f.v.me.id;
  const first = amount(o.give, k.give),
    second = amount(k.receive, k.take);
  const details = bilateral
    ? `Отдаёте ${me === sender ? first : second} · получаете ${me === sender ? second : first}. ${descriptions[o.kind]}`
    : o.kind === "protection"
      ? `${player(f, sender)} платит по 4 мат. каждые 20 с за защиту и транзит на 2 мин.`
      : o.kind === "peace"
        ? `${player(f, sender)} платит 12 мат. за 120 с мира.`
        : o.kind === "bounty"
          ? `${player(f, sender)} платит 12 мат. за захват участка №${o.area + 1} за 90 с.`
          : descriptions[o.kind];
  return `<b>${pactNames[o.kind]}${targets ? " · " + targets : ""}</b><p>${details}</p>`;
}
export class Embassy {
  root: HTMLElement;
  tab = "contact";
  partner = -1;
  targets: number[] = [];
  topic: Proposal = "truce";
  give: Resource = "mat";
  area = -1;
  seen = 0;
  prompted = 0;
  private sent: (order: DiplomaticOrder) => void;
  private current?: Field;
  private signature = "";
  private picking = false;
  constructor(root: HTMLElement, send: (order: DiplomaticOrder) => void) {
    this.root = root;
    this.sent = send;
    root.onclick = (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (b && this.current) this.action(this.current, b.dataset.act!, b.dataset.val ?? "");
    };
    root.onchange = (e) => {
      const v = e.target as HTMLSelectElement;
      if (v.id === "partner") {
        this.partner = Number(v.value);
        this.targets = [];
        this.tab = "contact";
      }
      if (v.id === "article") {
        this.topic = v.value as Proposal;
        this.targets = [];
      }
      if (v.id === "commodity") this.give = v.value as Resource;
      if (v.id === "target" && v.value !== "") {
        this.targets.push(Number(v.value));
        this.area = -1;
      }
      if (this.current) this.draw(this.current);
    };
  }
  get opened() {
    return !this.root.hidden;
  }
  close() {
    this.root.hidden = true;
    this.picking = false;
  }
  reset() {
    this.close();
    this.tab = "contact";
    this.partner = -1;
    this.area = -1;
    this.targets = [];
    this.seen = 0;
    this.prompted = 0;
    this.signature = "";
    this.topic = "truce";
  }
  open(f: Field, id = -1) {
    if (id >= 0 && id !== f.v.me.id) {
      this.partner = id;
      this.tab = "contact";
      this.targets = [];
    } else if (this.unread(f)) this.tab = "inbox";
    if (this.partner < 0) this.partner = this.neighbours(f)[0];
    this.picking = false;
    this.root.hidden = false;
    this.draw(f);
  }
  private neighbours(f: Field) {
    const h = f.areas[f.v.me.home],
      dist = (i: number) => Math.hypot(f.areas[f.roster[i].home].x - h.x, f.areas[f.roster[i].home].y - h.y);
    return f.roster
      .map((p, i) => i)
      .filter((i) => i !== f.v.me.id)
      .sort((a, b) => Number(f.roster[a].bot) - Number(f.roster[b].bot) || dist(a) - dist(b));
  }
  unread(f: Field) {
    const d = f.v.diplomacy;
    return (
      d.notes.filter((n) => n.id > this.seen).length +
      d.offers.filter((o) => o.to === f.v.me.id && o.id > this.seen).length
    );
  }
  update(f: Field) {
    this.current = f;
    if (f.v.winner !== null) {
      this.close();
      return;
    }
    const d = f.v.diplomacy;
    const key = JSON.stringify([
      this.tab,
      d.offers.map((o) => o.id),
      d.notes.at(-1)?.id,
      d.price,
      d.pacts.map((p) => p.id),
      d.blocked,
      d.muted,
      d.embargo,
      f.roster.map((p) => p.control + p.name),
    ]);
    if (this.opened && this.signature !== key) {
      this.signature = key;
      this.draw(f);
    } else if (this.opened)
      for (const e of this.root.querySelectorAll<HTMLElement>("[data-end]"))
        e.textContent = sec(f, Number(e.dataset.end));
  }
  pick(f: Field, i: number) {
    const target = f.areas[i].owner;
    if (this.picking) {
      if (
        this.topic === "bounty" &&
        (target < 0 || target === this.partner || f.roster[target].team === f.team || f.areas[i].home >= 0)
      )
        return false;
      this.area = i;
      if (this.topic === "bounty") this.targets = [target];
      this.picking = false;
      this.root.hidden = false;
      this.draw(f);
      return true;
    }
    if (target < 0 || target === f.v.me.id) return false;
    this.area = i;
    this.open(f, target);
    return true;
  }
  get awaiting() {
    return this.picking;
  }
  private action(f: Field, act: string, val: string) {
    const to = this.partner,
      n = Number(val),
      kind = "diplomacy" as const,
      d = f.v.diplomacy;
    const send = this.sent;
    if (act === "close") {
      this.close();
      return;
    }
    if (act === "page") this.tab = val;
    if (act === "contact") {
      this.open(f, n);
      return;
    }
    if (act === "go") {
      f.focus(n);
      this.close();
      return;
    }
    if (act === "mark") {
      this.picking = true;
      this.root.hidden = true;
      return;
    }
    if (act === "clear") {
      this.area = -1;
      this.targets = [];
    }
    if (act === "remove") this.targets = this.targets.filter((t) => t !== n);
    if (act === "message") send({ kind, action: "message", to, phrase: n, area: this.area });
    if (act === "offer" || act === "market") {
      send({
        kind,
        action: "offer",
        topic: act === "market" ? "trade" : this.topic,
        to: act === "market" ? -1 : to,
        targets: this.targets,
        give: this.give,
        area: this.area,
      });
    }
    if (act === "gift") send({ kind, action: "gift", to, give: val as Resource });
    if (act === "mute" || act === "embargo")
      send({ kind, action: act, to, enabled: !(act === "mute" ? d.muted : d.embargo).includes(to) });
    if (act === "cancel" || act === "withdraw") send({ kind, action: act, id: n });
    if (act === "yes" || act === "no") send({ kind, action: "reply", id: n, accept: act === "yes" });
    this.draw(f);
  }
  private draw(f: Field) {
    const { me, diplomacy: d } = f.v,
      id = me.id,
      to = this.partner;
    const free = f.map.mode === "private" || f.map.mode === "world";
    const near = this.neighbours(f);
    const areaButton = (a: number) => (a >= 0 ? button("go", "Участок " + (a + 1), String(a)) : "");
    const option = (i: number, sel = false) =>
      `<option value="${i}" ${sel ? "selected" : ""}>${player(f, i)} · ${status[f.roster[i].control ?? "bot"]}</option>`;
    const incoming = d.offers.filter((o) => o.to === id),
      outgoing = d.offers.filter((o) => o.from === id && o.to !== -1);

    const commodity = `<select id="commodity" aria-label="Направление обмена"><option value="mat" ${this.give === "mat" ? "selected" : ""}>Отдать ${d.price} мат. за 3 топлива</option><option value="fuel" ${this.give === "fuel" ? "selected" : ""}>Отдать 3 топлива за ${d.price} мат.</option></select>`;
    const timer = (end: number) => `<time data-end="${end}">${sec(f, end)}</time>`;
    const offer = (o: Offer) =>
      `<article>${timer(o.end)}<strong>${o.from === id ? "Кому · " + player(f, o.to) : "От · " + player(f, o.from)}</strong>${summary(f, o)}<div>${areaButton(o.area)}${o.from === id ? button("withdraw", "Отозвать", String(o.id)) : button("yes", "Принять", String(o.id), "brass") + (o.to !== -1 ? button("no", "Отклонить", String(o.id)) : "")}</div></article>`;
    let content = "";
    if (this.tab === "contact") {
      const state = d.allies.includes(to) ? "Союзник" : d.peaceful.includes(to) ? "Мир" : "Соперник";
      const topics = (Object.keys(pactNames) as Proposal[]).filter(
        (k) => free || ["trade", "supply", "boycott"].includes(k),
      );
      if (!topics.includes(this.topic)) this.topic = "trade";
      const selection = this.topic === "coalition" || this.topic === "boycott";
      const targetList = near.filter(
        (i) => !this.targets.includes(i) && f.roster[i].team !== f.team && f.roster[i].team !== f.roster[to].team,
      );
      content = `<section class="country">${dot(f, to)}<select id="partner" aria-label="Командир">${near.map((i) => option(i, i === to)).join("")}</select>${button("go", "На карте", String(f.roster[to].home))}</section>
    <p>${state} · Репутация ${d.reputation[to]} ${d.blocked.includes(to) ? " · ТОРГОВЛЯ ЗАКРЫТА" : ""}</p>
    <article><strong>Условия договора</strong>
    <select id="article" aria-label="Вид договора">${topics.map((k) => `<option value="${k}" ${this.topic === k ? "selected" : ""}>${pactNames[k]}</option>`).join("")}</select>
    <p>${descriptions[this.topic]}</p>
    ${selection ? `<div>${this.targets.map((i) => button("remove", player(f, i) + " ×", String(i))).join("")}</div>${this.targets.length < 3 ? `<select id="target" aria-label="Цель"><option value="">Добавить цель · до 3</option>${targetList.map((i) => option(i)).join("")}</select>` : ""}` : ""}
    ${this.topic === "bounty" ? button("mark", this.targets.length ? "Цель · участок " + (this.area + 1) : "Указать чужой участок") : ""}
    ${this.topic === "trade" || this.topic === "supply" ? commodity : ""}
    <div>${button("offer", "Предложить", "", "brass")}${button("embargo", d.embargo.includes(to) ? "Снять эмбарго" : "Эмбарго")}</div></article>
    <article><strong>Передать безвозмездно</strong><div>${button("gift", "8 материалов", "mat")}${button("gift", "3 топлива", "fuel")}</div></article>
    <article><strong>Депеша</strong><div>${button("mark", this.area < 0 ? "Добавить метку" : "Метка · участок " + (this.area + 1))}${this.area < 0 ? "" : button("clear", "Снять")}${button("mute", d.muted.includes(to) ? "Разрешить" : "Заглушить")}</div>
    <div class="phrases">${dispatches.map((m, i) => button("message", m, String(i))).join("")}</div></article>`;
    }
    if (this.tab === "inbox") {
      this.seen = Math.max(0, ...d.notes.map((n) => n.id), ...incoming.map((o) => o.id), this.seen);
      content =
        incoming.map(offer).join("") +
          outgoing.map(offer).join("") +
          d.notes
            .slice()
            .reverse()
            .map(
              (n) =>
                `<article><strong>${player(f, n.from)}</strong>${n.text}<div>${areaButton(n.area)}${n.from < 0 ? "" : button("contact", "Связаться", String(n.from))}</div></article>`,
            )
            .join("") || "<p>Здесь появятся предложения, ответы и депеши.</p>";
    }
    if (this.tab === "market") {
      content =
        `<article><strong>Биржевой курс · 3 топлива за ${d.price} мат.</strong><p>Курс меняется после сделок. Ваша цена фиксируется на 45 секунд. Сделка состоится, когда найдётся покупатель.</p>${commodity}<div>${button("market", "Разместить заявку", "", "brass")}</div></article>` +
        (d.offers
          .filter((o) => o.to < 0)
          .map(offer)
          .join("") || "<p>Пока нет открытых заявок.</p>");
    }
    if (this.tab === "treaties") {
      content =
        `<p>Ваша репутация · ${d.reputation[id]}. Досрочный разрыв договора стоит 2 репутации. После разрыва длительного мира остаётся до 10 секунд на отход.</p>` +
        d.embargo
          .map((i) => `<article>Эмбарго · ${player(f, i)} ${button("contact", "Открыть", String(i))}</article>`)
          .join("") +
        d.pacts
          .map((p) => {
            const i = otherParty(p, id);
            return `<article>${p.kind === "alliance" ? "" : timer(p.end)}<strong>${player(f, i)}</strong>${p.price === -1 ? "Время на отход" : summary(f, p)}
         <div>${button("contact", "Связаться", String(i))}${areaButton(p.area)}${p.price === -1 ? "" : button("cancel", p.kind === "boycott" ? "Завершить" : "Разорвать · −2", String(p.id))}</div></article>`;
          })
          .join("");
      if (!d.pacts.length && !d.embargo.length) content += "<p>Действующих соглашений пока нет.</p>";
    }
    const scroll = this.root.querySelector(".dispatches")?.scrollTop ?? 0;
    this.root.innerHTML = `<header><h2>Дипломатия</h2>${button("close", "Закрыть")}</header>
    <nav>${[
      ["contact", "Связь"],
      ["inbox", "Почта" + (incoming.length ? " · " + incoming.length : "")],
      ["market", "Рынок"],
      ["treaties", "Договоры"],
    ]
      .map(([v, t]) => button("page", t, v, this.tab === v ? "on" : ""))
      .join("")}</nav>
    <div class="dispatches">${content}</div>`;
    if (this.root.dataset.tab === this.tab) this.root.querySelector(".dispatches")!.scrollTop = scroll;
    this.root.dataset.tab = this.tab;
  }
}
