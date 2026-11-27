import Phaser from "phaser";
import {
  attackCapableUnits,
  buildingUnlocked,
  commandCost,
  commandUnits,
  effectiveQueueLimit,
  findTerrainRoute,
  getScenarioMeta,
  hasActiveBuilding,
  nearestNeutralPoint,
  pathLength,
  previewMove,
  researchUnlocked,
  roleUnlocked,
  Terrain,
  TERRAIN_CELL,
  trimPathToLength,
  validatePlan,
} from "@cardboard/sim";
import type {
  BuildingKind,
  Ev,
  MatchConfig,
  MatchRejectReason,
  MatchView,
  Point,
  ResearchId,
  ResourceKind,
  RoundOutcome,
  SideId,
  SpyOp,
  State,
  StrategicCommand,
  Unit,
  UnitId,
  UnitRole,
} from "@cardboard/sim";
import { simplifyPath } from "../draw";
import { analyzeRoute, PEN, PEN_CSS, pickAt, pickInBox, pickRadius, TAP_PX, toPt, toPx } from "../world";
import type { RouteForecast } from "../world";
import { MatchController } from "./matchController";
import { NetSession } from "./netSession";
import type { NetResolved } from "./netSession";
import type { RoomHandles, RoomSnapshot } from "./netRoom";
import type { StrategySession } from "./session";
import { detachUnits, nextMatchSetup } from "./session";
import type { StrategySetup } from "./session";
import { drawDeposit, drawStructure, drawUnitToken, makeDeskTexture, paintBoard, paintMinimap } from "./board";
import { createStrategyHud } from "./strategyHud";
import type { ActionAvailability, DiplomacyRival, ResearchStatus, RosterUnit, StrategyHud, VictoryItem } from "./strategyHud";
import { computeOnboardingStep, isOnboardingDismissed, markOnboardingDone, resetOnboardingStorage } from "./onboarding";
import {
  BUILDING_LABEL,
  commandLabel,
  commandUnitCount,
  costText,
  eventLine,
  factionName,
  HAUL_PAUSE_LABEL,
  REJECT_LABEL,
  RESEARCH_LABEL,
  RESOURCE_LABEL,
  RESOURCE_SHORT,
  resultReason,
  resultSummary,
  ROLE_LABEL,
  ROLE_MARK,
  SPY_OP_LABEL,
  VICTORY_LABEL,
} from "./labels";

const FOG_DIV = 4;
const DRAG_PX = 6;
type BuildCommand = Extract<StrategicCommand, { kind: "build" }>;

