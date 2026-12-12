import {
  FLAGS,
  HOLD,
  troopLimit,
  storageLimit,
  level,
  draw,
  type Module,
  STEP_MS,
  SURVEY_PERIOD,
  TINT,
  kit,
  works,
  support,
} from "@cardboard/sim";
import type { Build, FrontMode, FrontOrder, FrontView, Point, Recruit, Support } from "@cardboard/sim";
import { Embassy } from "./embassy";
import { report, baseActions, available } from "./economy";
import { ICO } from "../strategy/icons";
import { Field, artReady, type Roster } from "./field";
import "./style.css";

interface Snapshot {
  mode: FrontMode;
  capacity: number;
  minutes: number;
  control?: string;
  idleLeft?: number;
  host: boolean;
  seq: number;
  group: { name: string; me: boolean; active: boolean }[];
  battle?: string;
  seed: number;
  roster: Roster;
  view?: FrontView;
}
type Session = { code: string; token: string };
const params = new URLSearchParams(location.search);
const site = params.has("site");
const root = site ? location.origin : location.protocol + "//" + location.hostname + ":4281";
const home = "?mode=front" + (site ? "&site=1" : "");
const classic = site ? "?site=1" : "?";
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const clock = (s: number) => Math.floor(s / 60) + ":" + String(Math.ceil(s % 60)).padStart(2, "0");
const escaped = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const code = (params.get("party") ?? "")
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, "")
  .slice(0, 6);
const storage = "crts.front." + root;
const session: Session | null = JSON.parse(sessionStorage.getItem(storage) ?? "null");
let active = session && (!code || session.code === code) ? session : null;
let seq = 0,
  snap: Snapshot,
  field: Field | undefined;
let tab: "base" | "army" | "train" | "build" | "support" = "base",
  stance: "advance" | "rush" = "advance",
  pin = false;
let radar = false;
const groups = new Map<string, number[]>();
let noticeTimer = 0,
  endShown = false,
  connected = true;
let focusAction: Build | null = null;
let nextCommand = Promise.resolve();
const names = { world: "Вольные земли", open: "Общий фронт", coop: "Вместе против ИИ", private: "Каждый за себя" };

document.body.className = "front";
document.body.innerHTML = `
  <main id="deck"></main>
  <section id="war" hidden>
    <header id="bar">
      <button id="options" title="Меню и составы" aria-label="Меню и составы">☰</button>
      <strong id="banner"></strong><span id="wallet"></span>
      <button id="diplomacy" aria-label="Дипломатия">✉ <span>Дипломатия</span></button>
      <button id="mission" title="Показать ближайшую незанятую союзом высоту"></button><b id="timer"></b>
      <button id="help" aria-label="Правила">?</button>
    </header>
    <div id="viewport">
      <canvas id="board" aria-label="Поле боя"></canvas>
      <aside id="economy"></aside><div id="score"></div><div id="guide"></div>
      <div id="navigator">
        <canvas id="mini" width="270" height="270" aria-label="Мини-карта"></canvas>
        <div><button id="zoomOut" aria-label="Отдалить">−</button><button id="hq">Штаб</button><button id="zoomIn" aria-label="Приблизить">+</button></div>
      </div>
      <div id="situation"></div>
    </div>
    <footer>
      <div id="selection"></div>
      <div id="page">
        <nav><button data-tab="base">${ICO.home} База</button><button data-tab="army">${ICO.units} Отряд</button><button data-tab="train">${ICO.haul} Пополнение</button><button data-tab="build">${ICO.build} Стройка</button><button data-tab="support">${ICO.research} Тыл</button></nav>
        <div id="tools"></div>
      </div>
    </footer>
  </section>
  <aside id="embassy" hidden></aside>
  <button id="retake" hidden></button>
  <div id="signal" role="status" hidden></div>
  <dialog id="modal"></dialog>`;

const embassy = new Embassy($("embassy"), command);
$("diplomacy").onclick = () => {
  if (embassy.opened) embassy.close();
  else embassy.open(field!);
};
let lastInput = -Infinity;
function control(mode: string) {
  if (!active || !snap?.battle || snap.view?.winner !== null) return;
  void api("control", { battle: snap.battle, mode })
    .then((r) => {
      if (mode !== "active") notify(r.control === "player" ? "Вы снова управляете страной" : "Управляет ИИ");
    })
    .catch((e) => {
      if (mode !== "active") notify(problem(e));
    });
}
$("retake").onclick = () => control("resume");
for (const event of ["pointerdown", "wheel", "keydown", "touchstart"])
  window.addEventListener(
    event,
    () => {
      if (!field || snap?.control !== "player" || performance.now() - lastInput < 6000) return;
      lastInput = performance.now();
      control("active");
    },
    { passive: true, capture: true },
  );
