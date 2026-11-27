// Сетевое место в браузере: тонкая обёртка над HTTP-комнатой CRTS-011. Правила здесь не
// дублируются — приказы проверяет тот же validatePlan, но только на собственной проекции
// (для подсказок и бюджета), а окончательно их принимает сервер. resolveRound не вызывается.

import {
  commandUnits,
  createMatch,
  FAST_MATCH_CONFIG,
  makeUnit,
  projectMatch,
  Terrain,
  validatePlan,
} from "@cardboard/sim";
import type { Ev, MatchRejectReason, MatchState, MatchView, PlanCheck, SideId, StrategicCommand } from "@cardboard/sim";
import { NetError, putPlan, roomState, setReady } from "./netRoom";
import type { NetView, RoomHandles, RoomSnapshot } from "./netRoom";
import { detachUnits, withdrawUnits as withdrawUnitsFromPlan } from "./session";
import type { AddResult, MatchPhase, RejectNote, StrategySession, StrategySetup } from "./session";

const POLL_MS = 900;
const NONCE_LIMIT = 64;

/** Транспорт комнаты: подменяется в тестах, в браузере — обычные HTTP-вызовы. */
export interface NetTransport {
  roomState(handles: RoomHandles): Promise<RoomSnapshot>;
  putPlan(handles: RoomHandles, turn: number, nonce: string, commands: unknown[]): Promise<void>;
  setReady(handles: RoomHandles, turn: number, ready: boolean): Promise<RoomSnapshot>;
}

const HTTP_TRANSPORT: NetTransport = { roomState, putPlan, setReady };

