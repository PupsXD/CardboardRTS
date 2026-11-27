import { describe, expect, it } from "vitest";
import { checkCommand, planStrategicBot, projectMatch } from "@cardboard/sim";
import type { StrategicCommand } from "@cardboard/sim";
import { MatchController, DEFAULT_SETUP } from "../src/strategy/matchController.ts";
import type { StrategySetup } from "../src/strategy/matchController.ts";

import { commandLabel, eventLine, resultReason, resultSummary } from "../src/strategy/labels.ts";

const fastSetup = (over: Partial<StrategySetup> = {}): StrategySetup => ({
  ...DEFAULT_SETUP,
  profile: "fast",
  sides: 2,
  seed: 7,
  planSeconds: 0,
  ...over,
});

function engineerOf(ctl: MatchController, side = 0): number {
  const eng = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "engineer");
  if (!eng) throw new Error("нет инженера");
  return eng.id;
}

describe("MatchController: план и бюджет", () => {
  it("ловит сбой на границе sim/UI: две команды по отдельности легальны, вместе не хватает снабжения", () => {
    // checkCommand для каждой команды отвечает «ok» — легко пропустить, если UI проверяет
    // команды по одной. В плане бюджет последовательный: стройка аэродрома 16 + наука 10 = 26 > 24.
    const ctl = new MatchController(fastSetup({ profile: "normal" }));
    const side = 0;
    const eng = engineerOf(ctl, side);
    const engPos = ctl.match.units.find((u) => u.id === eng)!;
    const hq = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "hq")!;
    const build: StrategicCommand = { kind: "build", unit: eng, building: "airfield", at: [engPos.x + 300, engPos.y + 200] };
    const research: StrategicCommand = { kind: "research", unit: hq.id, id: "science" };
    expect(checkCommand(ctl.match, side, build).ok).toBe(true);
    expect(checkCommand(ctl.match, side, research).ok).toBe(true);

    const first = ctl.addCommand(side, build);
    expect(first.check.ok).toBe(true);
    const second = ctl.addCommand(side, research);
    expect(second.check.ok).toBe(false);
    expect(second.check.reason).toBe("no-supplies");
    // Отказ не добавил команду в план.
    expect(ctl.planOf(side)).toHaveLength(1);
    // Отзыв первой команды освобождает бюджет: та же команда теперь проходит.
    expect(ctl.withdraw(side, 0)?.kind).toBe("build");
    expect(ctl.addCommand(side, research).check.ok).toBe(true);
  });

  it("замена приказа бойца и отзыв возвращают бюджет без двойного списания", () => {
    const ctl = new MatchController(fastSetup());
    const side = 0;
    const eng = engineerOf(ctl, side);
    const pos = ctl.match.units.find((u) => u.id === eng)!;
    const a = ctl.addCommand(side, { kind: "build", unit: eng, building: "depot", at: [pos.x + 300, pos.y] });
    expect(a.check.ok).toBe(true);
    expect(ctl.spent(side)).toEqual({ ap: 1, supplies: 8, fuel: 0 });
    // Тот же боец получает другую команду: прежняя заменяется, а не суммируется.
    const b = ctl.addCommand(side, { kind: "road", unit: eng, path: [[pos.x, pos.y], [pos.x + 400, pos.y]] });
    expect(b.check.ok).toBe(true);
    expect(b.replaced.emptied).toBe(1);
    expect(ctl.planOf(side)).toHaveLength(1);
    expect(ctl.spent(side)).toEqual({ ap: 1, supplies: 4, fuel: 0 });
    // Отзыв очищает план и обнуляет расход.
    expect(ctl.withdraw(side, 0)?.kind).toBe("road");
    expect(ctl.spent(side)).toEqual({ ap: 0, supplies: 0, fuel: 0 });
    expect(ctl.planOf(side)).toHaveLength(0);
  });

  it("отклонённая замена группы линейных сохраняет маршрут, а снятие одного бойца не рвёт группу", () => {
    const ctl = new MatchController(fastSetup());
    const lines = ctl.match.units.filter((u) => u.owner === 0 && ctl.match.roles[u.id] === "line").map((u) => u.id).sort((a, b) => a - b);
    expect(lines).toEqual([6, 7]);
    const [five, six] = lines;
    const u5 = ctl.match.units.find((u) => u.id === five)!;
    const path: [number, number][] = [[u5.x + 100, u5.y]];
    expect(ctl.addCommand(0, { kind: "move", units: [five, six], path }).check.ok).toBe(true);
    const beforePlan = JSON.stringify(ctl.planOf(0));
    const beforeSpent = ctl.spent(0);

    // Залп вне дальности: кандидат проверяется целиком, прежний план не трогается.
    const rejected = ctl.addCommand(0, { kind: "attack", units: [five], at: [ctl.match.w - 1, ctl.match.h - 1] });
    expect(rejected.check.ok).toBe(false);
    expect(rejected.check.reason).toBe("out-of-range");
    expect(rejected.replaced).toEqual({ removed: 0, emptied: 0 });
    expect(JSON.stringify(ctl.planOf(0))).toBe(beforePlan);
    expect(ctl.spent(0)).toEqual(beforeSpent);

    // Валидная замена снимает только пятого, шестой сохраняет прежний маршрут.
    const replaced = ctl.addCommand(0, { kind: "attack", units: [five], at: [u5.x, u5.y] });
    expect(replaced.check.ok).toBe(true);
    expect(replaced.replaced).toEqual({ removed: 1, emptied: 0 });
    expect(ctl.planOf(0)).toHaveLength(2);
    expect(ctl.planOf(0)[0]).toMatchObject({ kind: "move", units: [six] });
    expect(ctl.planOf(0)[1]).toMatchObject({ kind: "attack", units: [five] });

    // «Снять приказ выбранного бойца» убирает только пятого, маршрут шестого остаётся.
    expect(ctl.withdrawUnits(0, [five])).toEqual({ commands: 1, removed: 1, emptied: 1 });
    expect(ctl.planOf(0)).toHaveLength(1);
    expect(ctl.planOf(0)[0]).toMatchObject({ kind: "move", units: [six] });
    // Отдельная корзина строки удаляет весь приказ целиком.
    expect(ctl.withdraw(0, 0)?.kind).toBe("move");
    expect(ctl.planOf(0)).toHaveLength(0);
  });

  it("повторное подтверждение и устаревший таймер не двигают раунд дважды", () => {
    const ctl = new MatchController(fastSetup());
    const turn = ctl.match.turn;
    ctl.confirm(0);
    const out1 = ctl.closeRound(turn);
    expect(out1).not.toBeNull();
    expect(ctl.match.turn).toBe(turn + 1);
    // Повтор «Подтвердить» во время исполнения и истёкший таймер прошлого раунда.
    const out2 = ctl.closeRound(turn);
    expect(out2).toBeNull();
    expect(ctl.match.turn).toBe(turn + 1);
    // Осознанное закрытие следующего раунда по-прежнему работает.
    const out3 = ctl.closeRound(turn + 1);
    expect(out3).not.toBeNull();
    expect(ctl.match.turn).toBe(turn + 2);
  });

  it("маршрут продолжается на следующий ход без новой команды и без траты ОД", () => {
    const ctl = new MatchController(fastSetup());
    const side = 0;
    const scout = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "scout")!;
    const far = projectMatch(ctl.match, side).points.sort((a, b) => (b.x - scout.x) ** 2 + (b.y - scout.y) ** 2 - ((a.x - scout.x) ** 2 + (a.y - scout.y) ** 2))[0]!;
    const added = ctl.addCommand(side, { kind: "move", units: [scout.id], path: [[far.x, far.y]] });
    expect(added.check.ok).toBe(true);
    ctl.confirm(side);
    ctl.closeRound();
    const view = ctl.view(side);
    const after = view.units.find((u) => u.id === scout.id)!;
    expect(after.x !== scout.x || after.y !== scout.y).toBe(true);
    // Маршрут либо завершён, либо продолжается сам: новых команд не было, а ОД нового хода целы.
    if (after.route && after.route.length > 0) {
      expect(view.side.ap).toBe(ctl.match.config.apPerRound);
      ctl.closeRound();
      const later = ctl.view(side).units.find((u) => u.id === scout.id);
      // Юнит не телепортируется и не стоит на месте, пока маршрут не закончен.
      if (later) {
        const moved = Math.hypot(later.x - after.x, later.y - after.y);
        expect(moved).toBeGreaterThan(0);
      }
    }
  });

  it("новая партия теми же настройками воспроизводит старт без перезагрузки", () => {
    const ctl = new MatchController(fastSetup());
    const initial = JSON.stringify(ctl.match.units.map((u) => [u.id, u.x, u.y]));
    ctl.confirm(0);
    ctl.closeRound();
    ctl.restart();
    expect(ctl.phase).toBe("planning");
    expect(ctl.match.turn).toBe(1);
    expect(JSON.stringify(ctl.match.units.map((u) => [u.id, u.x, u.y]))).toBe(initial);
    expect(ctl.planOf(0)).toHaveLength(0);
  });
});

