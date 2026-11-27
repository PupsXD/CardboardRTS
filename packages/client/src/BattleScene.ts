import Phaser from "phaser";
import { attackCapableIds, botOrders, previewMove, resolveTurn, SCALE, Terrain, TERRAIN_CELL, visibleUnits } from "@cardboard/sim";
import type { AttackTiming, Ev, Order, PlayerId, Point, ResolveResult, State, Unit, UnitId } from "@cardboard/sim";
import { simplifyPath } from "./draw";
import { createHud } from "./hud";
import type { Hud } from "./hud";
import { drawTerrain, makePaperTexture } from "./paper";
import { analyzeRoute, createWorld, DEFAULT_WORLD, orderKindLabel, PEN, pickAt, pickInBox, pickRadius, PX, TAP_PX, toPt, toPx } from "./world";
import type { RouteForecast } from "./world";

const UNIT_SCALE = 0.22; // 16–28 px при тактическом зуме, одна загруженная текстура на всех бойцов
const FOG_DIV = 4; // туман рисуется в четверть разрешения
/** Экранное смещение, до которого нажатие считается кликом, а не рамкой или протяжкой. */
const DRAG_PX = 6;

interface Playback {
  res: ResolveResult;
  snaps: Map<UnitId, Point>[];
  intervals: number;
  elapsed: number;
  fired: number; // до какого интервала включительно уже запущены события
  /** Для каждого интервала: позиции и радиусы обзора юнитов активного игрока в начале и в конце интервала. */
  eyes: (readonly [number, number, number])[][];
  dead: Set<UnitId>;
  viewer: PlayerId;
}

interface Effect {
  kind: "shot";
  from: Point | null;
  at: Point;
  owner: PlayerId;
  t0: number;
}

export class BattleScene extends Phaser.Scene {
  private state!: State;
  private plans = new Map<PlayerId, Order[]>();
  private active: PlayerId = 0;
  private selection = new Set<UnitId>();
  private sprites = new Map<UnitId, Phaser.GameObjects.Image>();
  private banners: { image: Phaser.GameObjects.Graphics; point: Point; owner: PlayerId }[] = [];
  private byId = new Map<UnitId, Unit>();
  private deaths: { at: Point; owner: PlayerId }[] = [];

  private timing: AttackTiming = "zone";
  private botsForOthers = true;
  private tickMs = 500;
  private playback: Playback | null = null;
  private effects: Effect[] = [];

  private paper!: Phaser.GameObjects.TileSprite;
  private terrainG!: Phaser.GameObjects.Graphics;
  private ordersG!: Phaser.GameObjects.Graphics;
  private hoverG!: Phaser.GameObjects.Graphics;
  private selG!: Phaser.GameObjects.Graphics;
  private fxG!: Phaser.GameObjects.Graphics;
  private boxG!: Phaser.GameObjects.Graphics;
  private fog: Phaser.GameObjects.RenderTexture | null = null;
  private fogBrush: Phaser.GameObjects.Image | null = null;
  private hud!: Hud;

  private box: { x0: number; y0: number } | null = null;
  private draw: Point[] | null = null;
  private drawTip: Point | null = null;
  private drawShift = false;
  /** Экранная точка нажатия: по ней отличаем клик от протяжки независимо от версии Phaser. */
  private downAt: { x: number; y: number } | null = null;
  /** Видимый враг под курсором при непустом выделении: знак атаки и число способных бойцов. */
  private hover: { id: UnitId; at: Point; capable: number; total: number } | null = null;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private statsAt = 0;
  private lastResolveMs = 0;
  private lastRejected = 0;
  private readonly resizeCamera = () => this.fitCamera(true);
  private readonly pointerUpGuard = (event: PointerEvent) => this.cancelGestureOutsideGame(event);

  constructor() {
    super("battle");
  }

  preload(): void {
    this.load.spritesheet("army-pieces", "/assets/army-atlas.png", { frameWidth: 128, frameHeight: 128 });
    this.load.spritesheet("scenery-pieces", "/assets/scenery-atlas.png", { frameWidth: 128, frameHeight: 128 });
    this.load.image("paper-ground", "/assets/paper-ground.webp");
  }