/** Состояние для отрисовки, собранное ТОЛЬКО из проекции своего места и публичных правил. */
export function buildMatchFromView(view: MatchView, seat: SideId): MatchState {
  const sides = Math.max(2, Math.min(8, view.rivals.length + 1));
  const base = createMatch({ ...FAST_MATCH_CONFIG, sides }, 0);
  base.config.buildCosts = { ...view.rules.costs.build };
  base.config.extractionEconomy = view.rules.extractionEconomy;
  for (const [k, v] of Object.entries(view.rules.costs.buildFuel ?? {})) {
    const b = base.config.buildings[k as keyof typeof base.config.buildings];
    if (b) b.fuelCost = v;
  }
  for (const [r, v] of Object.entries(view.rules.costs.produceFuel ?? {})) {
    const rs = base.config.roles[r as keyof typeof base.config.roles];
    if (rs) rs.fuelCost = v;
  }
  // Собственные и замеченные дороги: проекция присылает только видимые ячейки, полный рельеф сюда не попадает.
  for (const [cx, cy] of view.roads ?? []) {
    if (cx < 0 || cy < 0 || cx >= base.tw || cy >= base.th) continue;
    const index = cy * base.tw + cx;
    if (base.terrain[index] !== Terrain.Blocked) base.terrain[index] = Terrain.Road;
  }
  const researched = view.side.researched;
  base.turn = view.turn;
  base.units = view.units.map((u) => {
    const unit = makeUnit(u.id, u.owner, u.role, u.x, u.y, base.config, u.own ? researched : []);
    unit.hp = u.hp;
    unit.domain = u.domain ?? unit.domain;
    return unit;
  });
  base.roles = Object.fromEntries(view.units.map((u) => [u.id, u.role]));
  base.routes = view.units
    .filter((u) => u.own && u.route && u.route.length > 0)
    .map((u) => ({ unit: u.id, waypoints: u.route!.map((p) => [p[0], p[1]] as [number, number]) }));
  base.hauls = (view.hauls ?? []).map((h) => ({
    ...h,
    roadPath: h.roadPath.map((p) => [p[0], p[1]] as [number, number]),
  }));
  base.buildings = view.buildings.map((b) => ({
    id: b.id,
    owner: b.owner,
    kind: b.kind,
    x: b.x,
    y: b.y,
    hp: b.hp,
    maxHp: b.maxHp,
    progress: b.progress,
    buildTurns: b.buildTurns,
    sabotageTurns: b.sabotageTurns,
    active: b.active,
    disabled: b.disabled,
    contest: b.contest ? { ...b.contest } : null,
    ...(b.depositId !== undefined ? { depositId: b.depositId } : {}),
  }));
  base.points = view.points.map((p) => ({
    id: p.id,
    x: p.x,
    y: p.y,
    owner: p.owner,
    income: p.income,
    resource: p.resource ?? "materials",
    yield: p.yield ?? p.income,
  }));
  base.sides = Array.from({ length: sides }, (_, id) => id).map((id) => {
    if (id === seat) {
      const me = view.side;
      return {
        id,
        supplies: me.supplies,
        fuel: me.fuel ?? 0,
        ap: me.ap,
        income: me.income,
        fuelIncome: me.fuelIncome ?? 0,
        expectedMaterials: me.expectedMaterials ?? 0,
        expectedFuel: me.expectedFuel ?? 0,
        researched: [...me.researched],
        research: me.research ? { ...me.research } : null,
        queue: me.queue.map((q) => ({ ...q })),
        dominanceStreak: me.dominanceStreak,
        marketHold: me.marketHold,
        marketUnlocked: me.marketUnlocked,
        scienceHold: me.scienceHold,
        eliminated: me.eliminated,
        effects: structuredClone(me.effects),
      };
    }
    const rival = view.rivals.find((r) => r.id === id);
    return {
      id,
      supplies: 0,
      fuel: 0,
      ap: 0,
      income: 0,
      fuelIncome: 0,
      expectedMaterials: 0,
      expectedFuel: 0,
      researched: [],
      research: null,
      queue: [],
      dominanceStreak: 0,
      marketHold: 0,
      marketUnlocked: false,
      scienceHold: 0,
      eliminated: rival?.eliminated ?? false,
      effects: { recon: [], intel: [] },
    };
  });
  base.pressure = [];
  base.pacts = (view.pacts ?? []).map((p) => ({ ...p, sides: [p.sides[0], p.sides[1]] as [SideId, SideId] }));
  base.result = view.result ? structuredClone(view.result) : null;
  base.lastTactical = { [seat]: view.tactical.map((e) => structuredClone(e)) };
  base.lastEvents = { [seat]: view.events.map((e) => structuredClone(e)) };
  return base;
}

export interface NetResolved {
  /** Позиции своей стороны до расчёта — для анимации перехода. */
  preView: NetView;
  view: NetView;
  tactical: Ev[];
  /** Номер хода, который разрешил сервер, и версия снимка; нужны для однократного проигрывания. */
  turn: number;
  version: number;
  eventsTurn: number | null;
}

/**
 * Сетевая сессия одного места. Клиент не считает раунд: он отправляет план, ждёт готовность
 * всех мест (или дедлайн сервера) и забирает новую проекцию. Собственная проекция разворачивается
 * в MatchState-подобный снимок для отрисовки; чужие скрытые данные туда не попадают.
 */
export class NetSession implements StrategySession {
  readonly kind = "net" as const;
  readonly setup: StrategySetup;
  match: MatchState;
  phase: MatchPhase = "planning";
  botSides: SideId[] = [];
  onUpdate: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;
  lastError: string | null = null;

  private snap: RoomSnapshot;
  private draft = new Map<SideId, StrategicCommand[]>();
  /** Последняя версия снимка, для которой уже поставлено проигрывание. */
  private lastVersion: number;
  private deadlineLocal: number | null = null;
  private pollTimer: number | null = null;
  private inflight = false;
  private disposed = false;
  private resolved: NetResolved | null = null;
  private serverRejects: RejectNote[] = [];
  /**
   * Текущая отправка подтверждения. Привязана к номеру и версии снимка: после расчёта
   * более нового server version старая попытка больше не владеет ходом и не блокирует его.
   */
  private attempt: { turn: number; version: number; nonce: string; key: string } | null = null;
  /** Повтор отправки того же хода переиспользует nonce и план, чтобы сервер не считал иначе. */
  private lastAttempt: { turn: number; nonce: string; key: string } | null = null;