function notify(message: string) {
  $("signal").textContent = message;
  $("signal").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => ($("signal").hidden = true), 3200);
}
class ApiError extends Error {
  status = 0;
}
async function call(path: string, body?: object, token?: string) {
  const res = await fetch(root + "/api/front" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    signal: AbortSignal.timeout(6000),
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    const e = new ApiError(data.error?.message ?? "Ошибка сервера");
    e.status = res.status;
    throw e;
  }
  return data;
}
const api = (name: string, body?: object) => call("/" + active!.code + "/" + name, body, active!.token);
const problem = (e: unknown) => (e instanceof ApiError ? e.message : "Нет связи с сервером. Запустите Play-Front.cmd");
function frontPage(markup: string) {
  $("deck").innerHTML = `<article><div class="brand"><i>★</i> КАРТОННЫЕ АРМИИ</div>${markup}</article>
    <div class="tagline"><b>36</b> стран &nbsp; / &nbsp; <b>1</b> карта</div>`;
}
function menu(note = "") {
  frontPage(`<h1>Общий фронт</h1>
    <p class="lead">Построй базу, заключи союзы с соседями и возьми под контроль богатые земли. Побеждай торговлей или удержанием вершин.</p>
    <label for="nickname">Позывной</label>
    <input id="nickname" maxlength="16" placeholder="Капитан" autocomplete="off" value="${escaped(localStorage.getItem("front.nick") ?? "")}">
    <div class="row"><select id="format" aria-label="Формат партии">
        <option value="world">Вольные земли · 36</option>
        <option value="open">6 союзов по 6</option>
        <option value="private">Каждый за себя</option>
        <option value="coop">Вместе против ИИ</option>
      </select>
      <select id="tempo" aria-label="Лимит времени"><option value="5">5 мин</option><option value="8">8 мин</option><option value="12" selected>12 мин</option><option value="20">20 мин</option></select></div>
    <button id="quick" class="brass">Быстрый старт <span>→</span></button>
    <div id="network" role="status">Ищем открытые матчи…</div>
    <hr>
    <div id="tabs"><button id="createTab">Собрать друзей</button><button id="joinTab">По коду</button></div>
    <div id="createBox">
      <div class="row"><select id="count" aria-label="Размер группы">${[2, 3, 4, 5, 6].map((i) => `<option value="${i}">${i} мест${i < 5 ? "а" : ""}</option>`).join("")}</select>
      <button id="create">Создать группу</button></div>
    </div>
    <div id="joinBox"><div class="row"><input id="code" maxlength="6" placeholder="Код из 6 знаков" aria-label="Код" value="${code}"><button id="join">Войти</button></div></div>
    <p id="warn" role="alert"></p>
    <a class="back" href="${classic}">← Другие режимы</a>`);
  $("warn").textContent = note;
  const format = $<HTMLSelectElement>("format");
  format.onchange = () => {
    $<HTMLSelectElement>("tempo").value = format.value === "world" ? "12" : format.value === "open" ? "8" : "5";
    $("quick").innerHTML =
      (format.value === "open" || format.value === "world" ? "Быстрый старт" : "Сыграть с ИИ") + " <span>→</span>";
  };
  const choose = (join: boolean) => {
    $("quick").hidden = join;
    format.parentElement!.hidden = join;
    $("network").hidden = join;
    $("createBox").hidden = join;
    $("joinBox").hidden = !join;
    $("createTab").classList.toggle("on", !join);
    $("joinTab").classList.toggle("on", join);
  };
  choose(!!code);
  $("createTab").onclick = () => choose(false);
  $("joinTab").onclick = () => choose(true);
  let busy = false;
  async function enter(action: string) {
    if (busy) return;
    busy = true;
    const name = $<HTMLInputElement>("nickname").value;
    localStorage.setItem("front.nick", name);
    const id = $<HTMLInputElement>("code").value.toUpperCase().trim();
    const mode = $<HTMLSelectElement>("format").value;
    const capacity = Number($<HTMLSelectElement>("count").value);
    const minutes = Number($<HTMLSelectElement>("tempo").value);
    try {
      if (action === "join" && !/^[A-Z0-9]{6}$/.test(id)) {
        $("warn").textContent = "Введите шесть знаков кода";
        return;
      }
      active =
        action === "join"
          ? await call("/" + id + "/join", { name })
          : await call("", {
              mode,
              minutes,
              capacity: action === "quick" && ["world", "open"].includes(mode) ? 1 : capacity,
              name,
            });
      sessionStorage.setItem(storage, JSON.stringify(active));
      history.replaceState(null, "", home);
      if (action === "quick" && mode !== "world" && mode !== "open") await api("start", {});
      void refresh();
    } catch (e) {
      $("warn").textContent = problem(e);
    } finally {
      busy = false;
    }
  }
  for (const id of ["quick", "create", "join"]) $(id).onclick = () => void enter(id);
  $("code").onkeydown = (e) => {
    if (e.key === "Enter") void enter("join");
  };
  call("")
    .then((o) => {
      if ($("network"))
        $("network").textContent = o.active
          ? `В открытых боях сейчас ${o.online} чел. Остальные места займёт ИИ.`
          : "Начни с ботами. Другие игроки смогут подключиться по ходу партии.";
    })
    .catch(() => {
      if ($("network")) $("network").textContent = "Сервер недоступен. Запустите Play-Front.cmd";
    });
}

