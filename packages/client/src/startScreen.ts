import { getScenarioMeta, isScenarioId, SCENARIOS } from "@cardboard/sim";
import type { ScenarioId } from "@cardboard/sim";
import type { StrategySetup } from "./strategy/session";
import { DEFAULT_SETUP, randomSeed } from "./strategy/session";
import { FACTIONS } from "./strategy/labels";
import type { RoomHandles, RoomSnapshot } from "./strategy/netRoom";
import { createRoom, joinRoom, loadRoom, normalizeServerUrl, roomState, saveRoom, startRoom } from "./strategy/netRoom";

export interface MenuHandlers {
  onStartStrategy(setup: StrategySetup): void;
  onStartBattle(): void;
  onStartNet(handles: RoomHandles, snapshot: RoomSnapshot): void;
}

export const DEFAULT_SERVER = "http://127.0.0.1:4281";

/** Настройки сцены из комнаты: правила те же (сервер играет fast-профиль), таймер — серверный. */
export function setupFromRoom(snapshot: RoomSnapshot): StrategySetup {
  return {
    profile: "fast",
    sides: snapshot.expectedPlayers,
    seed: 0,
    planSeconds: snapshot.planSeconds,
    turnLimit: null,
    victory: { military: true, economic: true, scientific: true, points: true },
  };
}