  constructor(
    readonly handles: RoomHandles,
    first: RoomSnapshot,
    private readonly io: NetTransport = HTTP_TRANSPORT,
  ) {
    if (!first.view) throw new NetError("Комната ещё не начала матч", "lobby", 0);
    this.snap = first;
    this.lastVersion = first.turn.version;
    this.match = buildMatchFromView(first.view, handles.seat);
    this.setup = {
      profile: "fast",
      sides: first.expectedPlayers,
      seed: 0,
      planSeconds: first.planSeconds,
      turnLimit: null,
      victory: { military: true, economic: true, scientific: true, points: true },
    };
    this.applyPhase();
    this.applyDeadline();
    this.pollTimer = window.setInterval(() => void this.refresh(), POLL_MS);
  }

  get seat(): SideId {
    return this.handles.seat;
  }

  get snapshot(): RoomSnapshot {
    return this.snap;
  }

  /** Дедлайн в шкале performance.now для HUD. */
  get deadline(): number | null {
    return this.deadlineLocal;
  }

  view(side: SideId): MatchView {
    if (side === this.seat && this.snap.view) return this.snap.view;
    return projectMatch(this.match, Math.max(0, Math.min(this.match.sideIds.length - 1, side)));
  }

  planOf(side: SideId): readonly StrategicCommand[] {
    return side === this.seat ? (this.draft.get(side) ?? []) : [];
  }

  checks(side: SideId): PlanCheck[] {
    if (side !== this.seat) return [];
    return validatePlan(this.match, side, this.planOf(side));
  }

  spent(side: SideId): { ap: number; supplies: number; fuel: number } {
    let ap = 0;
    let supplies = 0;
    let fuel = 0;
    for (const c of this.checks(side)) {
      if (!c.ok) continue;
      ap += c.cost.ap;
      supplies += c.cost.supplies;
      fuel += c.cost.fuel ?? 0;
    }
    return { ap, supplies, fuel };
  }

