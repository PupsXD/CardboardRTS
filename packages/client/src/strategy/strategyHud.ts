import { commandCost } from "@cardboard/sim";
import type { BuildingKind, MatchConfig, PublicRules, ResearchId, ResourceKind, SideId, SpyOp, UnitRole } from "@cardboard/sim";
import { PEN_CSS } from "../world";
import { ICO } from "./icons";
import type { OnboardingState } from "./onboarding";
import {
  BUILDING_DESC,
  BUILDING_LABEL,
  FACTIONS,
  RESEARCH_EFFECT,
  RESEARCH_LABEL,
  ROLE_LABEL,
  SPY_OP_LABEL,
} from "./labels";

export interface RosterUnit {
  id: number;
  role: UnitRole;
  hp: number;
  maxHp: number;
  stats: string;
  status: string;
  tone: "idle" | "active" | "warn" | "plan";
  selected: boolean;
}

export interface DiplomacyRival {
  id: SideId;
  name: string;
  color: string;
  eliminated: boolean;
  score: number;
  points: number;
  truceTurns: number;
  plannedDiplomacy: "truce" | "war" | null;
  plannedTrade: string | null;
}

export type ResearchStatus = Record<
  ResearchId,
  { state: "done" | "active" | "planned" | "locked" | "available"; badge?: string; reason?: string }
>;

export interface BuildQueueEntry {
  building: BuildingKind;
  label: string;
  cost: string;
}

export interface StrategyHudHandlers {
  onSide(side: number): void;
  onConfirm(): void;
  onSkip(): void;
  onTickMs(ms: number): void;
  onRestart(): void;
  onMenu(): void;
  onDefend(): void;
  onStop(): void;
  onClearOrders(): void;
  onWithdraw(index: number): void;
  onBuildMode(kind: BuildingKind): void;
  onRoadMode(): void;
  onHaulMode(): void;
  onRepairMode(): void;
  onSpyMode(op: SpyOp): void;
  onProduce(role: UnitRole): void;
  onResearch(id: ResearchId): void;
  onCancelMode(): void;
  onOverview(): void;
  onHome(): void;
  onTutorialToggle(): void;
  onTutorialDismiss(): void;
  onMinimapJump?(nx: number, ny: number): void;
  onPanelChange?(): void;
  onSelectUnit?(id: number): void;
  onCancelBuildQueue?(index: number): void;
  onDiplomacy?(target: SideId, action: "truce" | "war"): void;
  onTrade?(target: SideId, giveResource: ResourceKind, giveAmount: number, wantResource: ResourceKind, wantAmount: number): void;
}

export interface VictoryItem {
  kind: "military" | "economic" | "scientific" | "points";
  label: string;
  short: string;
  detail: string;
  nextStep: string;
  ratio: number;
}

export interface EconomyDisplay {
  supplies: number;
  fuel: number;
  income: number;
  fuelIncome: number;
  expectedMaterials: number;
  expectedFuel: number;
  apUsed: number;
  apTotal: number;
  energyCap: number;
  energyUse: number;
  activeHauls: number;
  pausedHauls: number;
  pauseSummary: string | null;
}

/** Доступность кнопок: ключ — data-action кнопки, значение — состояние. */
export type ActionAvailability = Record<string, { enabled: boolean; title?: string; hidden?: boolean }>;

export interface StrategyHud {
  setSide(p: number, sides: number): void;
  setPhase(phase: "planning" | "resolving" | "waiting" | "finished", turn: number, turnLimit: number): void;
  setTimer(secondsLeft: number | null): void;
  setNet(info: { room: string; seat: string; ready: string; detail: string; tone: "ok" | "warn" }): void;
  setEconomy(e: EconomyDisplay): void;
  setProgress(lines: string[]): void;
  setVictory(items: VictoryItem[]): void;
  setSelection(text: string, count?: number, detail?: string | null): void;
  setActions(av: ActionAvailability): void;
  setResearchState?(states: ResearchStatus): void;
  setProduceQueueMeta?(used: number, max: number, hasBarracks: boolean): void;
  setRoster?(units: readonly RosterUnit[]): void;
  setDiplomacy?(rivals: readonly DiplomacyRival[], budget: { supplies: number; fuel: number }): void;
  setBuildQueue?(entries: readonly BuildQueueEntry[]): void;
  setMode(text: string | null, placing?: boolean): void;
  setOverview(overview: boolean): void;
  setPlan(entries: readonly { label: string; units: number; cost: string }[]): void;
  setLog(lines: string[]): void;
  setBusy(busy: boolean): void;
  setPreview(info: { text: string; tone: "ok" | "warn" | "idle" } | null): void;
  /** Памятка сценария или первых ходов; null — скрыть. */
  setOpening(text: string | null): void;
  /** Интерактивный пошаговый онбординг; null — скрыть. */
  setOnboarding(state: OnboardingState | null): void;
  /** Открыт ли каталог строительства (нужно для шага онбординга). */
  isBuildPanelOpen(): boolean;
  /** Canvas живой мини-карты для рендера из сцены. */
  minimapCanvas(): HTMLCanvasElement | null;
  showResult(title: string, lines: string[]): void;
  hideResult(): void;
  toast(msg: string): void;
}

const BUILDINGS: BuildingKind[] = [
  "extractor",
  "depot",
  "power",
  "barracks",
  "factory",
  "airfield",
  "shipyard",
  "radar",
  "lab",
  "market",
];

const PRODUCE_GROUPS: readonly { title: string; roles: UnitRole[] }[] = [
  { title: "Инфраструктура (Штаб)", roles: ["harvester", "engineer"] },
  { title: "Пехота (Штаб или Казарма)", roles: ["scout", "line", "spy"] },
  { title: "Техника (Завод)", roles: ["armor"] },
  { title: "Авиация (Аэродром)", roles: ["drone", "aircraft"] },
  { title: "Флот (Верфь)", roles: ["naval"] },
];

const RESEARCHES: ResearchId[] = ["industry", "logistics", "science", "warfare"];
const SPY_OPS: SpyOp[] = ["recon", "sabotage", "infiltrate"];

const VICTORY_ICO: Record<VictoryItem["kind"], string> = {
  military: ICO.victoryMilitary,
  economic: ICO.victoryEconomic,
  scientific: ICO.victoryScience,
  points: ICO.victoryPoints,
};

function priceTag(mat: number, fuel: number): string {
  const parts: string[] = [];
  if (mat > 0) parts.push(`${mat} мат.`);
  if (fuel > 0) parts.push(`${fuel} топл.`);
  return parts.join(" + ") || "0";
}