/** Экран старта: основная «Новая партия» на случайной карте и вторичные тестовые входы. */
export function showStartScreen(h: MenuHandlers, notice?: string): void {
  const menu = document.getElementById("menu")!;
  menu.hidden = false;
  menu.innerHTML = `
    <div class="hud-island menu-card" role="dialog" aria-labelledby="menuTitle">
      <h1 id="menuTitle">Картонные армии</h1>
      <a class="paper-button primary" style="display:block;text-decoration:none;text-align:center" href="?mode=front${new URLSearchParams(location.search).has("site") ? "&site=1" : ""}">Общий фронт · до 36 командиров</a>
      <p class="menu-lead">Пошаговая стратегия с тайными приказами на непрерывном поле: наладьте добычу стройматериалов
      и топлива, прокладывайте дороги к месторождениям, запускайте рейсы сборщиков, развивайте базу
      (Завод, Аэродром, Верфь, Лаборатория) и ведите пехоту, бронетехнику, авиацию и флот к победе.</p>
      <div class="menu-brief" aria-live="polite">
        <p><strong>Вы — Синие.</strong> <span id="menuOpponents">Противники: 3 бота.</span></p>
        <p><strong>Цели победы:</strong> Военная (штабы), Экономическая (доминирование + Рынок), Научная (Лаборатории)
        или по очкам к лимиту ходов. Прогресс и следующий шаг всегда видны вверху экрана.</p>
        <p><strong>Первый цикл:</strong> 1) нажмите «Дорога» и протяните путь от штаба к месторождению;
        2) в «Строительстве» поставьте «Добытчик»; 3) нажмите «Рейс» и укажите добытчик сборщику.</p>
      </div>
      <div class="menu-grid">
        <label class="setting-row" for="mSides"><span>Сторон в матче (1–8 игроков с ИИ)</span>
          <select id="mSides">
            <option value="2">2 — вы и 1 бот</option>
            <option value="3">3 — вы и 2 бота</option>
            <option value="4" selected>4 — вы и 3 бота</option>
            <option value="5">5 — вы и 4 бота</option>
            <option value="6">6 — вы и 5 ботов</option>
            <option value="7">7 — вы и 6 ботов</option>
            <option value="8">8 — вы и 7 ботов</option>
          </select></label>
        <label class="setting-row" for="mSeed"><span>Ключ карты (пусто — случайный)</span>
          <input id="mSeed" type="text" inputmode="numeric" placeholder="случайный" autocomplete="off" spellcheck="false" /></label>
      </div>
      <p id="menuError" class="net-status" role="status"></p>
      <p class="menu-hint">Каждый обычный старт выбирает новый ключ. Введите ключ, чтобы сыграть ту же карту
      повторно; он виден в меню партии (⚙) и в итоге матча. Карта, старты и нейтральные точки строятся по ключу.</p>
      <div class="settings-actions menu-actions">
        <button id="startStrategy" class="paper-button primary" type="button">Новая партия</button>
        <button id="startTutorial" class="paper-button accent-soft" type="button">Обучение (1 мин)</button>
        <button id="startBattle" class="paper-button secondary" type="button">Тактический бой</button>
      </div>

      <fieldset class="menu-scenarios">
        <legend>Быстрые сценарии для теста механик (без таймера)</legend>
        <div class="scenario-grid">
          ${SCENARIOS.map(
            (sc) => `<button type="button" class="paper-button scenario-card" data-scenario="${sc.id}">
              <span class="scenario-head"><strong>${escapeHtml(sc.title)}</strong><em class="scenario-badge">${escapeHtml(sc.badge)}</em></span>
              <span class="scenario-desc">${escapeHtml(sc.summary)}</span>
            </button>`,
          ).join("")}
        </div>
      </fieldset>

      <details class="menu-advanced">
        <summary>Тестовые настройки</summary>
        <div class="menu-grid">
          <label class="setting-row" for="mProfile"><span>Профиль</span>
            <select id="mProfile">
              <option value="normal" selected>Обычный (30 ходов)</option>
              <option value="fast">Быстрый тест (12 ходов, фиксированная карта)</option>
            </select></label>
          <label class="setting-row" for="mTimer"><span>Таймер хода</span>
            <select id="mTimer"><option value="60" selected>60 секунд</option><option value="30">30 секунд</option><option value="15">15 секунд (отладка)</option><option value="0">без таймера</option></select></label>
          <label class="setting-row" for="mLimit"><span>Лимит ходов (0 — по профилю)</span><input id="mLimit" type="number" min="0" max="60" value="0" /></label>
        </div>
        <fieldset class="menu-victories">
          <legend>Включённые победы</legend>
          <label><input type="checkbox" id="vMilitary" checked /> Военная</label>
          <label><input type="checkbox" id="vEconomic" checked /> Экономическая</label>
          <label><input type="checkbox" id="vScientific" checked /> Научная</label>
          <label><input type="checkbox" id="vPoints" checked /> По очкам</label>
        </fieldset>
        <p class="menu-hint">Тестовый профиль и победы нужны для контрольных прогонов. Быстрый тест играет
        на фиксированной карте: ключ на неё не влияет. Клавиши 1–4 отдают приказы и другим сторонам
        (hotseat), нетронутые стороны доигрывает бот.</p>
      </details>

      <fieldset class="menu-net">
        <legend>Сетевая комната на своём компьютере</legend>
        <div class="net-grid">
          <label class="setting-row" for="netServer"><span>Сервер</span>
            <input id="netServer" type="text" value="${new URLSearchParams(location.search).has("site") ? location.origin : DEFAULT_SERVER}" spellcheck="false" /></label>
          <label class="setting-row" for="netPlayers"><span>Мест</span>
            <select id="netPlayers"><option value="2" selected>2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option><option value="6">6</option><option value="7">7</option><option value="8">8</option></select></label>
          <label class="setting-row" for="netSeconds"><span>Секунд на ход</span>
            <select id="netSeconds"><option value="60" selected>60</option><option value="30">30</option><option value="15">15</option><option value="10">10 (минимум)</option></select></label>
        </div>
        <label class="net-check"><input type="checkbox" id="netBots" /> Пустые места занимают боты (хост может начать раньше)</label>
        <div class="net-actions">
          <button id="createRoom" class="paper-button primary" type="button">Создать комнату</button>
          <input id="netCode" class="net-code" type="text" placeholder="Код комнаты" maxlength="12" autocomplete="off" spellcheck="false" />
          <button id="joinRoom" class="paper-button secondary" type="button">Войти по коду</button>
        </div>
        <button id="resumeRoom" class="paper-button secondary wide" type="button" hidden></button>
        <p id="netStatus" class="net-status" role="status">${notice ? escapeHtml(notice) : ""}</p>
        <p class="menu-hint">Комната живёт в памяти сервера: <code>npm run server</code> в корне проекта, адрес
        по умолчанию 127.0.0.1:4281. Второй игрок открывает эту же страницу в другой вкладке и входит по коду.
        Токен места хранится только в этой вкладке и переживает F5. Сетевые комнаты играют на фиксированной
        карте быстрого профиля; ключ карты выбирает сервер.</p>
      </fieldset>
    </div>`;

  const q = <T extends HTMLElement>(sel: string) => menu.querySelector<T>(sel)!;
  const sidesSelect = q<HTMLSelectElement>("#mSides");
  const seedInput = q<HTMLInputElement>("#mSeed");
  const error = q<HTMLElement>("#menuError");
  const briefOpponents = q<HTMLElement>("#menuOpponents");
  const updateBrief = (): void => {
    const sides = Number(sidesSelect.value) || 4;
    const rivals = Math.max(1, sides - 1);
    const names = Array.from({ length: rivals }, (_, i) => FACTIONS[i + 1] ?? `Сторона ${i + 2}`);
    briefOpponents.textContent = `Противники: ${rivals} ${rivals === 1 ? "бот" : rivals < 5 ? "бота" : "ботов"} — ${names.join(", ")}.`;
  };
  sidesSelect.onchange = updateBrief;
  updateBrief();

  const startMatch = (): void => {
    error.textContent = "";
    error.dataset.tone = "ok";
    const rawSeed = seedInput.value.trim();
    let seed = randomSeed();
    let seedPinned = false;
    if (rawSeed.length > 0) {
      const value = Number(rawSeed);
      if (!Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
        error.textContent = "Ключ карты — целое число от 0 до 2147483647. Пустое поле даёт новый случайный ключ.";
        error.dataset.tone = "warn";
        return;
      }
      seed = value;
      seedPinned = true;
    }
    const limit = Number(q<HTMLInputElement>("#mLimit").value) | 0;
    const setup: StrategySetup = {
      profile: q<HTMLSelectElement>("#mProfile").value === "fast" ? "fast" : "normal",
      sides: Number(sidesSelect.value),
      seed,
      seedPinned,
      planSeconds: Number(q<HTMLSelectElement>("#mTimer").value),
      turnLimit: limit > 0 ? limit : null,
      victory: {
        military: q<HTMLInputElement>("#vMilitary").checked,
        economic: q<HTMLInputElement>("#vEconomic").checked,
        scientific: q<HTMLInputElement>("#vScientific").checked,
        points: q<HTMLInputElement>("#vPoints").checked,
      },
    };
    hideStartScreen();
    h.onStartStrategy(setup);
  };
  q<HTMLButtonElement>("#startStrategy").onclick = startMatch;
  q<HTMLButtonElement>("#startTutorial").onclick = () => {
    hideStartScreen();
    h.onStartStrategy({
      ...DEFAULT_SETUP,
      profile: "normal",
      sides: 2,
      seed: 2026,
      seedPinned: true,
      planSeconds: 0,
      tutorial: true,
    });
  };
  q<HTMLButtonElement>("#startBattle").onclick = () => {
    hideStartScreen();
    h.onStartBattle();
  };
  for (const btn of menu.querySelectorAll<HTMLButtonElement>("[data-scenario]")) {
    btn.onclick = () => {
      const id = btn.dataset.scenario;
      if (!isScenarioId(id)) return;
      const meta = getScenarioMeta(id);
      hideStartScreen();
      h.onStartStrategy(scenarioSetup(id, meta.sides));
    };
  }

  const status = q<HTMLElement>("#netStatus");
  const setStatus = (text: string, tone: "ok" | "warn" = "ok"): void => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const server = (): string => normalizeServerUrl(q<HTMLInputElement>("#netServer").value);
  q<HTMLButtonElement>("#createRoom").onclick = () => {
    void (async () => {
      try {
        setStatus("Создаём комнату…");
        const handles = await createRoom(server(), {
          expectedPlayers: Number(q<HTMLSelectElement>("#netPlayers").value),
          botsFill: q<HTMLInputElement>("#netBots").checked,
          planSeconds: Number(q<HTMLSelectElement>("#netSeconds").value),
        });
        saveRoom(handles);
        showRoomLobby(handles, h);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err), "warn");
      }
    })();
  };
  q<HTMLButtonElement>("#joinRoom").onclick = () => {
    const code = q<HTMLInputElement>("#netCode").value.trim();
    if (code.length < 4) {
      setStatus("Введите код комнаты (4–12 символов).", "warn");
      return;
    }
    void joinRoomByCode(server(), code, h, setStatus);
  };

  const saved = loadRoom();
  const resume = q<HTMLButtonElement>("#resumeRoom");
  if (saved) {
    resume.hidden = false;
    resume.textContent = `Продолжить комнату ${saved.code} (место ${saved.seat + 1})`;
    resume.onclick = () => {
      void resumeRoom(saved, h);
    };
  }
}

