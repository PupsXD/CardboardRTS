// CDP-прогон живого клиента CRTS-010. Запуск: node tools/e2e/drive.mjs <scenario>
// Сценарии: plan (жесты и приказы), result (короткая партия до итога), timer (истечение таймера), menu (меню <-> бой).
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEBUG = process.env.E2E_DEBUG ?? "http://127.0.0.1:9222";
const BASE = process.env.E2E_BASE ?? "http://localhost:5199";
const SHOTS = process.env.E2E_SHOTS ?? join(tmpdir(), "cardboard-e2e-shots");
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scenario = process.argv[2] ?? "plan";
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
    const events = [];
    const api = {
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, { res, rej });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      events,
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
      } else if (msg.method) {
        events.push(msg);
        if (msg.method === "Runtime.consoleAPICalled" && (msg.params.type === "error" || msg.params.type === "warning")) {
          consoleIssues.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
        }
        if (msg.method === "Runtime.exceptionThrown") {
          consoleIssues.push(`exception: ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description ?? ""}`);
        }
        if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
          consoleIssues.push(`log: ${msg.params.entry.text}`);
        }
      }
    });
  });
}

async function main() {
  const urls = {
    plan: `${BASE}/?mode=strategy&profile=fast&sides=2&seed=7&timer=0`,
    result: `${BASE}/?mode=strategy&profile=fast&sides=2&seed=11&timer=0&limit=2`,
    timer: `${BASE}/?mode=strategy&profile=fast&sides=2&seed=7&timer=15`,
    menu: `${BASE}/`,
  };
  const tab = await newTab("about:blank");
  const cdp = await connect(tab.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.bringToFront");
  await cdp.send("Page.navigate", { url: urls[scenario] });

  const ev = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expression.slice(0, 80)} — ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 15000, label = expression) => {
    const t0 = Date.now();
    for (;;) {
      const v = await ev(expression).catch(() => false);
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`timeout waiting: ${label}`);
      await sleep(250);
    }
  };
  const shot = async (name) => {
    const r = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, "base64"));
  };
  const mouse = async (type, x, y, opts = {}) => {
    await cdp.send("Input.dispatchMouseEvent", {
      type,
      x: Math.round(x),
      y: Math.round(y),
      button: opts.button ?? "none",
      buttons: opts.buttons ?? 0,
      clickCount: opts.clickCount ?? 0,
    });
    await sleep(60);
  };
  const click = async (x, y, button = "left") => {
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    await mouse("mousePressed", x, y, { button, buttons, clickCount: 1 });
    await mouse("mouseReleased", x, y, { button, buttons: 0, clickCount: 1 });
  };
  const drag = async (x0, y0, x1, y1, button = "left", steps = 5) => {
    const buttons = button === "left" ? 1 : 2;
    await mouse("mousePressed", x0, y0, { button, buttons, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await mouse("mouseMoved", x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, { buttons });
    }
    await mouse("mouseReleased", x1, y1, { button, buttons: 0, clickCount: 1 });
  };
  const key = async (k, code, vk) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(80);
  };
  // Мировые координаты юнита (пункты) -> экранные пиксели.
  const installW2S = async () =>
    ev(`window.__w2s = (wx, wy) => { const cam = __game.scene.getScene('strategy').cameras.main; const out = cam.matrix.transformPoint(wx, wy, {}); return { x: out.x, y: out.y }; };
        window.__unitScr = (id) => { const u = __match.view().units.find((u) => u.id === id); const p = __w2s(u.x * 0.2, u.y * 0.2); return { x: p.x, y: p.y, role: u.role }; }; true`);

  if (scenario === "plan") {
    await waitFor(`!!(window.__match && __match.view && __match.view().units.length > 0)`, 20000, "match ready");
    await sleep(1200);
    await installW2S();
    await shot("01-start");
    const own = await ev(`__match.view().units.filter(u=>u.own).map(u=>({id:u.id,role:u.role}))`);
    const roles = own.map((u) => u.role).sort().join(",");
    ok("старт: полный состав у стороны 0", ["engineer", "hq", "scout", "spy"].every((r) => roles.includes(r)), JSON.stringify(own));

    // 1. Рамка ЛКМ по всем своим бойцам.
    const box = await ev(`(() => { const us = __match.view().units.filter(u=>u.own).map(u=>__unitScr(u.id));
      const xs = us.map(p=>p.x), ys = us.map(p=>p.y);
      return { x0: Math.min(...xs)-40, y0: Math.min(...ys)-40, x1: Math.max(...xs)+40, y1: Math.max(...ys)+40 }; })()`);
    await drag(box.x0, box.y0, box.x1, box.y1, "left");
    const selSize = await ev(`__match.scene.selection.size`);
    ok("рамка ЛКМ выделяет группу", selSize === own.length, `выбрано ${selSize}`);

    // 2. Прямой маршрут: одиночный ПКМ-клик в сторону от группы.
    const target = await ev(`(() => { const us = __match.view().units.filter(u=>u.own);
      const cx = us.reduce((s,u)=>s+u.x,0)/us.length, cy = us.reduce((s,u)=>s+u.y,0)/us.length;
      const t = { x: Math.min(cx + 900, 5900), y: cy }; const p = __w2s(t.x*0.2, t.y*0.2); return p; })()`);
    await click(target.x, target.y, "right");
    const plan1 = await ev(`__match.ctl.planOf(0).map(c=>c.kind)`);
    ok("ПКМ-клик ставит прямой маршрут", plan1.length === 1 && plan1[0] === "move", JSON.stringify(plan1));

    // 3. Протяжка ПКМ: векторный маршрут заменяет прямой, путь длиннее одной точки.
    const from = await ev(`__unitScr(${own[0].id})`);
    await drag(from.x + 30, from.y - 10, from.x + 130, from.y + 90, "right");
    const vec = await ev(`(() => { const p = __match.ctl.planOf(0); return { n: p.length, kind: p[0]?.kind, len: p[0]?.path?.length ?? 0 }; })()`);
    ok("протяжка ПКМ задаёт векторный маршрут", vec.n === 1 && vec.kind === "move" && vec.len >= 2, JSON.stringify(vec));

    // 4. Отзыв приказа кнопкой из списка плана.
    await ev(`document.querySelector('#planList .plan-remove').click(); true`);
    const planAfterWithdraw = await ev(`__match.ctl.planOf(0).length`);
    ok("отзыв приказа из списка плана", planAfterWithdraw === 0);

    // 5. Постройка: выбрать инженера, кнопка «Электростанция», ПКМ по месту рядом.
    const eng = own.find((u) => u.role === "engineer");
    const engScr = await ev(`__unitScr(${eng.id})`);
    await click(engScr.x, engScr.y, "left");
    ok("клик ЛКМ выбирает инженера", (await ev(`__match.scene.selection.size === 1 && __match.scene.selection.has(${eng.id})`)) === true);
    await ev(`document.querySelector('#buildToggle').click(); true`);
    const buildBtn = await ev(`(() => { const b = document.querySelector('[data-action="build:power"]'); return { disabled: b.disabled, hidden: b.hidden }; })()`);
    ok("кнопка стройки доступна при выбранном инженере", !buildBtn.disabled && !buildBtn.hidden, JSON.stringify(buildBtn));
    await ev(`document.querySelector('[data-action="build:power"]').click(); true`);
    // Ищем валидное место для стройки рядом с инженером (место может быть занято юнитом/точкой).
    const buildAt = await ev(`(() => {
      const eng = __match.view().units.find(u=>u.id===${eng.id});
      for (const [dx, dy] of [[220,60],[0,220],[0,-220],[-220,0],[300,150],[-300,-150],[150,-300],[-150,300],[400,0],[0,400],[0,-400],[-400,0]]) {
        const at = [Math.round(eng.x)+dx, Math.round(eng.y)+dy];
        const res = __match.ctl.addCommand(0, { kind: 'build', unit: eng.id, building: 'power', at });
        if (res.check.ok) { __match.ctl.withdraw(0, __match.ctl.planOf(0).length - 1); const p = __w2s(at[0]*0.2, at[1]*0.2); return p; }
      }
      return null;
    })()`);
    if (!buildAt) throw new Error("нет валидного места для стройки рядом с инженером");
    await click(buildAt.x, buildAt.y, "right");
    const planBuild = await ev(`__match.ctl.planOf(0).map(c=>c.kind)`);
    ok("кнопка + ПКМ ставит постройку в план", planBuild.includes("build"), JSON.stringify(planBuild));

    // 6. Производство: выбрать штаб, кнопка «Боец».
    const hq = own.find((u) => u.role === "hq");
    const hqScr = await ev(`__unitScr(${hq.id})`);
    await click(hqScr.x, hqScr.y, "left");
    const prodBtn = await ev(`(() => { const b = document.querySelector('[data-action="produce:line"]'); return { disabled: b.disabled, hidden: b.hidden }; })()`);
    ok("кнопка производства доступна при выбранном штабе", !prodBtn.disabled && !prodBtn.hidden, JSON.stringify(prodBtn));
    await ev(`document.querySelector('[data-action="produce:line"]').click(); true`);
    const planProd = await ev(`__match.ctl.planOf(0).map(c=>c.kind)`);
    ok("производство кнопкой добавляется в план", planProd.includes("produce"), JSON.stringify(planProd));
    await shot("02-plan");

    // 7. Подтверждение Enter -> исполнение -> ускорение -> ход 2.
    const turnBefore = await ev(`__match.ctl.match.turn`);
    await key("Enter", "Enter", 13);
    await waitFor(`__match.ctl.phase === 'resolving' || __match.scene.playback !== null`, 5000, "resolving");
    await sleep(600);
    await shot("03-resolving");
    await ev(`__match.skip(); true`);
    await waitFor(`__match.ctl.match.turn === ${turnBefore + 1} && __match.ctl.phase === 'planning' && __match.scene.playback === null`, 20000, "turn 2 planning");
    ok("Enter подтверждает ход, раунд исполняется, ход 2 — планирование", true);
    const logLines = await ev(`document.querySelectorAll('#roundLog li').length`);
    ok("журнал раунда заполнен", logLines > 0, `${logLines} строк`);
    const hudTurn = await ev(`document.getElementById('turnNumber').textContent`);
    ok("HUD показывает ход 2", hudTurn === "2", hudTurn);
    await shot("04-turn2");

    // 8. Новая партия без перезагрузки через меню партии.
    await ev(`document.getElementById('settingsToggle').click(); true`);
    await sleep(200);
    await ev(`document.getElementById('restart').click(); true`);
    await waitFor(`__match.ctl.match.turn === 1 && __match.ctl.phase === 'planning'`, 8000, "restart");
    await sleep(800);
    ok("«Новая партия» пересоздаёт матч без перезагрузки", true);
    await shot("05-restart");
  }

  if (scenario === "result") {
    await waitFor(`!!(window.__match && __match.view)`, 20000, "match ready");
    await sleep(800);
    for (let round = 1; round <= 3; round++) {
      const phase = await ev(`__match.ctl.phase`);
      if (phase === "finished") break;
      await ev(`__match.confirm(); true`);
      await waitFor(`__match.ctl.phase !== 'planning' || __match.scene.playback !== null`, 5000, `resolving ${round}`);
      await ev(`__match.skip(); true`);
      await waitFor(`__match.scene.playback === null`, 15000, `playback done ${round}`);
    }
    await waitFor(`__match.ctl.phase === 'finished'`, 5000, "finished");
    const result = await ev(`(() => { const r = __match.ctl.match.result; return { type: r?.type, round: r?.round }; })()`);
    ok("матч доигран до результата (лимит 2 хода)", !!result.type, JSON.stringify(result));
    const overlay = await ev(`(() => { const o = document.getElementById('resultOverlay'); return { hidden: o.hidden, title: document.getElementById('resultTitle').textContent, lines: document.querySelectorAll('#resultLines li').length }; })()`);
    ok("экран результата показан", !overlay.hidden && overlay.lines >= 2, JSON.stringify(overlay));
    await sleep(400);
    await shot("06-result");
    // «Играть снова» из экрана результата.
    await ev(`document.getElementById('resultRestart').click(); true`);
    await waitFor(`__match.ctl.match.turn === 1 && __match.ctl.phase === 'planning'`, 8000, "restart from result");
    ok("«Играть снова» начинает новый матч", true);
  }

  if (scenario === "timer") {
    await waitFor(`!!(window.__match && __match.view)`, 20000, "match ready");
    await sleep(500);
    const badge = await ev(`(() => { const b = document.getElementById('timerBadge'); return { hidden: b.hidden, text: b.textContent }; })()`);
    ok("таймер виден в HUD", !badge.hidden && /^0:(0[1-9]|1[0-5])$/.test(badge.text), JSON.stringify(badge));
    await shot("07-timer");
    // Даём приказ, но не подтверждаем: истечение должно закрыть раунд само, ровно один раз.
    const own = await ev(`__match.view().units.filter(u=>u.own).map(u=>u.id)`);
    await ev(`__match.issue({ kind: "defend", units: [${own[0]}] }); true`);
    await waitFor(`__match.ctl.match.turn === 2`, 22000, "timer fired");
    await ev(`__match.skip(); true`);
    await waitFor(`__match.ctl.phase === 'planning' && __match.scene.playback === null`, 15000, "turn 2 after timer");
    const turn = await ev(`__match.ctl.match.turn`);
    ok("истечение таймера закрывает раунд ровно один раз", turn === 2, `ход ${turn}`);
    // Новый дедлайн назначен на новый раунд (таймер снова тикает).
    const badge2 = await ev(`(() => { const b = document.getElementById('timerBadge'); return { hidden: b.hidden, text: b.textContent }; })()`);
    ok("таймер перезапущен на следующий раунд", !badge2.hidden, JSON.stringify(badge2));
  }

  if (scenario === "menu") {
    await waitFor(`!document.getElementById('menu').hidden && !!document.getElementById('startStrategy')`, 15000, "menu shown");
    await shot("08-menu");
    // Настроить быструю партию на 2 стороны и запустить из формы.
    await ev(`document.getElementById('mSides').value = '2'; document.getElementById('mProfile').value = 'fast'; document.getElementById('mTimer').value = '0'; true`);
    await ev(`document.getElementById('startStrategy').click(); true`);
    await waitFor(`!!(window.__match && __match.view && __match.ctl.match.sideIds.length === 2)`, 15000, "strategy from menu");
    ok("меню запускает партию с настройками формы", true);
    await sleep(800);
    // Обратно в меню через HUD партии.
    await ev(`document.getElementById('settingsToggle').click(); true`);
    await sleep(150);
    await ev(`document.getElementById('toMenu').click(); true`);
    await waitFor(`!document.getElementById('menu').hidden`, 5000, "back to menu");
    ok("«В меню» из партии возвращает стартовый экран", true);
    // Старый вход: тактическое побоище.
    await ev(`document.getElementById('startBattle').click(); true`);
    await waitFor(`__game.scene.isActive('battle')`, 10000, "battle active");
    await sleep(1500);
    const battleHud = await ev(`!!document.getElementById('confirm')`);
    ok("старый тактический бой запускается из меню", battleHud);
    await shot("09-battle");
    // Из боя обратно в меню (кнопка в настройках боя).
    await ev(`document.getElementById('settingsToggle').click(); true`);
    await sleep(150);
    await ev(`document.getElementById('toMenu').click(); true`);
    await waitFor(`!document.getElementById('menu').hidden`, 5000, "battle to menu");
    ok("из боя есть выход в меню", true);
    // И ещё раз в партию — цикл туда-обратно.
    await ev(`document.getElementById('startStrategy').click(); true`);
    await waitFor(`__game.scene.isActive('strategy')`, 10000, "strategy again");
    ok("повторный вход в партию после боя", true);
    await shot("10-menu-cycle");
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} проверок пройдено (сценарий ${scenario}) ===`);
  if (consoleIssues.length > 0) {
    console.log(`--- консольные ошибки/предупреждения (${consoleIssues.length}):`);
    for (const c of [...new Set(consoleIssues)].slice(0, 20)) console.log(`  ${c}`);
  } else {
    console.log("--- консоль чистая");
  }
  cdp.close();
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("DRIVER ERROR:", e.message);
  process.exit(2);
});
