import type { AttackTiming } from "@cardboard/sim";
import { PEN_CSS } from "./world";

export interface HudHandlers {
  onPlayer(p: number): void;
  onConfirm(): void;
  onSkip(): void;
  onTiming(t: AttackTiming): void;
  onMaxGroup(n: number): void;
  onAp(n: number): void;
  onBots(on: boolean): void;
  onTickMs(ms: number): void;
  onReset(): void;
  /** «Оборона» для выбранной группы (бесплатная стойка). */
  onDefend(): void;
  /** Снять приказы с выбранных бойцов и вернуть их ОД. */
  onClearOrders(): void;
  /** Отозвать один приказ из списка плана по его позиции. */
  onWithdraw(index: number): void;
  /** Выход в стартовое меню; без обработчика кнопка скрыта. */
  onMenu?(): void;
}

export interface PlanEntry {
  label: string;
  units: number;
  cost: number;
}

export interface Hud {
  setActive(p: number): void;
  setAp(used: number, total: number): void;
  setStats(text: string): void;
  setBusy(busy: boolean): void;
  /** Optional scene hook: updates the visible phase and turn counter. */
  setPhase?(phase: "planning" | "resolving", turn?: number): void;
  /** Optional scene hook: shows the current selection against the group limit. */
  setSelection?(count: number, max: number): void;
  /** Optional scene hook: planned orders with per-order cost and a withdraw button. */
  setPlan?(entries: readonly PlanEntry[]): void;
  /** Optional scene hook: contextual status under the group card (route forecast, limits, AP left). */
  setPreview?(info: { text: string; tone: "ok" | "warn" | "idle" } | null): void;
  toast(msg: string): void;
}

const FACTIONS = ["Синие", "Красные", "Зелёные", "Фиолетовые"] as const;

