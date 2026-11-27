// Сквозной локальный прогон петель CRTS-010: захват → доход → энергия/стройка → наука →
// производство → разведка/диверсия → итог → новый матч. Приказы идут реальными кликами и
// клавишами Chromium; __match используется для проверок, наведения камеры и пробного
// addCommand/withdraw при подборе координаты стройки (пробная команда сразу отзывается).
// Запуск: node tools/e2e/loops.mjs  (нужны vite :5199 и Chrome --remote-debugging-port=9222)
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEBUG = process.env.E2E_DEBUG ?? "http://127.0.0.1:9222";
const BASE = process.env.E2E_BASE ?? "http://localhost:5199";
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

async function main() {
  const tab = await newTab("about:blank");
  const cdp = await connect(tab.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${BASE}/?mode=strategy&profile=fast&sides=2&seed=7&timer=0&limit=16` });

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
      await sleep(200);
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
    await sleep(50);
  };
  const click = async (x, y, button = "left") => {
    const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
    await mouse("mousePressed", x, y, { button, buttons, clickCount: 1 });
    await mouse("mouseReleased", x, y, { button, buttons: 0, clickCount: 1 });
  };
  const key = async (k, code, vk) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(120);
  };

  await waitFor(`!!(window.__match && __match.view && __match.view().units.length > 0)`, 20000, "match ready");
  await sleep(800);
  await ev(`window.__w2s = (wx, wy) => { const cam = __game.scene.getScene('strategy').cameras.main; const out = cam.matrix.transformPoint(wx * 0.2, wy * 0.2, {}); return { x: out.x, y: out.y }; };
    window.__center = (wx, wy) => { __game.scene.getScene('strategy').cameras.main.centerOn(wx * 0.2, wy * 0.2); };
    true`);
  const clickUnit = async (id) => {
    await ev(`(() => { const u = __match.view().units.find((u) => u.id === ${id}); __center(u.x, u.y); })()`);
    await sleep(260);
    const at = await ev(`(() => { const u = __match.view().units.find((u) => u.id === ${id}); return __w2s(u.x, u.y); })()`);
    await click(at.x, at.y, "left");
    await sleep(180);
  };
  const clickAt = async (wx, wy, button = "right") => {
    await ev(`__center(${wx}, ${wy})`);
    await sleep(260);
    const p = await ev(`__w2s(${wx}, ${wy})`);
    await click(p.x, p.y, button);
    await sleep(220);
  };
  const side = async (n) => {
    await key(String(n), `Digit${n}`, 48 + n);
    await sleep(200);
  };
  const confirmTurn = async () => {
    const turn = await ev(`__match.ctl.match.turn`);
    await key("Enter", "Enter", 13);
    await waitFor(`__match.ctl.phase !== 'planning' || __match.scene.playback !== null`, 5000, `resolve ${turn}`);
    await sleep(250);
    await ev(`__match.skip(); true`);
    await waitFor(`__match.ctl.phase === 'planning' || __match.ctl.phase === 'finished'`, 15000, `turn ${turn} done`);
    await waitFor(`__match.scene.playback === null`, 15000, `playback ${turn}`);
    await sleep(250);
    return turn;
  };
  const findValidSpot = async (engineerId, kind, dxs) => ev(`(() => {
    const eng = __match.view().units.find(u=>u.id===${engineerId});
    for (const [dx, dy] of ${JSON.stringify(dxs)}) {
      const at = [Math.round(eng.x)+dx, Math.round(eng.y)+dy];
      const res = __match.ctl.addCommand(0, { kind: 'build', unit: ${engineerId}, building: '${kind}', at });
      if (res.check.ok) { __match.ctl.withdraw(0, __match.ctl.planOf(0).length - 1); return at; }
    }
    return null;
  })()`);

  const own0 = await ev(`__match.view().units.filter(u=>u.own).map(u=>({id:u.id,role:u.role,x:u.x,y:u.y}))`);
  const byRole0 = (role) => own0.find((u) => u.role === role);
  const scout = byRole0("scout");
  const spy = byRole0("spy");
  const engineer = byRole0("engineer");
  const hq = byRole0("hq");
  ok("старт: штаб, инженер, разведчик, шпион и двое линейных", ["hq", "engineer", "scout", "spy", "line"].every((r) => own0.some((u) => u.role === r)));
  const startEcon = await ev(`(() => { const v = __match.view(); return { supplies: v.side.supplies, income: v.side.income, points: v.points.filter(p=>p.owner===0).length }; })()`);
  ok("стартовая экономика видна в проекции", startEcon.supplies === 30 && startEcon.points >= 1, JSON.stringify(startEcon));

  // Ход 1. Разведчик идёт к ближайшей нейтральной точке; шпион — в сторону базы соперника,
  // чтобы позже дойти до чужих зданий для диверсии.
  const target = await ev(`(() => { const v = __match.view(); const s = v.units.find(u=>u.id===${scout.id}); const p = v.points.filter(p=>p.owner===-1).sort((a,b)=>((a.x-s.x)**2+(a.y-s.y)**2)-((b.x-s.x)**2+(b.y-s.y)**2))[0]; return { id: p.id, x: p.x, y: p.y }; })()`);
  await clickUnit(scout.id);
  ok("клик ЛКМ выбирает разведчика", (await ev(`__match.scene.selection.has(${scout.id})`)) === true);
  await clickAt(target.x, target.y, "right");
  const scoutPlan = await ev(`__match.ctl.planOf(0).map(c=>({kind:c.kind, units:c.units}))`);
  ok("ПКМ по нейтральной точке ставит маршрут разведчика", scoutPlan.some((c) => c.kind === "move" && c.units.includes(scout.id)), JSON.stringify(scoutPlan));

  const enemyBase = await ev(`(() => { const v = __match.view(); const p = v.points.filter(p=>p.owner===1)[0]; return p ? { x: p.x, y: p.y } : { x: 0, y: 0 }; })()`);
  await clickUnit(spy.id);
  await clickAt(enemyBase.x, enemyBase.y, "right");
  const spyMove = await ev(`__match.ctl.planOf(0).some(c=>c.kind==='move' && c.units.includes(${spy.id}))`);
  ok("шпион получает маршрут к базе соперника", spyMove === true);
  await confirmTurn();

  // Захват: маршрут продолжается сам, ждём смены владельца точки.
  let captured = false;
  let incomeAfter = startEcon.income;
  for (let i = 0; i < 4 && !captured; i++) {
    if (await ev(`__match.ctl.phase`) === "finished") break;
    await confirmTurn();
    const state = await ev(`(() => { const v = __match.view(); const p = v.points.find(p=>p.id===${target.id}); return { owner: p.owner, income: v.side.income, supplies: v.side.supplies }; })()`);
    if (state.owner === 0) {
      captured = true;
      incomeAfter = state.income;
    }
  }
  ok("нейтральная точка перешла под контроль после маршрута", captured);
  ok("доход вырос после захвата точки", incomeAfter > startEcon.income, `${startEcon.income} → ${incomeAfter}`);
  await shot("11-captured");

  // Стройка энергостанции. Отдельный ход, чтобы не тратить ОД на маршрут.
  await clickUnit(engineer.id);
  await ev(`document.querySelector('#buildToggle').click(); true`);
  const buildBtn = await ev(`(() => { const b = document.querySelector('[data-action="build:power"]'); return { disabled: b.disabled, hidden: b.hidden, title: b.title }; })()`);
  ok("кнопка энергостанции доступна выбранному инженеру", !buildBtn.disabled && !buildBtn.hidden, JSON.stringify(buildBtn));
  await ev(`document.querySelector('[data-action="build:power"]').click(); true`);
  const buildSpot = await findValidSpot(engineer.id, "power", [[260, 80], [0, 260], [0, -260], [-260, 0], [320, 200], [-320, -200], [200, -320], [-200, 320], [420, 0], [0, 420], [0, -420], [-420, 0]]);
  if (!buildSpot) throw new Error("нет валидного места для энергостанции");
  await clickAt(buildSpot[0], buildSpot[1], "right");
  ok("стройка энергостанции попала в план реальным кликом", (await ev(`__match.ctl.planOf(0).filter(c=>c.kind==='build').length`)) === 1);
  await confirmTurn();
  const power = await ev(`(() => { const v = __match.view(); const b = v.buildings.filter(b=>b.own && b.kind==='power')[0]; return b ? { active: b.active, progress: b.progress, buildTurns: b.buildTurns } : null; })()`);
  ok("энергостанция достроена и активна", !!power && power.active === true, JSON.stringify(power));
  const energy = await ev(`(() => { const v = __match.view(); const cap = v.buildings.filter(b=>b.own && b.kind==='power' && b.active).length * 4; return { hud: document.getElementById('energy').textContent, cap }; })()`);
  ok("HUD показывает ёмкость энергии", energy.cap > 0 && energy.hud.startsWith("0/"), JSON.stringify(energy));
  await shot("12-power");

  // Наука: исследование кнопкой штаба.
  await clickUnit(hq.id);
  const researchBtn = await ev(`(() => { const b = document.querySelector('[data-action="research:logistics"]'); return { disabled: b.disabled, hidden: b.hidden }; })()`);
  ok("кнопка исследования доступна выбранному штабу", !researchBtn.disabled && !researchBtn.hidden, JSON.stringify(researchBtn));
  await ev(`document.querySelector('[data-action="research:logistics"]').click(); true`);
  ok("исследование добавлено в план кнопкой", (await ev(`__match.ctl.planOf(0).some(c=>c.kind==='research' && c.id==='logistics')`)) === true);
  await confirmTurn();
  const researched = await ev(`__match.view().side.researched`);
  ok("исследование завершилось и видно в проекции", researched.includes("logistics"), JSON.stringify(researched));
  await shot("13-research");

  // Производство: линейный боец появляется на карте.
  await clickUnit(hq.id);
  await ev(`document.querySelector('[data-action="produce:line"]').click(); true`);
  ok("производство добавлено в план кнопкой штаба", (await ev(`__match.ctl.planOf(0).some(c=>c.kind==='produce' && c.role==='line')`)) === true);
  const unitsBefore = await ev(`__match.view().units.filter(u=>u.own).length`);
  await confirmTurn();
  await confirmTurn();
  const unitsAfter = await ev(`__match.view().units.filter(u=>u.own).length`);
  ok("новый боец появился в проекции после очереди", unitsAfter > unitsBefore, `${unitsBefore} → ${unitsAfter}`);
  await shot("14-produce");

  // Разведка шпиона: кнопка режима и реальный ПКМ по району.
  const spyAlive = await ev(`!!__match.view().units.find(u=>u.id===${spy.id})`);
  if (spyAlive) {
    await clickUnit(spy.id);
    await ev(`document.querySelector('[data-action="spy:recon"]').click(); true`);
    const p = await ev(`(() => { const v = __match.view(); const s = v.units.find(u=>u.id===${spy.id}); return { x: s.x, y: s.y }; })()`);
    await clickAt(p.x + 300, p.y - 300, "right");
    const spyPlan = await ev(`__match.ctl.planOf(0).filter(c=>c.kind==='spy').map(c=>({op:c.op}))`);
    ok("разведка шпиона добавлена в план реальным кликом", spyPlan.some((c) => c.op === "recon"), JSON.stringify(spyPlan));
    await confirmTurn();
    const recon = await ev(`(() => { const v = __match.view(); return { effects: v.side.effects.recon.length, events: v.events.filter(e=>e.t==='spy').map(e=>({op:e.op,result:e.result})) }; })()`);
    ok("разведка дала эффект и отчёт в журнале", recon.effects > 0 || recon.events.length > 0, JSON.stringify(recon));
  } else {
    ok("шпион погиб до разведки — ограничение прогона", false);
  }
  await shot("15-spy");

  // Диверсия: идём к видимому чужому зданию, пока шпион жив и есть снабжение.
  let sabotage = false;
  let sabotageNote = "чужое здание не попалось в дальности";
  for (let i = 0; i < 8; i++) {
    if (await ev(`__match.ctl.phase`) === "finished") break;
    const s = await ev(`(() => {
      const v = __match.view();
      const spy = v.units.find(u=>u.id===${spy.id});
      if (!spy) return { alive: false };
      const inRange = v.buildings.filter(b=>!b.own).map(b=>({ b, d: Math.hypot(b.x-spy.x, b.y-spy.y) })).sort((a,z)=>a.d-z.d)[0];
      return { alive: true, ap: v.side.ap, supplies: v.side.supplies, spy: { x: spy.x, y: spy.y }, target: inRange ? { x: inRange.b.x, y: inRange.b.y, d: Math.round(inRange.d), id: inRange.b.id } : null };
    })()`);
    if (!s.alive) {
      sabotageNote = "шпион погиб по пути";
      break;
    }
    if (s.target && s.target.d <= 1400 && s.supplies >= 6) {
      await clickUnit(spy.id);
      const btn = await ev(`(() => { const b = document.querySelector('[data-action="spy:sabotage"]'); return { disabled: b.disabled }; })()`);
      if (btn.disabled) {
        sabotageNote = "кнопка диверсии недоступна (ОД/снабжение)";
      } else {
        await ev(`document.querySelector('[data-action="spy:sabotage"]').click(); true`);
        await clickAt(s.target.x, s.target.y, "right");
        const planned = await ev(`__match.ctl.planOf(0).some(c=>c.kind==='spy' && c.op==='sabotage')`);
        if (planned) {
          await confirmTurn();
          const hit = await ev(`(() => { const v = __match.view(); return { events: v.events.filter(e=>e.t==='sabotage' || (e.t==='spy' && e.op==='sabotage')).map(e=>e.t) }; })()`);
          sabotage = hit.events.length > 0;
          sabotageNote = JSON.stringify(hit);
        } else {
          sabotageNote = "сервер/ядро не приняли диверсию";
        }
        break;
      }
    } else {
      // Двигаем шпиона к базе соперника, пока не подойдёт на дистанцию.
      await clickUnit(spy.id);
      await clickAt(enemyBase.x, enemyBase.y, "right");
    }
    await confirmTurn();
  }
  ok("диверсия шпиона выполнена в живой партии", sabotage, sabotageNote);
  await shot("16-sabotage");

  // Итог по профилю и повтор без перезагрузки.
  for (let i = 0; i < 16; i++) {
    if (await ev(`__match.ctl.phase`) === "finished") break;
    await confirmTurn();
  }
  const result = await ev(`(() => { const r = __match.ctl.match.result; const overlay = document.getElementById('resultOverlay'); return { type: r?.type, round: r?.round, hidden: overlay.hidden, title: document.getElementById('resultTitle').textContent }; })()`);
  ok("короткий профиль доводит матч до честного итога", !!result.type && result.round <= 16, JSON.stringify(result));
  ok("экран результата показывает тип победы из симуляции", !result.hidden && result.title.length > 0, JSON.stringify(result));
  await shot("17-result");
  const frozen = await ev(`(() => { const before = __match.ctl.match.turn; __match.confirm(); return { before, after: __match.ctl.match.turn, phase: __match.ctl.phase }; })()`);
  ok("после финала новые приказы не двигают ход", frozen.before === frozen.after && frozen.phase === "finished", JSON.stringify(frozen));
  await ev(`document.getElementById('resultRestart').click(); true`);
  await waitFor(`__match.ctl.match.turn === 1 && __match.ctl.phase === 'planning'`, 8000, "restart");
  ok("«Играть снова» начинает новый матч без refresh", true);
  await shot("18-restart");

  const leak = await ev(`(() => { const v = __match.view(); return v.rivals.map(r => Object.keys(r)); })()`);
  ok("rivals в проекции — только публичные поля", leak.every((keys) => !keys.includes("supplies") && !keys.includes("queue")), JSON.stringify(leak));

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} проверок пройдено (loops) ===`);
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