const invite = () => location.origin + location.pathname + home + "&party=" + active!.code;
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
async function copy() {
  try {
    await navigator.clipboard.writeText(invite());
    notify("Ссылка скопирована");
  } catch {
    window.prompt("Скопируйте ссылку", invite());
  }
}
async function leave() {
  if (!active) return;
  try {
    await api("leave", {});
  } catch {
    /* an expired session can always be closed */
  }
  sessionStorage.removeItem(storage);
  location.replace(home);
}
async function start() {
  try {
    await api("start", {});
  } catch (e) {
    notify(problem(e));
  }
}
function lobby(s: Snapshot) {
  if (!$("party")) {
    frontPage(`<h1>Сбор группы</h1><p class="lead">${names[s.mode]} · ${s.minutes} мин · ${s.capacity} мест</p>
      <div id="party">${active!.code}<button id="copy">Скопировать ссылку</button></div>
      ${loopback ? '<p class="local-note">Ссылка работает только на этом ПК. Для друзей в одной сети запустите Play-Front-LAN.cmd.</p>' : ""}
      <ul id="members"></ul>
      <p class="lead">${s.mode === "world" ? "Друзья начнут рядом с союзным договором. У всех свои базы и очки. Соберите группу до старта." : s.mode === "open" ? "Вся группа попадёт в один союз. Позовите друзей до старта." : "Свободные места займёт ИИ. Друг может заменить бота по коду и после старта."}</p>
      <button class="brass" id="deploy">Начать бой</button><button id="exit">Покинуть группу</button>`);
    $("copy").onclick = copy;
    $("exit").onclick = leave;
    $("deploy").onclick = start;
  }
  $("members").innerHTML = Array.from({ length: s.capacity }, (_, i) => {
    const a = s.group[i];
    return `<li>${i + 1} &nbsp; ${a ? escaped(a.name) + (a.me ? " · вы" : "") + (a.active ? "" : " · нет связи") : "Свободно"}</li>`;
  }).join("");
  $<HTMLButtonElement>("deploy").disabled = !s.host;
  $("deploy").textContent = s.host ? "Начать бой" : "Ждём командира";
}
async function refresh() {
  if (!active) return;
  try {
    const s: Snapshot = await api("state");
    if (!connected) notify("Подключение восстановлено");
    connected = true;
    seq = Math.max(seq, s.seq);
    if (!s.view) lobby(s);
    else if (!field || s.battle !== snap?.battle) {
      await artReady;
      $("deck").replaceChildren();
      $("deck").hidden = true;
      $("war").hidden = false;
      const f = (field = new Field($("board"), $("mini"), s.mode, s.capacity, s.seed, s.roster));
      f.update(s.view);
      f.focus(s.view.me.home);
      endShown = false;
      embassy.reset();
      lastInput = -Infinity;
      tab = "base";
      focusAction = null;
      pin = false;
      radar = false;
      stance = "advance";
      groups.clear();
      modal.close();
      for (const u of f.army) f.selected.add(u.id);
    } else {
      const before = field.v.me;
      const current = s.view.me;
      if (before.project && !current.project)
        notify(
          "Построено · " +
            { plant: "Электростанция", depot: "Склад", market: "Биржа", barracks: "Казармы" }[before.project.job],
        );
      if (before.expedition && !current.expedition)
        notify(
          current.founded > before.founded
            ? "Промысел открыт · сборщик выйдет в рейс"
            : s.view.control[before.expedition.area][0] === before.id && s.view.control[before.expedition.area][2]
              ? "Тракт готов · граница расширена"
              : "Участок оспорен · материалы возвращены",
        );
      if (current.contracts > before.contracts) notify("Контракт выполнен · +100 очков");
      if (before.received[1] === 0 && current.received[1] > 0)
        notify("Первая доставка топлива · +" + current.received[1]);
      if (
        s.view.control.some(
          (d, i) =>
            field!.areas[i].owner === before.id && field!.areas[i].building === "extractor" && d[0] !== before.id,
        )
      )
        notify("Потерян добытчик · проверьте снабжение базы");
      else if (s.view.control.some((d, i) => d[0] === before.id && d[6] === 0 && field!.areas[i].reserves > 0))
        notify("Залежь исчерпана · ищите новый участок");
      if (
        s.view.discoveries.length &&
        Math.floor(s.view.tick / SURVEY_PERIOD) > Math.floor(field.v.tick / SURVEY_PERIOD)
      )
        notify("Новые залежи на границах · смотрите вкладку «База»");
      field.roster = s.roster;
      field.update(s.view);
      if (s.view.me.captures > before.captures) notify("Земля захвачена · " + s.view.me.captures);
      if (s.view.me.respawn && !before.respawn) notify("Штаб потерян. Восстановление через 16 секунд");
    }
    snap = s;
    if (field) hud(field);
  } catch (e) {
    if (e instanceof ApiError && [401, 404].includes(e.status)) {
      sessionStorage.removeItem(storage);
      active = null;
      if (field) location.replace(home);
      else menu(e.message);
      return;
    }
    if (!(e instanceof TypeError || e instanceof DOMException || e instanceof ApiError)) throw e;
    connected = false;
    if (field) $("guide").textContent = "Соединение потеряно · возвращаемся в бой…";
    else
      (frontPage(`<h1>Нет связи</h1><p class="lead">Ждём сервер…</p><button id="exit">В меню</button>`),
        ($("exit").onclick = leave));
  }
  window.setTimeout(refresh, !connected ? 1800 : !field || field.v.winner !== null ? 850 : 440);
}
function command(order: FrontOrder) {
  if (snap.control !== "player") {
    notify("Сначала верните управление");
    return;
  }
  const payload = { battle: snap.battle, seq: ++seq, order };
  nextCommand = nextCommand.then(async () => {
    try {
      await api("command", payload);
      if (order.kind === "diplomacy")
        notify(
          order.action === "offer"
            ? "Предложение отправлено"
            : order.action === "message"
              ? "Депеша отправлена"
              : "Действие выполнено",
        );
    } catch (e) {
      notify(problem(e));
    }
  });
}