const ALL_BUILDINGS: readonly BuildingKind[] = [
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
const PRODUCIBLE_ROLES: readonly UnitRole[] = [
  "harvester",
  "engineer",
  "scout",
  "line",
  "spy",
  "armor",
  "drone",
  "aircraft",
  "naval",
];
const ALL_RESEARCHES: readonly ResearchId[] = ["industry", "logistics", "science", "warfare"];

function unitsWord(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? "боец" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "бойца" : "бойцов";
}

type Mode =
  | { kind: "build"; building: BuildingKind }
  | { kind: "road" }
  | { kind: "haul" }
  | { kind: "repair" }
  | { kind: "spy"; op: SpyOp };

interface Effect {
  kind: "shot" | "blocked";
  from: Point | null;
  at: Point;
  owner: number;
  t0: number;
}

interface SPlayback {
  tactical: Ev[];
  snaps: Map<UnitId, Point>[];
  intervals: number;
  elapsed: number;
  fired: number;
  dead: Set<UnitId>;
  appeared: Set<UnitId>;
}

export class StrategyScene extends Phaser.Scene {
  private ctl!: StrategySession;
  private net: NetSession | null = null;
  private netInfo: RoomSnapshot | null = null;
  private setup!: StrategySetup;
  private view!: MatchView;
  private active: SideId = 0;

  private selection = new Set<UnitId>();
  private sprites = new Map<UnitId, { token: Phaser.GameObjects.Graphics; label: Phaser.GameObjects.Text }>();
  private buildingLabels = new Map<number, Phaser.GameObjects.Text>();
  private pointLabels: Phaser.GameObjects.Text[] = [];
  private haulTexts: Phaser.GameObjects.Text[] = [];
  private planTexts: Phaser.GameObjects.Text[] = [];

  private tickMs = 500;
  private playback: SPlayback | null = null;
  private effects: Effect[] = [];
  private deaths: { at: Point; owner: number }[] = [];
  private deadline: number | null = null;
  private timerTurn = 0;

  private terrainG!: Phaser.GameObjects.Graphics;
  private observedTerrain!: Uint8Array;
  private overview = false;
  private pointsG!: Phaser.GameObjects.Graphics;
  private buildingsG!: Phaser.GameObjects.Graphics;
  private haulsG!: Phaser.GameObjects.Graphics;
  private ordersG!: Phaser.GameObjects.Graphics;
  private hoverG!: Phaser.GameObjects.Graphics;
  private onboardingG!: Phaser.GameObjects.Graphics;
  private selG!: Phaser.GameObjects.Graphics;
  private fxG!: Phaser.GameObjects.Graphics;
  private boxG!: Phaser.GameObjects.Graphics;
  private previewBubble!: Phaser.GameObjects.Text;
  private onboardingActive = false;
  private onboardingTarget: Point | null = null;
  private onboardingTime = 0;
  private fog: Phaser.GameObjects.RenderTexture | null = null;
  private fogBrush: Phaser.GameObjects.Image | null = null;
  private hud!: StrategyHud;

  private box: { x0: number; y0: number } | null = null;
  private draw: Point[] | null = null;
  private drawTip: Point | null = null;
  private drawShift = false;
  private downAt: { x: number; y: number } | null = null;
  private mode: Mode | null = null;
  private buildQueue: { building: BuildingKind; at: Point; unit: UnitId }[] = [];
  private hover: { id: UnitId; at: Point; capable: number; total: number; tone: "ok" | "warn" } | null = null;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private timerUiAt = 0;
  private minimapAt = 0;
  private minimapCamKey = "";
  private readonly resizeCamera = () => (this.overview ? this.fitCamera() : this.focusOnStart());
  private readonly pointerUpGuard = (event: PointerEvent) => this.cancelGestureOutsideGame(event);

  constructor() {
    super("strategy");
  }

  preload(): void {
    // Все фишки и здания рисуются процедурно в едином бумажно-картонном стиле для 1–8 сторон.
  }

  create(data: { setup: StrategySetup; net?: { handles: RoomHandles; snapshot: RoomSnapshot } }): void {
    this.setup = data.setup;
    this.net = null;
    this.netInfo = null;
    if (data.net) {
      this.net = new NetSession(data.net.handles, data.net.snapshot);
      this.ctl = this.net;
      this.netInfo = data.net.snapshot;
    } else {
      this.ctl = new MatchController(this.setup);
    }
    this.selection.clear();
    this.sprites.forEach((s) => {
      s.token.destroy();
      s.label.destroy();
    });
    this.sprites.clear();
    this.buildingLabels.forEach((t) => t.destroy());
    this.buildingLabels.clear();
    this.pointLabels.forEach((t) => t.destroy());
    this.pointLabels = [];
    this.haulTexts.forEach((t) => t.destroy());
    this.haulTexts = [];
    this.planTexts = [];
    this.effects = [];
    this.deaths = [];
    this.playback = null;
    this.draw = null;
    this.drawTip = null;
    this.box = null;
    this.downAt = null;
    this.mode = null;
    this.buildQueue = [];
    this.active = this.net ? this.net.seat : 0;
    this.overview = false;
    this.hover = null;

    const m = this.ctl.match;
    const W = toPx(m.w);
    const H = toPx(m.h);

    // Тёплый деревянный стол вокруг доски (никакого пустого белого фона).
    makeDeskTexture(this, "war-desk");
    this.add.tileSprite(-W, -H, W * 3, H * 3, "war-desk").setOrigin(0, 0).setDepth(-2);

    // Многослойная тень доски на столе + 3D-торец толстого гофрокартона снизу и справа.
    const slab = this.add.graphics().setDepth(-1);
    slab.fillStyle(0x0c0703, 0.22);
    slab.fillRoundedRect(-8, -4, W + 34, H + 34, 8);
    slab.fillStyle(0x0c0703, 0.34);
    slab.fillRoundedRect(2, 6, W + 20, H + 22, 6);
    // Нижний и правый объёмный срез картонной плиты (толщина 10px)
    slab.fillStyle(0x7c5c36, 1);
    slab.fillRect(4, H, W + 4, 10);
    slab.fillStyle(0x634828, 1);
    slab.fillRect(W, 4, 10, H + 6);
    // Рёбра гофры на нижнем срезе
    slab.fillStyle(0x4b351d, 0.72);
    for (let gx = 10; gx < W; gx += 12) slab.fillRect(gx, H + 3, 5, 4);
    for (let gy = 10; gy < H; gy += 12) slab.fillRect(W + 3, gy, 4, 5);
    slab.lineStyle(1.5, 0x3a2815, 0.9);
    slab.strokeRect(0, 0, W + 10, H + 10);

    const boardKey = "strategic-board";
    if (this.textures.exists(boardKey)) this.textures.remove(boardKey);
    const board = this.textures.createCanvas(boardKey, Math.ceil(W), Math.ceil(H))!;
    paintBoard(board.getContext(), m);
    board.refresh();
    this.add.image(0, 0, boardKey).setOrigin(0, 0).setDepth(0);
    this.terrainG = this.add.graphics().setDepth(1);
    this.pointsG = this.add.graphics().setDepth(2);
    this.buildingsG = this.add.graphics().setDepth(3);
    this.haulsG = this.add.graphics().setDepth(3.6);
    this.ordersG = this.add.graphics().setDepth(4.5);
    this.hoverG = this.add.graphics().setDepth(4.7);
    this.onboardingG = this.add.graphics().setDepth(2.5);
    this.selG = this.add.graphics().setDepth(5);
    this.fxG = this.add.graphics().setDepth(6);
    this.boxG = this.add.graphics().setDepth(7);
    this.previewBubble = this.add
      .text(0, 0, "", {
        fontFamily: '"Golos Text", system-ui, sans-serif',
        fontSize: "12px",
        fontStyle: "700",
        color: "#fff8e8",
        backgroundColor: "#254f30",
        padding: { x: 8, y: 4 },
      })
      .setOrigin(0.5, 1)
      .setDepth(8.5)
      .setVisible(false);

    this.onboardingActive =
      this.setup.tutorial === true || (!this.net && !this.setup.scenario && !isOnboardingDismissed());
    this.onboardingTarget = null;
    this.onboardingTime = 0;

    this.setupFog(W, H);

    const cam = this.cameras.main;
    cam.setBounds(-W * 0.6, -H * 0.5, W * 2.2, H * 2);
    this.scale.off("resize", this.resizeCamera);
    this.scale.on("resize", this.resizeCamera);

    this.view = this.ctl.view(this.active);
    this.hud = createStrategyHud(
      {
        onSide: (p) => this.setActive(p),
        onConfirm: () => this.confirmRound(),
        onSkip: () => this.skipPlayback(),
        onTickMs: (ms) => (this.tickMs = Math.max(50, ms | 0)),
        onRestart: () => this.restartMatch(),
        onMenu: () => this.toMenu(),
        onDefend: () => this.orderGroup("defend"),
        onStop: () => this.orderGroup("stop"),
        onClearOrders: () => this.clearOrdersOfSelection(),
        onWithdraw: (index) => this.withdrawOrder(index),
        onBuildMode: (building) => this.enterMode({ kind: "build", building }),
        onRoadMode: () => this.enterMode({ kind: "road" }),
        onHaulMode: () => this.enterMode({ kind: "haul" }),
        onRepairMode: () => this.enterMode({ kind: "repair" }),
        onSpyMode: (op) => this.enterMode({ kind: "spy", op }),
        onProduce: (role) => this.orderProduce(role),
        onResearch: (id) => this.orderResearch(id),
        onCancelMode: () => this.setMode(null),
        onOverview: () => (this.overview ? this.focusOnStart() : this.fitCamera()),
        onHome: () => this.focusOnStart(),
        onTutorialToggle: () => {
          this.onboardingActive = !this.onboardingActive;
          if (this.onboardingActive) resetOnboardingStorage();
          else markOnboardingDone();
          this.refreshOnboarding();
        },
        onTutorialDismiss: () => {
          this.onboardingActive = false;
          markOnboardingDone();
          this.refreshOnboarding();
        },
        onMinimapJump: (nx, ny) => this.jumpToMinimap(nx, ny),
        onPanelChange: () => this.refreshOnboarding(),
        onSelectUnit: (id) => this.focusAndSelectUnit(id),
        onCancelBuildQueue: (idx) => this.cancelBuildQueueItem(idx),
        onDiplomacy: (target, action) => this.orderDiplomacy(target, action),
        onTrade: (target, giveRes, giveAmt, wantRes, wantAmt) => this.orderTrade(target, giveRes, giveAmt, wantRes, wantAmt),
      },
      {
        sides: this.net ? (this.netInfo?.expectedPlayers ?? m.sideIds.length) : m.sideIds.length,
        rules: this.view.rules,
        config: m.config,
        net: !!this.net,
        seed: this.net ? null : m.seed,
        seedPinned: this.setup.seedPinned,
        fixedMap: this.setup.profile === "fast",
        scenarioTitle: this.setup.scenario ? getScenarioMeta(this.setup.scenario).title : null,
      },
    );

    if (this.net) {
      this.net.onUpdate = () => this.onNetUpdate();
      this.net.onError = (msg) => {
        this.hud.toast(msg);
        this.refreshNetBar();
      };
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.net?.dispose());
    }

    this.input.mouse?.disableContextMenu();
    window.removeEventListener("pointerup", this.pointerUpGuard, true);
    window.addEventListener("pointerup", this.pointerUpGuard, true);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      window.removeEventListener("pointerup", this.pointerUpGuard, true);
      this.input.setDefaultCursor("default");
    });
    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => this.onDown(p));
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => this.onMove(p));
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => this.onUp(p));
    this.input.on("wheel", (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => this.onWheel(p, dy));
    this.keys = this.input.keyboard!.addKeys("W,A,S,D,UP,DOWN,LEFT,RIGHT") as Record<string, Phaser.Input.Keyboard.Key>;
    this.input.keyboard!.on("keydown", (e: KeyboardEvent) => this.onKey(e));

    this.hud.hideResult();
    this.setActive(this.active);
    this.startPlanningTimer();
    if (this.ctl.phase === "finished") this.showResult();
    this.refreshNetBar();
    this.focusOnStart();

    (window as unknown as { __match: unknown }).__match = {
      ctl: this.ctl,
      net: this.net,
      scene: this,
      view: () => this.view,
      active: () => this.active,
      snapshot: () => this.net?.snapshot ?? null,
      confirm: () => this.confirmRound(),
      skip: () => this.skipPlayback(),
      setSide: (p: number) => this.setActive(p),
      issue: (cmd: StrategicCommand) => this.issue(cmd),
      restart: () => this.restartMatch(),
    };
  }

  // ------------------------------------------------------------------ доступ к данным

  private cfg(): MatchConfig {
    return this.ctl.match.config;
  }

  private coreView(): State {
    const m = this.ctl.match;
    return {
      turn: m.turn,
      w: m.w,
      h: m.h,
      terrain: this.observedTerrain,
      tw: m.tw,
      th: m.th,
      ticks: m.ticks,
      maxGroup: m.maxGroup,
      players: [],
      units: this.ownUnits(),
    };
  }

  private ownUnits(): Unit[] {
    return this.ctl.match.units.filter((u) => u.owner === this.active);
  }

  private ownUnit(id: UnitId): Unit | undefined {
    const u = this.ctl.match.units.find((x) => x.id === id);
    return u && u.owner === this.active ? u : undefined;
  }

  private roleOf(id: UnitId): UnitRole {
    return this.ctl.match.roles[id] ?? "line";
  }

  // ------------------------------------------------------------------ камера и ввод

  /** Живая памятка первых ходов или инструкция активного тестового сценария. */
  private openingHint(): string | null {
    if (this.setup.scenario) return getScenarioMeta(this.setup.scenario).hint;
    if (this.ctl.match.turn > 5) return null;
    const plan = this.ctl.planOf(this.active);
    const hasRoad = this.view.roads.length > 0 || plan.some((c) => c.kind === "road");
    const hasExt =
      this.view.buildings.some((b) => b.own && b.kind === "extractor") ||
      plan.some((c) => c.kind === "build" && c.building === "extractor");
    const hasHaul = this.view.hauls.some((h) => h.status === "active") || plan.some((c) => c.kind === "haul");
    if (hasRoad && hasExt && hasHaul) return null;
    const s1 = `${hasRoad ? "✓" : "1."} Дорога к месторождению`;
    const s2 = `${hasExt ? "✓" : "2."} Стройка → Добытчик`;
    const s3 = `${hasHaul ? "✓" : "3."} Рейс сборщика`;
    return `Старт добычи: ${s1} · ${s2} · ${s3}`;
  }

  private focusOnStart(): void {
    this.overview = false;
    this.hud?.setOverview(false);
    const hq = this.ownUnits().find((u) => this.roleOf(u.id) === "hq");
    if (!hq) return;
    const cam = this.cameras.main;
    const near = nearestNeutralPoint(this.ctl.match, [hq.x, hq.y]);
    const vw = this.scale.width || window.innerWidth;
    const vh = this.scale.height || window.innerHeight;
    const W = toPx(this.ctl.match.w);
    const H = toPx(this.ctl.match.h);

    let cx = toPx(hq.x);
    let cy = toPx(hq.y);
    let zoom = 1.16;
    if (near) {
      const dx = toPx(near.point.x - hq.x);
      const dy = toPx(near.point.y - hq.y);
      zoom = Math.min(1.24, Math.max(0.72, Math.min(vw / (Math.abs(dx) + 360), vh / (Math.abs(dy) + 340))));
      cx = toPx(hq.x) + dx * 0.45;
      cy = toPx(hq.y) + dy * 0.42;
    }
    cam.setZoom(zoom);
    // Умное кадрирование: не выгоняем треть экрана в пустоту стола — оставляем аккуратную кромку доски ~48px.
    const halfW = vw / (2 * zoom);
    const halfH = vh / (2 * zoom);
    const marginX = 48 / zoom;
    const topBarMargin = 64 / zoom;
    const bottomDockMargin = 92 / zoom;
    if (W + marginX * 2 > halfW * 2) {
      cx = Phaser.Math.Clamp(cx, halfW - marginX, W - halfW + marginX);
    } else {
      cx = W / 2;
    }
    if (H + topBarMargin + bottomDockMargin > halfH * 2) {
      cy = Phaser.Math.Clamp(cy, halfH - topBarMargin, H - halfH + bottomDockMargin);
    } else {
      cy = H / 2;
    }
    cam.centerOn(cx, cy);
    this.updateMinimap(true);
  }

  private fitCamera(): void {
    const cam = this.cameras.main;
    const W = toPx(this.ctl.match.w);
    const H = toPx(this.ctl.match.h);
    const vw = this.scale.width || window.innerWidth;
    const vh = this.scale.height || window.innerHeight;
    this.overview = true;
    this.hud?.setOverview(true);
    const zoom = Math.min((vw - 64) / W, (vh - 172) / H);
    cam.setZoom(Math.max(0.12, zoom));
    cam.centerOn(W / 2, H / 2 + 16 / cam.zoom);
    this.updateMinimap(true);
  }

  private jumpToMinimap(nx: number, ny: number): void {
    const cam = this.cameras.main;
    const W = toPx(this.ctl.match.w);
    const H = toPx(this.ctl.match.h);
    if (this.overview) {
      this.overview = false;
      this.hud?.setOverview(false);
      cam.setZoom(Math.max(0.92, cam.zoom));
    }
    cam.centerOn(nx * W, ny * H);
    this.updateMinimap(true);
  }

  private updateMinimap(force = false): void {
    if (!this.hud || !this.view) return;
    const canvas = this.hud.minimapCanvas();
    if (!canvas) return;
    const cam = this.cameras.main;
    const vw = cam.worldView;
    const key = `${Math.round(vw.x)},${Math.round(vw.y)},${Math.round(vw.width)},${Math.round(vw.height)}`;
    if (!force && key === this.minimapCamKey) return;
    this.minimapCamKey = key;
    paintMinimap(canvas, this.ctl.match, this.view, this.active, this.visionCircles(), {
      x: toPt(vw.x),
      y: toPt(vw.y),
      w: toPt(vw.width),
      h: toPt(vw.height),
    });
  }

  private onWheel(p: Phaser.Input.Pointer, dy: number): void {
    if (this.overUi(p)) return;
    const cam = this.cameras.main;
    const before = cam.getWorldPoint(p.x, p.y);
    const oldZoom = cam.zoom;
    const zoom = Phaser.Math.Clamp(oldZoom * (dy > 0 ? 0.88 : 1.14), 0.1, 5);
    cam.setZoom(zoom);
    cam.scrollX += (p.x - cam.width / 2) * (1 / oldZoom - 1 / zoom);
    cam.scrollY += (p.y - cam.height / 2) * (1 / oldZoom - 1 / zoom);
    this.overview = false;
    this.hud.setOverview(false);
    if (this.mode?.kind === "build") this.renderBuildPreview([toPt(before.x), toPt(before.y)]);
  }

  private worldPt(p: Phaser.Input.Pointer): Point {
    const w = this.cameras.main.getWorldPoint(p.x, p.y);
    return [toPt(w.x), toPt(w.y)];
  }

  private overUi(p: Phaser.Input.Pointer): boolean {
    const el = document.elementFromPoint(p.x, p.y);
    return !!el && el !== this.game.canvas && !!el.closest("#hud, #menu, #help");
  }

  private cancelGestureOutsideGame(event: PointerEvent): void {
    if (!this.box && !this.draw) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (target === this.game.canvas || target?.closest("#game")) return;
    this.box = null;
    this.draw = null;
    this.drawTip = null;
    this.downAt = null;
    this.boxG?.clear();
    this.syncSelection();
  }

  private onDown(p: Phaser.Input.Pointer): void {
    if (this.playback || this.ctl.phase !== "planning" || this.overUi(p)) return;
    const [x, y] = this.worldPt(p);
    this.setHover(null);
    this.downAt = { x: p.x, y: p.y };
    if (this.mode?.kind === "build") {
      if (!p.leftButtonDown() && !p.rightButtonDown()) this.downAt = null;
      this.renderBuildPreview([x, y]);
      return;
    }
    if (this.mode?.kind === "haul") {
      if (!p.leftButtonDown() && !p.rightButtonDown()) this.downAt = null;
      return;
    }
    if (this.mode?.kind === "road" && (p.leftButtonDown() || p.rightButtonDown())) {
      this.draw = [[x, y]];
      this.drawTip = [x, y];
      this.drawShift = false;
      this.redrawOrders();
      return;
    }
    if (p.rightButtonDown()) {
      if (this.selection.size === 0 && !this.mode) {
        return this.hud.toast("Сначала выделите своих бойцов: ЛКМ по бойцу или рамка");
      }
      this.draw = [[x, y]];
      this.drawTip = [x, y];
      this.drawShift = !!(p.event as MouseEvent | undefined)?.shiftKey;
      this.redrawOrders();
    } else if (p.leftButtonDown()) {
      this.box = { x0: x, y0: y };
    }
  }

  private onMove(p: Phaser.Input.Pointer): void {
    const cam = this.cameras.main;
    if (p.middleButtonDown()) {
      cam.scrollX -= (p.x - p.prevPosition.x) / cam.zoom;
      cam.scrollY -= (p.y - p.prevPosition.y) / cam.zoom;
      return;
    }
    const [x, y] = this.worldPt(p);
    if (this.mode?.kind === "build") {
      this.renderBuildPreview(this.overUi(p) ? null : [x, y]);
    } else if (this.draw) {
      const last = this.draw[this.draw.length - 1]!;
      if ((last[0] - x) ** 2 + (last[1] - y) ** 2 > 40 * 40) this.draw.push([x, y]);
      this.drawTip = [x, y];
      this.redrawOrders();
    } else if (this.mode?.kind === "road") {
      this.renderRoadPreview(this.overUi(p) ? null : [x, y]);
    } else if (this.box) {
      this.boxG.clear();
      this.boxG.lineStyle(1.5, PEN[this.active] ?? 0x174fae, 0.9);
      this.boxG.fillStyle(PEN[this.active] ?? 0x174fae, 0.08);
      const bx = toPx(Math.min(this.box.x0, x));
      const by = toPx(Math.min(this.box.y0, y));
      this.boxG.fillRect(bx, by, toPx(Math.abs(this.box.x0 - x)), toPx(Math.abs(this.box.y0 - y)));
      this.boxG.strokeRect(bx, by, toPx(Math.abs(this.box.x0 - x)), toPx(Math.abs(this.box.y0 - y)));
    } else {
      this.updateHover(p, x, y);
    }
  }

  private onUp(p: Phaser.Input.Pointer): void {
    if (this.playback || this.ctl.phase !== "planning") return;
    const [x, y] = this.worldPt(p);
    const down = this.downAt;
    this.downAt = null;
    this.setHover(null);
    const movedPx = down ? Math.hypot(p.x - down.x, p.y - down.y) : 0;
    if (this.mode?.kind === "build") {
      if (down && movedPx < DRAG_PX && !this.overUi(p)) {
        const res = this.renderBuildPreview([x, y]);
        if (res) {
          if (res.queued) {
            this.buildQueue.push({ building: res.cmd.building, at: res.cmd.at, unit: res.cmd.unit });
            this.hud.toast(`В очередь стройки: ${BUILDING_LABEL[res.cmd.building]} (выполнится, когда освободится инженер).`);
            this.setMode(null);
            this.afterPlanChange();
          } else if (this.issue(res.cmd)) {
            this.setMode(null);
          }
        }
      }
      return;
    }
    if (this.mode?.kind === "haul") {
      if (down && movedPx < DRAG_PX && !this.overUi(p)) {
        this.completeHaul([x, y]);
      }
      return;
    }
    if (this.draw) {
      const raw = this.draw;
      const attack = this.drawShift && !this.mode;
      this.draw = null;
      this.drawTip = null;
      this.previewBubble?.setVisible(false);
      raw.push([x, y]);
      if (this.mode) {
        this.completeMode(raw, movedPx < DRAG_PX);
      } else if (movedPx < DRAG_PX) {
        if (attack) this.orderAttack([x, y]);
        else {
          const enemy = this.enemyAt([x, y]);
          if (enemy) this.orderAttackEnemy(enemy);
          else this.orderMove([[Math.round(x), Math.round(y)]], true);
        }
      } else {
        if (attack) this.hud.toast("Залп — одиночным Shift+ПКМ по точке. Протяжка задаёт маршрут.");
        this.orderMove(simplifyPath(raw), false);
      }
      this.redrawOrders();
      return;
    }
    if (this.box) {
      const b = this.box;
      this.box = null;
      this.boxG.clear();
      const shift = !!(p.event as MouseEvent | undefined)?.shiftKey;
      const ownVisible = this.view.units.filter((u) => u.own);
      if (movedPx < DRAG_PX) {
        const hit = pickAt(ownVisible, new Set(ownVisible.map((u) => u.id)), this.active, [x, y], pickRadius(TAP_PX, this.cameras.main.zoom));
        if (hit.own !== null) {
          if (shift) this.toggleSelected(hit.own);
          else {
            this.selection.clear();
            this.selection.add(hit.own);
          }
        } else if (!shift) {
          this.selection.clear();
        }
      } else {
        const pick = pickInBox(ownVisible, new Set(ownVisible.map((u) => u.id)), this.active, [b.x0, b.y0], [x, y], this.ctl.match.maxGroup);
        if (!shift) this.selection.clear();
        const slots = Math.max(0, this.ctl.match.maxGroup - this.selection.size);
        for (const id of pick.ids.slice(0, slots)) this.toggleSelected(id);
        const left = pick.ids.length - Math.min(slots, pick.ids.length) + pick.overflow;
        if (left > 0) this.hud.toast(`Предел группы ${this.ctl.match.maxGroup}: взяты ближайшие к рамке, ${left} в резерве.`);
      }
      this.syncSelection();
    }
  }

  private toggleSelected(id: UnitId): void {
    if (this.selection.has(id)) {
      this.selection.delete(id);
      return;
    }
    if (this.selection.size >= this.ctl.match.maxGroup) {
      this.hud.toast(`Предел группы ${this.ctl.match.maxGroup}. Shift-клик по выбранному убирает его.`);
      return;
    }
    this.selection.add(id);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape" && (this.mode?.kind === "build" || this.mode?.kind === "road" || this.mode?.kind === "haul")) {
      this.setMode(null);
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, select, textarea, button, summary, [contenteditable='true'], [role='button']")) return;
    const k = e.key;
    if (e.code === "KeyM") return this.overview ? this.focusOnStart() : this.fitCamera();
    if (e.code === "KeyH") return this.focusOnStart();
    if (/^[1-8]$/.test(k) && Number(k) <= this.ctl.match.sideIds.length) return this.setActive(Number(k) - 1);
    if (k === "Enter") return this.confirmRound();
    if (k === "Escape") {
      if (this.playback) return this.skipPlayback();
      if (this.draw || this.box) {
        this.draw = null;
        this.drawTip = null;
        this.box = null;
        this.downAt = null;
        this.boxG.clear();
        this.syncSelection();
        return this.hud.toast("Жест отменён. Esc ещё раз снимет режим или выделение.");
      }
      if (this.mode) {
        this.setMode(null);
        return this.hud.toast("Режим отменён.");
      }
      this.selection.clear();
      this.setHover(null);
      this.syncSelection();
      return this.hud.toast("Выделение снято.");
    }
    if (this.playback || this.ctl.phase !== "planning") return;
    if (k === "d" || k === "D") this.orderGroup("defend");
    if (k === "s" || k === "S") this.orderGroup("stop");
    if (k === "Delete" || k === "Backspace") this.clearOrdersOfSelection();
  }

  // ------------------------------------------------------------------ режимы и приказы

  private firstSelectedRole(role: UnitRole): UnitId | null {
    for (const id of this.selection) {
      if (this.roleOf(id) === role && this.ownUnit(id)) return id;
    }
    return null;
  }

  private busyUnitIds(): Set<UnitId> {
    const busy = new Set<UnitId>();
    for (const cmd of this.ctl.planOf(this.active)) {
      if (cmd.kind === "produce" || cmd.kind === "research" || cmd.kind === "trade" || cmd.kind === "diplomacy") continue;
      for (const id of commandUnits(cmd)) busy.add(id);
    }
    return busy;
  }

  /** Умный подбор инженера: сначала свободный в радиусе цели, потом занятый в радиусе, потом ближайший к камере. */
  private bestEngineerFor(target?: Point, maxRange?: number): UnitId | null {
    const engineers = this.ownUnits().filter((u) => this.roleOf(u.id) === "engineer");
    if (engineers.length === 0) return null;
    const busy = this.busyUnitIds();
    const sel = this.firstSelectedRole("engineer");
    if (target) {
      const r2 = maxRange !== undefined ? maxRange * maxRange : Number.POSITIVE_INFINITY;
      const inRange = engineers
        .filter((e) => (e.x - target[0]) ** 2 + (e.y - target[1]) ** 2 <= r2)
        .sort((a, b) => {
          const ab = busy.has(a.id) ? 1 : 0;
          const bb = busy.has(b.id) ? 1 : 0;
          if (ab !== bb) return ab - bb;
          const as = a.id === sel ? 0 : 1;
          const bs = b.id === sel ? 0 : 1;
          if (as !== bs) return as - bs;
          return (a.x - target[0]) ** 2 + (a.y - target[1]) ** 2 - ((b.x - target[0]) ** 2 + (b.y - target[1]) ** 2);
        });
      if (inRange.length > 0) return inRange[0]!.id;
    }
    if (sel !== null && !busy.has(sel)) return sel;
    const cam = this.cameras.main;
    const cx = toPt(cam.midPoint.x);
    const cy = toPt(cam.midPoint.y);
    engineers.sort((a, b) => {
      const ab = busy.has(a.id) ? 1 : 0;
      const bb = busy.has(b.id) ? 1 : 0;
      if (ab !== bb) return ab - bb;
      return (a.x - cx) ** 2 + (a.y - cy) ** 2 - ((b.x - cx) ** 2 + (b.y - cy) ** 2);
    });
    return engineers[0]!.id;
  }

  private findUnitByRole(role: UnitRole): UnitId | null {
    if (role === "engineer") return this.bestEngineerFor();
    const sel = this.firstSelectedRole(role);
    if (sel !== null) return sel;
    if (role === "harvester") {
      const busy = new Set(this.view.hauls.filter((h) => h.status === "active").map((h) => h.unit));
      const free = this.ownUnits().find((u) => this.roleOf(u.id) === "harvester" && !busy.has(u.id));
      if (free) return free.id;
    }
    return this.ownUnits().find((u) => this.roleOf(u.id) === role)?.id ?? null;
  }

  private enterMode(mode: Mode): void {
    if (this.ctl.phase !== "planning") return;
    const need: UnitRole = mode.kind === "spy" ? "spy" : mode.kind === "haul" ? "harvester" : "engineer";
    if (need === "engineer") {
      const auto = this.bestEngineerFor();
      if (auto !== null) {
        this.selection = new Set([auto]);
        this.syncSelection();
      }
    } else if (this.firstSelectedRole(need) === null) {
      const auto = this.findUnitByRole(need);
      if (auto !== null) {
        this.selection = new Set([auto]);
        this.syncSelection();
      }
    }
    if (this.firstSelectedRole(need) === null) {
      const label = need === "spy" ? "шпиона" : need === "harvester" ? "сборщика" : "инженера";
      return this.hud.toast(`Нужен ${label}: закажите его в панели «Юниты».`);
    }
    if (mode.kind === "haul") {
      const hasExt = this.view.buildings.some((b) => b.own && b.kind === "extractor");
      if (!hasExt) {
        return this.hud.toast("Сначала постройте «Добытчик» у месторождения (кнопка «Стройка»).");
      }
    }
    this.setMode(mode);
  }

  private setMode(mode: Mode | null): void {
    this.setHover(null);
    this.mode = mode;
    if (!mode) {
      this.hud.setMode(null);
      this.input.setDefaultCursor("default");
    } else if (mode.kind === "build") {
      const extra =
        mode.building === "extractor"
          ? " — кликните рядом с месторождением"
          : mode.building === "shipyard"
            ? " — кликните на берегу у воды"
            : " — кликните по площадке";
      this.hud.setMode(`${BUILDING_LABEL[mode.building]}${extra}. Esc — отмена.`, true);
    } else if (mode.kind === "road") {
      this.hud.setMode(
        `Дорога: начните внутри синего круга инженера и протяните линию (до ${this.cfg().roadLength / 100} ед. за ход). Esc — отмена.`,
      );
      this.input.setDefaultCursor("crosshair");
    } else if (mode.kind === "haul") {
      this.hud.setMode("Рейс сборщика: кликните по своему Добытчику. Esc — отмена.");
      this.input.setDefaultCursor("pointer");
    } else if (mode.kind === "repair") {
      this.hud.setMode("Режим: ремонт — ПКМ по своему бойцу или зданию. Esc — отмена.");
    } else {
      this.hud.setMode(
        `Режим: шпион, ${SPY_OP_LABEL[mode.op].toLowerCase()} — ПКМ по точке${mode.op === "recon" ? "" : " у чужого здания"}. Esc — отмена.`,
      );
    }
    this.drawHauls();
    this.redrawOrders();
    if (mode?.kind === "road") {
      this.renderRoadPreview(null);
    } else if (!mode || mode.kind !== "build") {
      this.hoverG.clear();
      this.previewBubble?.setVisible(false);
    }
    this.refreshOnboarding();
  }

  private completeHaul(at: Point): void {
    const unit = this.firstSelectedRole("harvester");
    if (unit === null) return;
    const pickR = Math.max(pickRadius(TAP_PX, this.cameras.main.zoom), this.cfg().buildingRadius + 100);
    const ext = this.view.buildings.find(
      (b) => b.own && b.kind === "extractor" && (b.x - at[0]) ** 2 + (b.y - at[1]) ** 2 <= pickR * pickR,
    );
    if (!ext) {
      this.hud.toast("Кликните по своему Добытчику (подсвечены зелёным кольцом).");
      return;
    }
    if (this.issue({ kind: "haul", unit, extractor: ext.id })) {
      this.setMode(null);
    }
  }

  private completeMode(raw: Point[], click: boolean): void {
    const mode = this.mode!;
    const at = raw[raw.length - 1]!;
    if (mode.kind === "build" || mode.kind === "haul") return;
    if (mode.kind === "road") {
      if (click) return this.hud.toast("Дорогу рисуйте протяжкой: зажмите кнопку мыши внутри синего круга инженера и проведите линию.");
      const rawPath = simplifyPath(raw);
      if (rawPath.length < 2) return this.hud.toast("Протяните дорогу чуть длиннее.");
      const cfg = this.cfg();
      const unit = this.bestEngineerFor(rawPath[0], cfg.roadRange) ?? this.firstSelectedRole("engineer")!;
      this.selection = new Set([unit]);
      this.syncSelection();
      const { path, trimmed } = trimPathToLength(rawPath, cfg.roadLength);
      if (path.length < 2) return this.hud.toast("Протяните дорогу чуть длиннее.");
      if (this.issue({ kind: "road", unit, path }, trimmed ? `Дорога уложена до лимита ${cfg.roadLength / 100} ед.` : undefined)) {
        this.setMode(null);
      }
    } else if (mode.kind === "repair") {
      const unit = this.firstSelectedRole("engineer")!;
      const pickR = pickRadius(TAP_PX, this.cameras.main.zoom);
      const ownUnit = this.ownUnits().find((u) => (u.x - at[0]) ** 2 + (u.y - at[1]) ** 2 <= pickR * pickR && u.id !== unit);
      const ownBuilding = this.view.buildings.find(
        (b) => b.own && (b.x - at[0]) ** 2 + (b.y - at[1]) ** 2 <= Math.max(pickR, this.cfg().buildingRadius) ** 2,
      );
      if (ownBuilding) this.issue({ kind: "repair", unit, target: { kind: "building", id: ownBuilding.id } });
      else if (ownUnit) this.issue({ kind: "repair", unit, target: { kind: "unit", id: ownUnit.id } });
      else return this.hud.toast("Ремонт: кликните ПКМ по своему бойцу или зданию.");
      this.setMode(null);
    } else {
      const unit = this.firstSelectedRole("spy")!;
      if (mode.op === "recon") {
        this.issue({ kind: "spy", unit, op: "recon", at: [Math.round(at[0]), Math.round(at[1])] });
      } else {
        const pickR = Math.max(pickRadius(TAP_PX, this.cameras.main.zoom), this.cfg().buildingRadius + 60);
        const target = this.view.buildings.find((b) => !b.own && (b.x - at[0]) ** 2 + (b.y - at[1]) ** 2 <= pickR * pickR);
        if (!target) return this.hud.toast(`${SPY_OP_LABEL[mode.op]}: кликните по видимому чужому зданию.`);
        this.issue({ kind: "spy", unit, op: mode.op, at: [target.x, target.y], building: target.id });
      }
      this.setMode(null);
    }
  }

  private findSnappedExtractorPoint(rawAt: Point, unit: UnitId, retainedPlan: readonly StrategicCommand[]): Point | null {
    const cfg = this.cfg();
    const eng = this.ownUnit(unit);
    if (!eng) return null;
    const taken = new Set(this.view.buildings.filter((b) => b.kind === "extractor" && b.depositId !== undefined).map((b) => b.depositId!));
    const nearFreeDep = this.view.points.some(
      (p) => !taken.has(p.id) && (p.x - rawAt[0]) ** 2 + (p.y - rawAt[1]) ** 2 <= (cfg.extractorRange + 140) ** 2,
    );
    if (!nearFreeDep) return null;
    const rings = [50, 95, 140, 185];
    const dirs = 12;
    for (const rad of rings) {
      for (let i = 0; i < dirs; i++) {
        const ang = (i / dirs) * Math.PI * 2;
        const cand: Point = [Math.round(rawAt[0] + Math.cos(ang) * rad), Math.round(rawAt[1] + Math.sin(ang) * rad)];
        if ((cand[0] - eng.x) ** 2 + (cand[1] - eng.y) ** 2 > cfg.buildRange ** 2) continue;
        const checks = validatePlan(this.ctl.match, this.active, [...retainedPlan, { kind: "build", unit, building: "extractor", at: cand }]);
        if (checks[checks.length - 1]?.ok) return cand;
      }
    }
    return null;
  }

  private describeBuildBlocker(
    at: Point,
    building: BuildingKind,
    builderId: UnitId,
    reason: MatchRejectReason,
  ): { text: string; blocker?: { x: number; y: number; r: number } } {
    const cfg = this.cfg();
    const r = cfg.buildingRadius;
    if (reason === "out-of-range") {
      return { text: "Далеко от инженера — подведите его ближе (пунктирный круг)" };
    }
    if (reason === "water") return { text: "На воду строить нельзя — сместитесь на сушу" };
    if (reason === "no-deposit") return { text: "Ставьте внутри зелёного круга свободного месторождения" };
    if (reason === "no-shore") return { text: "Верфь ставится на суше у самого берега воды" };
    if (reason === "occupied") {
      const blockingUnit = this.view.units.find(
        (u) =>
          u.id !== builderId &&
          (u.domain ?? "land") === "land" &&
          (u.x - at[0]) ** 2 + (u.y - at[1]) ** 2 < (cfg.roles[u.role].radius + r) ** 2,
      );
      if (blockingUnit) {
        const who = blockingUnit.own ? ROLE_LABEL[blockingUnit.role].toLowerCase() : `вражеский ${ROLE_LABEL[blockingUnit.role].toLowerCase()}`;
        return {
          text: `Мешает ${who}${blockingUnit.own && blockingUnit.role !== "hq" ? " — отведите юнит или сместите стройку" : ""}`,
          blocker: { x: blockingUnit.x, y: blockingUnit.y, r: Math.max(cfg.roles[blockingUnit.role].radius + 35, 95) },
        };
      }
      const blockingBld = this.view.buildings.find((b) => (b.x - at[0]) ** 2 + (b.y - at[1]) ** 2 < cfg.buildingSpacing ** 2);
      if (blockingBld) {
        return {
          text: `Слишком близко к зданию: ${BUILDING_LABEL[blockingBld.kind]}`,
          blocker: { x: blockingBld.x, y: blockingBld.y, r: r + 25 },
        };
      }
      if (building !== "extractor") {
        const blockingPt = this.view.points.find((p) => (p.x - at[0]) ** 2 + (p.y - at[1]) ** 2 < (r + 85) ** 2);
        if (blockingPt) {
          return {
            text: "На само месторождение ставится только «Добытчик»",
            blocker: { x: blockingPt.x, y: blockingPt.y, r: 120 },
          };
        }
      }
    }
    return { text: REJECT_LABEL[reason] };
  }

  private dashedCircle(g: Phaser.GameObjects.Graphics, cx: number, cy: number, rPx: number, segments = 48): void {
    const step = (Math.PI * 2) / segments;
    for (let i = 0; i < segments; i += 2) {
      const a0 = i * step;
      const a1 = (i + 1.15) * step;
      g.lineBetween(cx + Math.cos(a0) * rPx, cy + Math.sin(a0) * rPx, cx + Math.cos(a1) * rPx, cy + Math.sin(a1) * rPx);
    }
  }

  private renderRoadPreview(at: Point | null): void {
    const g = this.hoverG;
    g.clear();
    if (this.mode?.kind !== "road" || this.ctl.phase !== "planning") {
      this.previewBubble?.setVisible(false);
      return;
    }
    const cfg = this.cfg();
    const engineers = this.ownUnits().filter((u) => this.roleOf(u.id) === "engineer");
    const activeEng = at ? this.bestEngineerFor(at, cfg.roadRange) : this.bestEngineerFor();
    const rPx = toPx(cfg.roadRange);
    for (const eng of engineers) {
      const isActive = eng.id === activeEng;
      g.lineStyle(isActive ? 2 : 1.3, 0x235db8, isActive ? 0.62 : 0.28);
      this.dashedCircle(g, toPx(eng.x), toPx(eng.y), rPx, 48);
    }
    if (!at) {
      this.previewBubble?.setVisible(false);
      return;
    }
    const inRangeEng = engineers.find((e) => (e.x - at[0]) ** 2 + (e.y - at[1]) ** 2 <= cfg.roadRange ** 2);
    const scale = Math.max(0.95, Math.min(2.2, 0.75 / this.cameras.main.zoom));
    if (inRangeEng) {
      this.input.setDefaultCursor("crosshair");
      this.previewBubble
        .setText(`✓ Старт дороги здесь · ${cfg.roadCost} мат. · макс. ${cfg.roadLength / 100} ед.`)
        .setBackgroundColor("#264f2d")
        .setPosition(toPx(at[0]), toPx(at[1]) - 18 * scale)
        .setScale(scale)
        .setVisible(true);
      this.hud.setPreview({
        tone: "ok",
        text: `Зажмите кнопку и тяните дорогу (инженер #${inRangeEng.id}, лимит ${cfg.roadLength / 100} ед. за ход)`,
      });
    } else {
      this.input.setDefaultCursor("not-allowed");
      this.previewBubble
        .setText(`✕ Начните внутри синего круга инженера (${cfg.roadRange / 100} ед.)`)
        .setBackgroundColor("#8f2419")
        .setPosition(toPx(at[0]), toPx(at[1]) - 18 * scale)
        .setScale(scale)
        .setVisible(true);
      this.hud.setPreview({
        tone: "warn",
        text: "Точка старта слишком далеко от инженера — начните внутри его синего круга или подведите инженера ближе",
      });
    }
  }

  private renderBuildPreview(at: Point | null): { cmd: BuildCommand; queued: boolean } | null {
    const g = this.hoverG;
    g.clear();
    const mode = this.mode;
    const cfg = this.cfg();
    const unit = at ? this.bestEngineerFor(at, cfg.buildRange) : this.bestEngineerFor();
    if (!at || mode?.kind !== "build" || unit === null) {
      this.input.setDefaultCursor("default");
      this.previewBubble?.setVisible(false);
      this.hud.setPreview(null);
      return null;
    }
    const engineers = this.ownUnits().filter((u) => this.roleOf(u.id) === "engineer");
    for (const e of engineers) {
      const isActive = e.id === unit;
      g.lineStyle(isActive ? 1.8 : 1.1, 0x235db8, isActive ? 0.5 : 0.24);
      this.dashedCircle(g, toPx(e.x), toPx(e.y), toPx(cfg.buildRange), 44);
    }
    // Подсвечиваем свободные месторождения при размещении добытчика.
    if (mode.building === "extractor") {
      const taken = new Set(this.view.buildings.filter((b) => b.kind === "extractor" && b.depositId !== undefined).map((b) => b.depositId!));
      g.lineStyle(2, 0x3c6930, 0.72);
      for (const p of this.view.points) {
        if (!taken.has(p.id)) g.strokeCircle(toPx(p.x), toPx(p.y), toPx(cfg.extractorRange));
      }
    }

    const busy = this.busyUnitIds();
    const engBusyThisTurn = busy.has(unit);
    const plan = engBusyThisTurn ? [] : detachUnits(this.ctl.planOf(this.active), [unit]).kept;
    let targetAt: Point = at;
    let snapped = false;
    let cmd: BuildCommand = { kind: "build", unit, building: mode.building, at: targetAt };
    let checks = validatePlan(this.ctl.match, this.active, [...plan, cmd]);
    let check = checks[checks.length - 1]!;

    // Мягкий автоподбор ближайшей свободной площадки для Добытчика рядом с курсором.
    if (!check.ok && mode.building === "extractor" && (check.reason === "occupied" || check.reason === "water")) {
      const alt = this.findSnappedExtractorPoint(at, unit, plan);
      if (alt) {
        targetAt = alt;
        snapped = true;
        cmd = { kind: "build", unit, building: mode.building, at: targetAt };
        checks = validatePlan(this.ctl.match, this.active, [...plan, cmd]);
        check = checks[checks.length - 1]!;
      }
    }

    // При постановке в очередь на следующий ход проверяем геометрию площадки, игнорируя нехватку ОД/ресурсов текущего хода.
    const queueEligible =
      engBusyThisTurn &&
      (check.ok || check.reason === "no-ap" || check.reason === "no-supplies" || check.reason === "no-fuel") &&
      !this.buildQueue.some((q) => (q.at[0] - targetAt[0]) ** 2 + (q.at[1] - targetAt[1]) ** 2 < cfg.buildingSpacing ** 2);

    const ok = check.ok || queueEligible;
    const x = toPx(targetAt[0]);
    const y = toPx(targetAt[1]);
    const r = toPx(cfg.buildingRadius);
    const color = queueEligible ? 0xc08a3d : ok ? 0x3c6930 : 0xa43426;
    if (snapped) {
      g.lineStyle(1.5, 0x3c6930, 0.65);
      g.lineBetween(toPx(at[0]), toPx(at[1]), x, y);
      g.fillStyle(0x3c6930, 0.7);
      g.fillCircle(toPx(at[0]), toPx(at[1]), 3.5);
    }
    g.fillStyle(color, 0.24);
    g.fillCircle(x, y, r);
    g.lineStyle(2.8, color, 0.96);
    g.strokeCircle(x, y, r);
    drawStructure(g, mode.building, x, y, r * 0.82, color, 0.82);

    let hudText: string;
    let bubbleText: string;
    const price = costText(check.cost);
    if (queueEligible) {
      hudText = `Инженер #${unit} занят в этот ход · клик добавит в очередь стройки (${price})`;
      bubbleText = `⏳ В очередь стройки (след. ход) · ${price}`;
    } else if (check.ok) {
      hudText = snapped ? `Можно строить (площадка подобрана рядом) · ${price} · клик ставит приказ` : `Можно строить · ${price} · клик ставит приказ`;
      bubbleText = snapped ? `✓ Подобрано рядом · ${price}` : `✓ Можно строить · ${price}`;
    } else {
      g.lineStyle(3, color, 1);
      g.lineBetween(x - r * 0.55, y - r * 0.55, x + r * 0.55, y + r * 0.55);
      g.lineBetween(x + r * 0.55, y - r * 0.55, x - r * 0.55, y + r * 0.55);
      const info = this.describeBuildBlocker(targetAt, mode.building, unit, check.reason!);
      hudText = info.text;
      bubbleText = `✕ ${info.text}`;
      if (info.blocker) {
        g.lineStyle(3, 0xb82e1e, 0.95);
        g.strokeCircle(toPx(info.blocker.x), toPx(info.blocker.y), toPx(info.blocker.r));
      }
    }

    const scale = Math.max(0.95, Math.min(2.2, 0.75 / this.cameras.main.zoom));
    this.previewBubble
      .setText(bubbleText)
      .setBackgroundColor(queueEligible ? "#8a5a14" : ok ? "#264f2d" : "#8f2419")
      .setPosition(x, y - r - 10 * scale)
      .setScale(scale)
      .setVisible(true);

    this.input.setDefaultCursor(ok ? "crosshair" : "not-allowed");
    this.hud.setPreview({ tone: ok ? "ok" : "warn", text: hudText });
    return ok ? { cmd, queued: queueEligible } : null;
  }

  private chosen(): UnitId[] {
    return [...this.selection].filter((id) => this.ownUnit(id));
  }

  // ------------------------------------------------------------------ наведение атаки

  private enemyAt(at: Point): MatchView["units"][number] | null {
    const radius = Math.max(pickRadius(TAP_PX, this.cameras.main.zoom), 110);
    let best: MatchView["units"][number] | null = null;
    let bestD = radius * radius;
    for (const u of this.view.units) {
      if (u.own) continue;
      const d = (u.x - at[0]) ** 2 + (u.y - at[1]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  private updateHover(p: Phaser.Input.Pointer, x: number, y: number): void {
    if (
      this.playback ||
      this.ctl.phase !== "planning" ||
      this.mode ||
      this.draw ||
      this.box ||
      this.selection.size === 0 ||
      this.overUi(p)
    ) {
      this.setHover(null);
      return;
    }
    const enemy = this.enemyAt([x, y]);
    if (!enemy) {
      this.setHover(null);
      return;
    }
    const units = this.chosen();
    const at: Point = [Math.round(enemy.x), Math.round(enemy.y)];
    const capable = attackCapableUnits(this.ctl.match, this.active, units, at);
    const shooters = units.filter((id) => this.cfg().roles[this.roleOf(id)].dmg > 0);
    let text: string;
    let tone: "ok" | "warn" = "ok";
    if (capable.length === 0) {
      tone = "warn";
      text =
        shooters.length === 0
          ? `Атака: 0 из ${units.length} — выбранные не стреляют`
          : `Атака: 0 из ${units.length} — враг вне дальности`;
    } else {
      text = `Атака: ${capable.length} из ${units.length} — ПКМ по врагу`;
    }
    this.setHover({ id: enemy.id, at, capable: capable.length, total: units.length, tone });
    this.hud.setPreview({ text, tone });
  }

  private setHover(hover: { id: UnitId; at: Point; capable: number; total: number; tone: "ok" | "warn" } | null): void {
    this.hover = hover;
    this.hoverG.clear();
    if (!this.mode) {
      this.input.setDefaultCursor(hover ? (hover.capable > 0 ? "crosshair" : "not-allowed") : "default");
    }
    if (!hover) {
      this.hud.setPreview(this.idleStatus());
      return;
    }
    const x = toPx(hover.at[0]);
    const y = toPx(hover.at[1]);
    const unit = this.view.units.find((u) => u.id === hover.id);
    const r = toPx(this.cfg().roles[unit?.role ?? "line"].radius) + 9;
    const g = this.hoverG;
    g.lineStyle(2.2, hover.tone === "ok" ? 0xb83b2d : 0x8a7a55, hover.tone === "ok" ? 0.95 : 0.6);
    g.strokeCircle(x, y, r);
    for (let i = 0; i < 4; i++) {
      const a = (Math.PI / 2) * i;
      g.lineBetween(x + Math.cos(a) * (r - 5), y + Math.sin(a) * (r - 5), x + Math.cos(a) * (r + 7), y + Math.sin(a) * (r + 7));
    }
    if (hover.capable > 0) {
      g.lineStyle(1.6, 0xb83b2d, 0.85);
      g.strokeCircle(x, y, Math.max(3, r - 12));
    }
  }

  private issue(cmd: StrategicCommand, note?: string): boolean {
    const res = this.ctl.addCommand(this.active, cmd);
    if (!res.check.ok) {
      this.hud.toast(
        `${commandLabel(cmd)}: ${REJECT_LABEL[res.check.reason!]}. Прежний план не изменён; ресурсы не списаны.`,
      );
    } else {
      const replaced =
        res.replaced.emptied > 0
          ? " · прежний приказ заменён"
          : res.replaced.removed > 0
            ? ` · заменён приказ у ${res.replaced.removed} ${unitsWord(res.replaced.removed)}, остальные сохранены`
            : "";
      const header = note ? `${note} · ` : "";
      const nUnits = commandUnitCount(cmd);
      const subject = nUnits > 0 ? `${commandLabel(cmd)}: ${nUnits} ${unitsWord(nUnits)}` : commandLabel(cmd);
      this.hud.toast(`${header}${subject} · ${costText(res.check.cost)}${replaced}`);
    }
    this.afterPlanChange();
    return res.check.ok;
  }

  private orderGroup(kind: "defend" | "stop"): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: клик ЛКМ по своему бойцу или рамка");
    this.issue({ kind, units } as StrategicCommand);
  }

  private orderMove(path: Point[], fromClick = false): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: клик ЛКМ по своему бойцу или рамка");
    if (path.length === 0) return;
    if (path.some(([px, py]) => px < 0 || py < 0 || px > this.ctl.match.w || py > this.ctl.match.h)) {
      return this.hud.toast("Точка маршрута за краем карты. ОД не списаны.");
    }
    const movers = units.filter((id) => this.cfg().roles[this.roleOf(id)].speed > 0);
    if (movers.length === 0) return this.hud.toast("Штаб не может двигаться. ОД не списаны.");
    if (movers.length < units.length) this.hud.toast(`Движутся ${movers.length} из ${units.length}: штаб остаётся на месте.`);
    let finalPath = path;
    let note: string | undefined;
    if (fromClick && path.length === 1) {
      const lead = this.ownUnit(movers[0]!);
      if (lead && (lead.domain ?? "land") !== "air") {
        const routed = findTerrainRoute(this.coreView(), [lead.x, lead.y], path[0]!, lead.domain ?? "land", lead.radius);
        if (routed.length > 1) {
          finalPath = routed;
          note = "Обход препятствия";
        }
      }
    }
    this.issue({ kind: "move", units: movers, path: finalPath }, note);
  }

  private orderAttack(at: Point): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: клик ЛКМ по своему бойцу или рамка");
    const point: Point = [Math.round(at[0]), Math.round(at[1])];
    const shooters = units.filter((id) => this.cfg().roles[this.roleOf(id)].dmg > 0);
    const capable = attackCapableUnits(this.ctl.match, this.active, units, point);
    if (capable.length === 0) {
      if (shooters.length === 0) return this.hud.toast("Эти бойцы не умеют атаковать. ОД не списаны.");
      return this.hud.toast(`Атака: 0 из ${units.length} — цель вне дальности. ОД не списаны.`);
    }
    this.issue({ kind: "attack", units: capable, at: point }, `Атака: ${capable.length} из ${units.length}`);
  }

  private orderAttackEnemy(enemy: MatchView["units"][number]): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: клик ЛКМ по своему бойцу или рамка");
    const at: Point = [Math.round(enemy.x), Math.round(enemy.y)];
    const shooters = units.filter((id) => this.cfg().roles[this.roleOf(id)].dmg > 0);
    const capable = attackCapableUnits(this.ctl.match, this.active, units, at);
    if (capable.length === 0) {
      if (shooters.length === 0) return this.hud.toast("Эти бойцы не умеют атаковать. ОД не списаны.");
      return this.hud.toast(`Атака: 0 из ${units.length} — враг вне дальности. ОД не списаны.`);
    }
    this.issue({ kind: "attack", units: capable, at }, `Атака: ${capable.length} из ${units.length}`);
  }

  private orderProduce(role: UnitRole): void {
    const hq = this.firstSelectedRole("hq") ?? this.ownUnits().find((u) => this.roleOf(u.id) === "hq")?.id;
    if (hq === undefined || hq === null) return this.hud.toast("Штаб потерян: производство недоступно.");
    this.issue({ kind: "produce", unit: hq, role });
  }

  private orderResearch(id: ResearchId): void {
    const hq = this.firstSelectedRole("hq") ?? this.ownUnits().find((u) => this.roleOf(u.id) === "hq")?.id;
    if (hq === undefined || hq === null) return this.hud.toast("Штаб потерян: исследования недоступны.");
    this.issue({ kind: "research", unit: hq, id });
  }

  private orderDiplomacy(target: SideId, action: "truce" | "war"): void {
    const hq = this.ownUnits().find((u) => this.roleOf(u.id) === "hq")?.id;
    if (hq === undefined) return this.hud.toast("Штаб потерян: дипломатия недоступна.");
    this.issue({ kind: "diplomacy", unit: hq, target, action });
  }

  private orderTrade(target: SideId, giveResource: ResourceKind, giveAmount: number, wantResource: ResourceKind, wantAmount: number): void {
    const hq = this.ownUnits().find((u) => this.roleOf(u.id) === "hq")?.id;
    if (hq === undefined) return this.hud.toast("Штаб потерян: торговля недоступна.");
    this.issue({ kind: "trade", unit: hq, target, giveResource, giveAmount, wantResource, wantAmount });
  }

  private focusAndSelectUnit(id: UnitId): void {
    const u = this.ownUnit(id);
    if (!u) return;
    this.selection = new Set([u.id]);
    this.syncSelection();
    const cam = this.cameras.main;
    if (this.overview) {
      this.overview = false;
      this.hud.setOverview(false);
      cam.setZoom(Math.max(1.05, cam.zoom));
    }
    cam.centerOn(toPx(u.x), toPx(u.y));
    this.updateMinimap(true);
  }

  private cancelBuildQueueItem(index: number): void {
    if (index < 0 || index >= this.buildQueue.length) return;
    const [removed] = this.buildQueue.splice(index, 1);
    if (removed) this.hud.toast(`Убрано из очереди стройки: ${BUILDING_LABEL[removed.building]}.`);
    this.afterPlanChange();
  }

  private dispatchBuildQueue(): void {
    if (this.buildQueue.length === 0 || this.ctl.phase !== "planning") return;
    const cfg = this.cfg();
    const remaining: typeof this.buildQueue = [];
    let started = 0;
    for (const item of this.buildQueue) {
      const eng = this.bestEngineerFor(item.at, cfg.buildRange);
      if (eng !== null && !this.busyUnitIds().has(eng)) {
        const res = this.ctl.addCommand(this.active, { kind: "build", unit: eng, building: item.building, at: item.at });
        if (res.check.ok) {
          started++;
          continue;
        }
      }
      remaining.push(item);
    }
    this.buildQueue = remaining;
    if (started > 0) {
      this.hud.toast(`Из очереди стройки запущено: ${started}.`);
      this.afterPlanChange();
    }
  }

  private clearOrdersOfSelection(): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: снимать приказ не с кого");
    const out = this.ctl.withdrawUnits(this.active, units);
    this.afterPlanChange();
    if (out.commands === 0) return this.hud.toast("У выбранных бойцов нет приказов на этот ход.");
    this.hud.toast(`Снято приказов: ${out.commands}, бойцов: ${out.removed}. Бюджет пересчитан.`);
  }

  private withdrawOrder(index: number): void {
    if (this.ctl.phase !== "planning") return;
    const cmd = this.ctl.withdraw(this.active, index);
    if (!cmd) return;
    this.afterPlanChange();
    this.hud.toast(`«${commandLabel(cmd)}» отозвано: ОД и ресурсы возвращены в бюджет.`);
  }

  private afterPlanChange(): void {
    this.redrawOrders();
    this.refreshHud();
  }

  // ------------------------------------------------------------------ рисование

  private dashed(g: Phaser.GameObjects.Graphics, pts: readonly Point[], on = 6, off = 5): void {
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = toPx(pts[i]![0]);
      const ay = toPx(pts[i]![1]);
      const bx = toPx(pts[i + 1]![0]);
      const by = toPx(pts[i + 1]![1]);
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.5) continue;
      const dx = (bx - ax) / len;
      const dy = (by - ay) / len;
      for (let t = 0; t < len; t += on + off) {
        const e = Math.min(len, t + on);
        g.lineBetween(ax + dx * t, ay + dy * t, ax + dx * e, ay + dy * e);
      }
    }
  }

  private centroid(units: readonly Unit[]): Point {
    let sx = 0;
    let sy = 0;
    for (const u of units) {
      sx += u.x;
      sy += u.y;
    }
    return [Math.trunc(sx / units.length), Math.trunc(sy / units.length)];
  }

  private drawHauls(): void {
    const g = this.haulsG;
    g.clear();
    for (const t of this.haulTexts) t.destroy();
    this.haulTexts = [];

    for (const haul of this.view.hauls) {
      const ext = this.view.buildings.find((b) => b.id === haul.extractorId);
      const drop =
        haul.dropoffKind === "hq"
          ? this.view.units.find((u) => u.id === haul.dropoffId)
          : this.view.buildings.find((b) => b.id === haul.dropoffId);
      const harv = this.view.units.find((u) => u.id === haul.unit);

      const lineColor = haul.status === "paused" ? 0xc23523 : haul.resource === "fuel" ? 0x1d7a87 : 0x3f7b3b;
      const pts: Point[] =
        haul.roadPath.length >= 2
          ? haul.roadPath
          : ext && drop
            ? [[ext.x, ext.y], [drop.x, drop.y]]
            : [];
      if (pts.length >= 2) {
        g.lineStyle(haul.status === "paused" ? 3 : 2.6, lineColor, 0.85);
        this.dashed(g, pts, 7, 5);
      }
      if (harv && haul.status === "paused" && haul.pauseReason) {
        const short =
          haul.pauseReason === "no-road"
            ? "⚠ Нет дороги"
            : haul.pauseReason === "road-blocked"
              ? "⚠ Дорога перекрыта"
              : haul.pauseReason === "extractor-inactive"
                ? "⚠ Добытчик неактивен"
                : "⚠ Склад неактивен";
        const badge = this.add
          .text(toPx(harv.x), toPx(harv.y) - 18, short, {
            fontFamily: "system-ui, sans-serif",
            fontSize: "11px",
            fontStyle: "700",
            color: "#ffffff",
            backgroundColor: "#b83b2d",
            padding: { x: 4, y: 2 },
          })
          .setOrigin(0.5, 1)
          .setDepth(4.8);
        this.haulTexts.push(badge);
      }
    }

    if (this.mode?.kind === "haul") {
      g.lineStyle(3, 0x2e8540, 0.95);
      for (const b of this.view.buildings) {
        if (!b.own || b.kind !== "extractor") continue;
        g.strokeCircle(toPx(b.x), toPx(b.y), toPx(this.cfg().buildingRadius) + 6);
      }
    }
  }

  private redrawOrders(): void {
    const g = this.ordersG;
    g.clear();
    for (const t of this.planTexts) t.destroy();
    this.planTexts = [];
    if (this.playback || this.ctl.phase !== "planning") return;
    const pen = PEN[this.active] ?? 0x174fae;
    const mark = (x: number, y: number, text: string): void => {
      const t = this.add
        .text(toPx(x), toPx(y) - 18, text, {
          fontFamily: "Georgia, serif",
          fontSize: "13px",
          color: "#3a3226",
          backgroundColor: "#f5e8c7cc",
          padding: { x: 3, y: 1 },
        })
        .setOrigin(0.5, 1)
        .setDepth(4.6);
      this.planTexts.push(t);
    };

    const plannedUnits = new Set<UnitId>();
    for (const cmd of this.ctl.planOf(this.active)) for (const id of commandUnits(cmd)) plannedUnits.add(id);
    for (const u of this.view.units) {
      if (!u.own || !u.route || u.route.length === 0 || plannedUnits.has(u.id)) continue;
      g.lineStyle(1.6, pen, 0.55);
      this.dashed(g, [[u.x, u.y], ...u.route], 5, 6);
    }

    for (const cmd of this.ctl.planOf(this.active)) {
      if (cmd.kind === "move") {
        const group = cmd.units.map((id) => this.ownUnit(id)).filter((u): u is Unit => !!u);
        if (group.length === 0) continue;
        const c = this.centroid(group);
        g.lineStyle(2.4, pen, 0.82);
        this.dashed(g, [c, ...cmd.path], 8, 9);
        const traces = previewMove(this.coreView(), group, cmd.path);
        g.lineStyle(1.8, pen, 0.9);
        for (const tr of traces) {
          for (let i = 0; i < tr.length - 1; i++) g.lineBetween(toPx(tr[i]![0]), toPx(tr[i]![1]), toPx(tr[i + 1]![0]), toPx(tr[i + 1]![1]));
        }
        const goal = cmd.path[cmd.path.length - 1];
        if (goal) {
          g.fillStyle(0xf6f1e4, 0.92);
          g.fillCircle(toPx(goal[0]), toPx(goal[1]), 5);
          g.lineStyle(2, pen, 0.92);
          g.strokeCircle(toPx(goal[0]), toPx(goal[1]), 5);
        }
      } else if (cmd.kind === "attack") {
        const group = cmd.units.map((id) => this.ownUnit(id)).filter((u): u is Unit => !!u);
        g.lineStyle(1.2, pen, 0.5);
        for (const u of group) this.dashed(g, [[u.x, u.y], cmd.at], 3, 6);
        g.lineStyle(2, pen, 0.95);
        const x = toPx(cmd.at[0]);
        const y = toPx(cmd.at[1]);
        g.strokeCircle(x, y, 13);
        g.lineBetween(x - 9, y - 9, x + 9, y + 9);
        g.lineBetween(x + 9, y - 9, x - 9, y + 9);
      } else if (cmd.kind === "defend") {
        g.lineStyle(2, pen, 0.9);
        for (const id of cmd.units) {
          const u = this.ownUnit(id);
          if (!u) continue;
          g.beginPath();
          g.arc(toPx(u.x), toPx(u.y) + 1, 13, 0.15 * Math.PI, 0.85 * Math.PI, false);
          g.strokePath();
        }
      } else if (cmd.kind === "stop") {
        g.fillStyle(pen, 0.85);
        for (const id of cmd.units) {
          const u = this.ownUnit(id);
          if (!u) continue;
          g.fillRect(toPx(u.x) - 4, toPx(u.y) - 16, 8, 8);
        }
      } else if (cmd.kind === "build") {
        g.lineStyle(2, pen, 0.9);
        const x = toPx(cmd.at[0]);
        const y = toPx(cmd.at[1]);
        const r = toPx(this.cfg().buildingRadius);
        g.strokeCircle(x, y, r);
        drawStructure(g, cmd.building, x, y, r * 0.78, pen, 0.58);
        mark(cmd.at[0], cmd.at[1], BUILDING_LABEL[cmd.building]);
      } else if (cmd.kind === "road") {
        g.lineStyle(5, 0xb8823c, 0.75);
        for (let i = 0; i < cmd.path.length - 1; i++) {
          g.lineBetween(toPx(cmd.path[i]![0]), toPx(cmd.path[i]![1]), toPx(cmd.path[i + 1]![0]), toPx(cmd.path[i + 1]![1]));
        }
        mark(cmd.path[cmd.path.length - 1]![0], cmd.path[cmd.path.length - 1]![1], "дорога");
      } else if (cmd.kind === "haul") {
        const harv = this.ownUnit(cmd.unit);
        const ext = this.view.buildings.find((b) => b.id === cmd.extractor);
        if (harv && ext) {
          g.lineStyle(2.4, 0x2e8540, 0.9);
          this.dashed(g, [[harv.x, harv.y], [ext.x, ext.y]], 6, 4);
          mark(ext.x, ext.y, "рейс");
        }
      } else if (cmd.kind === "repair") {
        const eng = this.ownUnit(cmd.unit);
        const at =
          cmd.target.kind === "unit"
            ? (() => {
                const t = this.ownUnit(cmd.target.kind === "unit" ? cmd.target.id : -1);
                return t ? ([t.x, t.y] as Point) : null;
              })()
            : (() => {
                const b = this.view.buildings.find((x) => x.id === (cmd.target.kind === "building" ? cmd.target.id : -1));
                return b ? ([b.x, b.y] as Point) : null;
              })();
        if (eng && at) {
          g.lineStyle(1.6, pen, 0.8);
          this.dashed(g, [[eng.x, eng.y], at], 4, 4);
          g.strokeCircle(toPx(at[0]), toPx(at[1]), 11);
          mark(at[0], at[1], "ремонт");
        }
      } else if (cmd.kind === "spy") {
        const r = cmd.op === "recon" ? this.cfg().spy.reconVision : 120;
        g.lineStyle(1.6, pen, 0.75);
        g.strokeCircle(toPx(cmd.at[0]), toPx(cmd.at[1]), toPx(r));
        mark(cmd.at[0], cmd.at[1], SPY_OP_LABEL[cmd.op].toLowerCase());
      }
    }

    // Очередь стройки на следующие ходы — рисуем пунктирным янтарным чертежом.
    for (const q of this.buildQueue) {
      const qx = toPx(q.at[0]);
      const qy = toPx(q.at[1]);
      const qr = toPx(this.cfg().buildingRadius);
      g.lineStyle(2, 0xc08a3d, 0.85);
      this.dashedCircle(g, qx, qy, qr, 28);
      drawStructure(g, q.building, qx, qy, qr * 0.72, 0xc08a3d, 0.45);
      mark(q.at[0], q.at[1], `⏳ ${BUILDING_LABEL[q.building]}`);
    }

    // Живой прогноз при рисовании маршрута или дороги.
    let status: { text: string; tone: "ok" | "warn" | "idle" } | null = null;
    if (this.draw && this.draw.length > 0) {
      const tip = this.drawTip ?? this.draw[this.draw.length - 1]!;
      const raw = [...this.draw, tip];
      const scale = Math.max(0.95, Math.min(2.2, 0.75 / this.cameras.main.zoom));
      if (!this.mode) {
        const group = this.chosen().map((id) => this.ownUnit(id)).filter((u): u is Unit => !!u);
        const path = simplifyPath(raw);
        if (group.length > 0 && path.length > 0) {
          const forecast = analyzeRoute(this.coreView(), group, path);
          const lineColor = forecast.wallHits ? 0xb83b2d : pen;
          g.lineStyle(2.2, lineColor, 0.92);
          for (let i = 0; i < raw.length - 1; i++) g.lineBetween(toPx(raw[i]![0]), toPx(raw[i]![1]), toPx(raw[i + 1]![0]), toPx(raw[i + 1]![1]));
          const traces = previewMove(this.coreView(), group, path);
          g.lineStyle(2.4, lineColor, 0.95);
          for (const tr of traces) {
            for (let i = 0; i < tr.length - 1; i++) g.lineBetween(toPx(tr[i]![0]), toPx(tr[i]![1]), toPx(tr[i + 1]![0]), toPx(tr[i + 1]![1]));
          }
          if (forecast.stopAt) {
            const sx = toPx(forecast.stopAt[0]);
            const sy = toPx(forecast.stopAt[1]);
            g.lineStyle(2.4, lineColor, 0.98);
            if (forecast.wallHits) {
              g.lineBetween(sx - 6, sy - 6, sx + 6, sy + 6);
              g.lineBetween(sx + 6, sy - 6, sx - 6, sy + 6);
            } else {
              g.fillStyle(0xf6f1e4, 0.96);
              g.fillCircle(sx, sy, 4.5);
              g.strokeCircle(sx, sy, 4.5);
            }
          }
          status = this.routeStatus(group.length, forecast);
          const estTurns = forecast.reachableRatio > 0.01 ? Math.ceil(1 / forecast.reachableRatio) : 0;
          const bubbleText = forecast.wallHits
            ? "⚠ Вода/стена на пути — обведите вокруг"
            : forecast.reachAll
              ? "✓ За 1 ход"
              : `~${estTurns} ход. (${Math.round(forecast.reachableRatio * 100)}% за этот ход)`;
          this.previewBubble
            .setText(bubbleText)
            .setBackgroundColor(forecast.wallHits ? "#8f2419" : forecast.reachAll ? "#264f2d" : "#2f4e7d")
            .setPosition(toPx(tip[0]), toPx(tip[1]) - 16 * scale)
            .setScale(scale)
            .setVisible(true);
        } else {
          g.lineStyle(2.2, pen, 0.95);
          for (let i = 0; i < raw.length - 1; i++) g.lineBetween(toPx(raw[i]![0]), toPx(raw[i]![1]), toPx(raw[i + 1]![0]), toPx(raw[i + 1]![1]));
        }
      } else if (this.mode.kind === "road") {
        const cfg = this.cfg();
        const rawPath = simplifyPath(raw);
        const startPt = rawPath[0] ?? raw[0]!;
        const eng = this.bestEngineerFor(startPt, cfg.roadRange) ?? this.firstSelectedRole("engineer");
        // Всегда показываем круги радиуса дороги у всех инженеров во время протяжки.
        const engineers = this.ownUnits().filter((u) => this.roleOf(u.id) === "engineer");
        for (const e of engineers) {
          g.lineStyle(e.id === eng ? 2 : 1.2, 0x235db8, e.id === eng ? 0.55 : 0.24);
          this.dashedCircle(g, toPx(e.x), toPx(e.y), toPx(cfg.roadRange), 48);
        }
        const trimmedInfo = trimPathToLength(rawPath, cfg.roadLength);
        const validPath = trimmedInfo.path;
        let okRoad = true;
        let msg = `Дорога: отпустите кнопку, чтобы заложить (${cfg.roadCost} мат., до ${cfg.roadLength / 100} ед.).`;
        let bubble = "";
        if (eng !== null && validPath.length >= 2) {
          const retained = detachUnits(this.ctl.planOf(this.active), [eng]).kept;
          const checks = validatePlan(this.ctl.match, this.active, [...retained, { kind: "road", unit: eng, path: validPath }]);
          const chk = checks[checks.length - 1]!;
          okRoad = chk.ok;
          const builtLen = (pathLength(validPath) / 100).toFixed(1);
          const maxLen = (cfg.roadLength / 100).toFixed(0);
          if (chk.ok) {
            msg = trimmedInfo.trimmed
              ? `Дорога уложится до лимита хода (${builtLen}/${maxLen} ед.) · 1 ОД · ${cfg.roadCost} мат. — отпустите`
              : `Дорога допустима (${builtLen}/${maxLen} ед.) · 1 ОД · ${cfg.roadCost} мат. — отпустите`;
            bubble = trimmedInfo.trimmed
              ? `✓ Построится до лимита ${maxLen} ед. (отпустите)`
              : `✓ Дорога · ${builtLen}/${maxLen} ед. · ${cfg.roadCost} мат.`;
          } else {
            msg =
              chk.reason === "out-of-range"
                ? `Начало дороги далеко от инженера (нужно внутри синего круга ${cfg.roadRange / 100} ед.)`
                : REJECT_LABEL[chk.reason!];
            bubble = `✕ ${msg}`;
          }
        }
        if (okRoad && trimmedInfo.trimmed) {
          // Допустимый отрезок рисуем янтарным, а избыточный хвост — красным пунктиром.
          g.lineStyle(5, 0xc08a3d, 0.9);
          for (let i = 0; i < validPath.length - 1; i++) {
            g.lineBetween(toPx(validPath[i]![0]), toPx(validPath[i]![1]), toPx(validPath[i + 1]![0]), toPx(validPath[i + 1]![1]));
          }
          const cap = validPath[validPath.length - 1]!;
          g.fillStyle(0xf6f1e4, 0.95);
          g.fillCircle(toPx(cap[0]), toPx(cap[1]), 5.5);
          g.lineStyle(2.2, 0xb83b2d, 0.95);
          g.strokeCircle(toPx(cap[0]), toPx(cap[1]), 5.5);
          g.lineStyle(3.2, 0xb83b2d, 0.65);
          this.dashed(g, [cap, tip], 6, 5);
        } else {
          g.lineStyle(5, okRoad ? 0xc08a3d : 0xb83b2d, 0.85);
          for (let i = 0; i < raw.length - 1; i++) g.lineBetween(toPx(raw[i]![0]), toPx(raw[i]![1]), toPx(raw[i + 1]![0]), toPx(raw[i + 1]![1]));
        }
        if (bubble) {
          this.previewBubble
            .setText(bubble)
            .setBackgroundColor(okRoad ? "#264f2d" : "#8f2419")
            .setPosition(toPx(tip[0]), toPx(tip[1]) - 18 * scale)
            .setScale(scale)
            .setVisible(true);
        }
        status = { text: msg, tone: okRoad ? "ok" : "warn" };
      }
    }
    this.hud.setPreview(status ?? this.idleStatus());
  }

  private idleStatus(): { text: string; tone: "ok" | "warn" | "idle" } | null {
    if (this.playback || this.mode?.kind === "build" || this.selection.size === 0) return null;
    const spent = this.ctl.spent(this.active);
    const left = this.view.side.ap - spent.ap;
    if (left <= 0) return { text: "Все ОД израсходованы. Отзовите приказ в списке плана, чтобы отдать новый.", tone: "warn" };
    return { text: `Свободно ОД: ${left}. ПКМ — маршрут, ПКМ по врагу или Shift+ПКМ — залп, D — оборона, S — стоп.`, tone: "idle" };
  }

  private routeStatus(units: number, forecast: RouteForecast): { text: string; tone: "ok" | "warn" | "idle" } {
    if (forecast.wallHits) return { text: `Непроходимый рельеф на маршруте: ${units} боец(а) остановятся. Нарисуйте обход.`, tone: "warn" };
    if (forecast.reachAll) return { text: `Маршрут достижим за этот ход: ${units} боец(а).`, tone: "ok" };
    return {
      text: `Прогноз: за этот ход пройдено ${Math.round(forecast.reachableRatio * 100)}% маршрута. Маршрут продолжится сам.`,
      tone: "idle",
    };
  }

  private describeUnitActivity(u: Unit): { text: string; tone: "idle" | "active" | "warn" | "plan" } {
    const plan = this.ctl.planOf(this.active);
    const planned = plan.find((c) => {
      if (c.kind === "produce" || c.kind === "research" || c.kind === "trade" || c.kind === "diplomacy") return false;
      return commandUnits(c).includes(u.id);
    });
    if (planned) return { text: `План: ${commandLabel(planned)}`, tone: "plan" };
    const haul = this.view.hauls.find((h) => h.unit === u.id);
    if (haul) {
      if (haul.status === "paused") {
        return { text: `⚠ Пауза: ${haul.pauseReason ? HAUL_PAUSE_LABEL[haul.pauseReason] : "нет пути"}`, tone: "warn" };
      }
      const resName = RESOURCE_SHORT[haul.resource];
      return {
        text: haul.carrying > 0 ? `Рейс: везёт ${haul.carrying} ${resName} на базу` : `Рейс: едет за ${haul.resource === "fuel" ? "топливом" : "материалами"}`,
        tone: "active",
      };
    }
    const uv = this.view.units.find((x) => x.id === u.id);
    if (uv?.route && uv.route.length > 0) return { text: "В пути по маршруту", tone: "active" };
    const queuedBuild = this.buildQueue.find((q) => q.unit === u.id);
    if (queuedBuild) return { text: `В очереди: ${BUILDING_LABEL[queuedBuild.building]}`, tone: "plan" };
    return { text: "Свободен", tone: "idle" };
  }

  private redrawSelection(): void {
    const g = this.selG;
    g.clear();
    if (this.playback) return;
    const pen = PEN[this.active] ?? 0x174fae;
    const selectedUnits: Unit[] = [];
    g.lineStyle(1.8, pen, 0.92);
    for (const id of this.selection) {
      const u = this.ownUnit(id);
      if (u) {
        selectedUnits.push(u);
        g.strokeCircle(toPx(u.x), toPx(u.y), 14.5);
      }
    }
    // Показываем радиус хода за 1 раунд (и радиус стройки/атаки), чтобы игрок сразу видел досягаемость!
    if (selectedUnits.length > 0 && !this.mode) {
      const movers = selectedUnits.filter((u) => u.speed > 0);
      if (movers.length > 0) {
        const minSpeed = movers.reduce((m, u) => Math.min(m, u.speed), Number.POSITIVE_INFINITY);
        const turnReach = minSpeed * this.ctl.match.ticks;
        const center = movers.length === 1 ? ([movers[0]!.x, movers[0]!.y] as Point) : this.centroid(movers);
        g.lineStyle(1.5, pen, 0.34);
        this.dashedCircle(g, toPx(center[0]), toPx(center[1]), toPx(turnReach), 48);
      }
      if (selectedUnits.length === 1) {
        const u = selectedUnits[0]!;
        const role = this.roleOf(u.id);
        if (role === "engineer") {
          g.lineStyle(1.3, 0x3c6930, 0.36);
          this.dashedCircle(g, toPx(u.x), toPx(u.y), toPx(this.cfg().buildRange), 40);
        } else if (u.dmg > 0 && u.range > 0) {
          g.lineStyle(1.3, 0xb83b2d, 0.35);
          this.dashedCircle(g, toPx(u.x), toPx(u.y), toPx(u.range), 36);
        }
      }
    }
  }

  private syncSelection(): void {
    this.redrawSelection();
    const roles = new Map<UnitRole, number>();
    const chosenUnits: Unit[] = [];
    for (const id of this.selection) {
      const u = this.ownUnit(id);
      if (!u) continue;
      chosenUnits.push(u);
      const r = this.roleOf(id);
      roles.set(r, (roles.get(r) ?? 0) + 1);
    }
    const text =
      chosenUnits.length === 0
        ? ""
        : chosenUnits.length === 1
          ? `${ROLE_LABEL[this.roleOf(chosenUnits[0]!.id)]} #${chosenUnits[0]!.id}`
          : `Выбрано ${chosenUnits.length}: ${[...roles.entries()].map(([r, n]) => (n > 1 ? `${ROLE_LABEL[r].toLowerCase()} ×${n}` : ROLE_LABEL[r].toLowerCase())).join(", ")}`;
    let detail: string | null = null;
    if (chosenUnits.length === 1) {
      const u = chosenUnits[0]!;
      const role = this.roleOf(u.id);
      const maxHp = this.cfg().roles[role].hp;
      const moveReach = ((u.speed * this.ctl.match.ticks) / 100).toFixed(1);
      const parts = [`HP ${u.hp}/${maxHp}`];
      if (u.speed > 0) parts.push(`ход ${moveReach} ед./раунд`);
      if (u.dmg > 0) parts.push(`урон ${u.dmg} (дальн. ${(u.range / 100).toFixed(1)})`);
      if (role === "engineer") parts.push(`стройка ${(this.cfg().buildRange / 100).toFixed(1)} · дорога ${(this.cfg().roadRange / 100).toFixed(0)}`);
      parts.push(this.describeUnitActivity(u).text);
      detail = parts.join(" · ");
    }
    this.hud.setSelection(text, chosenUnits.length, detail);
    this.refreshRoster();
    this.refreshActions();
    this.redrawOrders();
  }

  private refreshRoster(): void {
    if (!this.hud?.setRoster) return;
    const cfg = this.cfg();
    const items: RosterUnit[] = this.ownUnits()
      .filter((u) => this.roleOf(u.id) !== "hq")
      .sort((a, b) => a.id - b.id)
      .map((u) => {
        const role = this.roleOf(u.id);
        const maxHp = cfg.roles[role].hp;
        const reach = ((u.speed * this.ctl.match.ticks) / 100).toFixed(1);
        const stats =
          u.dmg > 0
            ? `Ход ${reach} · урон ${u.dmg} · дальн. ${(u.range / 100).toFixed(1)}`
            : role === "engineer"
              ? `Ход ${reach} · стройка ${(cfg.buildRange / 100).toFixed(1)} / дорога ${(cfg.roadRange / 100).toFixed(0)}`
              : `Ход ${reach} · обзор ${(u.vision / 100).toFixed(1)}`;
        const act = this.describeUnitActivity(u);
        return {
          id: u.id,
          role,
          hp: u.hp,
          maxHp,
          stats,
          status: act.text,
          tone: act.tone,
          selected: this.selection.has(u.id),
        };
      });
    this.hud.setRoster(items);
  }

  // ------------------------------------------------------------------ HUD

  private refreshActions(): void {
    const spent = this.ctl.spent(this.active);
    const side = this.view.side;
    const apLeft = side.ap - spent.ap;
    const supLeft = side.supplies - spent.supplies;
    const fuelLeft = side.fuel - spent.fuel;
    const cfg = this.cfg();
    const hasEngSel = this.firstSelectedRole("engineer") !== null;
    const hasHarvSel = this.firstSelectedRole("harvester") !== null;
    const hasSpySel = this.firstSelectedRole("spy") !== null;
    const anySelection = this.chosen().length > 0;

    const engineer = this.findUnitByRole("engineer");
    const harvester = this.findUnitByRole("harvester");
    const hq = this.findUnitByRole("hq");
    const hasOwnExtractor = this.view.buildings.some((b) => b.own && b.kind === "extractor");

    const retainedEng = engineer === null ? [] : detachUnits(this.ctl.planOf(this.active), [engineer]).kept;
    const engChecks = validatePlan(this.ctl.match, this.active, retainedEng);
    const engAp = side.ap - engChecks.reduce((s, c) => s + (c.ok ? c.cost.ap : 0), 0);
    const engSup = side.supplies - engChecks.reduce((s, c) => s + (c.ok ? c.cost.supplies : 0), 0);
    const engFuel = side.fuel - engChecks.reduce((s, c) => s + (c.ok ? (c.cost.fuel ?? 0) : 0), 0);

    const retainedHarv = harvester === null ? [] : detachUnits(this.ctl.planOf(this.active), [harvester]).kept;
    const harvChecks = validatePlan(this.ctl.match, this.active, retainedHarv);
    const harvAp = side.ap - harvChecks.reduce((s, c) => s + (c.ok ? c.cost.ap : 0), 0);

    const roadReason =
      engineer === null
        ? "Нужен инженер (закажите в «Юниты»)."
        : engAp < 1
          ? "Не хватает ОД."
          : engSup < cfg.roadCost
            ? `Нужно ${cfg.roadCost} мат.`
            : "";

    const haulReason =
      harvester === null
        ? "Нужен сборщик (закажите в «Юниты»)."
        : !hasOwnExtractor
          ? "Сначала постройте Добытчик у месторождения."
          : harvAp < 1
            ? "Не хватает ОД."
            : "";

    const av: ActionAvailability = {
      defend: { enabled: anySelection },
      stop: { enabled: anySelection },
      clear: { enabled: anySelection },
      "section:engineer": { enabled: true, hidden: !hasEngSel },
      "section:harvester": { enabled: true, hidden: !hasHarvSel },
      "section:spy": { enabled: true, hidden: !hasSpySel },
      road: { enabled: !roadReason, title: roadReason || `Проложить дорогу: 1 ОД · ${cfg.roadCost} мат.` },
      haul: { enabled: !haulReason, title: haulReason || "Назначить повторяемый рейс сборщика (1 ОД)" },
      repair: { enabled: hasEngSel && engAp >= 1 && engSup >= cfg.repairCost, title: `Ремонт: 1 ОД · ${cfg.repairCost} мат.` },
    };

    for (const kind of ALL_BUILDINGS) {
      const cost = commandCost({ kind: "build", unit: engineer ?? 0, building: kind, at: [0, 0] }, cfg);
      let reason = "";
      if (engineer === null) reason = "Нужен инженер (закажите в «Юниты»).";
      else if (!buildingUnlocked(kind, side)) reason = kind === "lab" ? "Нужно исследование «Наука»." : "Нужно экономическое доминирование.";
      else if (engAp < cost.ap) reason = `Не хватает ОД (доступно ${engAp}).`;
      else if (engSup < cost.supplies) reason = `Нужно ${cost.supplies} мат. (есть ${engSup}).`;
      else if (engFuel < (cost.fuel ?? 0)) reason = `Нужно ${cost.fuel} топл. (есть ${engFuel}).`;
      av[`build:${kind}`] = { enabled: !reason, title: reason || `Построить: ${BUILDING_LABEL[kind]}` };
    }

    const maxQueue = effectiveQueueLimit(this.ctl.match, this.active);
    const hasBarracks = hasActiveBuilding(this.ctl.match, this.active, "barracks");
    const plan = this.ctl.planOf(this.active);
    const plannedProduce = plan.filter((c) => c.kind === "produce").length;
    const queuedTotal = side.queue.length + plannedProduce;
    this.hud.setProduceQueueMeta?.(queuedTotal, maxQueue, hasBarracks);

    for (const role of PRODUCIBLE_ROLES) {
      const st = cfg.roles[role];
      let reason = "";
      if (hq === null) reason = "Штаб потерян.";
      else if (!roleUnlocked(this.ctl.match, this.active, role)) {
        reason = st.requiresBuilding ? `Нужен работающий объект: ${BUILDING_LABEL[st.requiresBuilding]}.` : "Не открыто.";
      } else if (queuedTotal >= maxQueue) reason = `Очередь производства полна (макс. ${maxQueue}).`;
      else if (apLeft < 1) reason = `Не хватает ОД (доступно ${apLeft}).`;
      else if (supLeft < st.cost) reason = `Нужно ${st.cost} мат. (осталось ${supLeft}).`;
      else if (fuelLeft < st.fuelCost) reason = `Нужно ${st.fuelCost} топл. (осталось ${fuelLeft}).`;
      av[`produce:${role}`] = {
        enabled: !reason,
        title: reason || `${ROLE_LABEL[role]}: 1 ОД · ${st.cost} мат.${st.fuelCost > 0 ? ` + ${st.fuelCost} топл.` : ""}, ${st.buildTurns} ход.`,
      };
    }

    const plannedResearchCmd = plan.find((c): c is Extract<StrategicCommand, { kind: "research" }> => c.kind === "research");
    const resReimbursedAp = plannedResearchCmd ? 1 : 0;
    const resReimbursedSup = plannedResearchCmd ? cfg.research[plannedResearchCmd.id].supplies : 0;
    const resReimbursedFuel = plannedResearchCmd ? (cfg.research[plannedResearchCmd.id].fuel ?? 0) : 0;
    const resAp = apLeft + resReimbursedAp;
    const resSup = supLeft + resReimbursedSup;
    const resFuel = fuelLeft + resReimbursedFuel;
    const researchStates = {} as ResearchStatus;

    for (const id of ALL_RESEARCHES) {
      const rs = cfg.research[id];
      if (side.researched.includes(id)) {
        av[`research:${id}`] = { enabled: false, title: "Технология уже изучена и действует." };
        researchStates[id] = { state: "done", badge: "✓ Изучено" };
        continue;
      }
      if (side.research?.id === id) {
        av[`research:${id}`] = { enabled: false, title: `Исследуется (осталось ${side.research.turnsLeft} ход.).` };
        researchStates[id] = { state: "active", badge: `⏳ Ещё ${side.research.turnsLeft} ход.` };
        continue;
      }
      if (plannedResearchCmd?.id === id) {
        av[`research:${id}`] = { enabled: false, title: "Уже запланировано на этот ход." };
        researchStates[id] = { state: "planned", badge: "★ В плане хода" };
        continue;
      }
      let reason = "";
      if (hq === null) reason = "Штаб потерян.";
      else if (side.research) reason = `Уже идёт: ${RESEARCH_LABEL[side.research.id]} (ещё ${side.research.turnsLeft} ход.).`;
      else if (!researchUnlocked(this.ctl.match, this.active, id)) {
        reason = rs.requiresBuilding ? `Нужна работающая ${BUILDING_LABEL[rs.requiresBuilding]}.` : "Не открыто.";
      } else if (resAp < 1) reason = `Не хватает ОД (доступно ${resAp}).`;
      else if (resSup < rs.supplies) reason = `Нужно ${rs.supplies} мат. (доступно ${resSup}).`;
      else if (resFuel < (rs.fuel ?? 0)) reason = `Нужно ${rs.fuel} топл. (доступно ${resFuel}).`;
      av[`research:${id}`] = {
        enabled: !reason,
        title: reason || `${RESEARCH_LABEL[id]}: 1 ОД · ${rs.supplies} мат.${(rs.fuel ?? 0) > 0 ? ` + ${rs.fuel} топл.` : ""}, ${rs.turns} ход.`,
      };
      researchStates[id] = reason ? { state: "locked", reason } : { state: "available" };
    }

    for (const op of ["recon", "sabotage", "infiltrate"] as SpyOp[]) {
      const cost = op === "recon" ? cfg.spy.costRecon : op === "sabotage" ? cfg.spy.costSabotage : cfg.spy.costInfiltrate;
      av[`spy:${op}`] = { enabled: hasSpySel && apLeft >= 1 && supLeft >= cost, title: `${SPY_OP_LABEL[op]}: 1 ОД · ${cost} мат.` };
    }
    this.hud.setActions(av);
    this.hud.setResearchState?.(researchStates);
  }

  private refreshHud(): void {
    const v = this.view;
    const cfg = this.cfg();
    const spent = this.ctl.spent(this.active);

    let cap = 0;
    let demand = 0;
    for (const b of v.buildings) {
      if (!b.own) continue;
      const st = cfg.buildings[b.kind];
      if (b.kind === "power" && b.active) cap += st.power;
      else if (b.kind !== "power" && b.progress >= b.buildTurns && b.sabotageTurns === 0) demand += st.power;
    }

    const activeHauls = v.hauls.filter((h) => h.status === "active").length;
    const paused = v.hauls.filter((h) => h.status === "paused");
    const pauseSummary = paused.length > 0 && paused[0]!.pauseReason ? HAUL_PAUSE_LABEL[paused[0]!.pauseReason] : null;

    this.hud.setEconomy({
      supplies: v.side.supplies,
      fuel: v.side.fuel,
      income: v.side.income,
      fuelIncome: v.side.fuelIncome,
      expectedMaterials: v.side.expectedMaterials,
      expectedFuel: v.side.expectedFuel,
      apUsed: spent.ap,
      apTotal: v.side.ap,
      energyCap: cap,
      energyUse: demand,
      activeHauls,
      pausedHauls: paused.length,
      pauseSummary,
    });

    const progress: string[] = [];
    if (v.side.research) progress.push(`Исследование: ${RESEARCH_LABEL[v.side.research.id]} — ещё ${v.side.research.turnsLeft} ход.`);
    for (const q of v.side.queue) progress.push(`Производство: ${ROLE_LABEL[q.role].toLowerCase()} — ещё ${q.turnsLeft} ход.`);
    for (const e of v.side.effects.recon) progress.push(`Разведка области: ещё ${e.turnsLeft} ход.`);
    for (const e of v.side.effects.intel) {
      progress.push(
        `Инфильтрация: у ${factionName(e.side)} ${e.supplies} мат., ${e.fuel} топл.${e.research ? `, исследует «${RESEARCH_LABEL[e.research]}»` : ""} (${e.turnsLeft} ход.)`,
      );
    }
    if (v.side.marketUnlocked) progress.push("Рынок открыт для стройки.");
    this.hud.setProgress(progress);

    // Цели победы: цель -> следующий шаг -> визуальный прогресс.
    const totalSides = v.rivals.length + 1;
    const alive = v.rivals.filter((r) => !r.eliminated).length + (v.side.eliminated ? 0 : 1);
    const labs = v.buildings.filter((b) => b.own && b.kind === "lab" && b.active).length;
    const ownScore =
      v.points.filter((p) => p.owner === this.active).length * 3 +
      v.buildings.filter((b) => b.own && b.active).length * 2 +
      activeHauls * 2;
    const bestRival = v.rivals.reduce((m, r) => Math.max(m, r.score), 0);

    const victoryItems: VictoryItem[] = [];
    if (v.rules.victory.military) {
      const eliminated = totalSides - alive;
      victoryItems.push({
        kind: "military",
        label: "Военная",
        short: `${alive}/${totalSides}`,
        detail: `Живых: ${alive}/${totalSides}`,
        nextStep: "Уничтожьте или захватите вражеские штабы",
        ratio: totalSides > 1 ? eliminated / (totalSides - 1) : 1,
      });
    }
    if (v.rules.victory.economic) {
      if (v.side.marketUnlocked) {
        victoryItems.push({
          kind: "economic",
          label: "Экономическая",
          short: `Рынок ${v.side.marketHold}/${v.rules.victory.marketHold}`,
          detail: `Рынок ${v.side.marketHold}/${v.rules.victory.marketHold}`,
          nextStep: v.buildings.some((b) => b.own && b.kind === "market" && b.active)
            ? "Удерживайте работающий Рынок и доминирование"
            : "Постройте «Рынок» в панели «Стройка»",
          ratio: v.rules.victory.marketHold > 0 ? v.side.marketHold / v.rules.victory.marketHold : 1,
        });
      } else {
        victoryItems.push({
          kind: "economic",
          label: "Экономическая",
          short: `${v.side.dominanceStreak}/${v.rules.victory.dominanceHold}`,
          detail: `Домин. ${v.side.dominanceStreak}/${v.rules.victory.dominanceHold}`,
          nextStep: activeHauls === 0 ? "Наладьте добытчики и рейсы сборщиков" : `Удерживайте ≥${v.rules.victory.sharePercent}% добычи → откроется Рынок`,
          ratio: v.rules.victory.dominanceHold > 0 ? v.side.dominanceStreak / v.rules.victory.dominanceHold : 0,
        });
      }
    }
    if (v.rules.victory.scientific) {
      const hasSci = v.side.researched.includes("science");
      const ratio =
        labs >= v.rules.victory.scienceLabs
          ? 0.55 + 0.45 * (v.side.scienceHold / Math.max(1, v.rules.victory.scienceHold))
          : hasSci
            ? 0.25 + 0.3 * (labs / Math.max(1, v.rules.victory.scienceLabs))
            : 0;
      victoryItems.push({
        kind: "scientific",
        label: "Научная",
        short: `${labs}/${v.rules.victory.scienceLabs}`,
        detail: `Тех. «Наука» ${hasSci ? "✓" : "✕"} · Лаб. ${labs}/${v.rules.victory.scienceLabs} · Удерж. ${v.side.scienceHold}/${v.rules.victory.scienceHold}`,
        nextStep: !hasSci
          ? "Изучите именно технологию «Наука» (вкладка «Наука») — она откроет Лаборатории"
          : labs < v.rules.victory.scienceLabs
            ? `Постройте Лаборатории (${labs}/${v.rules.victory.scienceLabs}) и обеспечьте их энергией`
            : `Удерживайте работающие Лаборатории ещё ${Math.max(0, v.rules.victory.scienceHold - v.side.scienceHold)} ход.`,
        ratio,
      });
    }
    if (v.rules.victory.points) {
      const board = [
        { name: factionName(this.active), score: ownScore },
        ...v.rivals.filter((r) => !r.eliminated).map((r) => ({ name: factionName(r.id), score: r.score })),
      ]
        .sort((a, b) => b.score - a.score)
        .map((x) => `${x.name}: ${x.score}`)
        .join(" · ");
      victoryItems.push({
        kind: "points",
        label: "По очкам",
        short: `${ownScore}:${bestRival}`,
        detail: `Счёт ${ownScore} vs ${bestRival} · ход ${v.turn}/${v.rules.turnLimit}`,
        nextStep: `${board} (месторожд. ×3, здания ×2, рейсы ×2)`,
        ratio: v.rules.turnLimit > 0 ? Math.min(1, v.turn / v.rules.turnLimit) : 0,
      });
    }
    this.hud.setVictory(victoryItems);
    this.hud.setOpening(this.onboardingActive && !this.setup.scenario ? null : this.openingHint());
    this.refreshOnboarding();

    const plan = this.ctl.planOf(this.active);
    const checks = this.ctl.checks(this.active);
    this.hud.setPlan(
      plan.map((cmd, i) => ({
        label: commandLabel(cmd),
        units: commandUnitCount(cmd),
        cost: costText(checks[i]?.cost ?? { ap: 0, supplies: 0, fuel: 0 }),
      })),
    );
    this.hud.setBuildQueue?.(
      this.buildQueue.map((q) => ({
        building: q.building,
        label: BUILDING_LABEL[q.building],
        cost: costText(commandCost({ kind: "build", unit: q.unit, building: q.building, at: q.at }, cfg)),
      })),
    );
    const dipRivals: DiplomacyRival[] = v.rivals.map((r) => {
      const pDip = plan.find((c): c is Extract<StrategicCommand, { kind: "diplomacy" }> => c.kind === "diplomacy" && c.target === r.id);
      const pTr = plan.find((c): c is Extract<StrategicCommand, { kind: "trade" }> => c.kind === "trade" && c.target === r.id);
      return {
        id: r.id,
        name: factionName(r.id),
        color: PEN_CSS[r.id] ?? "#666",
        eliminated: r.eliminated,
        score: r.score,
        points: r.pointsControlled,
        truceTurns: r.truceTurns ?? 0,
        plannedDiplomacy: pDip ? pDip.action : null,
        plannedTrade: pTr
          ? `${pTr.giveAmount} ${RESOURCE_SHORT[pTr.giveResource]} → ${pTr.wantAmount} ${RESOURCE_SHORT[pTr.wantResource]}`
          : null,
      };
    });
    this.hud.setDiplomacy?.(dipRivals, {
      supplies: Math.max(0, v.side.supplies - spent.supplies),
      fuel: Math.max(0, v.side.fuel - spent.fuel),
    });
    this.refreshRoster();
    this.hud.setLog(v.events.slice(-12).map((e) => eventLine(e, this.active)).reverse());
    this.refreshActions();
  }

  // ------------------------------------------------------------------ туман и видимость

  private setupFog(W: number, H: number): void {
    try {
      const b = document.createElement("canvas");
      b.width = 128;
      b.height = 128;
      const g = b.getContext("2d")!;
      const grad = g.createRadialGradient(64, 64, 40, 64, 64, 64);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      if (this.textures.exists("visBrush")) this.textures.remove("visBrush");
      this.textures.addCanvas("visBrush", b);
      this.fogBrush = new Phaser.GameObjects.Image(this, 0, 0, "visBrush");
      this.fog = this.add
        .renderTexture(0, 0, Math.ceil(W / FOG_DIV), Math.ceil(H / FOG_DIV))
        .setOrigin(0, 0)
        .setScale(FOG_DIV)
        .setDepth(2.5);
    } catch (err) {
      console.warn("Туман не создан:", err);
      this.fog = null;
    }
  }

  private visionCircles(): { x: number; y: number; r: number }[] {
    const cfg = this.cfg();
    const out: { x: number; y: number; r: number }[] = [];
    for (const u of this.ownUnits()) out.push({ x: u.x, y: u.y, r: u.vision });
    for (const b of this.view.buildings) {
      if (!b.own || !b.active) continue;
      const vision = cfg.buildings[b.kind].vision;
      if (vision > 0) out.push({ x: b.x, y: b.y, r: vision });
    }
    for (const p of this.view.points) {
      if (p.owner === this.active) out.push({ x: p.x, y: p.y, r: cfg.pointVision });
    }
    for (const e of this.view.side.effects.recon) out.push({ x: e.x, y: e.y, r: e.radius });
    return out;
  }

  private updateVisibility(): void {
    if (!this.fog || !this.fogBrush) return;
    this.fog.clear();
    this.fog.fill(0x5b625d, 0.22);
    const diam = (r: number) => (toPx(r) * 2 * 1.06) / FOG_DIV;
    for (const c of this.visionCircles()) {
      this.fogBrush.setDisplaySize(diam(c.r), diam(c.r));
      this.fog.erase(this.fogBrush, toPx(c.x) / FOG_DIV, toPx(c.y) / FOG_DIV);
    }
    this.fog.render();
  }

  // ------------------------------------------------------------------ синхронизация проекции

  private syncView(): void {
    this.view = this.ctl.view(this.active);
    const seen = new Set<UnitId>();
    for (const u of this.view.units) {
      if (u.role === "hq") continue;
      seen.add(u.id);
      let s = this.sprites.get(u.id);
      if (!s) {
        const token = this.add.graphics().setDepth(u.domain === "air" ? 4.3 : 4);
        const label = this.add
          .text(toPx(u.x), toPx(u.y) + 11, ROLE_MARK[u.role], {
            fontFamily: '"Golos Text", system-ui, sans-serif',
            fontSize: "9.5px",
            fontStyle: "700",
            color: "#faf0d4",
            backgroundColor: "#241c14d4",
            padding: { x: 3, y: 1 },
          })
          .setOrigin(0.5, 0)
          .setDepth(4.6);
        s = { token, label };
        this.sprites.set(u.id, s);
      }
      const alpha = 0.45 + 0.55 * Math.min(1, u.hp / u.maxHp);
      s.token.clear();
      drawUnitToken(s.token, u.role, 0, 0, PEN[u.owner] ?? 0x444444, alpha, u.carrying);
      s.token.setPosition(toPx(u.x), toPx(u.y)).setVisible(true);
      const cargoTag = u.carrying && u.carrying.amount > 0 ? ` +${u.carrying.amount}${RESOURCE_SHORT[u.carrying.resource][0]}` : "";
      const mark = `${ROLE_MARK[u.role]}${cargoTag}`;
      s.label.setText(mark).setPosition(toPx(u.x), toPx(u.y) + 11).setVisible(mark.length > 0);
    }
    for (const [id, s] of this.sprites) {
      if (!seen.has(id)) {
        s.token.destroy();
        s.label.destroy();
        this.sprites.delete(id);
      }
    }
    for (const id of [...this.selection]) if (!this.ownUnit(id)) this.selection.delete(id);
    this.drawTerrainLayer();
    this.drawPoints();
    this.drawBuildings();
    this.layoutWorldLabels();
    this.drawHauls();
    this.updateVisibility();
    this.syncSelection();
    this.refreshHud();
    this.updateMinimap(true);
  }

  private refreshOnboarding(): void {
    if (!this.hud) return;
    if (!this.onboardingActive || this.ctl.phase === "finished") {
      this.onboardingTarget = null;
      this.onboardingG?.clear();
      this.hud.setOnboarding(null);
      return;
    }
    const state = computeOnboardingStep(this.view, this.ctl.planOf(this.active), {
      buildPanelOpen: this.hud.isBuildPanelOpen(),
      activeMode: this.mode?.kind ?? null,
    });
    this.hud.setOnboarding(state);
    this.onboardingTarget = null;
    if (state.mapTarget === "deposit") {
      const hq = this.ownUnits().find((u) => this.roleOf(u.id) === "hq");
      const taken = new Set(this.view.buildings.filter((b) => b.kind === "extractor" && b.depositId !== undefined).map((b) => b.depositId!));
      const free = this.view.points.filter((p) => !taken.has(p.id));
      if (hq && free.length > 0) {
        free.sort((a, b) => (a.x - hq.x) ** 2 + (a.y - hq.y) ** 2 - ((b.x - hq.x) ** 2 + (b.y - hq.y) ** 2));
        this.onboardingTarget = [free[0]!.x, free[0]!.y];
      }
    } else if (state.mapTarget === "extractor") {
      const ext = this.view.buildings.find((b) => b.own && b.kind === "extractor" && b.active);
      if (ext) this.onboardingTarget = [ext.x, ext.y];
    }
    if (!this.onboardingTarget) this.onboardingG?.clear();
  }

  /** Разводит близкие подписи месторождений и зданий по вертикали, чтобы текст никогда не слипался. */
  private layoutWorldLabels(): void {
    const labels: Phaser.GameObjects.Text[] = [...this.buildingLabels.values(), ...this.pointLabels];
    labels.sort((a, b) => a.y - b.y || a.x - b.x);
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    for (const lbl of labels) {
      const w = Math.max(58, lbl.width);
      const h = Math.max(18, lbl.height);
      let y = lbl.y;
      for (let pass = 0; pass < 4; pass++) {
        let bumped = false;
        for (const p of placed) {
          if (Math.abs(lbl.x - p.x) < (w + p.w) * 0.44 && Math.abs(y - p.y) < (h + p.h) * 0.56) {
            y = p.y + (h + p.h) * 0.58;
            bumped = true;
          }
        }
        if (!bumped) break;
      }
      lbl.setY(y);
      placed.push({ x: lbl.x, y, w, h });
    }
  }

  private drawTerrainLayer(roads = this.view.roads): void {
    const m = this.ctl.match;
    const g = this.terrainG;
    g.clear();
    this.observedTerrain = (m.relief ?? m.terrain).map((tile) => (tile === Terrain.Road ? Terrain.Plain : tile));
    const cell = toPx(TERRAIN_CELL);
    const roadCells = new Set(roads.map(([x, y]) => y * m.tw + x));
    // Проход 1: тёмная обочина тракта
    for (const [x, y] of roads) {
      this.observedTerrain[y * m.tw + x] = Terrain.Road;
      const px = x * cell + cell / 2;
      const py = y * cell + cell / 2;
      g.fillStyle(0x6c4f2b, 0.72);
      g.fillCircle(px, py, 7);
      g.lineStyle(12, 0x6c4f2b, 0.72);
      if (x > 0 && roadCells.has(y * m.tw + x - 1)) g.lineBetween(px - cell, py, px, py);
      if (y > 0 && roadCells.has((y - 1) * m.tw + x)) g.lineBetween(px, py - cell, px, py);
    }
    // Проход 2: тёплое песочное полотно дороги и светлая осевая
    for (const [x, y] of roads) {
      const px = x * cell + cell / 2;
      const py = y * cell + cell / 2;
      g.fillStyle(0xcb9e60, 0.96);
      g.fillCircle(px, py, 4.8);
      g.lineStyle(8.2, 0xcb9e60, 0.96);
      if (x > 0 && roadCells.has(y * m.tw + x - 1)) g.lineBetween(px - cell, py, px, py);
      if (y > 0 && roadCells.has((y - 1) * m.tw + x)) g.lineBetween(px, py - cell, px, py);
      g.lineStyle(1.4, 0xf6e3b8, 0.62);
      if (x > 0 && roadCells.has(y * m.tw + x - 1)) g.lineBetween(px - cell * 0.78, py, px - cell * 0.22, py);
      if (y > 0 && roadCells.has((y - 1) * m.tw + x)) g.lineBetween(px, py - cell * 0.78, px, py - cell * 0.22);
    }
    g.lineStyle(4, 0x4b361e, 0.92);
    g.strokeRect(0, 0, toPx(m.w), toPx(m.h));
    g.lineStyle(1.5, 0xf2d9a4, 0.72);
    g.strokeRect(4, 4, toPx(m.w) - 8, toPx(m.h) - 8);
  }

  private drawPoints(): void {
    const g = this.pointsG;
    g.clear();
    for (const label of this.pointLabels) label.destroy();
    this.pointLabels = [];
    for (const p of this.view.points) {
      const owner = p.owner === -1 ? "Свободно" : factionName(p.owner);
      const color = p.owner === -1 ? 0x836641 : (PEN[p.owner] ?? 0x555555);
      const x = toPx(p.x);
      const y = toPx(p.y);
      drawDeposit(g, p.resource, x, y, color);
      const resName = RESOURCE_LABEL[p.resource];
      this.pointLabels.push(this.worldLabel(x, y + 16, `${resName} · +${p.yield}\n${owner}`, 3.5));
    }
  }

  private drawBuildings(): void {
    const g = this.buildingsG;
    g.clear();
    for (const t of this.buildingLabels.values()) t.destroy();
    this.buildingLabels.clear();
    const r = toPx(this.cfg().buildingRadius) * 0.78;
    for (const hq of this.view.units.filter((u) => u.role === "hq")) {
      const x = toPx(hq.x);
      const y = toPx(hq.y);
      drawStructure(g, "hq", x, y, 28, PEN[hq.owner] ?? 0x444444);
      this.buildingLabels.set(-hq.id, this.worldLabel(x, y + 23, `Штаб · ${factionName(hq.owner)}`, 4.6));
    }
    for (const b of this.view.buildings) {
      const color = PEN[b.owner] ?? 0x444444;
      const x = toPx(b.x);
      const y = toPx(b.y);
      const done = b.progress >= b.buildTurns;
      drawStructure(g, b.kind, x, y, r, color, done ? 1 : 0.62);
      if (!done) {
        g.lineStyle(3, 0xf6f1e4, 0.9);
        g.beginPath();
        g.arc(x, y, r + 4, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * b.progress) / Math.max(1, b.buildTurns), false);
        g.strokePath();
      }
      if (b.disabled === "unpowered" || b.disabled === "sabotaged") {
        g.lineStyle(2, 0xb83b2d, 0.9);
        g.lineBetween(x - r, y - r, x + r, y + r);
        g.lineBetween(x + r, y - r, x - r, y + r);
      }
      if (b.contest) {
        g.lineStyle(2, PEN[b.contest.side] ?? 0x444444, 0.9);
        g.strokeCircle(x, y, r + 7);
      }
      const mark = !done ? ` · ${b.progress}/${b.buildTurns}` : b.disabled === "unpowered" ? " · без энергии" : b.disabled === "sabotaged" ? " · саботаж" : "";
      const label = this.worldLabel(x, y + r * 0.7, `${BUILDING_LABEL[b.kind]}${mark}`, 4.6);
      this.buildingLabels.set(b.id, label);
    }
  }

  private worldLabel(x: number, y: number, text: string, depth: number): Phaser.GameObjects.Text {
    return this.add
      .text(x, y, text, {
        fontFamily: '"Golos Text", system-ui, sans-serif',
        fontSize: "11px",
        fontStyle: "600",
        color: "#fbf1d8",
        backgroundColor: "#241c14dc",
        align: "center",
        padding: { x: 6, y: 2 },
      })
      .setOrigin(0.5, 0)
      .setDepth(depth);
  }

  // ------------------------------------------------------------------ смена стороны и ход

  private setActive(p: SideId): void {
    if (this.playback) return;
    if (!this.ctl.match.sideIds.includes(p)) return;
    if (this.net && p !== this.net.seat) return;
    this.setHover(null);
    this.active = p;
    this.selection.clear();
    this.mode = null;
    this.buildQueue = [];
    this.draw = null;
    this.drawTip = null;
    this.box = null;
    this.view = this.ctl.view(p);
    this.hud.setSide(p, this.ctl.match.sideIds.length);
    this.hud.setMode(null);
    this.hud.setPhase(
      this.ctl.phase === "finished" ? "finished" : this.ctl.phase === "waiting" ? "waiting" : "planning",
      this.ctl.match.turn,
      this.view.rules.turnLimit,
    );
    this.syncView();
    this.focusOnStart();
    this.refreshNetBar();
  }

  private startPlanningTimer(): void {
    if (this.net) {
      this.deadline = this.net.deadline;
      this.timerTurn = this.ctl.match.turn;
      const left = this.deadline === null ? null : Math.max(0, (this.deadline - performance.now()) / 1000);
      this.hud.setTimer(left);
      return;
    }
    if (this.setup.planSeconds > 0 && this.ctl.phase === "planning") {
      this.deadline = performance.now() + this.setup.planSeconds * 1000;
      this.timerTurn = this.ctl.match.turn;
    } else {
      this.deadline = null;
    }
    this.hud.setTimer(this.setup.planSeconds > 0 ? this.setup.planSeconds : null);
  }

  private confirmRound(): void {
    if (this.playback || this.ctl.phase !== "planning") return;
    this.setHover(null);
    // Сбрасываем любые незавершённые жесты/превью (критично при автозавершении хода по таймеру).
    this.draw = null;
    this.drawTip = null;
    this.box = null;
    this.downAt = null;
    this.boxG?.clear();
    this.hoverG?.clear();
    this.previewBubble?.setVisible(false);
    this.input.setDefaultCursor("default");
    if (this.net) {
      const turn = this.ctl.match.turn;
      this.net.closeRound(turn);
      if (this.net.phase === "waiting") {
        this.selection.clear();
        this.mode = null;
        this.hud.setMode(null);
        this.hud.setBusy(true);
        this.hud.setPhase("waiting", turn, this.view.rules.turnLimit);
        this.refreshNetBar();
      }
      return;
    }
    const turn = this.ctl.match.turn;
    this.ctl.confirm(this.active);
    const preOwn = new Map<UnitId, Point>(this.view.units.map((u) => [u.id, [u.x, u.y] as Point]));
    const outcome = this.ctl.closeRound(turn);
    if (!outcome) return;
    this.deadline = null;
    this.hud.setTimer(null);
    this.selection.clear();
    this.mode = null;
    this.hud.setMode(null);
    this.startPlayback(outcome, preOwn);
  }

  private restartMatch(): void {
    if (this.net) {
      this.toMenu();
      return;
    }
    this.scene.restart({ setup: nextMatchSetup(this.setup) });
  }

  private toMenu(): void {
    const menu = (window as unknown as { __showMenu?: () => void }).__showMenu;
    if (menu) menu();
  }

  private onNetUpdate(): void {
    const net = this.net;
    if (!net) return;
    this.netInfo = net.snapshot;
    const resolved: NetResolved | null = net.takeResolved();
    if (resolved) {
      if (this.playback) this.finishPlayback();
      const preOwn = new Map<UnitId, Point>(resolved.preView.units.map((u) => [u.id, [u.x, u.y] as Point]));
      this.selection.clear();
      this.mode = null;
      this.draw = null;
      this.drawTip = null;
      this.hud.setMode(null);
      this.deadline = null;
      const outcome: RoundOutcome = { match: this.ctl.match, tactical: resolved.tactical, events: [], rejections: [] };
      this.startPlayback(outcome, preOwn);
      this.refreshNetBar();
      return;
    }
    this.deadline = net.deadline;
    if (!this.playback) {
      if (this.ctl.phase === "finished") {
        this.syncView();
        this.showResult();
      } else {
        this.hud.setPhase(this.ctl.phase === "waiting" ? "waiting" : "planning", this.ctl.match.turn, this.view.rules.turnLimit);
        this.startPlanningTimer();
      }
    }
    this.refreshNetBar();
  }

  private refreshNetBar(): void {
    if (!this.net) return;
    const s = this.net.snapshot;
    const ready = s.seats.filter((x) => x.kind === "bot" || x.ready).length;
    const secs = this.net.deadline === null ? null : Math.max(0, (this.net.deadline - performance.now()) / 1000);
    const base =
      s.phase === "finished"
        ? "матч завершён"
        : `ход ${s.turn.number} · готовы ${ready}/${s.seats.length} · ${secs === null ? "без таймера" : `${Math.ceil(secs)} с`}`;
    const error = this.net.lastError;
    this.hud.setNet({
      room: s.code,
      seat: `место ${s.you.seat + 1}: ${factionName(s.you.seat)}`,
      ready: s.you.ready ? "план отправлен" : "план не отправлен",
      detail: error ? `ошибка: ${error}` : base,
      tone: error ? "warn" : "ok",
    });
  }

  // ------------------------------------------------------------------ проигрывание

  private startPlayback(outcome: RoundOutcome, preOwn: Map<UnitId, Point>): void {
    const tactical = outcome.match.lastTactical[this.active] ?? [];
    const maxTick = Math.max(this.ctl.match.ticks, ...tactical.map((e) => e.tick), 1);
    // ВАЖНО: snaps[1..maxTick] создаются ПУСТЫМИ, чтобы после заполнения step-событий
    // пробросить последнюю позицию вперёд, а не откатывать остановившиеся юниты на стартовую точку!
    const snaps: Map<UnitId, Point>[] = [new Map(preOwn)];
    for (let t = 1; t <= maxTick; t++) snaps.push(new Map());
    const stepped = new Set<UnitId>();
    for (const e of tactical) {
      if (e.t !== "step") continue;
      stepped.add(e.unit);
      const prev = snaps[Math.max(0, e.tick - 1)]!;
      if (!prev.has(e.unit) && e.from) prev.set(e.unit, e.from);
      if (e.to) snaps[e.tick]?.set(e.unit, e.to);
    }
    // Если юнит сместился до тиков (например, инженер отступил с площадки новой стройки), плавно сдвигаем на 1-м тике.
    for (const u of outcome.match.units) {
      if (u.owner !== this.active || stepped.has(u.id)) continue;
      const start = preOwn.get(u.id);
      if (start && (start[0] !== u.x || start[1] !== u.y)) {
        snaps[1]?.set(u.id, [u.x, u.y]);
      }
    }
    for (let t = 1; t <= maxTick; t++) {
      for (const [id, pos] of snaps[t - 1]!) {
        if (!snaps[t]!.has(id)) snaps[t]!.set(id, pos);
      }
    }
    this.playback = { tactical, snaps, intervals: maxTick, elapsed: 0, fired: -1, dead: new Set(), appeared: new Set(preOwn.keys()) };
    this.effects = [];
    this.deaths = [];
    this.hud.setBusy(true);
    this.hud.setPhase("resolving", this.ctl.match.turn - 1, this.view.rules.turnLimit);
    this.hud.setPreview(null);
    this.selG.clear();
    this.ordersG.clear();
    this.hoverG.clear();
    this.previewBubble?.setVisible(false);
    this.drawTerrainLayer(this.ctl.view(this.active).roads);
    for (const t of this.planTexts) t.destroy();
    this.planTexts = [];
    this.applyPlaybackVisibility(0);
  }

  private applyPlaybackVisibility(interval: number): void {
    const pb = this.playback!;
    const snap = pb.snaps[Math.min(interval, pb.snaps.length - 1)]!;
    for (const [id, s] of this.sprites) {
      if (pb.dead.has(id)) {
        s.token.setVisible(false);
        s.label.setVisible(false);
        continue;
      }
      const visible = this.ownUnit(id) !== undefined || snap.has(id);
      s.token.setVisible(visible);
      s.label.setVisible(visible && s.label.text.length > 0);
    }
  }

  private fireEvents(interval: number): void {
    const pb = this.playback!;
    for (const e of pb.tactical) {
      if (e.tick !== interval + 1) continue;
      if (e.t === "attack" || e.t === "miss") {
        this.effects.push({ kind: "shot", from: e.from, at: e.at, owner: 0, t0: pb.elapsed });
      } else if (e.t === "death") {
        pb.dead.add(e.unit);
        this.sprites.get(e.unit)?.token.setVisible(false);
        this.deaths.push({ at: e.at, owner: 0 });
      } else if (e.t === "blocked") {
        this.effects.push({ kind: "blocked", from: null, at: e.at, owner: 0, t0: pb.elapsed });
      }
    }
  }

  private skipPlayback(): void {
    if (!this.playback) return;
    this.playback.elapsed = this.playback.intervals * this.tickMs + 1;
  }

  private finishPlayback(): void {
    const pb = this.playback!;
    this.playback = null;
    void pb;
    this.effects = [];
    this.fxG.clear();
    this.syncView();
    const result = this.ctl.match.result;
    this.hud.setBusy(false);
    this.hud.setPhase(this.ctl.phase, this.ctl.match.turn, this.view.rules.turnLimit);
    this.drawDeaths();
    const rejects = this.ctl.rejectionsOf(this.active);
    const blockedOwn = this.view.tactical.filter((e) => e.t === "blocked" && this.ownUnit(e.unit) !== undefined);
    if (rejects.length > 0) {
      this.hud.toast(`Отклонено приказов: ${rejects.length}. Причины: ${[...new Set(rejects.map((r) => REJECT_LABEL[r.reason]))].join("; ")}`);
    } else if (blockedOwn.length > 0) {
      this.hud.toast(`Ход ${this.ctl.match.turn - 1}: ${blockedOwn.length} юнит(а) остановились перед водой/препятствием — перепроложите обход.`);
    } else {
      const delivered = this.view.events.filter((e) => e.t === "haul-delivered");
      const paused = this.view.events.filter((e) => e.t === "haul-paused");
      const dipEv = this.view.events.find((e) => e.t === "trade" || e.t === "diplomacy");
      if (paused.length > 0) {
        const first = paused[0]!;
        if (first.t === "haul-paused") {
          this.hud.toast(`Ход ${this.ctl.match.turn - 1}: рейс остановлен (${HAUL_PAUSE_LABEL[first.reason]}).`);
        }
      } else if (dipEv) {
        this.hud.toast(eventLine(dipEv, this.active));
      } else if (delivered.length > 0) {
        const first = delivered[0]!;
        if (first.t === "haul-delivered") {
          this.hud.toast(`Ход ${this.ctl.match.turn - 1}: доставлен груз +${first.amount} ${RESOURCE_SHORT[first.resource]}!`);
        }
      } else {
        this.hud.toast(
          `Ход ${this.ctl.match.turn - 1} исполнен. ${this.ctl.botSides.length > 0 ? `Бот доиграл: ${this.ctl.botSides.map(factionName).join(", ")}.` : ""}`,
        );
      }
    }
    if (result) {
      this.showResult();
    } else {
      this.dispatchBuildQueue();
      this.startPlanningTimer();
    }
  }

  private showResult(): void {
    const result = this.ctl.match.result!;
    const lines = [
      resultSummary(result),
      `Раундов сыграно: ${result.round}`,
      result.type === "draw" ? "Победителя нет: условия совпали или лимит ходов при равенстве." : `Причина: ${resultReason(result)}`,
    ];
    if (!this.net) lines.push(`Ключ карты: ${this.ctl.match.seed}${this.setup.seedPinned ? " (закреплён)" : ""}.`);
    this.hud.setPhase("finished", this.ctl.match.turn, this.view.rules.turnLimit);
    this.hud.showResult(VICTORY_LABEL[result.type], lines);
  }

  private drawDeaths(): void {
    const g = this.fxG;
    for (const d of this.deaths) {
      g.lineStyle(2, 0x3a3226, 0.8);
      const x = toPx(d.at[0]);
      const y = toPx(d.at[1]);
      g.lineBetween(x - 7, y - 7, x + 7, y + 7);
      g.lineBetween(x + 7, y - 7, x - 7, y + 7);
    }
  }

  // ------------------------------------------------------------------ цикл

  update(_t: number, dt: number): void {
    const cam = this.cameras.main;
    const sp = (600 * dt) / 1000 / cam.zoom;
    if (this.keys.A!.isDown || this.keys.LEFT!.isDown) cam.scrollX -= sp;
    if (this.keys.D!.isDown || this.keys.RIGHT!.isDown) cam.scrollX += sp;
    if (this.keys.W!.isDown || this.keys.UP!.isDown) cam.scrollY -= sp;
    if (this.keys.S!.isDown || this.keys.DOWN!.isDown) cam.scrollY += sp;
    if (this.mode?.kind === "build" && this.ctl.phase === "planning") {
      const pointer = this.input.activePointer;
      this.renderBuildPreview(this.overUi(pointer) ? null : this.worldPt(pointer));
    }
    const labelScale = Math.max(1, Math.min(3, 0.73 / cam.zoom));
    for (const label of this.pointLabels) label.setScale(labelScale);
    for (const label of this.buildingLabels.values()) label.setScale(labelScale);
    for (const label of this.haulTexts) label.setScale(labelScale);

    this.minimapAt += dt;
    if (this.minimapAt > 65) {
      this.minimapAt = 0;
      this.updateMinimap();
    }

    // Пульсирующий маяк интерактивного онбординга на целевом месторождении или Добытчике.
    if (this.onboardingActive && this.onboardingTarget && this.ctl.phase === "planning" && !this.playback) {
      this.onboardingTime += dt;
      const pulse = (Math.sin(this.onboardingTime * 0.0055) + 1) * 0.5;
      const tx = toPx(this.onboardingTarget[0]);
      const ty = toPx(this.onboardingTarget[1]);
      const g = this.onboardingG;
      g.clear();
      g.lineStyle(3, 0x235db8, 0.45 + 0.45 * pulse);
      g.strokeCircle(tx, ty, 28 + pulse * 14);
      g.lineStyle(2, 0x3c6930, 0.8);
      g.strokeCircle(tx, ty, 20 + pulse * 5);
    } else if (this.onboardingG) {
      this.onboardingG.clear();
    }

    if ((this.ctl.phase === "planning" || this.ctl.phase === "waiting") && this.deadline !== null) {
      const left = (this.deadline - performance.now()) / 1000;
      this.timerUiAt += dt;
      if (this.timerUiAt > 200) {
        this.timerUiAt = 0;
        this.hud.setTimer(Math.max(0, left));
      }
      if (left <= 0) {
        if (this.net) {
          this.hud.setTimer(0);
        } else {
          const turn = this.timerTurn;
          this.deadline = null;
          this.ctl.confirm(this.active);
          if (this.ctl.phase === "planning" && this.ctl.match.turn === turn) this.confirmRound();
        }
      }
    }

    const pb = this.playback;
    if (pb) {
      pb.elapsed += dt;
      const total = pb.intervals * this.tickMs;
      const t = Math.min(pb.elapsed, total);
      const i = Math.min(pb.intervals - 1, Math.floor(t / this.tickMs));
      while (pb.fired < i) {
        pb.fired++;
        this.applyPlaybackVisibility(pb.fired);
        this.fireEvents(pb.fired);
      }
      const frac = t / this.tickMs - i;
      const a = pb.snaps[i]!;
      const b = pb.snaps[Math.min(i + 1, pb.snaps.length - 1)]!;
      for (const [id, pa] of a) {
        const pbp = b.get(id);
        const s = this.sprites.get(id);
        if (!s || !pbp || pb.dead.has(id)) continue;
        const px = toPx(pa[0] + (pbp[0] - pa[0]) * frac);
        const py = toPx(pa[1] + (pbp[1] - pa[1]) * frac);
        s.token.setPosition(px, py);
        s.label.setPosition(px, py + 11);
      }
      this.drawEffects(pb.elapsed);
      if (pb.elapsed >= total + 250) this.finishPlayback();
    }
  }

  private drawEffects(now: number): void {
    const g = this.fxG;
    g.clear();
    this.drawDeaths();
    const life = Math.max(250, this.tickMs * 0.9);
    this.effects = this.effects.filter((e) => now - e.t0 < life);
    for (const e of this.effects) {
      const k = 1 - (now - e.t0) / life;
      const x = toPx(e.at[0]);
      const y = toPx(e.at[1]);
      if (e.kind === "shot") {
        g.lineStyle(2, 0x8a3a2a, 0.85 * k);
        if (e.from) g.lineBetween(toPx(e.from[0]), toPx(e.from[1]), x, y);
        g.strokeCircle(x, y, 6 + 10 * (1 - k));
      } else {
        g.lineStyle(2, 0x3a3226, 0.8 * k);
        g.strokeRect(x - 5, y - 5, 10, 10);
      }
    }
  }
}
