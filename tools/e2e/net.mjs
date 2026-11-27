// Сетевой прогон CRTS-010 в настоящем Chromium: комната из меню, вторая вкладка по коду,
// разные места и токены, скрытый чужой план, реальные приказы, ход 2 у обоих, таймер сервера.
// Запуск: node tools/e2e/net.mjs  (нужны vite :5199, Chrome :9222 и npm run server :4281)
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEBUG = process.env.E2E_DEBUG ?? "http://127.0.0.1:9222";
const BASE = process.env.E2E_BASE ?? "http://localhost:5199";
const SERVER = process.env.E2E_SERVER ?? "http://127.0.0.1:4281";
const UNAVAILABLE_SERVER = process.env.E2E_UNAVAILABLE_SERVER ?? "http://127.0.0.1:4999";
const SHOTS = process.env.E2E_SHOTS ?? join(tmpdir(), "cardboard-e2e-shots");
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleIssues = [];
function ok(name, cond, extra = "") {
  results.push({ name, pass: !!cond, extra });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
}

async function newTab(url) {
  const res = await fetch(`${DEBUG}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!res.ok) throw new Error(`json/new: ${res.status}`);
  return res.json();
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const api = {
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, { res, rej });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      close: () => ws.close(),
    };
    ws.addEventListener("open", () => resolve(api));
    ws.addEventListener("error", (e) => reject(new Error(`ws error: ${e.message ?? "?"}`)));
    ws.addEventListener("close", () => {
      for (const { rej } of pending.values()) rej(new Error("ws closed"));
    });
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method === "Runtime.consoleAPICalled" && (msg.params.type === "error" || msg.params.type === "warning")) {
        consoleIssues.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
      } else if (msg.method === "Runtime.exceptionThrown") {
        consoleIssues.push(`exception: ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description ?? ""}`);
      }
    });
  });
}

async function openPage(url) {
  const tab = await newTab("about:blank");
  const cdp = await connect(tab.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url });
  const ev = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expression.slice(0, 90)} — ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 20000, label = expression) => {
    const t0 = Date.now();
    for (;;) {
      const v = await ev(expression).catch(() => false);
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`timeout waiting: ${label}`);
      await sleep(200);
    }
  };
  const focus = async () => {
    await cdp.send("Page.bringToFront");
    await sleep(180);
  };
  const skip = async () => {
    await focus();
    await ev(`__match.skip(); true`);
  };
  const click = async (x, y, button = "left") => {
    await focus();
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(x), y: Math.round(y), button, buttons, clickCount: 1 });
    await sleep(45);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: Math.round(x), y: Math.round(y), button, buttons: 0, clickCount: 1 });
    await sleep(120);
  };
  const key = async (k, code, vk) => {
    await focus();
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(120);
  };
  const shot = async (name) => {
    const r = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, "base64"));
  };
  return { cdp, ev, waitFor, click, key, shot, skip, focus };
}

async function installHelpers(page) {
  await page.ev(`window.__w2s = (wx, wy) => { const cam = __game.scene.getScene('strategy').cameras.main; const out = cam.matrix.transformPoint(wx * 0.2, wy * 0.2, {}); return { x: out.x, y: out.y }; };
    window.__center = (wx, wy) => { __game.scene.getScene('strategy').cameras.main.centerOn(wx * 0.2, wy * 0.2); };
    true`);
}

async function clickUnit(page, id) {
  await page.focus();
  await page.ev(`(() => { const u = __match.view().units.find((u) => u.id === ${id}); __center(u.x, u.y); })()`);
  await sleep(260);
  const at = await page.ev(`(() => { const u = __match.view().units.find((u) => u.id === ${id}); return __w2s(u.x, u.y); })()`);
  await page.click(at.x, at.y, "left");
}

async function clickAt(page, wx, wy) {
  await page.focus();
  await page.ev(`__center(${wx}, ${wy})`);
  await sleep(260);
  const p = await page.ev(`__w2s(${wx}, ${wy})`);
  await page.click(p.x, p.y, "right");
}

async function main() {
  // Вкладка A: комната создаётся из меню, как это делает игрок.
  const a = await openPage(`${BASE}/?mode=net&create=1&players=2&seconds=10&server=${encodeURIComponent(SERVER)}`);
  await a.waitFor(`!!document.getElementById('lobbyTitle')`, 15000, "lobby A");
  await a.waitFor(`document.querySelectorAll('#lobbySeats li').length === 2`, 8000, "lobby seats A");
  const lobbyA = await a.ev(`(() => ({ title: document.getElementById('lobbyTitle').textContent, seats: document.querySelectorAll('#lobbySeats li').length, status: document.getElementById('lobbyError').textContent }))()`);
  ok("комната создаётся из меню и показывает лобби", lobbyA.title.includes("Комната") && lobbyA.seats === 2, JSON.stringify(lobbyA));
  const handlesA = await a.ev(`(() => { const last = sessionStorage.getItem('cardboard.room.last'); return JSON.parse(sessionStorage.getItem('cardboard.room.' + last)); })()`);
  ok("место и токен сохранены во вкладке A", handlesA && handlesA.code && handlesA.seat === 0 && handlesA.token, JSON.stringify({ code: handlesA?.code, seat: handlesA?.seat }));
  await a.shot("20-lobby");

  // Вкладка B: вход по коду из адресной строки (тот же реальный HTTP-вход).
  const b = await openPage(`${BASE}/?mode=net&room=${handlesA.code}&server=${encodeURIComponent(SERVER)}`);
  await a.waitFor(`!!(window.__match && __match.net)`, 20000, "scene A");
  await b.waitFor(`!!(window.__match && __match.net)`, 20000, "scene B");
  await installHelpers(a);
  await installHelpers(b);
  await sleep(1200);
  const seats = {
    a: await a.ev(`({ seat: __match.net.seat, snapSeat: __match.snapshot().you.seat, phase: __match.snapshot().phase, turn: __match.snapshot().turn.number })`),
    b: await b.ev(`({ seat: __match.net.seat, snapSeat: __match.snapshot().you.seat, phase: __match.snapshot().phase, turn: __match.snapshot().turn.number })`),
  };
  ok("две вкладки заняли разные места и стартовали в одном матче", seats.a.seat === 0 && seats.b.seat === 1 && seats.a.turn === 1 && seats.b.turn === 1, JSON.stringify(seats));
  const handlesB = await b.ev(`(() => { const last = sessionStorage.getItem('cardboard.room.last'); return JSON.parse(sessionStorage.getItem('cardboard.room.' + last)); })()`);
  ok("у вкладок разные сохранённые места и токены", handlesA.code === handlesB.code && handlesA.seat !== handlesB.seat && handlesA.token !== handlesB.token, JSON.stringify({ code: handlesB.code, seat: handlesB.seat }));

  const views = {
    a: await a.ev(`(() => { const v = __match.view(); return { own: v.units.filter(u=>u.own).length, foreign: v.units.filter(u=>!u.own).length, ids: v.units.map(u=>u.id) }; })()`),
    b: await b.ev(`(() => { const v = __match.view(); return { own: v.units.filter(u=>u.own).length, foreign: v.units.filter(u=>!u.own).length, ids: v.units.map(u=>u.id) }; })()`),
  };
  ok("каждая вкладка видит свои бойцы и не видит чужих на старте", views.a.own === 6 && views.a.foreign === 0 && views.b.own === 6 && views.b.foreign === 0, JSON.stringify(views));
  ok("проекции вкладок не пересекаются по id бойцов", views.a.ids.every((id) => !views.b.ids.includes(id)), JSON.stringify(views));

  // A: приказ реальным кликом; B до готовности A не должен видеть чужой план.
  const ownA = await a.ev(`__match.view().units.filter(u=>u.own).map(u=>({id:u.id,role:u.role,x:u.x,y:u.y}))`);
  const scoutA = ownA.find((u) => u.role === "scout");
  const targetA = await a.ev(`(() => { const v = __match.view(); const s = v.units.find(u=>u.id===${scoutA.id}); const p = v.points.filter(p=>p.owner===-1).sort((x,y)=>((x.x-s.x)**2+(x.y-s.y)**2)-((y.x-s.x)**2+(y.y-s.y)**2))[0]; return { x: p.x, y: p.y }; })()`);
  await clickUnit(a, scoutA.id);
  await clickAt(a, targetA.x, targetA.y);
  const planA = await a.ev(`__match.ctl.planOf(0).map(c=>c.kind)`);
  ok("A отдаёт приказ реальным кликом", planA.length === 1 && planA[0] === "move", JSON.stringify(planA));
  const planHidden = await b.ev(`({ plan: __match.snapshot().plan, ready: __match.snapshot().seats[0].ready, turn: __match.snapshot().turn.number })`);
  ok("до готовности чужой план не выходит", planHidden.plan === null && planHidden.ready === false && planHidden.turn === 1, JSON.stringify(planHidden));

  await a.key("Enter", "Enter", 13);
  const waitingA = await a.waitFor(`__match.snapshot().you.ready === true && __match.ctl.phase === 'waiting'`, 8000, "A ready");
  ok("A отправляет план и ждёт остальные места", !!waitingA);
  const seenByB = await b.waitFor(`__match.snapshot().seats[0].ready === true ? { seats: __match.snapshot().seats, plan: __match.snapshot().plan, turn: __match.snapshot().turn.number, phase: __match.ctl.phase } : null`, 6000, "B sees A ready");
  ok("B видит готовность A, но не план и не новый ход", seenByB.seats[0].ready === true && seenByB.plan === null && seenByB.turn === 1 && seenByB.phase === "planning", JSON.stringify(seenByB));
  await a.shot("21-waiting");

  // B: постройка реальным кликом, затем ready.
  const ownB = await b.ev(`__match.view().units.filter(u=>u.own).map(u=>({id:u.id,role:u.role,x:u.x,y:u.y}))`);
  const engB = ownB.find((u) => u.role === "engineer");
  await clickUnit(b, engB.id);
  await b.ev(`document.querySelector('#buildToggle').click(); true`);
  await b.ev(`document.querySelector('[data-action="build:power"]').click(); true`);
  const spotB = await b.ev(`(() => {
    const eng = __match.view().units.find(u=>u.id===${engB.id});
    for (const [dx, dy] of [[260,80],[0,260],[0,-260],[-260,0],[320,200],[-320,-200],[200,-320],[-200,320],[420,0],[0,420],[0,-420],[-420,0]]) {
      const at = [Math.round(eng.x)+dx, Math.round(eng.y)+dy];
      const res = __match.ctl.addCommand(1, { kind: 'build', unit: ${engB.id}, building: 'power', at });
      if (res.check.ok) { __match.ctl.withdraw(1, __match.ctl.planOf(1).length - 1); return at; }
    }
    return null;
  })()`);
  if (!spotB) throw new Error("B: нет валидного места для стройки");
  await clickAt(b, spotB[0], spotB[1]);
  const planB = await b.ev(`__match.ctl.planOf(1).map(c=>c.kind)`);
  ok("B отдаёт свой приказ реальным кликом", planB.includes("build"), JSON.stringify(planB));
  await b.key("Enter", "Enter", 13);

  await a.waitFor(`__match.snapshot().turn.number === 2`, 12000, "turn 2 A");
  await b.waitFor(`__match.snapshot().turn.number === 2`, 12000, "turn 2 B");
  await a.skip();
  await a.waitFor(`__match.scene.playback === null && __match.ctl.phase === 'planning'`, 15000, "A playback done");
  await b.skip();
  await b.waitFor(`__match.scene.playback === null && __match.ctl.phase === 'planning'`, 15000, "B playback done");
  const turn2 = {
    a: await a.ev(`({ turn: __match.snapshot().turn.number, hud: document.getElementById('turnNumber').textContent, buildings: __match.view().buildings.filter(b=>b.own).map(b=>({kind:b.kind, active:b.active})) })`),
    b: await b.ev(`({ turn: __match.snapshot().turn.number, hud: document.getElementById('turnNumber').textContent, ownBuildings: __match.view().buildings.filter(b=>b.own).map(b=>({kind:b.kind, active:b.active, progress:b.progress})), seesEnemyBuildings: __match.view().buildings.filter(b=>!b.own).length })`),
  };
  const scoutAfter = await a.ev(`(() => { const u = __match.view().units.find(u => u.id === ${scoutA.id}); return u ? { x: u.x, y: u.y } : null; })()`);
  ok("ход 2 виден обоим местам и в HUD", turn2.a.turn === 2 && turn2.b.turn === 2 && turn2.a.hud === "2" && turn2.b.hud === "2", JSON.stringify(turn2));
  ok("приказ A из первой вкладки исполнен сервером", !!scoutAfter && (scoutAfter.x !== scoutA.x || scoutAfter.y !== scoutA.y), JSON.stringify({ from: { x: scoutA.x, y: scoutA.y }, to: scoutAfter }));
  ok("постройка B видна B и скрыта туманом от A", turn2.b.ownBuildings.some((x) => x.kind === "power" && x.active) && turn2.a.buildings.length === 0, JSON.stringify(turn2));
  await a.shot("22-turn2-a");
  await b.shot("23-turn2-b");

  // Перезагрузка вкладки A: место берётся из sessionStorage, комната продолжается.
  await a.cdp.send("Page.navigate", { url: `${BASE}/?mode=net&room=${handlesA.code}&server=${encodeURIComponent(SERVER)}` });
  await a.waitFor(`!!(window.__match && __match.net)`, 20000, "A room url");
  await a.cdp.send("Page.reload", { ignoreCache: false });
  await a.waitFor(`!!(window.__match && __match.net)`, 20000, "A reload");
  const afterReload = await a.ev(`({ seat: __match.net.seat, turn: __match.snapshot().turn.number, code: __match.snapshot().code, ready: __match.snapshot().you.ready })`);
  ok("F5 сохраняет место и возвращает в ту же комнату", afterReload.seat === 0 && afterReload.turn === 2 && afterReload.code === handlesA.code, JSON.stringify(afterReload));

  // Доигрываем комнату до честного финала: оба места подтверждают пустые планы, сервер считает ходы.
  for (let turn = 2; turn <= 12; turn++) {
    const phase = await a.ev(`__match.snapshot().phase`);
    if (phase === "finished") break;
    await a.key("Enter", "Enter", 13);
    await b.key("Enter", "Enter", 13);
    await a.waitFor(`__match.snapshot().phase === 'finished' || __match.snapshot().turn.number === ${turn + 1}`, 15000, `turn ${turn + 1} A`);
    await b.waitFor(`__match.snapshot().phase === 'finished' || __match.snapshot().turn.number === ${turn + 1}`, 15000, `turn ${turn + 1} B`);
    await sleep(300);
    await a.skip();
    await a.waitFor(`__match.scene.playback === null`, 15000, `playback ${turn} A`);
    await b.skip();
    await b.waitFor(`__match.scene.playback === null`, 15000, `playback ${turn} B`);
  }
  await a.waitFor(`__match.snapshot().phase === 'finished'`, 20000, "A finished");
  await b.waitFor(`__match.snapshot().phase === 'finished'`, 20000, "B finished");
  const finalA = await a.ev(`(() => { const o = document.getElementById('resultOverlay'); return { type: __match.view().result?.type, title: document.getElementById('resultTitle').textContent, hidden: o.hidden, turn: __match.snapshot().turn.number }; })()`);
  const finalB = await b.ev(`(() => { const o = document.getElementById('resultOverlay'); return { type: __match.view().result?.type, title: document.getElementById('resultTitle').textContent, hidden: o.hidden, turn: __match.snapshot().turn.number }; })()`);
  ok("сетевой матч дошёл до финала и оба места видят один итог", !!finalA.type && finalA.type === finalB.type && finalA.title === finalB.title && !finalA.hidden && !finalB.hidden, JSON.stringify({ finalA, finalB }));
  const beforeEnd = await a.ev(`__match.snapshot().turn.version`);
  await a.key("Enter", "Enter", 13);
  await sleep(700);
  const afterEnd = await a.ev(`({ version: __match.snapshot().turn.version, phase: __match.ctl.phase })`);
  ok("после сетевого финала приказы не принимаются", afterEnd.version === beforeEnd && afterEnd.phase === "finished", JSON.stringify(afterEnd));
  await a.shot("25-net-result");

  // Отдельная комната с ботом и таймером 10 с: ход закрывает сервер, клиент не считает раунд сам.
  const c = await openPage(`${BASE}/?mode=net&create=1&players=2&bots=1&seconds=10&server=${encodeURIComponent(SERVER)}`);
  await c.waitFor(`!!document.getElementById('lobbyStart') && !document.getElementById('lobbyStart').hidden`, 15000, "lobby C start");
  await c.ev(`document.getElementById('lobbyStart').click(); true`);
  await c.waitFor(`!!(window.__match && __match.net)`, 20000, "scene C");
  await installHelpers(c);
  const timer = await c.ev(`({ badge: document.getElementById('timerBadge').textContent, hidden: document.getElementById('timerBadge').hidden, phase: __match.ctl.phase })`);
  ok("комната с ботом стартует хостом и показывает серверный таймер", !timer.hidden && /^0:(0[3-9]|10)$/.test(timer.badge), JSON.stringify(timer));
  await c.waitFor(`__match.snapshot().turn.number === 2`, 18000, "C timer turn 2");
  const timerTurn2 = await c.ev(`({ turn: __match.snapshot().turn.number, version: __match.snapshot().turn.version, botKind: __match.snapshot().seats[1].kind, ready: __match.snapshot().you.ready })`);
  ok("сервер сам закрыл ход по таймеру (без локального resolve)", timerTurn2.turn === 2 && timerTurn2.version === 1, JSON.stringify(timerTurn2));
  ok("пустое место занял бот, ход посчитан без плана хоста", timerTurn2.botKind === "bot" && timerTurn2.ready === false, JSON.stringify(timerTurn2));
  await c.skip();
  await c.shot("24-timer-room");

  // Ошибка недоступного сервера видна в интерфейсе, а не только в консоли.
  const d = await openPage(`${BASE}/?mode=net&room=ZZZZ&server=${encodeURIComponent(UNAVAILABLE_SERVER)}`);
  await d.waitFor(`!document.getElementById('menu').hidden && !!document.getElementById('netStatus')`, 15000, "menu D");
  const errText = await d.ev(`document.getElementById('netStatus').textContent`);
  ok("недоступный сервер показан в меню", /недоступен|Failed|fetch/i.test(errText), errText);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} проверок пройдено (net) ===`);
  if (consoleIssues.length > 0) {
    console.log(`--- консольные ошибки/предупреждения (${consoleIssues.length}):`);
    for (const x of [...new Set(consoleIssues)].slice(0, 20)) console.log(`  ${x}`);
  } else {
    console.log("--- консоль чистая");
  }
  for (const p of [a, b, c, d]) p.cdp.close();
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("DRIVER ERROR:", e.message);
  process.exit(2);
});