const modal = $<HTMLDialogElement>("modal");
function overlay(content: string, final = false, actions = "") {
  modal.innerHTML = `<div>${content}<div class="choices">${actions}<div class="row">
    ${final ? "" : '<button id="close">К бою</button>'}<button id="exit">Выйти из боя</button></div></div></div>`;
  modal.scrollTop = 0;
  if ($("close")) $("close").onclick = () => modal.close();
  $("exit").onclick = leave;
  if (!modal.open) modal.showModal();
}
function info() {
  overlay(`<h2>Полевой устав</h2>
  <p><b>Дипломатия.</b> Откройте ✉ клавишей Q или нажмите на чужой участок во вкладке «База». В «Вольных землях» каждый борется за личную победу. Союз прекращает бой, даёт общий обзор и транзит. В постоянных командах доступны сделки, эмбарго и депеши.</p>
  <p><b>Отсутствие.</b> ИИ подхватит страну через 15 с без связи или 90 с без действий. Новые договоры он за вас не подписывает. В меню можно передать ему управление вручную. Вернитесь кнопкой на карте. После выхода через меню место освобождается.</p>
  <p><b>Рельеф.</b> Лес и заболоченные низины замедляют движение. Террасы со знаменем дают отрядам дополнительный обзор. Тракт ускоряет передвижение.</p>
  <p><b>База.</b> Начните с кнопки «Освоить» и электростанции. Склад удваивает запас и увеличивает груз, казармы расширяют армию, биржа открывает экономическую победу. Заводы и аэродромы открывают технику всему союзу.</p>
  <p><b>Торговля.</b> Каждый контракт стоит 18 материалов и 6 топлива, занимает 25 с и приносит 100 очков. Выполните общую норму союза раньше соперников. В «Вольных землях» норма равна числу минут матча. В других режимах нужно четыре контракта на место.</p>
  <p><b>Недра.</b> На вкладке «База» щёлкните по свободной залежи у границы и отправьте экспедицию. На своей земле поставьте добытчик через «Стройку». Число рядом с ресурсом показывает остаток рейсов. Богатые участки ×2 дают двойную добычу и не истощаются. В «Вольных землях» каждые 2 минуты геологи открывают новые залежи на границах. Кнопка «Новые залежи» на вкладке «База» переключает между ними.</p>
  <p><b>Тракт.</b> На «Базе» выберите пустое поле у союзной границы. За 4 материала вы проведёте туда дорогу и расширите зону освоения. Высоты берутся только войсками.</p>
  <p><b>Захват.</b> На вкладке «Отряд» щёлкните по соседнему участку. Удерживайте его пехотой, разведкой или бронёй без врагов 1,5 с. Высоте ★ нужно 3 с.</p>
  <p><b>Высоты.</b> Каждые 5 с связанная со штабом земля приносит 1 очко, высота даёт 13. Держите 3 высоты в «Вольных землях» или две трети высот в других режимах 25 с или лидируйте по очкам в конце.</p>
  <p><b>Снабжение.</b> Штаб даёт только 1 материал за 5 с. Сборщик доставляет 3 материала или 2 топлива по союзной земле. Тракты ускоряют его путь. Штриховка означает разрыв связи с базой. При нехватке энергии добытчики получают приоритет.</p>
  <p><b>Бой.</b> Атака с хода останавливается для стрельбы. Рывок игнорирует врагов до цели. Оборона вдвое снижает урон, как и редут. В штабе бойцы лечатся. Разгром штаба даёт врагу 70 очков и отключает базу на 16 с.</p>
  <p><b>Управление.</b> ЛКМ или рамка выбирает бойцов, Shift меняет состав. ПКМ рисует путь. WASD или перетаскивание средней кнопкой двигает карту, колесо меняет масштаб. Пробел возвращает к базе, 1 выбирает армию, Esc снимает выбор. На сенсорном экране касание задаёт цель, перетаскивание двигает карту.</p>
  <p><b>Группы.</b> Shift + 2…9 сохраняет выбранный отряд. Нажмите цифру, чтобы выбрать его, и ещё раз, чтобы найти на карте. Нажатие на ★ вверху покажет ближайшую цель.</p>
  <p><b>Тыл.</b> Логистика и моторы дают постоянное улучшение. Медики лечат своих на союзной земле, радар открывает врагов для всей команды.</p>`);
}
function standings(f: Field, final: boolean) {
  const v = f.v,
    me = v.me;
  const rank = v.scores.map((points, i) => ({ points, i })).sort((a, b) => b.points - a.points);
  overlay(
    `<h2>${final ? (v.winner === -1 ? "Ничья" : v.winner === f.team ? "Победа!" : "Победил · " + teamName(f, v.winner!)) : "Участники партии"}</h2>
    <p>${final ? (v.reason === "trade" ? "Экономическая победа · контракты" : v.reason === "land" ? "Удержание высот" : "Время вышло · итог по очкам") : "Бой продолжается"}<br>Контракты ${me.contracts} · Захваты ${me.captures} · Рейсы ${me.deliveries}<br>Доставлено · ${me.received[0]} мат. и ${me.received[1]} топлива</p>
    ${!final ? `<button id="delegate">${snap.control === "player" ? "Передать управление ИИ" : "Вернуть управление"}</button><p>ИИ продолжит развивать базу. Вы можете вернуться в любой момент.</p>` : ""}
    ${rank
      .map(
        ({ i, points }) =>
          `<p><b style="color:color-mix(in srgb,${TINT[i]},white 45%)">${teamName(f, i)} · ${points} очк. · Контракты ${v.exports[i]} / ${v.goal}</b>${f.map.mode === "world" ? " " : "<br>"}${f.roster
            .map((p, id) =>
              p.team === i
                ? (f.map.mode === "world" ? "" : escaped(p.name)) +
                  (id === me.id
                    ? " (вы)"
                    : p.control === "idle"
                      ? " (отошёл · ИИ)"
                      : p.control === "offline"
                        ? " (нет связи · ИИ)"
                        : p.control === "delegate"
                          ? " (автопилот)"
                          : "")
                : "",
            )
            .filter(Boolean)
            .join(", ")}</p>`,
      )
      .join("")}`,
    final,
    `${final ? '<button id="again" class="brass">' + (snap.host ? "Сыграть ещё" : "Ждём командира") + "</button>" : snap.mode === "open" || snap.mode === "world" ? "" : '<button id="copy">Пригласить · ' + active!.code + "</button>"}`,
  );
  if ($("delegate"))
    $("delegate").onclick = () => {
      modal.close();
      control(snap.control === "player" ? "delegate" : "resume");
    };
  if ($("copy")) $("copy").onclick = copy;
  if ($("again")) {
    $<HTMLButtonElement>("again").disabled = !snap.host;
    $("again").onclick = start;
  }
}