export function createStrategyHud(
  h: StrategyHudHandlers,
  init: {
    sides: number;
    rules: PublicRules;
    config: MatchConfig;
    net?: boolean;
    seed?: number | null;
    seedPinned?: boolean;
    fixedMap?: boolean;
    scenarioTitle?: string | null;
  },
): StrategyHud {
  const root = document.getElementById("hud")!;
  const costs = init.rules.costs;

  const buildButtons = BUILDINGS.map((k) => {
    const price = commandCost({ kind: "build", unit: 0, building: k, at: [0, 0] }, init.config);
    const st = init.config.buildings[k];
    const pwr = k === "power" ? ` · +${st.power} эн.` : st.power > 0 ? ` · −${st.power} эн.` : "";
    return `<li>
      <button type="button" class="paper-button build-option" data-action="build:${k}">
        <span class="opt-main"><strong>${BUILDING_LABEL[k]}</strong><em class="opt-desc">${BUILDING_DESC[k]}</em></span>
        <span class="opt-cost">${priceTag(price.supplies, price.fuel ?? 0)} · ${price.ap} ОД${pwr}</span>
      </button>
      <small data-reason="build:${k}"></small>
    </li>`;
  }).join("");

  const produceSections = PRODUCE_GROUPS.map((grp) => {
    const items = grp.roles
      .map((r) => {
        const rs = init.config.roles[r];
        return `<li>
          <button type="button" class="paper-button build-option" data-action="produce:${r}">
            <span class="opt-main"><strong>${ROLE_LABEL[r]}</strong><em class="opt-desc">HP ${rs.hp}${rs.dmg > 0 ? ` · урон ${rs.dmg}` : ""} · ${rs.buildTurns} ход.</em></span>
            <span class="opt-cost">${priceTag(rs.cost, rs.fuelCost)} · 1 ОД</span>
          </button>
          <small data-reason="produce:${r}"></small>
        </li>`;
      })
      .join("");
    return `<div class="catalog-group"><h4>${grp.title}</h4><ul class="catalog-grid">${items}</ul></div>`;
  }).join("");

  const researchItems = RESEARCHES.map((r) => {
    const rs = init.config.research[r];
    return `<li class="research-item" data-research-item="${r}">
      <button type="button" class="paper-button build-option" data-action="research:${r}">
        <span class="opt-main">
          <span class="opt-head"><strong>${RESEARCH_LABEL[r]}</strong><span class="opt-status" data-research-badge="${r}" hidden></span></span>
          <em class="opt-desc">${RESEARCH_EFFECT[r]} (${rs.turns} ход.)</em>
        </span>
        <span class="opt-cost">${priceTag(rs.supplies, rs.fuel ?? 0)} · 1 ОД</span>
      </button>
      <small data-reason="research:${r}"></small>
    </li>`;
  }).join("");

  const spyButtons = SPY_OPS.map(
    (op) =>
      `<button type="button" class="dock-mini-btn" data-action="spy:${op}">${SPY_OP_LABEL[op]} <span class="dock-badge">${costs.spy[op]}</span></button>`,
  ).join("");

  root.innerHTML = `
    <header class="top-bar" aria-label="Состояние партии и ресурсы">
      <div class="top-turn">
        <div class="turn-readout">
          <span class="turn-label">Ход</span>
          <strong id="turnNumber" class="turn-number">1</strong>
          <span id="turnLimit" class="turn-limit">/ ${init.rules.turnLimit}</span>
        </div>
        <span class="top-sep" aria-hidden="true"></span>
        <span id="phaseLabel" class="phase-label">Планирование</span>
        <button id="sideTrigger" class="side-trigger" type="button" aria-expanded="false" aria-controls="sidePopover" title="${init.net ? "Ваша сторона" : "Активная сторона (клавиши 1–" + init.sides + " для смены)"}">
          <span id="sideSwatch" class="side-swatch" aria-hidden="true"></span>
          <strong id="activeName" class="side-name">Синие</strong>
          ${init.net ? "" : `<span class="side-caret">${ICO.chevron}</span>`}
        </button>
        <span id="timerBadge" class="timer-badge" hidden>1:00</span>
      </div>

      <div class="top-econ" aria-label="Ресурсы и логистика">
        <div class="econ-pill econ-mat" title="Стройматериалы: дороги, здания и пехота">
          ${ICO.materials}
          <strong id="supplies">0</strong>
          <em id="materialsFlow">+0</em>
        </div>
        <div class="econ-pill econ-fuel" title="Топливо: бронетехника, дроны, самолёты и флот">
          ${ICO.fuel}
          <strong id="fuel">0</strong>
          <em id="fuelFlow">0</em>
        </div>
        <div class="econ-pill econ-energy" title="Энергия: потребление / выработка">
          ${ICO.energy}
          <strong id="energy">0/0</strong>
        </div>
        <div id="haulStatus" class="econ-pill econ-haul" data-tone="idle" title="Активные рейсы сборщиков">
          ${ICO.haul}
          <span>0 рейсов</span>
        </div>
        <span id="income" hidden>0</span>
      </div>

      <div class="top-right-group">
        <button id="victoryStrip" class="victory-strip" type="button" aria-expanded="false" aria-controls="victoryCard" title="Цели победы — нажмите для подробностей">
          <span id="victoryStripPills" class="victory-strip-pills"></span>
          <span class="victory-strip-caret">${ICO.chevron}</span>
        </button>
        <div class="top-utils">
          <button id="victoryToggle" class="chrome-btn victory-toggle" type="button" aria-expanded="false" aria-controls="victoryCard">${ICO.victoryPoints}<span>Цели</span></button>
          <button id="tutorialToggle" class="chrome-btn" type="button" aria-pressed="false" title="Пошаговое обучение первому циклу добычи">${ICO.tutorial}<span>Обучение</span></button>
          <button id="settingsToggle" class="chrome-btn" type="button" aria-expanded="false" aria-controls="settingsPanel">${ICO.settings}<span>Меню</span></button>
        </div>
      </div>
    </header>

    <aside id="sidePopover" class="hud-island side-popover" aria-label="Переключение стороны (hotseat)" hidden>
      <div class="popover-head"><span>Сторона под управлением</span><button id="sideClose" class="paper-button mini victory-close" type="button" aria-label="Закрыть">${ICO.close}</button></div>
      <div id="sideButtons" class="side-buttons" role="group" aria-label="Стороны"></div>
      <p class="popover-note">Нетронутые стороны на ходе доигрывает ИИ. Клавиши 1–${init.sides}.</p>
    </aside>

    <section id="victoryCard" class="hud-island victory-card" aria-label="Условия победы">
      <div class="victory-head">
        <strong>Цели победы</strong>
        <button id="victoryClose" class="paper-button mini victory-close" type="button" aria-label="Свернуть цели">${ICO.close}</button>
      </div>
      <ul id="victoryList" class="victory-list"></ul>
    </section>

    <section class="hud-island net-bar" id="netBar" aria-label="Сетевая комната" hidden>
      <div class="net-line"><strong id="netRoom">Комната</strong><span id="netSeat">место</span></div>
      <div class="net-detail"><span id="netReady">готовность</span><span class="net-sep">·</span><span id="netDetail">ход</span></div>
    </section>

    <aside id="settingsPanel" class="hud-island settings-panel" aria-label="Меню партии" hidden>
      <div class="panel-heading">
        <div><h2>Партия</h2><p>Скорость просмотра и новая игра</p></div>
        <button id="settingsClose" class="paper-button panel-close" type="button" aria-label="Закрыть меню">Закрыть</button>
      </div>
      <p id="mapKeyLine" class="panel-note"></p>
      <section class="setting-group" aria-label="Просмотр">
        <h3 class="setting-title">Просмотр</h3>
        <label class="setting-row" for="tickMs"><span>Скорость тика, мс</span><input id="tickMs" type="number" min="50" max="3000" step="50" value="500" /></label>
      </section>
      <div class="settings-actions">
        <button id="toMenu" class="paper-button secondary" type="button">В меню</button>
        <button id="restart" class="paper-button primary" type="button">${init.net ? "Новая комната" : "Новая партия"}</button>
      </div>
    </aside>

    <aside id="onboardCard" class="hud-island onboard-card" aria-label="Интерактивное обучение" hidden>
      <div class="onboard-head">
        <div class="onboard-step-meta">
          <span id="onboardDots" class="onboard-dots" aria-hidden="true"></span>
          <span id="onboardCounter" class="onboard-counter">Шаг 1 из 4</span>
        </div>
        <button id="onboardSkip" class="paper-button mini" type="button">Пропустить</button>
      </div>
      <strong id="onboardTitle" class="onboard-title"></strong>
      <p id="onboardBody" class="onboard-body"></p>
      <div id="onboardFooter" class="onboard-footer" hidden>
        <button id="onboardDone" class="paper-button primary onboard-cta" type="button">Понятно, играю сам</button>
      </div>
    </aside>

    <aside id="minimapDock" class="chrome-panel minimap-dock" aria-label="Тактическая мини-карта">
      <div class="minimap-head">
        <button id="overviewToggle" class="dock-mini-btn" type="button" aria-pressed="false" title="Обзор всей карты (M)">${ICO.map}<span>Карта</span></button>
        <button id="homeFocus" class="dock-mini-btn" type="button" title="К своему штабу (H)">${ICO.home}<span>Штаб</span></button>
        <button id="helpToggle" class="dock-mini-btn icon-only" type="button" aria-expanded="false" aria-controls="helpPopover" title="Управление и горячие клавиши">${ICO.help}</button>
      </div>
      <div class="minimap-frame">
        <canvas id="minimapCanvas" width="184" height="126" aria-label="Мини-карта: клик переносит камеру"></canvas>
      </div>
    </aside>

    <aside id="boardLegend" class="hud-island board-legend" aria-label="Легенда карты" hidden>
      <span><i class="water-swatch"></i>Вода · флот и авиация</span>
      <span><i class="hill-swatch"></i>Высоты · 80% хода</span>
      <span><i class="low-swatch"></i>Низины · 70% хода</span>
      <span><i class="road-swatch"></i>Дорога · ×2 и рейсы</span>
    </aside>

    <aside id="helpPopover" class="hud-island help-popover" aria-label="Управление и клавиши" hidden>
      <div class="popover-head"><span>Управление</span><button id="helpClose" class="paper-button mini victory-close" type="button" aria-label="Закрыть">${ICO.close}</button></div>
      <ul class="help-keys">
        <li><b>ЛКМ / рамка</b> — выбор бойца (Shift добавляет)</li>
        <li><b>ПКМ / протяжка</b> — маршрут или атака врага</li>
        <li><b>Shift + ПКМ</b> — залп по точке или вражеской дороге</li>
        <li><b>Колесо / WASD / СКМ</b> — масштаб и обзор, клик по мини-карте</li>
        <li><b>D / S / Del</b> — оборона, стоп, снять приказ</li>
        <li><b>M / H / Enter / Esc</b> — карта, штаб, ход, отмена</li>
      </ul>
    </aside>

    <div class="command-center" aria-label="Командная консоль">
      <aside id="buildPanel" class="hud-island catalog-drawer" aria-label="Каталог строительства" hidden>
        <div class="build-heading"><strong>Строительство</strong><button id="buildClose" class="paper-button mini" type="button">Закрыть</button></div>
        <p>Выберите постройку и кликните по площадке — свободный инженер выберется сам. Если все инженеры заняты, постройка встанет в очередь.</p>
        <ul class="catalog-grid">${buildButtons}</ul>
      </aside>

      <aside id="producePanel" class="hud-island catalog-drawer" aria-label="Производство юнитов" hidden>
        <div class="build-heading">
          <div><strong>Производство войск</strong> <span id="produceQueueMeta" class="queue-pill">Очередь 0/3</span></div>
          <button id="produceClose" class="paper-button mini" type="button">Закрыть</button>
        </div>
        <p>Заказы добавляются в очередь, не затирая друг друга. Казарма добавляет параллельный выпуск пехоты и +2 слота.</p>
        ${produceSections}
      </aside>

      <aside id="researchPanel" class="hud-island catalog-drawer" aria-label="Исследования" hidden>
        <div class="build-heading"><strong>Исследования</strong><button id="researchClose" class="paper-button mini" type="button">Закрыть</button></div>
        <p>Ускоряют армию и логистику, увеличивают партии груза и открывают научную победу (можно сочетать с производством в один ход).</p>
        <ul class="catalog-grid">${researchItems}</ul>
      </aside>

      <aside id="rosterPanel" class="hud-island catalog-drawer" aria-label="Список своих отрядов" hidden>
        <div class="build-heading">
          <div><strong>Ваши отряды</strong> <span id="rosterTotal" class="queue-pill">0</span></div>
          <button id="rosterClose" class="paper-button mini" type="button">Закрыть</button>
        </div>
        <div id="rosterFilters" class="roster-filters" role="group" aria-label="Фильтр ролей"></div>
        <ul id="rosterList" class="roster-list"></ul>
      </aside>

      <aside id="diplomacyPanel" class="hud-island catalog-drawer" aria-label="Дипломатия и торговля" hidden>
        <div class="build-heading">
          <div><strong>Дипломатия и торговля</strong> <span class="queue-pill">0 ОД</span></div>
          <button id="diplomacyClose" class="paper-button mini" type="button">Закрыть</button>
        </div>
        <p>Заключайте перемирие (5 ходов, без взаимных атак) или обменивайте излишки стройматериалов и топлива с другими сторонами.</p>
        <ul id="diplomacyList" class="diplomacy-list"></ul>
      </aside>

      <section id="contextStrip" class="chrome-panel context-strip group-card" aria-label="Выбранный отряд или активный режим" hidden>
        <div id="selectionRow" class="context-row">
          <strong id="selectionText" class="selection-badge">Отряд</strong>
          <div class="order-bar" role="group" aria-label="Приказы отряду">
            <button type="button" class="dock-mini-btn" data-action="defend" title="Стойка «Оборона» (D)">${ICO.shield}<span>Оборона</span><kbd>D</kbd></button>
            <button type="button" class="dock-mini-btn" data-action="stop" title="Остановить и снять маршрут/рейс (S)">${ICO.stop}<span>Стоп</span><kbd>S</kbd></button>
            <button type="button" class="dock-mini-btn" data-action="clear" title="Снять приказы с выбранных (Del)">${ICO.undo}<span>Снять</span></button>
          </div>
          <div class="order-bar" data-section="engineer" role="group" aria-label="Инженер" hidden>
            <button type="button" class="dock-mini-btn" data-action="repair" title="Ремонт своего бойца или здания">Ремонт <span class="dock-badge">${costs.repair}</span></button>
          </div>
          <div class="order-bar" data-section="harvester" role="group" aria-label="Сборщик" hidden>
            <button type="button" class="dock-mini-btn" data-action="haul" title="Назначить рейс к Добытчику">Рейс</button>
          </div>
          <div class="order-bar" data-section="spy" role="group" aria-label="Шпион" hidden>
            ${spyButtons}
          </div>
        </div>
        <p id="selectionDetail" class="selection-detail" hidden></p>
        <div id="modeLine" class="mode-line" hidden>
          <span id="modeText" role="status"></span>
          <button id="modeCancel" class="dock-mini-btn mode-cancel" type="button">Отмена</button>
        </div>
        <p id="previewHint" class="preview-hint" role="status" hidden></p>
      </section>

      <nav class="chrome-panel command-dock" aria-label="Главные команды базы">
        <button id="buildToggle" class="dock-btn" type="button" aria-expanded="false" aria-controls="buildPanel">
          ${ICO.build}<span>Стройка</span>
        </button>
        <button id="roadQuick" class="dock-btn" type="button" data-action="road" title="Проложить дорогу (1 ОД, ${costs.road} мат.)">
          ${ICO.road}<span>Дорога</span><em class="dock-cost">${costs.road}</em>
        </button>
        <button id="haulQuick" class="dock-btn" type="button" data-action="haul" title="Назначить повторяемый рейс сборщика к добытчику (1 ОД)">
          ${ICO.haul}<span>Рейс</span>
        </button>
        <button id="produceToggle" class="dock-btn" type="button" aria-expanded="false" aria-controls="producePanel">
          ${ICO.units}<span>Юниты</span>
        </button>
        <button id="researchToggle" class="dock-btn" type="button" aria-expanded="false" aria-controls="researchPanel">
          ${ICO.research}<span>Наука</span>
        </button>
        <button id="rosterToggle" class="dock-btn" type="button" aria-expanded="false" aria-controls="rosterPanel" title="Обзор всех ваших отрядов и их текущих задач">
          ${ICO.roster}<span>Отряды</span><em id="rosterBadge" class="dock-cost">0</em>
        </button>
        <button id="diplomacyToggle" class="dock-btn" type="button" aria-expanded="false" aria-controls="diplomacyPanel" title="Перемирия и обмен ресурсами с другими сторонами">
          ${ICO.diplomacy}<span>Диплом.</span>
        </button>
      </nav>
    </div>

    <section class="turn-corner" aria-label="Очки действий и завершение хода">
      <p id="openingHint" class="hud-island opening-hint" hidden></p>
      <div id="progressLines" class="progress-lines" hidden></div>

      <aside id="planPopover" class="hud-island turn-popover" aria-label="Запланированные приказы" hidden>
        <div class="popover-head"><span id="planSummary">План</span><button id="planClose" class="paper-button mini victory-close" type="button" aria-label="Свернуть план">${ICO.close}</button></div>
        <ol id="planList" class="plan-list" aria-label="Планируемые приказы"></ol>
        <div id="buildQueueSection" class="build-queue-sec" hidden>
          <div class="queue-subhead">Очередь стройки (след. ход)</div>
          <ol id="buildQueueList" class="plan-list"></ol>
        </div>
      </aside>

      <aside id="logPopover" class="hud-island turn-popover" aria-label="Журнал раунда" hidden>
        <div class="popover-head"><span id="logSummary">Журнал раунда</span><button id="logClose" class="paper-button mini victory-close" type="button" aria-label="Свернуть журнал">${ICO.close}</button></div>
        <ul id="roundLog" class="round-log"></ul>
      </aside>

      <div id="turnDock" class="chrome-panel turn-dock">
        <div class="turn-dock-meta">
          <div class="ap-block" title="Очки действий, запланированные на этот ход">
            <span id="apPips" class="ap-pips" aria-hidden="true"></span>
            <strong id="ap">0 / 0</strong>
            <span class="ap-unit">ОД</span>
          </div>
          <div class="turn-mini-actions">
            <button id="planToggle" class="dock-mini-btn" type="button" aria-expanded="false" aria-controls="planPopover" title="Запланированные приказы">${ICO.list}<span id="planBadge">0</span></button>
            <button id="logToggle" class="dock-mini-btn" type="button" aria-expanded="false" aria-controls="logPopover" title="Журнал последнего раунда">${ICO.log}<span id="logBadge">0</span></button>
          </div>
        </div>
        <div class="action-buttons">
          <button id="skip" class="chrome-btn skip-btn" type="button" aria-label="Ускорить просмотр хода" hidden>Ускорить</button>
          <button id="confirm" class="confirm-btn" type="button" title="${init.net ? "Отправить план и подтвердить готовность (Enter)" : "Исполнить ход — нетронутые стороны доигрывает бот (Enter)"}">${ICO.play}<span id="confirmText">Подтвердить ход</span><kbd id="confirmKey">Enter</kbd></button>
        </div>
      </div>
    </section>

    <div id="resultOverlay" class="result-overlay" hidden>
      <div class="hud-island result-card" role="dialog" aria-modal="true" aria-labelledby="resultTitle">
        <h2 id="resultTitle">Итог</h2>
        <ul id="resultLines" class="result-lines"></ul>
        <div class="settings-actions">
          <button id="resultMenu" class="paper-button secondary" type="button">В меню</button>
          <button id="resultRestart" class="paper-button primary" type="button">${init.net ? "Новая комната" : "Новая партия"}</button>
        </div>
      </div>
    </div>`;

  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const settingsPanel = q<HTMLElement>("#settingsPanel");
  const settingsToggle = q<HTMLButtonElement>("#settingsToggle");
  const tutorialToggle = q<HTMLButtonElement>("#tutorialToggle");
  const sideTrigger = q<HTMLButtonElement>("#sideTrigger");
  const sidePopover = q<HTMLElement>("#sidePopover");
  const buildPanel = q<HTMLElement>("#buildPanel");
  const buildToggle = q<HTMLButtonElement>("#buildToggle");
  const producePanel = q<HTMLElement>("#producePanel");
  const produceToggle = q<HTMLButtonElement>("#produceToggle");
  const researchPanel = q<HTMLElement>("#researchPanel");
  const researchToggle = q<HTMLButtonElement>("#researchToggle");
  const rosterPanel = q<HTMLElement>("#rosterPanel");
  const rosterToggle = q<HTMLButtonElement>("#rosterToggle");
  const diplomacyPanel = q<HTMLElement>("#diplomacyPanel");
  const diplomacyToggle = q<HTMLButtonElement>("#diplomacyToggle");
  const helpPopover = q<HTMLElement>("#helpPopover");
  const helpToggle = q<HTMLButtonElement>("#helpToggle");
  const planPopover = q<HTMLElement>("#planPopover");
  const planToggle = q<HTMLButtonElement>("#planToggle");
  const logPopover = q<HTMLElement>("#logPopover");
  const logToggle = q<HTMLButtonElement>("#logToggle");
  const victoryCard = q<HTMLElement>("#victoryCard");
  const victoryStrip = q<HTMLButtonElement>("#victoryStrip");
  const victoryToggle = q<HTMLButtonElement>("#victoryToggle");
  const onboardCard = q<HTMLElement>("#onboardCard");
  const contextStrip = q<HTMLElement>("#contextStrip");
  const selectionRow = q<HTMLElement>("#selectionRow");
  const selectionDetail = q<HTMLElement>("#selectionDetail");
  const confirmButton = q<HTMLButtonElement>("#confirm");
  const confirmTextEl = q<HTMLElement>("#confirmText");
  const confirmKeyEl = q<HTMLElement>("#confirmKey");
  const skipButton = q<HTMLButtonElement>("#skip");
  const planList = q<HTMLOListElement>("#planList");
  const buildQueueSection = q<HTMLElement>("#buildQueueSection");
  const buildQueueList = q<HTMLOListElement>("#buildQueueList");
  const previewHint = q<HTMLElement>("#previewHint");
  const modeLine = q<HTMLElement>("#modeLine");
  const overviewToggle = q<HTMLButtonElement>("#overviewToggle");
  const resultOverlay = q<HTMLDivElement>("#resultOverlay");
  const minimapEl = q<HTMLCanvasElement>("#minimapCanvas");

  let phase: "planning" | "resolving" | "waiting" | "finished" = "planning";
  let turn = 1;
  const net = init.net === true;
  const confirmLabel = net ? "Отправить план" : "Подтвердить ход";
  let toastTimer: number | undefined;
  let planKey = "";
  let planCount = 0;
  let buildQueueCount = 0;
  let planManuallyClosed = false;
  let previewKey = "";
  let logKey = "";
  let openingText = "";
  let hasSelection = false;
  let hasDetail = false;
  let hasMode = false;
  let spotlightEl: HTMLElement | null = null;
  let rosterFilter = "all";
  let lastRoster: readonly RosterUnit[] = [];

  const panels: readonly [HTMLElement, HTMLButtonElement][] = [
    [buildPanel, buildToggle],
    [producePanel, produceToggle],
    [researchPanel, researchToggle],
    [rosterPanel, rosterToggle],
    [diplomacyPanel, diplomacyToggle],
    [settingsPanel, settingsToggle],
    [sidePopover, sideTrigger],
    [helpPopover, helpToggle],
    [logPopover, logToggle],
  ];

  const closeAllPanels = (except?: HTMLElement) => {
    for (const [el, btn] of panels) {
      if (el === except) continue;
      el.hidden = true;
      btn.setAttribute("aria-expanded", "false");
    }
  };
  const togglePanel = (el: HTMLElement, btn: HTMLButtonElement) => {
    const open = el.hasAttribute("hidden");
    closeAllPanels(open ? el : undefined);
    el.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    h.onPanelChange?.();
  };

  const setVictoryOpen = (open: boolean) => {
    victoryCard.classList.toggle("open", open);
    victoryStrip.setAttribute("aria-expanded", String(open));
    victoryToggle.setAttribute("aria-expanded", String(open));
  };

  const syncContextVisibility = () => {
    selectionRow.hidden = !hasSelection || hasMode;
    selectionDetail.hidden = !hasSelection || !hasDetail || hasMode;
    contextStrip.hidden = !hasSelection && !hasMode;
  };

  const renderRoster = () => {
    const list = q<HTMLUListElement>("#rosterList");
    const filtersEl = q<HTMLElement>("#rosterFilters");
    const total = lastRoster.length;
    q("#rosterTotal").textContent = String(total);
    q("#rosterBadge").textContent = String(total);

    const idleCount = lastRoster.filter((u) => u.tone === "idle").length;
    const roleCounts = new Map<UnitRole, number>();
    for (const u of lastRoster) roleCounts.set(u.role, (roleCounts.get(u.role) ?? 0) + 1);
    const chips: { key: string; label: string }[] = [
      { key: "all", label: `Все (${total})` },
      ...(idleCount > 0 ? [{ key: "idle", label: `Свободные (${idleCount})` }] : []),
      ...[...roleCounts.entries()].map(([r, n]) => ({ key: r, label: `${ROLE_LABEL[r]} ×${n}` })),
    ];
    if (!chips.some((c) => c.key === rosterFilter)) rosterFilter = "all";
    filtersEl.replaceChildren();
    for (const chip of chips) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `paper-button mini roster-chip${chip.key === rosterFilter ? " active" : ""}`;
      b.textContent = chip.label;
      b.onclick = () => {
        rosterFilter = chip.key;
        renderRoster();
      };
      filtersEl.appendChild(b);
    }

    const filtered = lastRoster.filter((u) => {
      if (rosterFilter === "all") return true;
      if (rosterFilter === "idle") return u.tone === "idle";
      return u.role === rosterFilter;
    });
    list.replaceChildren();
    if (filtered.length === 0) {
      const empty = document.createElement("li");
      empty.className = "log-empty";
      empty.textContent = "Нет юнитов по этому фильтру.";
      list.appendChild(empty);
      return;
    }
    for (const u of filtered) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `paper-button roster-row${u.selected ? " selected" : ""}`;
      const pct = Math.max(0, Math.min(100, Math.round((u.hp / Math.max(1, u.maxHp)) * 100)));
      btn.innerHTML = `
        <span class="roster-main">
          <strong>${ROLE_LABEL[u.role]} #${u.id}</strong>
          <em class="roster-stats">${u.stats}</em>
        </span>
        <span class="roster-right">
          <span class="roster-status" data-tone="${u.tone}">${u.status}</span>
          <span class="roster-hp"><span class="roster-hp-bar"><i style="width:${pct}%"></i></span><em>${u.hp}/${u.maxHp}</em></span>
        </span>`;
      btn.onclick = () => h.onSelectUnit?.(u.id);
      li.appendChild(btn);
      list.appendChild(li);
    }
  };

  const mapKeyLine = q<HTMLElement>("#mapKeyLine");
  if (init.scenarioTitle) {
    mapKeyLine.textContent = `Сценарий: «${init.scenarioTitle}». Перезапуск повторяет стартовую позицию.`;
  } else if (init.seed === null || init.seed === undefined) {
    mapKeyLine.textContent = "Сетевая комната · фиксированная карта 60×60.";
  } else if (init.fixedMap) {
    mapKeyLine.textContent = `Ключ карты: ${init.seed} (фиксированная карта тестового профиля).`;
  } else {
    mapKeyLine.textContent = `Ключ карты: ${init.seed}${init.seedPinned ? " (закреплён)" : " (новый при каждом старте)"}.`;
  }

  const syncOpening = () => {
    const el = q<HTMLElement>("#openingHint");
    el.textContent = openingText;
    el.hidden = openingText.length === 0;
  };

  const applySpotlight = (selector: string | null) => {
    if (spotlightEl) {
      spotlightEl.classList.remove("onboard-spotlight");
      spotlightEl = null;
    }
    if (!selector) return;
    const target = root.querySelector<HTMLElement>(selector);
    if (target) {
      target.classList.add("onboard-spotlight");
      spotlightEl = target;
    }
  };

  // Кнопки сторон (до 8 фракций — внутри компактного поповера для hotseat/отладки).
  const sideButtons = q<HTMLDivElement>("#sideButtons");
  for (let p = 0; p < init.sides; p++) {
    const button = document.createElement("button");
    const name = FACTIONS[p] ?? `Сторона ${p + 1}`;
    button.type = "button";
    button.className = "faction-button";
    button.dataset.player = String(p);
    button.textContent = name;
    button.style.backgroundColor = PEN_CSS[p] ?? "#555";
    button.title = `Отдавать приказы стороне «${name}» (клавиша ${p + 1})`;
    button.onclick = () => {
      h.onSide(p);
      closeAllPanels();
    };
    sideButtons.appendChild(button);
  }
  if (!init.net) {
    sideTrigger.onclick = () => togglePanel(sidePopover, sideTrigger);
  } else {
    sideTrigger.disabled = true;
  }

  // Кликабельная и перетаскиваемая мини-карта
  let minimapDragging = false;
  const jumpMinimap = (e: PointerEvent) => {
    if (!h.onMinimapJump) return;
    const r = minimapEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    h.onMinimapJump(nx, ny);
  };
  minimapEl.addEventListener("pointerdown", (e) => {
    minimapDragging = true;
    minimapEl.setPointerCapture(e.pointerId);
    jumpMinimap(e);
  });
  minimapEl.addEventListener("pointermove", (e) => {
    if (minimapDragging) jumpMinimap(e);
  });
  const endMinimapDrag = () => (minimapDragging = false);
  minimapEl.addEventListener("pointerup", endMinimapDrag);
  minimapEl.addEventListener("pointercancel", endMinimapDrag);

  settingsToggle.onclick = () => togglePanel(settingsPanel, settingsToggle);
  buildToggle.onclick = () => togglePanel(buildPanel, buildToggle);
  produceToggle.onclick = () => togglePanel(producePanel, produceToggle);
  researchToggle.onclick = () => togglePanel(researchPanel, researchToggle);
  rosterToggle.onclick = () => togglePanel(rosterPanel, rosterToggle);
  diplomacyToggle.onclick = () => togglePanel(diplomacyPanel, diplomacyToggle);
  helpToggle.onclick = () => togglePanel(helpPopover, helpToggle);
  logToggle.onclick = () => {
    planPopover.hidden = true;
    planToggle.setAttribute("aria-expanded", "false");
    togglePanel(logPopover, logToggle);
  };
  planToggle.onclick = () => {
    const open = planPopover.hidden;
    if (open) {
      logPopover.hidden = true;
      logToggle.setAttribute("aria-expanded", "false");
    }
    planPopover.hidden = !open;
    planManuallyClosed = !open;
    planToggle.setAttribute("aria-expanded", String(open));
  };
  q<HTMLButtonElement>("#planClose").onclick = () => {
    planPopover.hidden = true;
    planManuallyClosed = true;
    planToggle.setAttribute("aria-expanded", "false");
  };
  q<HTMLButtonElement>("#logClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#sideClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#helpClose").onclick = () => closeAllPanels();

  tutorialToggle.onclick = () => h.onTutorialToggle();
  q<HTMLButtonElement>("#onboardSkip").onclick = () => h.onTutorialDismiss();
  q<HTMLButtonElement>("#onboardDone").onclick = () => h.onTutorialDismiss();
  q<HTMLButtonElement>("#buildClose").onclick = () => {
    closeAllPanels();
    h.onPanelChange?.();
  };
  q<HTMLButtonElement>("#produceClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#researchClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#rosterClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#diplomacyClose").onclick = () => closeAllPanels();
  q<HTMLButtonElement>("#settingsClose").onclick = () => closeAllPanels();

  victoryStrip.onclick = () => setVictoryOpen(!victoryCard.classList.contains("open"));
  victoryToggle.onclick = () => setVictoryOpen(!victoryCard.classList.contains("open"));
  q<HTMLButtonElement>("#victoryClose").onclick = () => setVictoryOpen(false);

  q<HTMLButtonElement>("#homeFocus").onclick = () => h.onHome();
  overviewToggle.onclick = () => h.onOverview();
  q<HTMLButtonElement>("#modeCancel").onclick = () => h.onCancelMode();
  q<HTMLInputElement>("#tickMs").onchange = (e) => h.onTickMs(Math.min(3000, Math.max(50, Number((e.target as HTMLInputElement).value) | 0)));
  confirmButton.onclick = () => h.onConfirm();
  skipButton.onclick = () => h.onSkip();
  q<HTMLButtonElement>("#restart").onclick = () => h.onRestart();
  q<HTMLButtonElement>("#toMenu").onclick = () => h.onMenu();
  q<HTMLButtonElement>("#resultRestart").onclick = () => h.onRestart();
  q<HTMLButtonElement>("#resultMenu").onclick = () => h.onMenu();

  root.onclick = (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.action!;
    if (action === "defend") h.onDefend();
    else if (action === "stop") h.onStop();
    else if (action === "clear") h.onClearOrders();
    else if (action === "road") {
      closeAllPanels();
      h.onRoadMode();
    } else if (action === "haul") {
      closeAllPanels();
      h.onHaulMode();
    } else if (action === "repair") {
      closeAllPanels();
      h.onRepairMode();
    } else if (action.startsWith("build:")) {
      closeAllPanels();
      h.onBuildMode(action.slice(6) as BuildingKind);
    } else if (action.startsWith("spy:")) {
      closeAllPanels();
      h.onSpyMode(action.slice(4) as SpyOp);
    } else if (action.startsWith("produce:")) {
      h.onProduce(action.slice(8) as UnitRole);
    } else if (action.startsWith("research:")) {
      h.onResearch(action.slice(9) as ResearchId);
    }
  };

  const syncControls = () => {
    const resolving = phase !== "planning";
    buildToggle.disabled = resolving;
    produceToggle.disabled = resolving;
    researchToggle.disabled = resolving;
    diplomacyToggle.disabled = resolving;
    if (resolving) closeAllPanels();
    root.querySelectorAll<HTMLButtonElement>("button[data-action]").forEach((b) => (b.disabled = resolving));
    planList.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.disabled = resolving));
  };

  const count = (n: number, one: string, few: string, many: string): string =>
    `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;

  return {
    setSide(p) {
      sideButtons.querySelectorAll<HTMLButtonElement>("button").forEach((b, i) => b.classList.toggle("active", i === p));
      q("#activeName").textContent = FACTIONS[p] ?? `Сторона ${p + 1}`;
      q("#sideSwatch").setAttribute("style", `background-color:${PEN_CSS[p] ?? "#555"}`);
    },
    setPhase(next, nextTurn, turnLimit) {
      phase = next;
      turn = Math.max(1, nextTurn | 0);
      syncOpening();
      q("#turnNumber").textContent = String(turn);
      q("#turnLimit").textContent = `/ ${turnLimit}`;
      q("#phaseLabel").textContent =
        phase === "planning" ? "Планирование" : phase === "resolving" ? "Исполнение" : phase === "waiting" ? "Ожидание" : "Завершён";
      const resolving = phase !== "planning";
      confirmButton.disabled = resolving;
      skipButton.hidden = phase !== "resolving";
      confirmKeyEl.hidden = resolving;
      confirmTextEl.textContent =
        phase === "planning" ? confirmLabel : phase === "resolving" ? "Исполнение…" : phase === "waiting" ? "Ожидание…" : "Матч завершён";
      syncControls();
    },
    setTimer(secondsLeft) {
      const badge = q<HTMLElement>("#timerBadge");
      if (secondsLeft === null) {
        badge.hidden = true;
        return;
      }
      badge.hidden = false;
      const m = Math.floor(secondsLeft / 60);
      const s = Math.max(0, Math.floor(secondsLeft % 60));
      badge.textContent = `${m}:${String(s).padStart(2, "0")}`;
      badge.dataset.low = secondsLeft <= 10 ? "true" : "false";
    },
    setNet(info) {
      const bar = q<HTMLElement>("#netBar");
      bar.hidden = false;
      bar.dataset.tone = info.tone;
      q("#netRoom").textContent = `Комната ${info.room}`;
      q("#netSeat").textContent = info.seat;
      q("#netReady").textContent = info.ready;
      q("#netDetail").textContent = info.detail;
    },
    setEconomy(e) {
      q("#supplies").textContent = String(e.supplies);
      q("#fuel").textContent = String(e.fuel);
      q("#income").textContent = String(e.income);
      q("#materialsFlow").textContent = e.expectedMaterials > 0 ? `+${e.income + e.expectedMaterials}` : `+${e.income}`;
      q("#fuelFlow").textContent = e.expectedFuel > 0 ? `+${e.expectedFuel}` : e.fuelIncome > 0 ? `+${e.fuelIncome}` : "+0";
      q("#energy").textContent = `${e.energyUse}/${e.energyCap}`;
      q("#ap").textContent = `${e.apUsed}/${e.apTotal}`;
      const freeAp = Math.max(0, e.apTotal - e.apUsed);
      q("#apPips").innerHTML = Array.from({ length: Math.max(0, Math.min(10, e.apTotal)) }, (_, i) =>
        `<i class="ap-pip${i < freeAp ? " on" : ""}"></i>`,
      ).join("");
      const haulEl = q<HTMLElement>("#haulStatus");
      if (e.pausedHauls > 0) {
        haulEl.dataset.tone = "warn";
        haulEl.innerHTML = `${ICO.alert}<span>Пауза: ${e.pausedHauls}</span>`;
        haulEl.title = `Остановлено рейсов: ${e.pausedHauls}${e.pauseSummary ? ` (${e.pauseSummary})` : ""}`;
      } else if (e.activeHauls > 0) {
        haulEl.dataset.tone = "ok";
        haulEl.innerHTML = `${ICO.check}<span>${count(e.activeHauls, "рейс", "рейса", "рейсов")}</span>`;
        haulEl.title = `Активные рейсы сборщиков: ${e.activeHauls}`;
      } else {
        haulEl.dataset.tone = "idle";
        haulEl.innerHTML = `${ICO.haul}<span>0 рейсов</span>`;
        haulEl.title = "Рейсов нет: проложите дорогу → постройте Добытчик → нажмите «Рейс»";
      }
    },
    setProgress(lines) {
      const box = q<HTMLElement>("#progressLines");
      box.hidden = lines.length === 0;
      box.innerHTML = lines.map((l) => `<div class="progress-line">${l}</div>`).join("");
    },
    setVictory(items) {
      q("#victoryStripPills").innerHTML = items
        .map((item) => {
          const pct = Math.max(0, Math.min(100, Math.round(item.ratio * 100)));
          return `<span class="v-pill" title="${item.label}: ${item.nextStep}">
            ${VICTORY_ICO[item.kind]}
            <span class="v-pill-val">${item.short}</span>
            <span class="v-pill-bar"><i style="width:${pct}%"></i></span>
          </span>`;
        })
        .join("");
      q("#victoryList").innerHTML = items
        .map((item) => {
          const pct = Math.max(0, Math.min(100, Math.round(item.ratio * 100)));
          return `<li class="victory-row">
            <div class="victory-top"><strong>${VICTORY_ICO[item.kind]}<span>${item.label}</span></strong><span>${item.detail}</span></div>
            <div class="victory-bar"><i style="width:${pct}%"></i></div>
            <div class="victory-next">${item.nextStep}</div>
          </li>`;
        })
        .join("");
    },
    setSelection(text, selectedCount, detail) {
      hasSelection = typeof selectedCount === "number" ? selectedCount > 0 : text.startsWith("Выбрано");
      q("#selectionText").textContent = text;
      hasDetail = Boolean(detail && detail.length > 0);
      selectionDetail.textContent = detail ?? "";
      syncContextVisibility();
    },
    setResearchState(states) {
      for (const r of RESEARCHES) {
        const info = states[r];
        const li = root.querySelector<HTMLElement>(`[data-research-item="${r}"]`);
        const badge = root.querySelector<HTMLElement>(`[data-research-badge="${r}"]`);
        const reasonEl = root.querySelector<HTMLElement>(`[data-reason="research:${r}"]`);
        if (!info || !li || !badge) continue;
        li.dataset.state = info.state;
        if (info.badge) {
          badge.hidden = false;
          badge.textContent = info.badge;
          badge.dataset.state = info.state;
        } else {
          badge.hidden = true;
          badge.textContent = "";
        }
        if (reasonEl) {
          reasonEl.textContent = info.state === "locked" ? info.reason ?? "" : "";
        }
      }
    },
    setProduceQueueMeta(used, max, hasBarracks) {
      q("#produceQueueMeta").textContent = hasBarracks ? `Очередь ${used}/${max} · Казарма ×2` : `Очередь ${used}/${max}`;
    },
    setRoster(units) {
      lastRoster = units;
      renderRoster();
    },
    setDiplomacy(rivals, budget) {
      const list = q<HTMLUListElement>("#diplomacyList");
      list.replaceChildren();
      for (const r of rivals) {
        const li = document.createElement("li");
        li.className = `dip-card${r.eliminated ? " eliminated" : ""}`;
        const statusText = r.eliminated
          ? "Выбыл"
          : r.truceTurns > 0
            ? `Перемирие (${r.truceTurns} ход.)`
            : "Война";
        const statusTone = r.eliminated ? "dead" : r.truceTurns > 0 ? "truce" : "war";
        const header = document.createElement("div");
        header.className = "dip-head";
        header.innerHTML = `
          <span class="dip-name"><i class="dip-swatch" style="background:${r.color}"></i><strong>${r.name}</strong><small>Очки: ${r.score} · Точек: ${r.points}</small></span>
          <span class="dip-status" data-tone="${statusTone}">${statusText}</span>`;
        li.appendChild(header);

        if (!r.eliminated) {
          const actions = document.createElement("div");
          actions.className = "dip-actions";
          const pactBtn = document.createElement("button");
          pactBtn.type = "button";
          pactBtn.className = `paper-button mini${r.truceTurns > 0 ? " secondary" : " accent-soft"}`;
          const pactAction: "truce" | "war" = r.truceTurns > 0 ? "war" : "truce";
          pactBtn.textContent =
            r.plannedDiplomacy === "truce"
              ? "★ Перемирие в плане"
              : r.plannedDiplomacy === "war"
                ? "★ Разрыв в плане"
                : r.truceTurns > 0
                  ? "Разорвать мир"
                  : "Перемирие (5 ход.)";
          pactBtn.disabled = phase !== "planning";
          pactBtn.onclick = () => h.onDiplomacy?.(r.id, pactAction);

          const buyFuel = document.createElement("button");
          buyFuel.type = "button";
          buyFuel.className = "paper-button mini";
          buyFuel.textContent = "6 мат. → 5 топл.";
          buyFuel.title = "Предложить обмен: отдать 6 стройматериалов, получить 5 топлива";
          buyFuel.disabled = phase !== "planning" || budget.supplies < 6;
          buyFuel.onclick = () => h.onTrade?.(r.id, "materials", 6, "fuel", 5);

          const buyMat = document.createElement("button");
          buyMat.type = "button";
          buyMat.className = "paper-button mini";
          buyMat.textContent = "5 топл. → 6 мат.";
          buyMat.title = "Предложить обмен: отдать 5 топлива, получить 6 стройматериалов";
          buyMat.disabled = phase !== "planning" || budget.fuel < 5;
          buyMat.onclick = () => h.onTrade?.(r.id, "fuel", 5, "materials", 6);

          actions.append(pactBtn, buyFuel, buyMat);
          li.appendChild(actions);

          if (r.plannedTrade) {
            const note = document.createElement("div");
            note.className = "dip-planned";
            note.textContent = `В плане: ${r.plannedTrade}`;
            li.appendChild(note);
          }
        }
        list.appendChild(li);
      }
    },
    setBuildQueue(entries) {
      buildQueueCount = entries.length;
      buildQueueSection.hidden = entries.length === 0;
      buildQueueList.replaceChildren();
      entries.forEach((entry, idx) => {
        const item = document.createElement("li");
        item.className = "plan-item queue-item";
        const text = document.createElement("span");
        text.className = "plan-text";
        text.textContent = `⏳ ${entry.label}`;
        const cost = document.createElement("span");
        cost.className = "plan-cost";
        cost.textContent = entry.cost;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "plan-remove";
        remove.textContent = "×";
        remove.title = `Убрать «${entry.label}» из очереди`;
        remove.onclick = () => h.onCancelBuildQueue?.(idx);
        item.append(text, cost, remove);
        buildQueueList.appendChild(item);
      });
      q("#planBadge").textContent = String(planCount + buildQueueCount);
      planToggle.classList.toggle("has-items", planCount + buildQueueCount > 0);
      if (planCount === 0 && buildQueueCount === 0) {
        planPopover.hidden = true;
        planToggle.setAttribute("aria-expanded", "false");
      }
    },
    setActions(av) {
      root.querySelectorAll<HTMLButtonElement>("button[data-action]").forEach((b) => {
        const key = b.dataset.action!;
        const state = av[key];
        const section = b.closest<HTMLElement>("[data-section]");
        if (section) section.hidden = av[`section:${section.dataset.section}`]?.hidden ?? false;
        if (!state) return;
        b.disabled = phase !== "planning" || !state.enabled;
        b.hidden = state.hidden ?? false;
        if (state.title) b.title = state.title;
        const reasonEl = root.querySelector<HTMLElement>(`[data-reason="${key}"]`);
        if (reasonEl) reasonEl.textContent = phase === "planning" && !state.enabled ? state.title ?? "" : "";
      });
    },
    setMode(text, placing = false) {
      hasMode = Boolean(text);
      modeLine.hidden = !text;
      q("#modeText").textContent = text ?? "";
      contextStrip.toggleAttribute("data-placing", placing);
      syncContextVisibility();
    },
    setOverview(overview) {
      overviewToggle.setAttribute("aria-pressed", String(overview));
      q<HTMLElement>("#boardLegend").hidden = !overview || !init.config.procedural;
    },
    setPlan(entries) {
      const key = entries.map((e) => `${e.label}:${e.units}:${e.cost}`).join("|");
      if (key === planKey) return;
      const grew = entries.length > planCount;
      planKey = key;
      planCount = entries.length;
      q("#planBadge").textContent = String(entries.length + buildQueueCount);
      planToggle.classList.toggle("has-items", entries.length + buildQueueCount > 0);
      confirmButton.classList.toggle("has-plan", entries.length > 0);
      q("#planSummary").textContent = entries.length === 0 ? "План пуст" : `План: ${count(entries.length, "приказ", "приказа", "приказов")}`;
      planList.replaceChildren();
      entries.forEach((entry, index) => {
        const item = document.createElement("li");
        item.className = "plan-item";
        const text = document.createElement("span");
        text.className = "plan-text";
        text.textContent =
          entry.units > 0
            ? `${index + 1}. ${entry.label} · ${count(entry.units, "боец", "бойца", "бойцов")}`
            : `${index + 1}. ${entry.label}`;
        const cost = document.createElement("span");
        cost.className = "plan-cost";
        cost.textContent = entry.cost;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "plan-remove";
        remove.textContent = "×";
        remove.title = `Отозвать «${entry.label}»`;
        remove.setAttribute("aria-label", remove.title);
        remove.onclick = () => h.onWithdraw(index);
        item.append(text, cost, remove);
        planList.append(item);
      });
      if (entries.length === 0 && buildQueueCount === 0) {
        planPopover.hidden = true;
        planManuallyClosed = false;
        planToggle.setAttribute("aria-expanded", "false");
      } else if (grew && !planManuallyClosed) {
        logPopover.hidden = true;
        logToggle.setAttribute("aria-expanded", "false");
        planPopover.hidden = false;
        planToggle.setAttribute("aria-expanded", "true");
      }
      syncControls();
    },
    setLog(lines) {
      const key = lines.join("|");
      if (key === logKey) return;
      logKey = key;
      q("#logBadge").textContent = String(lines.length);
      q("#logSummary").textContent = lines.length === 0 ? "Журнал раунда" : `Журнал раунда (${lines.length})`;
      q("#roundLog").innerHTML = lines.length === 0 ? `<li class="log-empty">Событий пока нет</li>` : lines.map((l) => `<li>${l}</li>`).join("");
    },
    setBusy(busy) {
      if (busy) syncControls();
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
    setOpening(text) {
      openingText = text ?? "";
      syncOpening();
    },
    setOnboarding(state) {
      tutorialToggle.setAttribute("aria-pressed", String(Boolean(state)));
      if (!state) {
        onboardCard.hidden = true;
        applySpotlight(null);
        return;
      }
      onboardCard.hidden = false;
      onboardCard.dataset.step = state.step;
      q("#onboardCounter").textContent = state.step === "done" ? "Готово" : `Шаг ${state.index} из ${state.total}`;
      q("#onboardDots").innerHTML = Array.from({ length: state.total }, (_, i) => {
        const done = state.step === "done" || i + 1 < state.index;
        const active = state.step !== "done" && i + 1 === state.index;
        return `<i class="ob-dot${done ? " done" : active ? " active" : ""}"></i>`;
      }).join("");
      q("#onboardTitle").textContent = state.title;
      q("#onboardBody").textContent = state.body;
      const footer = q<HTMLElement>("#onboardFooter");
      const doneBtn = q<HTMLButtonElement>("#onboardDone");
      footer.hidden = !state.ctaLabel;
      if (state.ctaLabel) doneBtn.textContent = state.ctaLabel;
      applySpotlight(state.highlightSelector);
    },
    isBuildPanelOpen() {
      return !buildPanel.hidden;
    },
    minimapCanvas() {
      return minimapEl;
    },
    showResult(title, lines) {
      q("#resultTitle").textContent = title;
      q("#resultLines").innerHTML = lines.map((l) => `<li>${l}</li>`).join("");
      resultOverlay.hidden = false;
      q<HTMLButtonElement>("#resultRestart").focus();
    },
    hideResult() {
      resultOverlay.hidden = true;
    },
    toast(msg) {
      const toastEl = document.getElementById("toast")!;
      toastEl.textContent = msg;
      toastEl.classList.add("show");
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), 2600);
    },
  };
}