async function joinRoomByCode(
  server: string,
  code: string,
  h: MenuHandlers,
  setStatus: (text: string, tone?: "ok" | "warn") => void,
): Promise<void> {
  try {
    setStatus("Входим в комнату…");
    const saved = loadRoom(code);
    if (saved && saved.server === server) {
      await resumeRoom(saved, h);
      return;
    }
    const handles = await joinRoom(server, code);
    saveRoom(handles);
    showRoomLobby(handles, h);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "warn");
  }
}

async function resumeRoom(saved: RoomHandles, h: MenuHandlers): Promise<void> {
  try {
    const snap = await roomState(saved);
    if (snap.phase !== "lobby" && snap.view) {
      hideStartScreen();
      h.onStartNet(saved, snap);
      return;
    }
    showRoomLobby(saved, h, snap);
  } catch {
    showStartScreen(h, `Комната ${saved.code} недоступна: сервер перезапущен или ход уже не восстановить. Создайте новую.`);
  }
}

/** Лобби комнаты: ждём второго игрока, хост может начать или заполнить пустые места ботами. */
export function showRoomLobby(handles: RoomHandles, h: MenuHandlers, first?: RoomSnapshot): void {
  const menu = document.getElementById("menu")!;
  menu.hidden = false;
  menu.innerHTML = `
    <div class="hud-island menu-card room-lobby" role="dialog" aria-labelledby="lobbyTitle">
      <h1 id="lobbyTitle">Комната ${handles.code}</h1>
      <p class="menu-lead">Вы — место ${handles.seat + 1}. Ждём остальные места; ход закроется, когда все
      отправят план или истечёт таймер сервера.</p>
      <div class="lobby-grid">
        <div><span class="lobby-label">Сервер</span><strong>${escapeHtml(handles.server)}</strong></div>
        <div><span class="lobby-label">Мест в комнате</span><strong id="lobbyPlayers">—</strong></div>
        <div><span class="lobby-label">Таймер хода</span><strong id="lobbyTimer">—</strong></div>
        <div><span class="lobby-label">Фаза</span><strong id="lobbyPhase">лобби</strong></div>
      </div>
      <ul id="lobbySeats" class="lobby-seats" aria-label="Места комнаты"></ul>
      <p id="lobbyError" class="net-status" role="status"></p>
      <div class="settings-actions">
        <button id="lobbyLeave" class="paper-button secondary" type="button">В меню</button>
        <button id="lobbyStart" class="paper-button primary" type="button" hidden>Начать матч</button>
      </div>
      <p class="menu-hint">Код комнаты: <strong>${handles.code}</strong>. Второй игрок открывает страницу
      в другой вкладке и вводит этот код в разделе сетевой комнаты. Если при создании включили ботов,
      хост может начать раньше — пустые места займут они.</p>
    </div>`;

  const q = <T extends HTMLElement>(sel: string) => menu.querySelector<T>(sel)!;
  const errorBox = q<HTMLElement>("#lobbyError");
  const startBtn = q<HTMLButtonElement>("#lobbyStart");
  let inFlight = false;
  let disposed = false;
  let timer = 0;

  const render = (snap: RoomSnapshot): void => {
    const joined = snap.seats.filter((s) => s.kind === "bot" || s.joined).length;
    q("#lobbyPlayers").textContent = `${joined}/${snap.expectedPlayers}`;
    q("#lobbyTimer").textContent = `${snap.planSeconds} с на ход`;
    q("#lobbyPhase").textContent = snap.phase === "lobby" ? "лобби" : snap.phase === "planning" ? "ход идёт" : "завершено";
    q("#lobbySeats").innerHTML = snap.seats
      .map((seat) => {
        const who = seat.kind === "bot" ? "бот" : seat.joined ? (seat.seat === handles.seat ? "вы" : "игрок") : "свободно";
        const ready = seat.kind === "bot" ? "готов" : seat.ready ? "готов" : "не готов";
        return `<li class="lobby-seat"><span class="seat-name">Место ${seat.seat + 1}: ${who}</span><span class="seat-state">${ready}</span></li>`;
      })
      .join("");
    startBtn.hidden = !snap.you.isHost || snap.phase !== "lobby";
    startBtn.disabled = false;
    startBtn.textContent = "Начать матч";
  };

  const stop = (): void => {
    disposed = true;
    window.clearTimeout(timer);
  };

  const tick = async (): Promise<void> => {
    if (disposed) return;
    if (inFlight) return;
    inFlight = true;
    try {
      const snap = await roomState(handles);
      if (disposed) return;
      errorBox.textContent = "";
      errorBox.dataset.tone = "ok";
      render(snap);
      if (snap.phase !== "lobby" && snap.view) {
        stop();
        hideStartScreen();
        h.onStartNet(handles, snap);
        return;
      }
    } catch (err) {
      errorBox.textContent = err instanceof Error ? err.message : String(err);
      errorBox.dataset.tone = "warn";
    } finally {
      inFlight = false;
      if (!disposed) timer = window.setTimeout(() => void tick(), 900);
    }
  };

  startBtn.onclick = () => {
    void (async () => {
      startBtn.disabled = true;
      try {
        await startRoom(handles);
        await tick();
      } catch (err) {
        errorBox.textContent = err instanceof Error ? err.message : String(err);
        errorBox.dataset.tone = "warn";
        startBtn.disabled = false;
      }
    })();
  };
  q<HTMLButtonElement>("#lobbyLeave").onclick = () => {
    stop();
    showStartScreen(h);
  };

  if (first) render(first);
  timer = window.setTimeout(() => void tick(), 300);
}