function html(id: string, value: string) {
  const node = $(id);
  if (node.dataset.html !== value) {
    node.innerHTML = value;
    node.dataset.html = value;
  }
}
function teamName(f: Field, id: number) {
  if (f.map.mode !== "world") return FLAGS[id];
  const player = f.roster[id];
  return escaped(player.name.slice(0, 11)) + (player.control === "bot" ? "" : " №" + (id + 1));
}
function hud(f: Field) {
  const v = f.v,
    me = v.me,
    d = f.areas[f.inspect],
    my = d?.owner === me.id;
  const n = f.selected.size,
    army = f.army.length;
  const land = f.areas.filter((a) => a.owner === me.id && a.connected);
  const allStars = f.areas.filter((a) => a.star);
  const need = f.map.mode === "world" ? 3 : Math.ceil((allStars.length * 2) / 3);
  embassy.update(f);
  const unread = embassy.unread(f);
  html("diplomacy", `✉ <span>Дипломатия</span>${unread ? " <b>" + unread + "</b>" : ""}`);
  $("retake").hidden = v.winner !== null || (snap.control === "player" && (snap.idleLeft ?? 90) > 15);
  $("retake").textContent =
    snap.control === "player"
      ? "Через " + snap.idleLeft + " с включится ИИ · Я здесь"
      : "Страной управляет ИИ · Вернуться";
  const owners = allStars.filter((a) => a.connected).map((a) => f.roster[a.owner].team);
  const humans = f.roster.filter((p) => !p.bot).length;
  const STOCK = storageLimit(me),
    LIMIT = troopLimit(me);
  $("economy").hidden = tab !== "base";
  if (tab === "base") html("economy", report(f));
  else f.surveyTarget = -1;
  f.economic = tab === "base" || tab === "build";
  html(
    "banner",
    `<i style="background:${TINT[f.team]}"></i> ${teamName(f, f.team)} <small>${humans} чел. · ${f.roster.length - humans} ИИ</small>`,
  );
  html(
    "wallet",
    `<span title="Стройматериалы, максимум ${STOCK.mat}">${ICO.materials} ${me.mat}</span><span title="Топливо, максимум ${STOCK.fuel}">${ICO.fuel} ${me.fuel}</span><span title="Бойцы">${ICO.units} ${army}/${LIMIT}</span>`,
  );
  const leader = v.streak.findIndex((n) => n > 0);
  const merchant = v.exports.indexOf(Math.max(...v.exports));
  html(
    "mission",
    leader >= 0
      ? `${teamName(f, leader)} · до победы ${Math.ceil((HOLD - v.streak[leader]) / 2)} с`
      : v.exports[merchant] === v.goal - 1
        ? `${teamName(f, merchant)} · последний контракт`
        : `★ ${owners.filter((i) => i === f.team).length} / ${need} <small>Контракты ${v.exports[f.team]} / ${v.goal}</small>`,
  );
  $("timer").textContent = clock(Math.ceil(((v.duration - v.tick) * STEP_MS) / 1000));
  html(
    "score",
    v.scores
      .map((value, i) => ({ i, value }))
      .sort((a, b) => b.value - a.value)
      .filter(({ i }, rank) => rank < 5 || i === f.team || f.map.mode !== "world")
      .map(
        ({ i, value }) =>
          `<div class="${i === f.team ? "us" : ""}"><i style="background:${TINT[i]}"></i><span>${teamName(f, i)}</span>${v.exports[i] ? `<small>▤ ${v.exports[i]}</small>` : ""}<b>${value}</b></div>`,
      )
      .join(""),
  );
  const q = me.queue[0];
  const text = embassy.awaiting
    ? "Укажите участок на карте · Esc отменяет выбор"
    : radar
      ? "Отметьте центр разведки · радиус 2 участка"
      : pin
        ? "Отметьте цель на карте для своего союза"
        : focusAction
          ? "Выберите участок для постройки «" + works[focusAction].name + "»"
          : tab === "base"
            ? me.respawn
              ? "Восстановление штаба · " + Math.ceil(me.respawn / 2) + " с"
              : me.expedition
                ? "Идёт освоение. Защитите стройку или развивайте штаб."
                : f.areas.some((d) => d.owner === me.id && d.building === "extractor" && !d.connected)
                  ? "Добыча встала. Нажмите на участок с «!» и восстановите путь к штабу."
                  : f.areas[f.surveyTarget] && !f.areas[f.surveyTarget].resource
                    ? "Проложите тракт, чтобы расширить границу."
                    : me.shipment
                      ? "Идёт отгрузка. Поддерживайте связь месторождений со штабом."
                      : !f.areas.some((d) => d.owner === me.id && d.building === "extractor" && d.resource === "fuel")
                        ? f.areas[f.surveyTarget]?.resource === "fuel"
                          ? "Нажмите «Освоить», чтобы наладить доставку топлива."
                          : "Выберите у границы залежь или пустое поле для тракта."
                        : !me.received[1]
                          ? "Сборщик в пути. Топливо поступит с первым рейсом."
                          : !me.modules.includes("market")
                            ? "Постройте склад и электростанцию, чтобы открыть биржу."
                            : "Сдавайте контракты · 18 материалов и 6 топлива за партию груза."
            : tab === "support"
              ? "Логистика и моторы действуют до конца боя. Радар виден всему союзу."
              : tab === "build"
                ? "Выберите свою землю на карте, затем постройку"
                : me.respawn
                  ? "Штаб восстанавливается · " + Math.ceil(me.respawn / 2) + " с"
                  : !army
                    ? "Закажите пополнение. Резерв прибудет автоматически."
                    : !n
                      ? "Выберите бойцов рамкой или нажмите «Все»"
                      : me.captures === 0
                        ? "Отряд выбран. Нажмите на соседнюю землю, чтобы захватить её."
                        : stance === "rush"
                          ? "Рывок · к цели без остановок"
                          : "Нажмите на цель или нарисуйте путь правой кнопкой";
  $("guide").textContent = text;
  html(
    "situation",
    q
      ? `${kit[q.role].name} · ${Math.ceil(q.left / 2)} с &nbsp; Очередь ${me.queue.length}/3`
      : `${ICO.map} Участки ${land.length} &nbsp; ${ICO.haul} Рейсы ${me.deliveries}`,
  );
  let desc = d?.star
    ? "Высота"
    : d?.home >= 0
      ? "Штаб"
      : d?.building
        ? works[d.building].name
        : d?.resource === "fuel"
          ? "Топливо"
          : d?.resource
            ? "Материалы"
            : "Свободное поле";
  if (d?.owner >= 0) desc += " · " + (my ? "ваше" : escaped(f.roster[d.owner].name));
  const ownerInfo =
    d?.owner >= 0 && !d.connected
      ? "Нет снабжения"
      : d?.resource && d.building === "extractor"
        ? "Рейсы сборщика"
        : d?.road
          ? "Проложен тракт"
          : d?.star
            ? "13 очков за сбор"
            : "";
  html(
    "selection",
    tab === "base"
      ? `<strong>Штаб · ур. ${level(me)}</strong><small>Постройки ${me.modules.length} / 4</small><small>Контракты ${me.contracts}</small>`
      : tab === "build"
        ? `<strong>${desc}</strong><small>${ownerInfo || "Стройка на своей земле"}</small>`
        : `<strong>${n ? "В отряде · " + n : "Нет выбора"}</strong><small>${tab === "train" ? "Очередь " + me.queue.length + " / 3" : n ? (stance === "advance" ? "Атака с хода" : "Рывок") : "1 · Вся армия"}</small>
    <small>${[...groups.keys()].length ? "Группы  " + [...groups.keys()].map((k) => k.slice(-1)).join(" · ") : "Shift + 2…9 для группы"}</small>`,
  );
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  const tools =
    tab === "base"
      ? baseActions(f)
      : tab === "army"
        ? `
    <button data-what="all">Все · 1</button>
    <button data-what="move" class="${stance === "advance" ? "on" : ""}">Атака</button>
    <button data-what="rush" class="${stance === "rush" ? "on" : ""}">Рывок</button>
    <button data-what="hold">Оборона</button>
    <button data-what="pin" class="${pin ? "on" : ""}">Метка</button>`
        : Object.entries(tab === "train" ? kit : tab === "support" ? support : works)
            .map(([id, k]) => {
              const needs = id === "armor" ? "factory" : id === "aircraft" ? "airfield" : null;
              const reason =
                tab === "build" && draw[id as Build] + me.load > me.power
                  ? "Нужна энергия"
                  : needs &&
                      !f.areas.some((d) => d.active && d.building === needs && f.roster[d.owner]?.team === f.team)
                    ? works[needs].name
                    : (id === "industry" || id === "engines") && me[id]
                      ? "Изучено"
                      : (id === "heal" || id === "scan") && me[id] > v.tick
                        ? Math.ceil((me[id] - v.tick) / 2) + " с"
                        : "";
              const disabled = !!reason || me.mat < k.mat || me.fuel < k.fuel;
              return `<button data-what="${id}" title="${k.desc}" class="${focusAction === id || (radar && id === "scan") ? "on" : ""}" ${disabled ? "disabled" : ""}>${k.name}${"amount" in k ? " ×" + k.amount : ""}<small>${reason || `${ICO.materials} ${k.mat} ${k.fuel ? ICO.fuel + " " + k.fuel : ""}`}</small></button>`;
            })
            .join("");
  html("tools", tools);
  $("tools").classList.toggle("base-actions", tab === "base");
  if (v.winner !== null && !endShown) {
    endShown = true;
    standings(f, true);
  }
  if (v.winner !== null && $("again")) {
    $<HTMLButtonElement>("again").disabled = !snap.host;
    $("again").textContent = snap.host ? "Сыграть ещё" : "Ждём командира";
  }
}
function selectAll(f: Field) {
  tab = "army";
  focusAction = null;
  pin = false;
  radar = false;
  f.selected = new Set(f.army.map((u) => u.id));
  hud(f);
}
function build(area: number, work: Build) {
  const d = field!.areas[area];
  if (
    d.owner !== field!.v.me.id ||
    !d.connected ||
    (work === "road" ? d.road : d.home >= 0 || d.star || !!d.building || (work === "extractor" && !d.resource))
  ) {
    focusAction = work;
    notify(works[work].desc);
  } else {
    focusAction = null;
    command({ kind: "build", work, area });
  }
}
$("page").onclick = (e) => {
  const b = (e.target as HTMLElement).closest("button"),
    f = field;
  if (!f || !b) return;
  pin = false;
  radar = false;
  focusAction = null;
  if (b.dataset.tab) {
    tab = b.dataset.tab as typeof tab;
    if (tab === "base") f.focus(f.v.me.home);
  }
  const a = b.dataset.what;
  if (a && tab === "base") command({ kind: "develop", job: a as Module | "contract" });
  else if (a === "all") selectAll(f);
  else if (a === "rush" || a === "move") stance = a === "rush" ? "rush" : "advance";
  else if (a === "hold") {
    if (f.selected.size) command({ kind: "order", units: [...f.selected], stance: "hold", path: [] });
    notify(f.selected.size ? "Оборона до следующего приказа" : "Выберите бойцов");
  } else if (a === "pin") pin = true;
  else if (a && tab === "train") command({ kind: "train", role: a as Recruit });
  else if (a && tab === "build") build(f.inspect, a as Build);
  else if (a === "scan") radar = true;
  else if (a && tab === "support") command({ kind: "support", job: a as Support, at: [0, 0] });
  hud(f);
};
$("economy").onclick = (e) => {
  const b = (e.target as HTMLElement).closest("button"),
    f = field;
  if (!b || !f) return;
  if (b.dataset.locate) {
    f.focus(Number(b.dataset.locate));
    hud(f);
  }
  if (b.dataset.id) {
    const area = Number(b.dataset.id);
    f.inspect = area;
    const [x, y] = f.screen(f.areas[area].x, f.areas[area].y);
    if (x < 0 || x > f.width || y < 0 || y > f.height) f.focus(area);
    command({ kind: "settle", area });
  }
};
$("options").onclick = () => standings(field!, field!.v.winner !== null);
$("help").onclick = info;
$("mission").onclick = () => {
  const f = field!;
  const from = f.army.find((u) => f.selected.has(u.id)) ?? f.areas[f.v.me.home];
  const dist = (d: typeof from) => Math.hypot(d.x - from.x, d.y - from.y);
  const stars = f.areas.filter((d) => d.star && (!d.connected || f.roster[d.owner]?.team !== f.team));
  const goal = stars.sort((a, b) => dist(a) - dist(b))[0];
  if (!goal) {
    notify("Все высоты под контролем");
    return;
  }
  if (!f.selected.size) selectAll(f);
  else {
    tab = "army";
    pin = false;
    radar = false;
    focusAction = null;
    hud(f);
  }
  f.focus(goal.id);
  f.zoom = Math.min(f.zoom, Math.min(f.width, f.height) / 5200);
  notify("Цель ★ · щёлкните по высоте, чтобы отправить отряд");
};
$("zoomIn").onclick = () => field!.zoomAt(1.3);
$("zoomOut").onclick = () => field!.zoomAt(1 / 1.3);
$("hq").onclick = () => field!.focus(field!.v.me.home);
$("mini").onpointerdown = (e) => {
  const f = field!,
    r = $("mini").getBoundingClientRect();
  f.cx = ((e.clientX - r.left) / r.width) * f.size;
  f.cy = ((e.clientY - r.top) / r.height) * f.size;
};
const board = $<HTMLCanvasElement>("board");
type Drag = { x: number; y: number; cx: number; cy: number; kind: "draw" | "box" | "pan"; id: number };
let drag: Drag | undefined;
board.oncontextmenu = (e) => e.preventDefault();
board.onwheel = (e) => {
  e.preventDefault();
  field?.zoomAt(e.deltaY < 0 ? 1.14 : 1 / 1.14, e.offsetX, e.offsetY);
};
board.onpointerdown = (e) => {
  const f = field!;
  if (drag || f.v.winner !== null) return;
  board.setPointerCapture(e.pointerId);
  drag = {
    x: e.offsetX,
    y: e.offsetY,
    cx: f.cx,
    cy: f.cy,
    id: e.pointerId,
    kind: e.button === 2 ? "draw" : e.button === 1 || e.pointerType === "touch" ? "pan" : "box",
  };
};
board.onpointermove = (e) => {
  const f = field!,
    x = e.offsetX,
    y = e.offsetY;
  f.hover = f.area(x, y);
  if (!drag || drag.id !== e.pointerId) return;
  const dx = x - drag.x,
    dy = y - drag.y;
  if (drag.kind === "pan") {
    f.cx = drag.cx - dx / f.zoom;
    f.cy = drag.cy - dy / f.zoom;
  } else if (drag.kind === "box") f.box = [drag.x, drag.y, x, y];
  else {
    const p = f.world(x, y),
      last = f.draft.at(-1);
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 160) f.draft.push(p);
    if (f.draft.length >= 16) f.draft = f.draft.filter((_, i) => i % 2 === 0);
  }
};
board.onpointerleave = () => {
  if (field) field.hover = -1;
};
board.onpointercancel = () => {
  drag = undefined;
  if (field) {
    field.box = null;
    field.draft = [];
  }
};
board.onpointerup = (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  const f = field!,
    x = e.offsetX,
    y = e.offsetY,
    { kind, x: a, y: b } = drag;
  const moved = Math.hypot(x - a, y - b) > 7,
    path = [...f.draft, f.world(x, y)];
  drag = undefined;
  f.draft = [];
  f.box = null;
  if (kind === "pan" && (moved || e.button === 1)) return;
  const area = f.area(x, y);
  if (!moved && (embassy.awaiting || (embassy.opened && kind !== "draw") || e.altKey)) {
    if (!embassy.pick(f, area)) notify("Укажите другой участок или нажмите Esc");
    return;
  }
  const near = f.army
    .map((u) => {
      const [px, py] = f.screen(u.x, u.y);
      return { u, px, py, dist: Math.hypot(x - px, y - py + 5) };
    })
    .sort((a, b) => a.dist - b.dist);
  if (radar) {
    command({ kind: "support", job: "scan", at: f.world(x, y) });
    radar = false;
  } else if (pin) {
    command({ kind: "ping", at: f.world(x, y) });
    pin = false;
  } else if (tab === "base" && kind !== "draw" && !moved) {
    f.inspect = area;
    const plot = f.areas[area];
    if (available(f).some((d) => d.id === area)) {
      notify(plot.resource ? "Месторождение выбрано · нажмите «Освоить»" : "Свободное поле · можно проложить тракт");
    } else if (plot.owner === f.v.me.id && plot.resource && !plot.building) {
      tab = "build";
      notify("Ваша земля · поставьте добытчик");
    } else if (plot.owner >= 0 && plot.owner !== f.v.me.id) embassy.pick(f, area);
    else if (plot.owner !== f.v.me.id) notify("Нужна свободная земля у границы. Для захвата откройте «Отряд».");
  } else if (tab === "build" && kind !== "draw") {
    f.inspect = area;
    if (focusAction) build(area, focusAction);
  } else if (kind === "box" && moved) {
    if (!e.shiftKey) f.selected.clear();
    near
      .filter((o) => (o.px - x) * (o.px - a) <= 0 && (o.py - y) * (o.py - b) <= 0)
      .forEach((o) => f.selected.add(o.u.id));
    tab = "army";
  } else if (kind !== "draw" && near.length && near[0].dist < 15) {
    const id = near[0].u.id;
    if (!e.shiftKey) f.selected.clear();
    if (f.selected.has(id)) f.selected.delete(id);
    else f.selected.add(id);
    tab = "army";
  } else if (f.selected.size) {
    command({ kind: "order", stance, units: [...f.selected], path: kind === "draw" && moved ? path : [f.world(x, y)] });
    f.inspect = area;
  } else f.inspect = area;
  hud(f);
};
window.addEventListener("keydown", (e) => {
  const f = field;
  if (!f || modal.open) return;
  if (e.code === "Escape" && (embassy.opened || embassy.awaiting)) {
    embassy.close();
    return;
  }
  if ((e.target as HTMLElement).tagName === "SELECT") return;
  if (e.code === "KeyQ") {
    if (!e.repeat) $("diplomacy").click();
    return;
  }
  f.keys.add(e.code);
  if (e.code === "Digit1") selectAll(f);
  if (/^Digit[2-9]$/.test(e.code)) {
    e.preventDefault();
    if (e.ctrlKey || e.shiftKey) {
      if (f.selected.size) groups.set(e.code, [...f.selected]);
      else groups.delete(e.code);
    } else {
      const keep = f.army.filter((u) => groups.get(e.code)?.includes(u.id));
      if (!keep.length) {
        notify("Сначала выделите бойцов и нажмите Shift + " + e.code.slice(-1));
        return;
      }
      if (keep.length === f.selected.size && keep.every((u) => f.selected.has(u.id))) {
        f.cx = keep.reduce((s, u) => s + u.x, 0) / keep.length;
        f.cy = keep.reduce((s, u) => s + u.y, 0) / keep.length;
      }
      selectAll(f);
      f.selected = new Set(keep.map((u) => u.id));
    }
    hud(f);
  }
  if (e.code === "Space") {
    e.preventDefault();
    f.focus(f.v.me.home);
  }
  if (e.code === "Escape") {
    f.selected.clear();
    pin = false;
    radar = false;
    focusAction = null;
    tab = "army";
    hud(f);
  }
});
window.addEventListener("keyup", (e) => field?.keys.delete(e.code));
window.addEventListener("blur", () => field?.keys.clear());
new ResizeObserver(() => field?.resize()).observe(board);
function animate(t: number) {
  field?.draw(t);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
if (active) void refresh();
else menu();