  addCommand(side: SideId, cmd: StrategicCommand): AddResult {
    const empty = { check: { index: -1, ok: false, reason: "match-over" as MatchRejectReason, cost: { ap: 0, supplies: 0, fuel: 0 } }, replaced: { removed: 0, emptied: 0 } };
    if (side !== this.seat || this.phase !== "planning") return empty;
    const current = this.planOf(side);
    let kept: StrategicCommand[];
    let replaced = { removed: 0, emptied: 0 };
    if (cmd.kind === "produce") {
      kept = [...current];
    } else if (cmd.kind === "research") {
      kept = current.filter((c) => c.kind !== "research");
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else if (cmd.kind === "trade") {
      kept = current.filter((c) => !(c.kind === "trade" && c.target === cmd.target));
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else if (cmd.kind === "diplomacy") {
      kept = current.filter((c) => !(c.kind === "diplomacy" && c.target === cmd.target));
      const diff = current.length - kept.length;
      if (diff > 0) replaced = { removed: diff, emptied: diff };
    } else {
      const detached = detachUnits(current, commandUnits(cmd));
      kept = detached.kept;
      replaced = { removed: detached.removed, emptied: detached.emptied };
    }
    const candidate = [...kept, cmd];
    const checks = validatePlan(this.match, side, candidate);
    const check = checks[checks.length - 1]!;
    // Локальная проверка — только подсказка: окончательно план принимает сервер при отправке.
    if (check.ok) {
      this.draft.set(side, candidate);
      return { check, replaced };
    }
    return { check, replaced: { removed: 0, emptied: 0 } };
  }

  withdraw(side: SideId, index: number): StrategicCommand | null {
    if (side !== this.seat || this.phase !== "planning") return null;
    const list = [...this.planOf(side)];
    const [cmd] = list.splice(index, 1);
    if (!cmd) return null;
    this.draft.set(side, list);
    return cmd;
  }

  withdrawUnits(side: SideId, units: readonly number[]): { commands: number; removed: number; emptied: number } {
    if (side !== this.seat || this.phase !== "planning") return { commands: 0, removed: 0, emptied: 0 };
    const out = withdrawUnitsFromPlan(this.planOf(side), units);
    this.draft.set(side, out.kept);
    return { commands: out.commands, removed: out.removed, emptied: out.emptied };
  }

  clearPlan(side: SideId): void {
    if (side === this.seat) this.draft.delete(side);
  }

  confirm(_side: SideId): void {
    // В сети человеческое решение — это отправка плана и ready; отдельного hotseat нет.
  }

  closeRound(forTurn?: number): null {
    if (this.phase !== "planning" || this.currentAttempt() !== null) return null;
    if (forTurn !== undefined && forTurn !== this.snap.turn.number) return null;
    void this.submit();
    return null;
  }

  rejectionsOf(side: SideId): readonly RejectNote[] {
    return side === this.seat ? this.serverRejects : [];
  }

  restart(): void {
    // Комнату нельзя пересоздать тем же токеном: сцена уходит в меню, оттуда — новая комната.
  }

  /** Новая проекция после расчёта: сцена запускает по ней анимацию. */
  takeResolved(): NetResolved | null {
    const r = this.resolved;
    this.resolved = null;
    return r;
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /** Публичный опрос для меню ожидания и для отладки. */
  async refresh(): Promise<void> {
    if (this.disposed || this.inflight) return;
    this.inflight = true;
    try {
      const next = await this.io.roomState(this.handles);
      if (this.disposed) return;
      this.apply(next);
    } catch (err) {
      const message = err instanceof NetError ? err.message : String(err);
      if (message !== this.lastError) {
        this.lastError = message;
        this.onError?.(message);
      }
    } finally {
      this.inflight = false;
    }
  }

  private async submit(): Promise<void> {
    if (this.currentAttempt() !== null || this.phase !== "planning") return;
    const turn = this.snap.turn.number;
    const version = this.snap.turn.version;
    const commands = [...this.planOf(this.seat)];
    // Повтор того же хода с тем же планом идёт с тем же nonce: сервер отвечает noop,
    // а ready после потерянного ответа не пересчитывает раунд.
    const key = JSON.stringify(commands);
    if (!this.lastAttempt || this.lastAttempt.turn !== turn || this.lastAttempt.key !== key) {
      this.lastAttempt = { turn, nonce: `${turn}-${Math.random().toString(36).slice(2, 10)}`.slice(0, NONCE_LIMIT), key };
    }
    const attempt = { turn, version, nonce: this.lastAttempt.nonce, key };
    this.attempt = attempt;
    this.phase = "waiting";
    this.serverRejects = [];
    this.onUpdate?.();
    try {
      if (commands.length > 0) {
        try {
          await this.io.putPlan(this.handles, turn, attempt.nonce, commands);
        } catch (err) {
          // ready мог уже запечатать план, а ответ потерялся. Это не новый отказ и не повод
          // считать ход неотправленным: доводим ready и принимаем серверный снимок.
          if (!(err instanceof NetError && err.code === "plan-sealed")) throw err;
        }
      }
      const next = await this.io.setReady(this.handles, turn, true);
      if (this.disposed || this.attempt !== attempt) return;
      this.attempt = null;
      this.lastAttempt = null;
      this.apply(next);
    } catch (err) {
      // Отказ или finally прежней попытки не трогают pending нового раунда.
      if (this.disposed || this.attempt !== attempt || !this.attemptIsCurrent(attempt)) return;
      const message =
        err instanceof NetError
          ? err.code === "stale-turn"
            ? "Ход уже закрыт сервером: план не принят, обновляем состояние."
            : `План не принят: ${err.message}${this.reasonsText(err.details)}`
          : `План не принят: ${String(err)}`;
      this.lastError = message;
      this.onError?.(message);
      await this.refresh();
      if (this.disposed || this.attempt !== attempt) return;
      // refresh сбрасывает lastError при успехе; для постоянной плашки возвращаем причину отказа.
      this.lastError = message;
      this.attempt = null;
      this.applyPhase();
      this.onUpdate?.();
    } finally {
      if (this.attempt === attempt) {
        this.attempt = null;
        this.applyPhase();
        this.onUpdate?.();
      }
    }
  }

  /** Попытка владеет отправкой, только пока снимок остаётся тем же ходом и версией. */
  private attemptIsCurrent(attempt: { turn: number; version: number }): boolean {
    return attempt.turn === this.snap.turn.number && attempt.version === this.snap.turn.version;
  }

  private currentAttempt(): { turn: number; version: number } | null {
    return this.attempt !== null && this.attemptIsCurrent(this.attempt) ? this.attempt : null;
  }

  private reasonsText(details: unknown): string {
    if (!Array.isArray(details)) return "";
    const reasons = [...new Set((details as { reason?: string }[]).map((d) => d.reason ?? "").filter(Boolean))];
    return reasons.length > 0 ? ` (${reasons.join(", ")})` : "";
  }

  private apply(next: RoomSnapshot): void {
    const prev = this.snap;
    const prevView = prev.view;
    const newerVersion = next.turn.version > prev.turn.version;
    const sameVersion = next.turn.version === prev.turn.version;
    // Поздний ответ старого GET не откатывает ход, готовность и черновик.
    // Одинаковая версия и ревизия допустима: она освежает только часы и публичные флаги.
    if (!newerVersion && !(sameVersion && next.revision >= prev.revision)) return;
    this.lastError = null;
    this.snap = next;
    this.serverRejects = next.rejects
      .filter((r) => r.seat === this.seat)
      .map((r) => ({ reason: r.reason as MatchRejectReason }));
    if (!next.view) {
      this.match = buildMatchFromView(prev.view!, this.seat);
      this.applyPhase();
      this.applyDeadline();
      return;
    }
    this.match = buildMatchFromView(next.view, this.seat);
    // Новый разрешённый раунд определяется версией, а не номером хода: финальный раунд
    // сервер закрывает на том же номере, но версия всегда растёт.
    if (newerVersion && next.turn.version > this.lastVersion) {
      this.resolved = {
        preView: prevView ?? next.view,
        view: next.view,
        tactical: next.view.tactical ?? [],
        turn: next.eventsTurn ?? next.turn.number,
        version: next.turn.version,
        eventsTurn: next.eventsTurn,
      };
      this.lastVersion = next.turn.version;
      this.draft.clear();
      this.lastAttempt = null;
      // Старая попытка могла ещё висеть в сети: её поздний ответ больше не владеет новым раундом.
      if (this.attempt !== null && !this.attemptIsCurrent(this.attempt)) this.attempt = null;
      // Отказы последнего расчёта остаются для тоста после проигрывания; их сбросит следующая отправка.
    }
    this.applyPhase();
    this.applyDeadline();
    this.onUpdate?.();
  }

  private applyPhase(): void {
    if (this.snap.phase === "finished") this.phase = "finished";
    else if (this.currentAttempt() !== null) this.phase = "waiting";
    else if (this.snap.phase === "planning") this.phase = this.snap.you.ready ? "waiting" : "planning";
    else this.phase = "planning";
  }

  private applyDeadline(): void {
    const left = this.snap.turn.secondsLeft;
    this.deadlineLocal = left === null ? null : performance.now() + left * 1000;
  }
}