export function createHud(h: HudHandlers, init: { players: number; maxGroup: number; ap: number }): Hud {
  const root = document.getElementById("hud")!;
  root.innerHTML = `
    <section class="hud-island hud-top-left" aria-label="Состояние хода">
      <div class="turn-line">
        <span class="turn-label">Ход</span>
        <strong id="turnNumber" class="turn-number">1</strong>
        <span class="turn-divider" aria-hidden="true"></span>
        <span id="phaseLabel" class="phase-label">Планирование</span>
      </div>
      <div class="active-side"><span id="sideSwatch" class="side-swatch" aria-hidden="true"></span><span>Ваш приказ:</span><strong id="activeName" class="side-name">Синие</strong></div>
    </section>

    <div class="settings-trigger">
      <button id="settingsToggle" class="paper-button" type="button" aria-expanded="false" aria-controls="settingsPanel">⚙ Настройки</button>
    </div>

    <aside id="settingsPanel" class="hud-island settings-panel" aria-label="Настройки боя" hidden>
      <div class="panel-heading">
        <div><h2>Листок боя</h2><p>Стороны, правила и скорость просмотра</p></div>
        <button id="settingsClose" class="paper-button panel-close" type="button" aria-label="Закрыть настройки">Закрыть</button>
      </div>
      <section class="setting-group" aria-labelledby="playersLabel">
        <h3 id="playersLabel" class="setting-title">Сейчас приказы отдаёт</h3>
        <div id="players" class="faction-list"></div>
      </section>
      <section class="setting-group" aria-label="Параметры боя">
        <h3 class="setting-title">Правила боя</h3>
        <label class="setting-row" for="timing"><span>Момент залпа</span>
          <select id="timing">
            <option value="zone">Во время движения</option>
            <option value="start">В начале хода</option>
            <option value="end">После движения</option>
          </select>
        </label>
        <label class="setting-row" for="maxGroup"><span>Бойцов в одной группе</span><input id="maxGroup" type="number" min="1" max="60" value="${init.maxGroup}" /></label>
        <label class="setting-row" for="apTotal"><span>Очков действий на сторону</span><input id="apTotal" type="number" min="1" max="60" value="${init.ap}" /></label>
        <label class="setting-row check-row" for="bots"><input id="bots" type="checkbox" checked /><span>Боты играют за остальные стороны</span></label>
      </section>
      <section class="setting-group" aria-label="Просмотр и диагностика">
        <h3 class="setting-title">Просмотр</h3>
        <label class="setting-row" for="tickMs"><span>Скорость тика, мс</span><input id="tickMs" type="number" min="50" max="3000" step="50" value="500" /></label>
        <div id="stats" class="stats-line">Показатели появятся после первого хода</div>
      </section>
      <div class="settings-actions"><button id="toMenu" class="paper-button secondary" type="button" ${h.onMenu ? "" : "hidden"}>В меню</button><button id="reset" class="paper-button secondary" type="button">Начать новый бой</button></div>
    </aside>

    <section class="hud-island group-card" aria-label="Выбранная группа и подсказки">
      <div class="group-heading"><strong class="group-title">Группа / приказ</strong><span class="group-count"><span id="selectionCount">0</span> / <span id="selectionMax">${init.maxGroup}</span> бойцов</span></div>
      <p id="groupContext" class="group-context">Клик ЛКМ по своему бойцу или рамка ЛКМ — выбор. ПКМ по земле — маршрут, ПКМ по видимому врагу — залп.</p>
      <div class="order-bar" role="group" aria-label="Приказы выбранной группе">
        <button id="defend" class="paper-button mini" type="button" title="Стойка «Оборона», бесплатно (D)">Оборона <span class="key-hint">D</span></button>
        <button id="clearOrders" class="paper-button mini" type="button" title="Снять приказы с выбранных и вернуть ОД (Delete)">Снять приказ</button>
      </div>
      <p id="previewHint" class="preview-hint" role="status" hidden></p>
      <div class="route-key" aria-label="Легенда маршрута"><span><i class="route-solid"></i>достижимо за ход</span><span><i class="route-dashed"></i>остаток маршрута</span></div>
      <details class="help-details"><summary>Управление и обозначения</summary><p>Клик ЛКМ выбирает ближайшего своего бойца, рамка — группу; Shift добавляет или убирает бойца, клик по пустой земле снимает выбор, Esc тоже. ПКМ по земле задаёт маршрут до точки, ПКМ по видимому врагу — залп по его позиции (стреляют только достающие бойцы), протяжка ПКМ рисует путь свободной формы, Shift+ПКМ — приказ атаки в точку. Сплошная линия — достижимая часть пути в этот ход, пунктир — оставшаяся. Колесо приближает; средняя кнопка или WASD двигают карту. Клавиши 1–${init.players} меняют сторону, Enter подтверждает ход, D — оборона, Delete — снять приказ, Esc ускоряет просмотр.</p></details>
    </section>

    <section class="hud-island action-card" aria-label="Подтверждение хода">
      <div class="ap-readout"><span>ОД потрачено</span><strong id="ap">0 / 0</strong></div>
      <div id="apRemaining" class="ap-remaining">0 очков осталось · 1 ОД за приказ группе, оборона бесплатна</div>
      <div class="plan-block">
        <div class="plan-head"><span id="planSummary" class="plan-summary">План: приказов нет</span></div>
        <ol id="planList" class="plan-list" aria-label="Планируемые приказы"></ol>
      </div>
      <p id="actionHint" class="action-hint">Проверьте приказы сторон, затем запустите одновременное исполнение.</p>
      <div class="action-buttons">
        <button id="skip" class="paper-button secondary" type="button" aria-label="Ускорить просмотр боя" hidden>Ускорить</button>
        <button id="confirm" class="paper-button primary" type="button">Подтвердить ход</button>
      </div>
    </section>`;

  const q = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const players = q<HTMLDivElement>("players");
  const panel = q<HTMLElement>("settingsPanel");
  const settingsToggle = q<HTMLButtonElement>("settingsToggle");
  const confirmButton = q<HTMLButtonElement>("confirm");
  const skipButton = q<HTMLButtonElement>("skip");
  const actionHint = q<HTMLElement>("actionHint");
  const planList = q<HTMLOListElement>("planList");
  const planSummary = q<HTMLElement>("planSummary");
  const previewHint = q<HTMLElement>("previewHint");
  const defendButton = q<HTMLButtonElement>("defend");
  const clearOrdersButton = q<HTMLButtonElement>("clearOrders");
  let phase: "planning" | "resolving" = "planning";
  let turn = 1;
  let timer: number | undefined;
  let planKey = "";
  let previewKey = "";

  /** Русские формы: 1 боец, 2 бойца, 5 бойцов. */
  const count = (n: number, one: string, few: string, many: string): string =>
    `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;

  const syncControls = () => {
    const resolving = phase === "resolving";
    defendButton.disabled = resolving;
    clearOrdersButton.disabled = resolving;
    planList.querySelectorAll<HTMLButtonElement>("button").forEach((button) => (button.disabled = resolving));
  };

  const setPanelOpen = (open: boolean) => {
    panel.hidden = !open;
    settingsToggle.setAttribute("aria-expanded", String(open));
    if (open) q<HTMLButtonElement>("settingsClose").focus();
    else settingsToggle.focus();
  };

  for (let p = 0; p < init.players; p++) {
    const button = document.createElement("button");
    const name = FACTIONS[p] ?? `Сторона ${p + 1}`;
    button.type = "button";
    button.className = "faction-button";
    button.dataset.player = String(p);
    button.textContent = name;
    button.style.backgroundColor = PEN_CSS[p] ?? "#555";
    button.title = `Отдавать приказы стороне «${name}»`;
    button.onclick = () => h.onPlayer(p);
    players.appendChild(button);
  }

  settingsToggle.onclick = () => setPanelOpen(panel.hasAttribute("hidden"));
  q<HTMLButtonElement>("settingsClose").onclick = () => setPanelOpen(false);
  q<HTMLSelectElement>("timing").onchange = (e) => h.onTiming((e.target as HTMLSelectElement).value as AttackTiming);
  q<HTMLInputElement>("maxGroup").onchange = (e) => h.onMaxGroup(Math.min(60, Math.max(1, Number((e.target as HTMLInputElement).value) | 0)));
  q<HTMLInputElement>("apTotal").onchange = (e) => h.onAp(Math.min(60, Math.max(1, Number((e.target as HTMLInputElement).value) | 0)));
  q<HTMLInputElement>("bots").onchange = (e) => h.onBots((e.target as HTMLInputElement).checked);
  q<HTMLInputElement>("tickMs").onchange = (e) => h.onTickMs(Math.min(3000, Math.max(50, Number((e.target as HTMLInputElement).value) | 0)));
  confirmButton.onclick = () => h.onConfirm();
  skipButton.onclick = () => h.onSkip();
  defendButton.onclick = () => h.onDefend();
  clearOrdersButton.onclick = () => h.onClearOrders();
  q<HTMLButtonElement>("reset").onclick = () => h.onReset();
  q<HTMLButtonElement>("toMenu").onclick = () => h.onMenu?.();

  const toastEl = document.getElementById("toast")!;
  const setPhase = (next: "planning" | "resolving", nextTurn = turn) => {
    phase = next;
    turn = Math.max(1, nextTurn | 0);
    q("turnNumber").textContent = String(turn);
    q("phaseLabel").textContent = phase === "planning" ? "Планирование" : "Исполнение";
    const resolving = phase === "resolving";
    confirmButton.disabled = resolving;
    skipButton.hidden = !resolving;
    actionHint.textContent = resolving
      ? "Одновременное исполнение."
      : "Приказы будут исполнены одновременно.";
    skipButton.textContent = "Ускорить";
    confirmButton.textContent = resolving ? "Исполнение…" : "Подтвердить ход";
    syncControls();
  };

  return {
    setActive(p) {
      players.querySelectorAll<HTMLButtonElement>("button").forEach((button, i) => button.classList.toggle("active", i === p));
      const name = FACTIONS[p] ?? `Сторона ${p + 1}`;
      q("activeName").textContent = name;
      q("sideSwatch").setAttribute("style", `background-color:${PEN_CSS[p] ?? "#555"}`);
    },
    setAp(used, total) {
      const spent = Math.max(0, used | 0);
      const budget = Math.max(0, total | 0);
      const remaining = Math.max(0, budget - spent);
      q("ap").textContent = `${spent} / ${budget}`;
      q("apRemaining").textContent = `${remaining} ${remaining === 1 ? "очко" : remaining > 1 && remaining < 5 ? "очка" : "очков"} осталось · 1 ОД за приказ группе, оборона бесплатна`;
    },
    setStats(text) {
      q("stats").textContent = text || "Показатели появятся после первого хода";
    },
    setBusy(busy) {
      if (busy) setPhase("resolving");
      else if (phase === "resolving") setPhase("planning", turn);
    },
    setPhase,
    setSelection(picked, max) {
      const selected = Math.max(0, picked | 0);
      const limit = Math.max(1, max | 0);
      q("selectionCount").textContent = String(selected);
      q("selectionMax").textContent = String(limit);
      q("groupContext").textContent = selected === 0
        ? "Клик ЛКМ по своему бойцу или рамка ЛКМ — выбор. ПКМ по земле — маршрут, ПКМ по видимому врагу — залп."
        : selected > limit
          ? `Выбрано ${selected}; предел одного приказа — ${limit}. Уменьшите группу или измените лимит в настройках.`
          : selected === limit
            ? `Выбрано ${selected} из ${limit} — предел группы. Shift-клик по своему убирает его, освобождая место.`
            : `Выбрано ${selected} из ${limit}. ПКМ по земле — маршрут, ПКМ по врагу или Shift+ПКМ — залп, D — оборона, Delete — снять приказ.`;
    },
    setPlan(entries) {
      const key = entries.map((e) => `${e.label}:${e.units}:${e.cost}`).join("|");
      if (key === planKey) return;
      planKey = key;
      const total = entries.reduce((sum, e) => sum + e.cost, 0);
      planSummary.textContent = entries.length === 0 ? "План: приказов нет" : `План: ${count(entries.length, "приказ", "приказа", "приказов")} · ${total} ОД`;
      planList.replaceChildren();
      entries.forEach((entry, index) => {
        const item = document.createElement("li");
        item.className = "plan-item";
        const text = document.createElement("span");
        text.className = "plan-text";
        text.textContent = `${index + 1}. ${entry.label} · ${count(entry.units, "боец", "бойца", "бойцов")}`;
        const cost = document.createElement("span");
        cost.className = "plan-cost";
        cost.textContent = entry.cost === 0 ? "0 ОД" : `${entry.cost} ОД`;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "plan-remove";
        remove.textContent = "×";
        remove.title = `Отозвать приказ ${index + 1} и вернуть ${entry.cost} ОД`;
        remove.setAttribute("aria-label", remove.title);
        remove.onclick = () => h.onWithdraw(index);
        item.append(text, cost, remove);
        planList.append(item);
      });
      syncControls();
    },
    setPreview(info) {
      const key = info ? `${info.tone}|${info.text}` : "";
      if (key === previewKey) return;
      previewKey = key;
      previewHint.hidden = !info;
      previewHint.textContent = info?.text ?? "";
      if (info) previewHint.dataset.tone = info.tone;
      else delete previewHint.dataset.tone;
    },
    toast(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add("show");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => toastEl.classList.remove("show"), 2400);
    },
  };
}