describe("planStrategicBot: легальность и петли", () => {
  it("бот отдаёт только легальные команды на всём быстром матче до результата", () => {
    const setup = fastSetup();
    const ctl = new MatchController(setup);
    let rounds = 0;
    while (!ctl.match.result && rounds < 40) {
      const plans = ctl.match.sideIds.map((side) => ({ side, commands: planStrategicBot(ctl.match, side) }));
      for (const plan of plans) {
        // Каждая команда бота обязана проходить авторитетную проверку.
        for (const cmd of plan.commands) {
          expect(ctl.addCommand(plan.side, cmd).check.ok).toBe(true);
        }
      }
      const outcome = ctl.closeRound();
      expect(outcome).not.toBeNull();
      const ownRejections = outcome!.rejections.filter((r) => r.reason !== "match-over");
      expect(ownRejections).toEqual([]);
      rounds++;
    }
    // Быстрый профиль обязан заканчиваться лимитом ходов, если никто не победил раньше.
    expect(ctl.match.result).not.toBeNull();
    expect(ctl.match.turn).toBeLessThanOrEqual(setup.turnLimit ?? 12 + 1);
  });

  it("боты оспаривают точки и пользуются стройкой/исследованиями", () => {
    const ctl = new MatchController(fastSetup({ seed: 3 }));
    let maxCaptured = 0;
    let sawControlEvent = false;
    for (let i = 0; i < 6 && !ctl.match.result; i++) {
      for (const side of ctl.match.sideIds) {
        for (const cmd of planStrategicBot(ctl.match, side)) ctl.addCommand(side, cmd);
      }
      const outcome = ctl.closeRound(ctl.match.turn)!;
      maxCaptured = Math.max(maxCaptured, ctl.match.points.filter((p) => p.owner !== -1).length);
      if (outcome.events.some((e) => e.t === "control")) sawControlEvent = true;
    }
    const m = ctl.match;
    const built = m.buildings.length;
    const researched = m.sides.reduce((n, s) => n + s.researched.length + (s.research ? 1 : 0), 0);
    const queued = m.sides.reduce((n, s) => n + s.queue.length, 0);
    // Нейтральные точки переходили под чей-то контроль (захват может быть временным).
    expect(sawControlEvent).toBe(true);
    expect(maxCaptured).toBeGreaterThan(2);
    expect(built).toBeGreaterThan(0);
    expect(researched + queued).toBeGreaterThan(0);
  });

  it("бот не лезет в чужие данные: решения принимаются по проекции", () => {
    const ctl = new MatchController(fastSetup());
    // У стороны 0 нет видимости на чужой угол карты: проекция пуста по чужим юнитам.
    const view = ctl.view(0);
    expect(view.units.every((u) => u.own)).toBe(true);
    const plan = planStrategicBot(ctl.match, 0);
    expect(plan.length).toBeGreaterThan(0);
    // Атак первым ходом быть не должно: врагов в проекции нет.
    expect(plan.some((c) => c.kind === "attack")).toBe(false);
  });
});

