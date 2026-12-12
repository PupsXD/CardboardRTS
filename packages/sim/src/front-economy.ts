import type { District, Front, General } from "./front.ts";

export const baseWorks = {
  plant: { name: "Электростанция", mat: 14, fuel: 0, ticks: 12, desc: "Даёт 6 энергии для промышленных построек." },
  depot: {
    name: "Склад",
    mat: 12,
    fuel: 0,
    ticks: 10,
    desc: "Запасы до 120 материалов и 60 топлива. Плюс 1 груз за рейс.",
  },
  barracks: {
    name: "Казармы",
    mat: 16,
    fuel: 2,
    ticks: 14,
    desc: "Армия до 24 бойцов. Вдвое быстрее подготовка пополнений.",
  },
  market: {
    name: "Биржа",
    mat: 22,
    fuel: 4,
    ticks: 18,
    desc: "Нужны склад и электростанция. Открывает контракты, потребляет 2 энергии.",
  },
};
export type Module = keyof typeof baseWorks;
export const shipping = {
  name: "Контракт",
  mat: 18,
  fuel: 6,
  ticks: 50,
  desc: "Доставьте материалы и топливо на биржу. Отгрузка занимает 25 с.",
};
export const expedition = { mat: 12, ticks: 14 };
export const draw = { extractor: 1, fort: 0, factory: 2, airfield: 2, road: 0 };
export const level = (g: General) => (g.modules.includes("market") ? 3 : g.modules.length ? 2 : 1);
export const storageLimit = (g: General) =>
  g.modules.includes("depot") ? { mat: 120, fuel: 60 } : { mat: 60, fuel: 20 };
export const troopLimit = (g: General) => (g.modules.includes("barracks") ? 24 : 16);
export const orderGoal = (w: Front) =>
  w.mode === "world" ? Math.max(5, Math.round(w.duration / 120)) : (4 * w.generals.length) / w.scores.length;
export const roadCrew = { mat: 4, ticks: 8 };
export const surveyCost = (d: District) => (d.resource ? expedition : roadCrew);
export function supplyPower(w: Front) {
  for (const g of w.generals) {
    g.power = g.respawn ? 0 : g.modules.includes("plant") ? 8 : 2;
    g.load = !g.respawn && g.modules.includes("market") ? 2 : 0;
  }
  // Deposits have priority when capturing a factory would otherwise cut the fuel supply.
  for (const industry of [false, true])
    for (const d of w.areas) {
      if (industry !== Boolean(d.building && d.building !== "extractor")) continue;
      const g = w.generals[d.owner];
      d.active = d.connected && !!g && !g.respawn;
      if (!d.active || !d.building) continue;
      const cost = draw[d.building];
      if (g.load + cost > g.power) d.active = false;
      else g.load += cost;
    }
}
export function develop(w: Front, g: General, job: Module | "contract"): string | null {
  if (job === "contract") {
    if (!g.modules.includes("market")) return "Постройте биржу";
    if (g.shipment) return "Идёт отгрузка";
    if (g.mat < shipping.mat || g.fuel < shipping.fuel) return "Для контракта нужно 18 материалов и 6 топлива";
    g.mat -= shipping.mat;
    g.fuel -= shipping.fuel;
    g.shipment = shipping.ticks;
    return null;
  }
  if (typeof job !== "string" || !Object.hasOwn(baseWorks, job)) return "Неизвестная постройка";
  if (g.project) return "Строители заняты";
  if (g.modules.includes(job)) return "Уже построено";
  if (job === "market" && !(g.modules.includes("plant") && g.modules.includes("depot")))
    return "Бирже нужны склад и электростанция";
  const cost = baseWorks[job];
  if (g.mat < cost.mat || g.fuel < cost.fuel) return "Не хватает ресурсов";
  g.mat -= cost.mat;
  g.fuel -= cost.fuel;
  g.project = { job, left: cost.ticks };
  return null;
}
export function canSettle(areas: District[], n: number, team: number[], who: number, d: District) {
  if (d.star || d.home >= 0 || d.owner >= 0 || d.survey >= 0 || d.contender >= 0) return false;
  return [d.id - 1, d.id + 1, d.id - n, d.id + n].some((i) => {
    const a = areas[i];
    return (
      a?.connected &&
      team[a.owner] === team[who] &&
      Math.abs((i % n) - (d.id % n)) + Math.abs(Math.floor(i / n) - Math.floor(d.id / n)) === 1
    );
  });
}
export function settle(w: Front, g: General, id: number): string | null {
  const d = Number.isInteger(id) ? w.areas[id] : null;
  if (g.expedition) return "Экспедиция в пути";
  if (
    !d ||
    !canSettle(
      w.areas,
      w.n,
      w.generals.map((p) => p.team),
      g.id,
      d,
    )
  )
    return "Выберите свободную землю у союзной границы";
  const cost = surveyCost(d);
  if (d.resource && g.load >= g.power) return "Для добытчика нужна энергия";
  if (g.mat < cost.mat) return "Не хватает материалов на экспедицию";
  g.mat -= cost.mat;
  g.expedition = { area: id, left: cost.ticks };
  d.survey = g.id;
  return null;
}

export function production(w: Front, pave: (w: Front, d: District) => void) {
  const teams = w.generals.map((p) => p.team);
  for (const g of w.generals) {
    if (g.respawn) continue;
    if (g.project && --g.project.left <= 0) {
      g.modules.push(g.project.job);
      g.project = null;
    }
    const ex = g.expedition;
    if (ex) {
      const d = w.areas[ex.area];
      const stillValid = canSettle(w.areas, w.n, teams, g.id, { ...d, survey: -1 });
      if (!stillValid || --ex.left <= 0) {
        if (stillValid) {
          d.owner = g.id;
          if (d.resource) {
            d.building = "extractor";
            g.founded++;
          } else pave(w, d);
        } else g.mat += surveyCost(d).mat;
        d.survey = -1;
        g.expedition = null;
      }
    }
    if (g.shipment && --g.shipment === 0) {
      w.exports[g.team]++;
      g.contracts++;
      w.scores[g.team] += 100;
    }
  }
  const done = w.exports.map((n, i) => (n >= orderGoal(w) ? i : -1)).filter((i) => i >= 0);
  if (done.length) {
    w.winner = done.length === 1 ? done[0] : -1;
    w.reason = "trade";
  }
}