export function hideStartScreen(): void {
  const menu = document.getElementById("menu");
  if (menu) menu.hidden = true;
}

/** Настройки готового сценария: без таймера, все победы включены, ключ закреплён за сценарием. */
export function scenarioSetup(scenario: ScenarioId, sides = getScenarioMeta(scenario).sides): StrategySetup {
  return {
    profile: scenario === "eight-sides" ? "normal" : "fast",
    scenario,
    sides,
    seed: 1,
    seedPinned: true,
    planSeconds: 0,
    turnLimit: null,
    victory: { military: true, economic: true, scientific: true, points: true },
  };
}

/** Настройки из адресной строки для отладки и автоматических прогонов: ?mode=strategy&scenario=naval или ?mode=strategy&profile=fast&sides=2&seed=7 */
export function setupFromParams(params: URLSearchParams): StrategySetup {
  const num = (key: string, fallback: number): number => {
    const v = Number(params.get(key));
    return Number.isFinite(v) && params.get(key) !== null ? v : fallback;
  };
  const sc = params.get("scenario");
  if (isScenarioId(sc)) {
    const base = scenarioSetup(sc);
    const limit = num("limit", 0);
    return {
      ...base,
      planSeconds: params.get("timer") !== null ? num("timer", 0) : 0,
      turnLimit: limit > 0 ? limit : null,
    };
  }
  const limit = num("limit", 0);
  const seedParam = params.get("seed");
  return {
    profile: params.get("profile") === "fast" ? "fast" : "normal",
    scenario: null,
    tutorial: params.get("tutorial") === "1",
    sides: Math.max(2, Math.min(8, num("sides", DEFAULT_SETUP.sides))),
    seed: seedParam !== null ? num("seed", randomSeed()) : randomSeed(),
    seedPinned: seedParam !== null,
    planSeconds: num("timer", DEFAULT_SETUP.planSeconds),
    turnLimit: limit > 0 ? limit : null,
    victory: {
      military: params.get("vMil") !== "0",
      economic: params.get("vEco") !== "0",
      scientific: params.get("vSci") !== "0",
      points: params.get("vPts") !== "0",
    },
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;"));
}