  create(): void {
    // A Phaser scene restart reuses this instance, so clear every piece of prior match state explicitly.
    this.plans.clear();
    this.selection.clear();
    this.sprites.clear();
    this.byId.clear();
    this.banners = [];
    this.deaths = [];
    this.effects = [];
    this.playback = null;
    this.draw = null;
    this.drawTip = null;
    this.box = null;
    this.downAt = null;
    this.active = 0;
    this.hover = null;
    this.lastResolveMs = 0;
    this.lastRejected = 0;
    this.fitted = false;

    this.state = createWorld();
    this.reindex();

    const W = toPx(this.state.w);
    const H = toPx(this.state.h);

    this.add.image(0, 0, "paper-ground").setOrigin(0, 0).setDisplaySize(W, H).setDepth(0);
    makePaperTexture(this);
    this.paper = this.add.tileSprite(-200, -200, W + 400, H + 400, "paper").setOrigin(0, 0).setDepth(0.1).setAlpha(0.16);
    this.terrainG = this.add.graphics().setDepth(1);
    drawTerrain(this.terrainG, this.state);
    this.terrainG.lineStyle(2.5, 0x23262d, 0.85);
    this.terrainG.strokeRect(0, 0, W, H);
    if (this.textures.exists("terrain-static")) this.textures.remove("terrain-static");
    this.terrainG.generateTexture("terrain-static", W, H);
    this.terrainG.destroy();
    this.add.image(0, 0, "terrain-static").setOrigin(0, 0).setDepth(1);
    this.addScenery();
    this.ordersG = this.add.graphics().setDepth(4.5);
    this.hoverG = this.add.graphics().setDepth(4.7);
    this.selG = this.add.graphics().setDepth(5);
    this.fxG = this.add.graphics().setDepth(6);
    this.boxG = this.add.graphics().setDepth(7);

    for (const u of this.state.units) {
      const s = this.add.image(toPx(u.x), toPx(u.y), "army-pieces", u.owner)
        .setScale(UNIT_SCALE).setFlipX(u.owner === 1 || u.owner === 3).setDepth(4);
      this.sprites.set(u.id, s);
    }

    this.setupFog(W, H);

    const cam = this.cameras.main;
    cam.setBounds(-300, -300, W + 600, H + 600);
    this.fitCamera();
    this.scale.off("resize", this.resizeCamera);
    this.scale.on("resize", this.resizeCamera);
    this.time.delayedCall(0, () => this.fitCamera(false));

    this.hud = createHud(
      {
        onPlayer: (p) => this.setActive(p),
        onConfirm: () => this.confirmTurn(),
        onSkip: () => this.skipPlayback(),
        onTiming: (t) => (this.timing = t),
        onMaxGroup: (n) => {
          this.state = { ...this.state, maxGroup: Math.max(1, n | 0) };
          this.hud.toast(`Размер группы ≤ ${this.state.maxGroup}`);
          this.syncSelection();
        },
        onAp: (n) => {
          this.state = { ...this.state, players: this.state.players.map((p) => ({ ...p, ap: Math.max(1, n | 0) })) };
          this.updateAp();
          this.updatePlanHud();
        },
        onBots: (on) => (this.botsForOthers = on),
        onTickMs: (ms) => (this.tickMs = Math.max(50, ms | 0)),
        onReset: () => this.scene.restart(),
        onDefend: () => this.orderDefend(),
        onClearOrders: () => this.clearOrdersOfSelection(),
        onWithdraw: (index) => this.withdrawOrder(index),
        onMenu: () => (window as unknown as { __showMenu?: () => void }).__showMenu?.(),
      },
      { players: DEFAULT_WORLD.players, maxGroup: this.state.maxGroup, ap: this.state.players[0]!.ap },
    );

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

    this.setActive(0);
    // Первый явный приказ удобно проверить на небольшой самостоятельной резервной группе.
    const reserve = this.state.units.filter((u) => u.owner === 0 && u.id >= 1 && u.id <= 8).slice(0, 8);
    this.selection = new Set(reserve.map((u) => u.id));
    this.syncSelection();
    this.hud.setPhase?.("planning", this.state.turn);
    this.hud.toast("Выбран синий резерв. ПКМ по земле — маршрут до точки, протяжка ПКМ — свой путь.");

    // Для замеров и отладки из консоли браузера.
    (window as unknown as { __proto: unknown }).__proto = {
      scene: this,
      fps: () => this.game.loop.actualFps,
      confirm: () => this.confirmTurn(),
      stats: () => ({ units: this.state.units.length, resolveMs: this.lastResolveMs, turn: this.state.turn }),
    };
  }

  // ------------------------------------------------------------------ камера и ввод

  private fitted = false;

  /** Подгоняет лист под окно. В режиме RESIZE на старте размер канваса может быть нулевым — тогда берём размер окна. */
  private fitCamera(force = true): void {
    const cam = this.cameras.main;
    const W = toPx(this.state.w);
    const H = toPx(this.state.h);
    const vw = this.scale.width || window.innerWidth;
    const vh = this.scale.height || window.innerHeight;
    if (!force && this.fitted) return;
    this.fitted = this.scale.width > 0 && this.scale.height > 0;
    // Тактический зум занимает ширину окна; верх и низ карты могут оказаться за краем, бой и резерв остаются в кадре.
    cam.setZoom(Math.max(0.35, Math.min(vw / W, 1.6)));
    cam.centerOn(W / 2, H / 2);
  }

  private onWheel(p: Phaser.Input.Pointer, dy: number): void {
    const cam = this.cameras.main;
    const before = cam.getWorldPoint(p.x, p.y);
    cam.setZoom(Phaser.Math.Clamp(cam.zoom * (dy > 0 ? 0.88 : 1.14), 0.15, 5));
    const after = cam.getWorldPoint(p.x, p.y);
    cam.scrollX += before.x - after.x;
    cam.scrollY += before.y - after.y;
  }

  private worldPt(p: Phaser.Input.Pointer): Point {
    const w = this.cameras.main.getWorldPoint(p.x, p.y);
    return [toPt(w.x), toPt(w.y)];
  }

  private overUi(p: Phaser.Input.Pointer): boolean {
    const el = document.elementFromPoint(p.x, p.y);
    return !!el && el !== this.game.canvas && !!el.closest("#hud, #help");
  }

  /** Cancel a gesture started on the field if the release lands on an HTML control or outside the canvas. */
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
    if (this.playback || this.overUi(p)) return;
    const [x, y] = this.worldPt(p);
    this.setHover(null);
    this.downAt = { x: p.x, y: p.y };
    if (p.rightButtonDown()) {
      if (this.selection.size === 0) return this.hud.toast("Сначала выделите своих бойцов: ЛКМ по бойцу или рамка");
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
    if (this.draw) {
      const last = this.draw[this.draw.length - 1]!;
      if ((last[0] - x) ** 2 + (last[1] - y) ** 2 > 40 * 40) this.draw.push([x, y]);
      this.drawTip = [x, y];
      this.redrawOrders();
    } else if (this.box) {
      this.boxG.clear();
      this.boxG.lineStyle(1.5, PEN[this.active], 0.9);
      this.boxG.fillStyle(PEN[this.active], 0.08);
      const bx = toPx(Math.min(this.box.x0, x));
      const by = toPx(Math.min(this.box.y0, y));
      const bw = toPx(Math.abs(this.box.x0 - x));
      const bh = toPx(Math.abs(this.box.y0 - y));
      this.boxG.fillRect(bx, by, bw, bh);
      this.boxG.strokeRect(bx, by, bw, bh);
    } else {
      this.updateHover(p, x, y);
    }
  }

