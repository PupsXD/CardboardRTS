import { SECTOR, baseWorks, canSettle, surveyCost, level, shipping, storageLimit, type Module } from "@cardboard/sim";
import { ICO } from "../strategy/icons";
import type { Field } from "./field";

const sec = (ticks: number) => Math.ceil(ticks / 2) + " с";
export function baseActions(f: Field) {
  const me = f.v.me;
  const items = { ...baseWorks, contract: shipping };
  return Object.entries(items)
    .map(([id, k]) => {
      const done = me.modules.includes(id as Module);
      const needs =
        id === "market"
          ? !me.modules.includes("plant")
            ? "Нужна ЭС"
            : !me.modules.includes("depot")
              ? "Нужен склад"
              : null
          : id === "contract" && !me.modules.includes("market")
            ? "Нужна биржа"
            : null;
      const time = id === "contract" ? me.shipment : me.project?.job === id ? me.project.left : 0;
      const disabled =
        done ||
        needs ||
        !!time ||
        (id !== "contract" && me.project) ||
        me.respawn ||
        me.mat < k.mat ||
        me.fuel < k.fuel;
      const label = done
        ? "✓ Готово"
        : time
          ? sec(time)
          : needs
            ? needs
            : `${ICO.materials} ${k.mat} ${k.fuel ? ICO.fuel + " " + k.fuel : ""}`;
      const benefit = {
        plant: "+6 энергии",
        depot: "+1 груз · запас ×2",
        barracks: "24 бойца · найм ×2",
        market: "Торговля · −2 ⚡",
        contract: "+100 очков",
      }[id];
      return `<button data-what="${id}" class="${done ? "built" : time ? "ongoing" : ""}" title="${k.desc} Цена · ${k.mat} мат. и ${k.fuel} топлива." ${disabled ? "disabled" : ""}>${id === "plant" ? "Электро­станция" : k.name}<small>${label}</small><em>${benefit}</em></button>`;
    })
    .join("");
}
export function available(f: Field) {
  const me = f.v.me,
    base = f.areas[me.home];
  const teams = f.roster.map((p) => p.team);
  const dist = (i: number) => Math.hypot(f.areas[i].x - base.x, f.areas[i].y - base.y);
  return f.areas
    .filter((d) => canSettle(f.areas, f.n, teams, me.id, d))
    .sort((a, b) => dist(a.id) - dist(b.id) || a.id - b.id);
}
export function report(f: Field) {
  const v = f.v,
    g = v.me,
    base = f.areas[g.home],
    cap = storageLimit(g);
  const mines = f.areas.filter((d) => d.owner === g.id && d.building === "extractor");
  const own = mines.filter((d) => d.active);
  const frontier = available(f);
  const choices = frontier.filter((d) => d.resource);
  const selected = frontier.find((d) => d.id === f.inspect);
  const fuel = mines.some((d) => d.resource === "fuel");
  const ore = mines.some((d) => d.resource === "materials");
  const sought = !fuel ? "fuel" : !ore ? "materials" : null;
  const target =
    selected ??
    choices.find((d) => sought === "fuel" && d.reserves === 5 && Math.hypot(d.x - base.x, d.y - base.y) === SECTOR) ??
    choices.find((d) => d.resource === sought) ??
    choices.find((d) => d.rich) ??
    choices[0];
  f.surveyTarget = g.expedition?.area ?? target?.id ?? -1;
  const powerNeeded = target?.resource && g.load >= g.power;
  const locked = powerNeeded || !target || g.mat < surveyCost(target).mat || g.respawn;
  const lost = mines.length - own.length;
  const msg = g.project
    ? baseWorks[g.project.job].name + " · " + sec(g.project.left)
    : g.shipment
      ? "Отгрузка · " + sec(g.shipment)
      : g.expedition
        ? "Экспедиция в пути"
        : !fuel
          ? "Нужна добыча топлива"
          : !ore
            ? "Нужны стройматериалы"
            : !g.modules.includes("plant")
              ? "Расширьте энергосеть"
              : !g.modules.includes("depot")
                ? "Увеличьте склад"
                : !g.modules.includes("market")
                  ? "Откройте торговлю"
                  : "Биржа открыта";
  const places = mines
    .map(
      (d) =>
        `<button class="${!d.active || d.pressure ? "halted" : ""}" data-locate="${d.id}" title="${!d.connected ? "Нет связи со штабом" : !d.active ? "Не хватает энергии" : d.pressure ? "Атака" : "Показать месторождение"}">${!d.active || d.pressure ? "!" : ""}${d.resource === "fuel" ? ICO.fuel : ICO.materials} ${d.reserves < 0 ? "∞" : d.reserves}${d.rich ? " ×2" : ""}</button>`,
    )
    .join("");
  const finds = v.discoveries
    .map((i) => f.areas[i])
    .filter((d) => d.resource && !d.building)
    .sort((a, b) => Math.hypot(a.x - base.x, a.y - base.y) - Math.hypot(b.x - base.x, b.y - base.y));
  const nearest = finds[(finds.findIndex((d) => d.id === f.inspect) + 1) % Math.max(1, finds.length)];
  const price = target
    ? `${target.resource === "fuel" ? "топливо" : target.resource ? "материалы" : "тракт"}${target.rich ? "&nbsp;×2" : ""} ${ICO.materials} ${surveyCost(target).mat}`
    : "";
  return `<header>База ${["", "I", "II", "III"][level(g)]}<b>${ICO.energy} ${g.load}/${g.power}</b></header>
   <div class="store">${ICO.materials} ${g.mat}/${cap.mat} &nbsp; ${ICO.fuel} ${g.fuel}/${cap.fuel}</div>
   <div class="job">${msg}</div>
   ${g.project ? `<progress value="${baseWorks[g.project.job].ticks - g.project.left}" max="${baseWorks[g.project.job].ticks}"></progress>` : ""}
   <div class="mines">Рейсов осталось</div><div class="sites">${places || "Нет добычи"}</div>
   ${lost ? `<strong>Нет связи или энергии · ${lost}</strong>` : own.some((d) => d.pressure) ? "<strong>Добытчик под атакой</strong>" : ""}
   ${
     g.expedition
       ? `<button data-locate="${g.expedition.area}">Стройка · ${sec(g.expedition.left)}</button>`
       : target
         ? `<button id="survey" data-id="${target.id}" ${locked ? "disabled" : ""}>${powerNeeded ? (g.modules.includes("plant") ? "Нет свободной энергии" : "Нужна электростанция") : (target.resource ? "Освоить " : "Проложить ") + price}</button>`
         : "<small>Выберите соседнее поле для тракта</small>"
   }
   ${nearest ? `<button class="find" data-locate="${nearest.id}" title="Показать следующую залежь на карте">Новые залежи · ${finds.length} ${nearest.resource === "fuel" ? ICO.fuel : ICO.materials} →</button>` : ""}
   <div class="exports">${f.map?.mode === "world" ? "Мои контракты" : "Контракты союза"} &nbsp; <b>${v.exports[g.team]} / ${v.goal}</b></div>`;
}