describe("подписи интерфейса", () => {
  it("все виды команд и события результата имеют русские подписи", () => {
    const cmds: StrategicCommand[] = [
      { kind: "move", units: [1], path: [[0, 0]] },
      { kind: "attack", units: [1], at: [0, 0] },
      { kind: "defend", units: [1] },
      { kind: "stop", units: [1] },
      { kind: "build", unit: 1, building: "radar", at: [0, 0] },
      { kind: "road", unit: 1, path: [[0, 0], [1, 1]] },
      { kind: "repair", unit: 1, target: { kind: "unit", id: 2 } },
      { kind: "spy", unit: 1, op: "recon", at: [0, 0] },
      { kind: "produce", unit: 1, role: "line" },
      { kind: "produce", unit: 1, role: "armor" },
      { kind: "produce", unit: 1, role: "aircraft" },
      { kind: "produce", unit: 1, role: "naval" },
      { kind: "research", unit: 1, id: "science" },
      { kind: "research", unit: 1, id: "warfare" },
      { kind: "haul", unit: 1, extractor: 1 },
      { kind: "build", unit: 1, building: "barracks", at: [0, 0] },
      { kind: "trade", unit: 1, target: 1, giveResource: "materials", giveAmount: 6, wantResource: "fuel", wantAmount: 5 },
      { kind: "diplomacy", unit: 1, target: 1, action: "truce" },
    ];
    for (const cmd of cmds) expect(commandLabel(cmd).length).toBeGreaterThan(2);
    expect(resultSummary({ type: "military", winners: [1], round: 9, reason: "" })).toContain("Красные");
    expect(resultSummary({ type: "draw", winners: [], round: 30, reason: "" })).toBe("Ничья");
    // Клиент честно подписывает все четыре исхода симуляции, а не только военный.
    expect(resultSummary({ type: "economic", winners: [0], round: 12, reason: "" })).toBe("Экономическая победа: Синие");
    expect(resultSummary({ type: "scientific", winners: [2], round: 12, reason: "" })).toBe("Научная победа: Зелёные");
    expect(resultSummary({ type: "points", winners: [3], round: 12, reason: "" })).toBe("Победа по очкам: Фиолетовые");
    expect(resultSummary({ type: "military", winners: [7], round: 12, reason: "" })).toContain("Оливковые");
    expect(resultReason({ type: "economic", winners: [0], round: 12, reason: "economic: side 0" })).toContain("Экономическая победа");
    expect(resultReason({ type: "scientific", winners: [1], round: 12, reason: "scientific: side 1 wins tiebreak by score 41" })).toContain("больше очков (41)");
    expect(resultReason({ type: "military", winners: [1], round: 9, reason: "military: side 1 is the last standing" })).toContain("единственная уцелевшая");
    expect(eventLine({ t: "control", point: 3, side: 0, previous: -1, at: [0, 0] }, 0)).toContain("Синие");
    expect(eventLine({ t: "income", side: 0, amount: 8 }, 0)).toContain("+8");
    expect(eventLine({ t: "haul-delivered", side: 0, unit: 2, resource: "fuel", amount: 5, at: [0, 0] }, 0)).toContain("+5 топл.");
    expect(eventLine({ t: "haul-paused", side: 0, unit: 2, resource: "fuel", reason: "road-blocked", at: [0, 0] }, 0)).toContain("перекрыта");
    expect(eventLine({ t: "road-damaged", side: 1, at: [100, 100], cells: 1 }, 0)).toContain("Дорога повреждена");
    expect(eventLine({ t: "sabotage", side: 0, building: 1, turns: 2, remaining: 1, at: [0, 0] }, 0)).toContain("останется ещё 1 ход");
    expect(eventLine({ t: "sabotage", side: 0, building: 1, turns: 1, remaining: 0, at: [0, 0] }, 0)).toContain("снова работает");
  });

  it("MatchController: цепочка добычи (дорога → добытчик → рейс) и бюджет топлива", () => {
    const ctl = new MatchController(fastSetup({ profile: "normal", sides: 2, seed: 2026 }));
    const side = 0;
    const hq = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "hq")!;
    const eng = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "engineer")!;
    const harv = ctl.match.units.find((u) => u.owner === side && ctl.match.roles[u.id] === "harvester")!;
    const dep = ctl.match.points
      .filter((p) => p.resource === "materials")
      .sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y))[0]!;
    // Выбираем валидную клетку для добытчика рядом с ближайшим месторождением.
    const site: [number, number] = [dep.x - 200, dep.y];
    const build = ctl.addCommand(side, { kind: "build", unit: eng.id, building: "extractor", at: site });
    expect(build.check.ok).toBe(true);
    expect(ctl.spent(side)).toEqual({ ap: 1, supplies: 8, fuel: 0 });
    ctl.confirm(side);
    ctl.closeRound();
    const ext = ctl.match.buildings.find((b) => b.owner === side && b.kind === "extractor")!;
    expect(ext?.active).toBe(true);
    // Строим дорогу между штабом и добытчиком, затем назначаем рейс сборщику.
    const road = ctl.addCommand(side, { kind: "road", unit: eng.id, path: [[hq.x, hq.y], [ext.x, ext.y]] });
    expect(road.check.ok).toBe(true);
    const haul = ctl.addCommand(side, { kind: "haul", unit: harv.id, extractor: ext.id });
    expect(haul.check.ok).toBe(true);
    ctl.confirm(side);
    ctl.closeRound();
    const activeHaul = ctl.view(side).hauls.find((h) => h.unit === harv.id && h.extractorId === ext.id);
    expect(activeHaul).toBeDefined();
    expect(activeHaul?.status).toBe("active");
    // Продвигаем ещё два раунда и убеждаемся, что доставка реально пополняет стройматериалы.
    let delivered = false;
    for (let i = 0; i < 4; i++) {
      ctl.confirm(side);
      const out = ctl.closeRound();
      if (out?.events.some((e) => e.t === "haul-delivered" && e.side === side && e.resource === "materials")) {
        delivered = true;
        break;
      }
    }
    expect(delivered).toBe(true);
  });

  it("MatchController: производство накапливается в очередь и не затирает исследование", () => {
    const ctl = new MatchController(fastSetup({ profile: "fast", sides: 2, seed: 7 }));
    const hq = ctl.match.units.find((u) => u.owner === 0 && ctl.match.roles[u.id] === "hq")!.id;
    const p1 = ctl.addCommand(0, { kind: "produce", unit: hq, role: "harvester" });
    const p2 = ctl.addCommand(0, { kind: "produce", unit: hq, role: "engineer" });
    const r1 = ctl.addCommand(0, { kind: "research", unit: hq, id: "industry" });
    expect(p1.check.ok).toBe(true);
    expect(p2.check.ok).toBe(true);
    expect(p2.replaced.emptied).toBe(0);
    expect(r1.check.ok).toBe(true);
    expect(ctl.planOf(0)).toHaveLength(3);
  });
});