  private onUp(p: Phaser.Input.Pointer): void {
    const [x, y] = this.worldPt(p);
    const down = this.downAt;
    this.downAt = null;
    this.setHover(null);
    const movedPx = down ? Math.hypot(p.x - down.x, p.y - down.y) : 0;
    if (this.draw) {
      const raw = this.draw;
      const attack = this.drawShift;
      this.draw = null;
      this.drawTip = null;
      raw.push([x, y]);
      // Клик без протяжки — точка: ПКМ по врагу или Shift+ПКМ — залп, иначе маршрут.
      if (movedPx < DRAG_PX) {
        if (attack) this.orderAttack([x, y]);
        else {
          const enemy = this.enemyAt([x, y]);
          if (enemy) this.orderAttack([enemy.x, enemy.y], enemy.id);
          else this.orderMove([[x, y]]);
        }
      } else {
        if (attack) this.hud.toast("Залп — одиночным Shift+ПКМ по точке. Протяжка задаёт маршрут.");
        this.orderMove(simplifyPath(raw));
      }
      this.redrawOrders();
      return;
    }
    if (this.box) {
      const b = this.box;
      this.box = null;
      this.boxG.clear();
      const shift = !!(p.event as MouseEvent | undefined)?.shiftKey;
      const visible = new Set(visibleUnits(this.state, this.active).map((u) => u.id));
      if (movedPx < DRAG_PX) {
        // Экранный допуск переводится в пункты по зуму, поэтому попадание одинаково удобно на 0.35 и на 4.
        const hit = pickAt(this.state.units, visible, this.active, [x, y], pickRadius(TAP_PX, this.cameras.main.zoom));
        if (hit.own !== null) {
          if (shift) this.toggleSelected(hit.own);
          else {
            this.selection.clear();
            this.selection.add(hit.own);
          }
        } else if (hit.enemy !== null) {
          if (!shift) this.selection.clear();
          this.hud.toast("Это чужой боец: выбрать его нельзя. ПКМ по нему — залп, Shift+ПКМ — залп в точку.");
        } else if (!shift) {
          this.selection.clear();
        }
      } else {
        this.selectInBox(b, [x, y], shift, visible);
      }
      this.syncSelection();
    }
  }

  /** Рамка: лимит группы не превышается, при переполнении берутся ближайшие к центру рамки. */
  private selectInBox(a: { x0: number; y0: number }, b: Point, shift: boolean, visible: ReadonlySet<UnitId>): void {
    const limit = this.state.maxGroup;
    const pick = pickInBox(this.state.units, visible, this.active, [a.x0, a.y0], b, limit);
    if (!shift) this.selection.clear();
    const slots = Math.max(0, limit - this.selection.size);
    for (const id of pick.ids.slice(0, slots)) this.toggleSelected(id);
    const left = pick.ids.length - Math.min(slots, pick.ids.length) + pick.overflow;
    if (left > 0) {
      this.hud.toast(
        `Предел группы ${limit}: взяты ближайшие к рамке. ${left} остались в резерве — Shift-рамкой добавите после приказа.`,
      );
    }
  }

  private toggleSelected(id: UnitId): void {
    if (this.selection.has(id)) {
      this.selection.delete(id);
      return;
    }
    if (this.selection.size >= this.state.maxGroup) {
      this.hud.toast(`Предел группы ${this.state.maxGroup}. Shift-клик по выбранному убирает его и освобождает место.`);
      return;
    }
    this.selection.add(id);
  }

  private onKey(e: KeyboardEvent): void {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, select, textarea, button, summary, [contenteditable='true'], [role='button']")) return;
    const k = e.key;
    if (/^[1-9]$/.test(k) && Number(k) <= DEFAULT_WORLD.players) return this.setActive(Number(k) - 1);
    if (k === "Enter") return this.confirmTurn();
    if (k === "Escape") {
      if (this.playback) return this.skipPlayback();
      if (this.draw || this.box) {
        this.draw = null;
        this.drawTip = null;
        this.box = null;
        this.downAt = null;
        this.boxG.clear();
        this.syncSelection();
        return this.hud.toast("Жест отменён. Esc ещё раз снимет выделение.");
      }
      this.selection.clear();
      this.setHover(null);
      this.syncSelection();
      return this.hud.toast("Выделение снято. Клик ЛКМ по бойцу или рамка — новый выбор.");
    }
    if (this.playback) return;
    if (k === "d" || k === "D") this.orderDefend();
    if (k === "Delete" || k === "Backspace") this.clearOrdersOfSelection();
  }

  /** Стены и декорации рисуются один раз из атласа; бойцы остаются самостоятельными объектами симуляции. */
  private addScenery(): void {
    const cell = toPx(TERRAIN_CELL);
    for (let y = 0; y < this.state.th; y++) {
      for (let x = 0; x < this.state.tw; x++) {
        if (this.state.terrain[y * this.state.tw + x] !== Terrain.Blocked) continue;
        // Estimate the wall tangent from nearby blocked cells so long diagonals render as connected masonry.
        let xx = 0;
        let yy = 0;
        let xy = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= this.state.tw || ny >= this.state.th) continue;
          if (this.state.terrain[ny * this.state.tw + nx] !== Terrain.Blocked) continue;
          xx += dx * dx;
          yy += dy * dy;
          xy += dx * dy;
        }
        const tangent = 0.5 * Math.atan2(2 * xy, xx - yy);
        const block = this.add.image((x + 0.5) * cell, (y + 0.5) * cell, "scenery-pieces", (x + y) % 2)
          .setRotation(tangent).setScale(0.53).setDepth(2);
        block.setData("static-terrain", true);
      }
    }

    const greenThings = [
      [6, 31, 4, 0.45], [4.7, 31.5, 6, 0.30], [7.5, 32.0, 7, 0.32],
      [54, 31, 5, 0.40], [52.6, 30.2, 6, 0.31], [55.3, 32.0, 4, 0.28],
      [10, 47, 6, 0.42], [8.7, 46.4, 7, 0.30], [11.3, 47.8, 4, 0.29],
      [50, 47, 7, 0.46], [48.7, 46.3, 6, 0.30], [51.4, 47.8, 7, 0.31],
    ] as const;
    for (const [x, y, frame, scale] of greenThings) {
      this.add.image(toPx(x * SCALE), toPx(y * SCALE), "scenery-pieces", frame)
        .setScale(scale).setDepth(3);
    }

    const banners = [[18, 25, PEN[0]], [45, 35, PEN[1]], [5, 23, PEN[2]], [55, 23, PEN[3]]] as const;
    for (const [owner, [x, y, color]] of banners.entries()) {
      const px = toPx(x * SCALE);
      const py = toPx(y * SCALE);
      const flag = this.add.graphics().setDepth(3.5);
      flag.fillStyle(0x42301e, 0.5);
      flag.fillRect(px + 2, py + 2, 2, 19);
      flag.fillStyle(color, 1);
      flag.fillRect(px, py, 11, 7);
      flag.fillStyle(0xf0d9aa, 0.95);
      flag.fillCircle(px + 5.5, py + 3.5, 1.3);
      this.banners.push({ image: flag, point: [x * SCALE, y * SCALE], owner });
    }
  }

  // ------------------------------------------------------------------ приказы

  private plan(p = this.active): Order[] {
    let l = this.plans.get(p);
    if (!l) this.plans.set(p, (l = []));
    return l;
  }

  private paid(p = this.active): number {
    return this.plan(p).filter((o) => o.kind !== "defend").length;
  }

  private updateAp(): void {
    this.hud.setAp(this.paid(), this.state.players[this.active]!.ap);
  }

  /** Убирает выбранных из прежних приказов (один юнит — один приказ), пустые приказы выкидывает. */
  private detach(units: readonly UnitId[]): { removed: number; emptied: number } {
    const s = new Set(units);
    const list = this.plan();
    let removed = 0;
    let emptied = 0;
    for (const o of list) {
      const before = o.units.length;
      o.units = o.units.filter((u) => !s.has(u));
      removed += before - o.units.length;
      if (o.units.length === 0) emptied++;
    }
    this.plans.set(
      this.active,
      list.filter((o) => o.units.length > 0),
    );
    return { removed, emptied };
  }

  private chosen(): UnitId[] {
    return [...this.selection].filter((id) => this.byId.has(id));
  }

  // ------------------------------------------------------------------ наведение атаки

  /** Видимый враг под точкой. Свои рядом не перехватывают наведение. */
  private enemyAt(at: Point): Unit | null {
    const radius = Math.max(pickRadius(TAP_PX, this.cameras.main.zoom), 110);
    const visible = new Set(visibleUnits(this.state, this.active).map((u) => u.id));
    let best: Unit | null = null;
    let bestD = radius * radius;
    for (const u of this.state.units) {
      if (!visible.has(u.id) || u.owner === this.active) continue;
      const d = (u.x - at[0]) ** 2 + (u.y - at[1]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  private updateHover(p: Phaser.Input.Pointer, x: number, y: number): void {
    if (this.playback || this.draw || this.box || this.selection.size === 0 || this.overUi(p)) {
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
    const capable = attackCapableIds(this.state.units, units, at);
    this.setHover({ id: enemy.id, at, capable: capable.length, total: units.length });
    const text =
      capable.length > 0
        ? `Атака: ${capable.length} из ${units.length} — ПКМ по врагу`
        : units.every((id) => (this.byId.get(id)?.dmg ?? 0) <= 0)
          ? `Атака: 0 из ${units.length} — выбранные не стреляют`
          : `Атака: 0 из ${units.length} — враг вне дальности`;
    this.hud.setPreview?.({ text, tone: capable.length > 0 ? "ok" : "warn" });
  }

  private setHover(hover: { id: UnitId; at: Point; capable: number; total: number } | null): void {
    this.hover = hover;
    this.hoverG.clear();
    this.input.setDefaultCursor(hover ? (hover.capable > 0 ? "crosshair" : "not-allowed") : "default");
    if (!hover) {
      this.hud.setPreview?.(null);
      return;
    }
    const x = toPx(hover.at[0]);
    const y = toPx(hover.at[1]);
    const unit = this.byId.get(hover.id);
    const r = toPx(unit?.radius ?? 50) + 9;
    const g = this.hoverG;
    g.lineStyle(2.2, hover.capable > 0 ? 0xb83b2d : 0x8a7a55, hover.capable > 0 ? 0.95 : 0.6);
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

  private canOrder(units: UnitId[], paid: boolean): boolean {
    if (units.length === 0) {
      this.hud.toast("Никто не выбран: клик ЛКМ по своему бойцу или рамка");
      return false;
    }
    if (units.length > this.state.maxGroup) {
      this.hud.toast(`В группе максимум ${this.state.maxGroup} бойцов (выбрано ${units.length}). Уменьшите выбор Shift-кликом или рамкой.`);
      return false;
    }
    if (paid) {
      // приказ, который заменит прежние у этих юнитов, мог их же и освободить: считаем после снятия
      const freed = this.plan().filter((o) => o.kind !== "defend" && o.units.every((u) => units.includes(u))).length;
      if (this.paid() - freed >= this.state.players[this.active]!.ap) {
        this.hud.toast("ОД на этот ход израсходованы: отзовите приказ в списке плана, чтобы отдать новый.");
        return false;
      }
    }
    return true;
  }

  private orderMove(path: Point[]): void {
    const units = this.chosen();
    if (path.length === 0 || !this.canOrder(units, true)) return;
    if (path.some(([px, py]) => px < 0 || py < 0 || px > this.state.w || py > this.state.h)) {
      return this.hud.toast("Точка маршрута за краем карты. ОД не списаны.");
    }
    const replaced = this.detach(units);
    this.plan().push({ kind: "move", units, path });
    this.afterOrder();
    this.hud.toast(this.assigned("маршрут", units.length, 1, replaced));
  }

  private orderAttack(at: Point, enemyId?: UnitId): void {
    const units = this.chosen();
    if (!this.canOrder(units, true)) return;
    if (at[0] < 0 || at[1] < 0 || at[0] > this.state.w || at[1] > this.state.h) {
      this.hud.toast("Цель за пределами карты. ОД не списаны.");
      return;
    }
    const capable = attackCapableIds(this.state.units, units, at);
    if (capable.length === 0) {
      const shooters = units.filter((id) => (this.byId.get(id)?.dmg ?? 0) > 0);
      if (shooters.length === 0) return this.hud.toast("Эти бойцы не умеют атаковать. ОД не списаны, план не изменён.");
      return this.hud.toast(`Атака: 0 из ${units.length} — враг вне дальности. ОД не списаны, план не изменён.`);
    }
    const replaced = this.detach(capable);
    this.plan().push({ kind: "attack", units: capable, at });
    this.afterOrder();
    const note = capable.length < units.length ? `Атака: ${capable.length} из ${units.length}. ` : "";
    const against = enemyId === undefined ? "атака" : "атака по врагу";
    this.hud.toast(note + this.assigned(against, capable.length, 1, replaced) + this.blastSuffix(capable, at));
  }

  private orderDefend(): void {
    const units = this.chosen();
    if (!this.canOrder(units, false)) return;
    const replaced = this.detach(units);
    this.plan().push({ kind: "defend", units });
    this.afterOrder();
    this.hud.toast(this.assigned("оборона", units.length, 0, replaced));
  }

  private clearOrdersOfSelection(): void {
    const units = this.chosen();
    if (units.length === 0) return this.hud.toast("Никто не выбран: снимать приказ не с кого");
    const { emptied } = this.detach(units);
    this.afterOrder();
    this.hud.toast(emptied > 0 ? `Приказы сняты, возвращено ${emptied} ОД.` : "Приказы с выбранных сняты (ОД не были потрачены).");
  }

  /** Отзыв одного приказа из списка плана: его бойцы освобождаются, ОД пересчитываются. */
  private withdrawOrder(index: number): void {
    if (this.playback) return;
    const list = this.plan();
    const order = list[index];
    if (!order) return;
    list.splice(index, 1);
    this.plans.set(this.active, list);
    this.afterOrder();
    this.hud.toast(order.kind === "defend" ? "Оборона отозвана (0 ОД)." : `Приказ «${orderKindLabel(order.kind)}» отозван, 1 ОД возвращено.`);
  }

  /** Обновляет всё, что зависит от плана: фигуры, счётчики ОД, список приказов, статус. */
  private afterOrder(): void {
    this.redrawOrders();
    this.updateAp();
    this.updatePlanHud();
  }

  private assigned(label: string, units: number, cost: number, replaced: { removed: number; emptied: number }): string {
    const base = `${label}: ${this.count(units, "боец", "бойца", "бойцов")} · ${cost} ОД`;
    if (replaced.removed === 0) return base;
    const closed = replaced.emptied > 0 ? `, ${this.count(replaced.emptied, "приказ", "приказа", "приказов")} снято` : "";
    return `${base} · прежний приказ заменён (${this.count(replaced.removed, "боец", "бойца", "бойцов")}${closed})`;
  }

  /** Сколько видимых чужих бойцов попадёт под залп в точке. Скрытые юниты не учитываются. */
  private blastSuffix(units: readonly UnitId[], at: Point): string {
    const first = this.byId.get(units[0]!);
    if (!first) return "";
    const reach = first.aoe + first.radius;
    let hits = 0;
    for (const u of visibleUnits(this.state, this.active)) {
      if (u.owner === this.active) continue;
      if ((u.x - at[0]) ** 2 + (u.y - at[1]) ** 2 <= reach * reach) hits++;
    }
    return hits > 0 ? ` · под залпом ${this.count(hits, "чужой", "чужих", "чужих")}` : " · видимых целей в точке пока нет";
  }

  private count(n: number, one: string, few: string, many: string): string {
    return `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;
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

  private arrow(g: Phaser.GameObjects.Graphics, a: Point, b: Point): void {
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const x = toPx(b[0]);
    const y = toPx(b[1]);
    g.lineBetween(x, y, x - Math.cos(ang - 0.45) * 8, y - Math.sin(ang - 0.45) * 8);
    g.lineBetween(x, y, x - Math.cos(ang + 0.45) * 8, y - Math.sin(ang + 0.45) * 8);
  }

  private redrawOrders(): void {
    const g = this.ordersG;
    g.clear();
    if (this.playback) return;
    const pen = PEN[this.active]!;
    for (const o of this.plan()) {
      const group = o.units.map((id) => this.byId.get(id)).filter((u): u is Unit => !!u);
      if (group.length === 0) continue;
      if (o.kind === "move") {
        // весь нарисованный маршрут — пунктиром (то, что юнит НЕ успеет), достижимая часть — сплошной чернильной
        const c = this.centroid(group);
        g.lineStyle(2.4, pen, 0.82);
        this.dashed(g, [c, ...o.path], 8, 9);
        const goal = o.path[o.path.length - 1];
        if (goal) {
          g.fillStyle(0xf6f1e4, 0.92);
          g.fillCircle(toPx(goal[0]), toPx(goal[1]), 5);
          g.lineStyle(2, pen, 0.92);
          g.strokeCircle(toPx(goal[0]), toPx(goal[1]), 5);
        }
        const traces = previewMove(this.state, group, o.path);
        g.lineStyle(1.8, pen, 0.9);
        for (const tr of traces) {
          if (tr.length < 2) continue;
          for (let i = 0; i < tr.length - 1; i++) g.lineBetween(toPx(tr[i]![0]), toPx(tr[i]![1]), toPx(tr[i + 1]![0]), toPx(tr[i + 1]![1]));
        }
        const lead = traces[0]!;
        if (lead.length >= 2) this.arrow(g, lead[lead.length - 2]!, lead[lead.length - 1]!);
      } else if (o.kind === "attack") {
        g.lineStyle(1.2, pen, 0.5);
        for (const u of group) this.dashed(g, [[u.x, u.y], o.at], 3, 6);
        g.lineStyle(2, pen, 0.95);
        const x = toPx(o.at[0]);
        const y = toPx(o.at[1]);
        g.strokeCircle(x, y, 13);
        g.lineBetween(x - 9, y - 9, x + 9, y + 9);
        g.lineBetween(x + 9, y - 9, x - 9, y + 9);
      } else {
        g.lineStyle(2, pen, 0.9);
        for (const u of group) {
          g.beginPath();
          g.arc(toPx(u.x), toPx(u.y) + 1, 13, 0.15 * Math.PI, 0.85 * Math.PI, false);
          g.strokePath();
        }
      }
    }
    let status: { text: string; tone: "ok" | "warn" | "idle" } | null = null;
    if (this.draw && this.draw.length > 0 && this.selection.size > 0) {
      const start = this.draw[0]!;
      const tip = this.drawTip ?? this.draw[this.draw.length - 1]!;
      const raw = this.draw.length > 1 ? [...this.draw, tip] : [start, tip];
      // Сам штрих под рукой — сплошной, прогноз достижимой части — тонкие линии у каждого бойца, остаток — пунктир.
      g.lineStyle(2.2, pen, 0.95);
      for (let i = 0; i < raw.length - 1; i++) {
        g.lineBetween(toPx(raw[i]![0]), toPx(raw[i]![1]), toPx(raw[i + 1]![0]), toPx(raw[i + 1]![1]));
      }
      const group = this.chosen().map((id) => this.byId.get(id)).filter((u): u is Unit => !!u);
      const path = simplifyPath(raw);
      const goal = path[path.length - 1];
      if (group.length > 0 && goal) {
        g.lineStyle(2.4, pen, 0.82);
        this.dashed(g, [this.centroid(group), ...path], 8, 9);
        const traces = previewMove(this.state, group, path);
        g.lineStyle(1.8, pen, 0.9);
        for (const tr of traces) {
          for (let i = 0; i < tr.length - 1; i++) g.lineBetween(toPx(tr[i]![0]), toPx(tr[i]![1]), toPx(tr[i + 1]![0]), toPx(tr[i + 1]![1]));
        }
        const lead = traces[0]!;
        if (lead.length >= 2) this.arrow(g, lead[lead.length - 2]!, lead[lead.length - 1]!);
        const forecast = analyzeRoute(this.state, group, path);
        if (forecast.stopAt) {
          // Оборванный прогноз: видно, где группа встанет из-за стены или бюджета хода.
          const sx = toPx(forecast.stopAt[0]);
          const sy = toPx(forecast.stopAt[1]);
          g.lineStyle(2, pen, 0.95);
          g.lineBetween(sx - 5, sy - 5, sx + 5, sy + 5);
          g.lineBetween(sx + 5, sy - 5, sx - 5, sy + 5);
        }
        g.fillStyle(0xf6f1e4, 0.92);
        g.fillCircle(toPx(goal[0]), toPx(goal[1]), 5);
        g.lineStyle(2, pen, 0.92);
        g.strokeCircle(toPx(goal[0]), toPx(goal[1]), 5);
        status = this.routeStatus(group.length, forecast);
      }
    }
    this.hud.setPreview?.(status ?? this.idleStatus());
    this.updateAp();
  }

  /** Статус под карточкой группы, когда маршрут не рисуется: лимит, ОД, доступные приказы. */
  private idleStatus(): { text: string; tone: "ok" | "warn" | "idle" } | null {
    if (this.playback || this.selection.size === 0) return null;
    const limit = this.state.maxGroup;
    const paid = this.paid();
    const budget = this.state.players[this.active]!.ap;
    if (this.selection.size >= limit) {
      return { text: `Предел группы ${limit}. Shift-клик по выбранному убирает его и освобождает место.`, tone: "warn" };
    }
    if (paid >= budget) {
      return { text: `Все ${budget} ОД израсходованы. Отзовите приказ в списке плана, чтобы отдать новый.`, tone: "warn" };
    }
    return { text: `Свободно ОД: ${budget - paid}. ПКМ по земле — маршрут, ПКМ по врагу или Shift+ПКМ — залп, D — оборона.`, tone: "idle" };
  }

  private routeStatus(units: number, forecast: RouteForecast): { text: string; tone: "ok" | "warn" | "idle" } {
    if (forecast.wallHits) {
      return { text: `Стена на линии маршрута: ${this.count(units, "боец", "бойца", "бойцов")} остановятся у неё. Нарисуйте обход.`, tone: "warn" };
    }
    if (forecast.reachAll) {
      return { text: `Маршрут достижим за этот ход: ${this.count(units, "боец", "бойца", "бойцов")}.`, tone: "ok" };
    }
    return {
      text:
        `За этот ход пройдено ${Math.round(forecast.reachableRatio * 100)}% маршрута ` +
        `(${this.count(units, "боец", "бойца", "бойцов")}); дальше группа остановится.`,
      tone: "idle",
    };
  }

  private centroid(group: readonly Unit[]): Point {
    let sx = 0;
    let sy = 0;
    for (const u of group) {
      sx += u.x;
      sy += u.y;
    }
    return [Math.trunc(sx / group.length), Math.trunc(sy / group.length)];
  }

  private redrawSelection(): void {
    const g = this.selG;
    g.clear();
    if (this.playback) return;
    g.lineStyle(1.6, PEN[this.active]!, 0.9);
    for (const id of this.selection) {
      const u = this.byId.get(id);
      if (u) g.strokeCircle(toPx(u.x), toPx(u.y), 13.5);
    }
  }

  /** Пересчитать всё, что зависит от выделения: кольца, счётчик группы, план и статус. */
  private syncSelection(): void {
    this.redrawSelection();
    this.hud.setSelection?.(this.selection.size, this.state.maxGroup);
    this.redrawOrders();
    this.updatePlanHud();
  }

  /** Список приказов плана с ценой каждого: по нему видно назначение и что можно отозвать. */
  private updatePlanHud(): void {
    this.hud.setPlan?.(
      this.plan().map((o) => ({ label: orderKindLabel(o.kind), units: o.units.length, cost: o.kind === "defend" ? 0 : 1 })),
    );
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
        .renderTexture(-200, -200, Math.ceil((W + 400) / FOG_DIV), Math.ceil((H + 400) / FOG_DIV))
        .setOrigin(0, 0)
        .setScale(FOG_DIV)
        .setDepth(2);
    } catch (err) {
      console.warn("Туман не создан:", err);
      this.fog = null;
    }
  }

  private updateVisibility(): void {
    const vis = new Set(visibleUnits(this.state, this.active).map((u) => u.id));
    for (const u of this.state.units) {
      const s = this.sprites.get(u.id);
      if (s) s.setVisible(vis.has(u.id));
    }
    for (const flag of this.banners) {
      const inView = this.state.units.some((u) => u.owner === this.active && (u.x - flag.point[0]) ** 2 + (u.y - flag.point[1]) ** 2 <= u.vision ** 2);
      flag.image.setVisible(flag.owner === this.active || inView);
    }
    if (!this.fog || !this.fogBrush) return;
    this.fog.clear();
    this.fog.fill(0x6c6858, 0.34);
    const diam = (r: number) => (toPx(r) * 2 * 1.06) / FOG_DIV;
    for (const u of this.state.units) {
      if (u.owner !== this.active) continue;
      this.fogBrush.setDisplaySize(diam(u.vision), diam(u.vision));
      this.fog.erase(this.fogBrush, (toPx(u.x) + 200) / FOG_DIV, (toPx(u.y) + 200) / FOG_DIV);
    }
    this.fog.render(); // команды RenderTexture буферизуются до явного render()
  }

  private setActive(p: PlayerId): void {
    if (this.playback) return;
    this.setHover(null);
    this.active = p;
    this.selection.clear();
    this.hud.setActive(p);
    this.updateVisibility();
    this.syncSelection();
    this.hud.setPhase?.("planning", this.state.turn);
  }

  // ------------------------------------------------------------------ ход и проигрывание

  private reindex(): void {
    this.byId = new Map(this.state.units.map((u) => [u.id, u]));
  }

  private confirmTurn(): void {
    if (this.playback) return;
    this.setHover(null);
    const allOrders = [...this.plans.entries()]
      .filter(([, o]) => o.length > 0)
      .map(([player, orders]) => ({ player, orders: orders.map((o) => ({ ...o })) }));
    if (this.botsForOthers) {
      const have = new Set(allOrders.filter((po) => po.orders.some((o) => o.kind !== "defend")).map((po) => po.player));
      const need = this.state.players.map((p) => p.id).filter((id) => !have.has(id));
      allOrders.push(...botOrders(this.state, { players: need, groupSize: Math.min(5, this.state.maxGroup), ap: this.state.players[0]!.ap }));
    }
    const t0 = performance.now();
    const res = resolveTurn(this.state, allOrders, { attackTiming: this.timing });
    this.lastResolveMs = performance.now() - t0;
    this.lastRejected = res.rejected.length;
    if (res.rejected.length > 0) console.warn("Отклонённые приказы:", res.rejected);
    this.startPlayback(res);
  }

  private startPlayback(res: ResolveResult): void {
    const T = this.state.ticks;
    const cur = new Map<UnitId, Point>(this.state.units.map((u) => [u.id, [u.x, u.y] as Point]));
    const snaps: Map<UnitId, Point>[] = [new Map(cur)];
    const maxTick = Math.max(T, ...res.events.map((e) => e.tick));
    for (let t = 1; t <= maxTick; t++) {
      for (const e of res.events) if (e.tick === t && e.t === "step" && e.to) cur.set(e.unit, e.to);
      snaps.push(new Map(cur));
    }
    const viewer = this.active;
    const eyes: (readonly [number, number, number])[][] = [];
    for (let i = 0; i < maxTick; i++) {
      const list: (readonly [number, number, number])[] = [];
      for (const u of this.state.units) {
        if (u.owner !== viewer) continue;
        for (const m of [snaps[i]!, snaps[i + 1]!]) {
          const pos = m.get(u.id);
          if (pos) list.push([pos[0], pos[1], u.vision]);
        }
      }
      eyes.push(list);
    }
    this.playback = { res, snaps, intervals: maxTick, elapsed: 0, fired: -1, eyes, dead: new Set(), viewer };
    this.applyPlaybackVisibility(0);
    this.deaths = [];
    this.effects = [];
    this.hud.setBusy(true);
    this.hud.setPhase?.("resolving", this.state.turn);
    this.hud.setPreview?.(null);
    this.selG.clear();
    this.ordersG.clear();
    // во время проигрывания показываем всё, что видит игрок в КОНЦЕ хода — но туман не трогаем до конца
  }

  /** Видит ли активный игрок точку на этом интервале хода (круги обзора его юнитов в начале и в конце интервала). */
  private seen(p: Point | null, interval: number): boolean {
    if (!p) return false;
    const eyes = this.playback!.eyes[Math.min(interval, this.playback!.eyes.length - 1)]!;
    for (const [x, y, r] of eyes) if ((x - p[0]) ** 2 + (y - p[1]) ** 2 <= r * r) return true;
    return false;
  }

  /** Спрайты показываются только если юнит свой или попадает в обзор на этом интервале; погибшие скрыты. */
  private applyPlaybackVisibility(interval: number): void {
    const pb = this.playback!;
    const a = pb.snaps[interval]!;
    const b = pb.snaps[Math.min(interval + 1, pb.snaps.length - 1)]!;
    for (const u of this.state.units) {
      const sp = this.sprites.get(u.id);
      if (!sp) continue;
      if (pb.dead.has(u.id)) {
        sp.setVisible(false);
        continue;
      }
      const show = u.owner === pb.viewer || this.seen(a.get(u.id) ?? null, interval) || this.seen(b.get(u.id) ?? null, interval);
      sp.setVisible(show);
    }
  }

  private fireEvents(interval: number): void {
    const pb = this.playback!;
    for (const e of pb.res.events) {
      if (e.tick !== interval + 1) continue;
      this.onEvent(e, interval);
    }
  }

  private onEvent(e: Ev, interval: number): void {
    const pb = this.playback!;
    if (e.t === "attack" || e.t === "miss") {
      const owner = this.byId.get(e.attacker)?.owner ?? 0;
      const involved = owner === pb.viewer || (e.t === "attack" && this.byId.get(e.target)?.owner === pb.viewer);
      if (involved || this.seen(e.from, interval) || this.seen(e.at, interval)) {
        this.effects.push({ kind: "shot", from: involved || this.seen(e.from, interval) ? e.from : null, at: e.at, owner, t0: pb.elapsed });
      }
    } else if (e.t === "death") {
      const owner = this.byId.get(e.unit)?.owner ?? 0;
      pb.dead.add(e.unit);
      this.sprites.get(e.unit)?.setVisible(false);
      if (owner === pb.viewer || this.seen(e.at, interval)) this.deaths.push({ at: e.at, owner });
    }
  }

  private skipPlayback(): void {
    if (!this.playback) return;
    this.playback.elapsed = this.playback.intervals * this.tickMs + 1;
  }

  private finishPlayback(): void {
    const pb = this.playback!;
    this.playback = null;
    this.state = pb.res.state;
    this.reindex();
    const alive = new Set(this.state.units.map((u) => u.id));
    for (const [id, s] of this.sprites) {
      if (!alive.has(id)) {
        s.destroy();
        this.sprites.delete(id);
      }
    }
    for (const u of this.state.units) {
      const s = this.sprites.get(u.id);
      if (s) {
        s.setPosition(toPx(u.x), toPx(u.y));
        s.setFrame(u.owner);
        s.setAlpha(0.45 + 0.55 * Math.min(1, u.hp / 100));
      }
    }
    this.plans.clear();
    for (const id of [...this.selection]) if (!alive.has(id)) this.selection.delete(id);
    this.effects = [];
    this.fxG.clear();
    this.drawDeaths();
    this.hud.setBusy(false);
    this.hud.setPhase?.("planning", this.state.turn);
    this.updateVisibility();
    this.redrawSelection();
    this.redrawOrders();
    this.updatePlanHud();
    this.hud.setSelection?.(this.selection.size, this.state.maxGroup);
    this.hud.toast(
      `Ход ${this.state.turn - 1} разрешён за ${this.lastResolveMs.toFixed(1)} мс · событий ${pb.res.events.length}` +
        (this.lastRejected ? ` · отклонено приказов: ${this.lastRejected}` : ""),
    );
  }

  private drawDeaths(): void {
    const g = this.fxG;
    for (const d of this.deaths) {
      g.lineStyle(2, PEN[d.owner]!, 0.8);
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
      const b = pb.snaps[i + 1]!;
      for (const [id, pa] of a) {
        const pbp = b.get(id);
        const s = this.sprites.get(id);
        if (!s || !pbp) continue;
        const dx = pbp[0] - pa[0];
        const dy = pbp[1] - pa[1];
        const unit = this.byId.get(id);
        const moving = dx !== 0 || dy !== 0;
        s.setPosition(toPx(pa[0] + dx * frac), toPx(pa[1] + dy * frac));
        if (unit) s.setFrame(unit.owner + (moving ? 4 : 0));
        if (dx < 0) s.setFlipX(true);
        else if (dx > 0) s.setFlipX(false);
      }
      this.drawEffects(pb.elapsed);
      if (pb.elapsed >= total + 250) this.finishPlayback();
    }

    this.statsAt += dt;
    if (this.statsAt > 400) {
      this.statsAt = 0;
      this.hud.setStats(
        `ход ${this.state.turn} · юнитов ${this.state.units.length} · ${this.game.loop.actualFps.toFixed(0)} fps · resolve ${this.lastResolveMs.toFixed(1)} мс`,
      );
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
      g.lineStyle(2, PEN[e.owner]!, 0.85 * k);
      const x = toPx(e.at[0]);
      const y = toPx(e.at[1]);
      if (e.from) g.lineBetween(toPx(e.from[0]), toPx(e.from[1]), x, y);
      g.strokeCircle(x, y, 6 + 10 * (1 - k));
    }
  }
}

export { PX };
