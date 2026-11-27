import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMatch, FAST_MATCH_CONFIG, planStrategicBot, projectMatch, resolveRound } from "@cardboard/sim";
import type { MatchState, MatchView, SideId } from "@cardboard/sim";
import { NetError } from "../src/strategy/netRoom.ts";
import type { RoomHandles, RoomSnapshot } from "../src/strategy/netRoom.ts";
import { NetSession } from "../src/strategy/netSession.ts";
import type { NetTransport } from "../src/strategy/netSession.ts";

const handles: RoomHandles = { server: "http://127.0.0.1:4281", code: "TEST1", seat: 0, token: "t" };

function state(rounds: number): MatchState {
  let match = createMatch({ ...FAST_MATCH_CONFIG, sides: 2 }, 7);
  for (let round = 0; round < rounds && !match.result; round++) {
    const plans = match.sideIds.map((side) => ({ side, commands: planStrategicBot(match, side) }));
    match = resolveRound(match, plans).match;
  }
  return match;
}

const early = state(0);
const afterOne = state(1);
const final = state(12);
const finalRound = final.result!.round;

function snapshot(view: MatchView, over: Partial<RoomSnapshot> = {}): RoomSnapshot {
  const { turn: turnOver, ...rest } = over;
  return {
    code: "TEST1",
    phase: "planning",
    expectedPlayers: 2,
    planSeconds: 60,
    seats: [
      { seat: 0, kind: "human", joined: true, ready: false },
      { seat: 1, kind: "human", joined: true, ready: false },
    ],
    you: { seat: 0, isHost: true, ready: false, submitted: false },
    plan: null,
    view,
    events: [],
    eventsTurn: null,
    rejects: [],
    result: null,
    revision: 1,
    ...rest,
    turn: { number: view.turn, version: 0, deadlineAt: null, secondsLeft: 60, ...turnOver },
  };
}

function transport(over: Partial<NetTransport> = {}): NetTransport & {
  roomState: ReturnType<typeof vi.fn>;
  putPlan: ReturnType<typeof vi.fn>;
  setReady: ReturnType<typeof vi.fn>;
} {
  return {
    roomState: vi.fn(async () => snapshot(projectMatch(early, 0))),
    putPlan: vi.fn(async () => {}),
    setReady: vi.fn(async () => snapshot(projectMatch(early, 0))),
    ...over,
  } as NetTransport & {
    roomState: ReturnType<typeof vi.fn>;
    putPlan: ReturnType<typeof vi.fn>;
    setReady: ReturnType<typeof vi.fn>;
  };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let session: NetSession | null = null;

beforeEach(() => {
  // NetSession — браузерный класс; в Node достаточно таймера-заглушки.
  (globalThis as unknown as { window: unknown }).window = { setInterval: () => 0, clearInterval: () => {} };
});

afterEach(() => {
  session?.dispose();
  session = null;
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("NetSession: порядок снимков и свой submit", () => {
  it("запоздавший GET не откатывает ход, готовность, черновик и проигрывание", async () => {
    const v1 = projectMatch(early, 0);
    const v2 = projectMatch(afterOne, 0);
    const first = snapshot(v1, { revision: 1 });
    const nextTurn = snapshot(v2, {
      revision: 4,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
      you: { seat: 0, isHost: true, ready: false, submitted: false },
    });
    let resolveReady!: (value: RoomSnapshot) => void;
    const io = transport({
      putPlan: vi.fn(async () => {}),
      setReady: vi.fn(() => new Promise<RoomSnapshot>((resolve) => (resolveReady = resolve))),
    });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    expect(session.addCommand(0, { kind: "defend", units: [unit] }).check.ok).toBe(true);
    session.closeRound(1);
    await flush();
    expect(io.putPlan).toHaveBeenCalledTimes(1);
    expect(io.setReady).toHaveBeenCalledTimes(1);

    // Пока submit висит, polling приносит тот же старый снимок: waiting и черновик сохраняются.
    let resolveGet!: (value: RoomSnapshot) => void;
    io.roomState.mockImplementationOnce(() => new Promise<RoomSnapshot>((resolve) => (resolveGet = resolve)));
    const poll = session.refresh();
    await flush();
    resolveGet(first);
    await poll;
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);

    resolveReady(nextTurn);
    await flush();
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.phase).toBe("planning");
    const played = session.takeResolved();
    expect(played).toMatchObject({ version: 1, turn: v1.turn });
    expect(session.takeResolved()).toBeNull();

    // Тот же старый GET приходит после нового снимка: никакого отката.
    io.roomState.mockResolvedValueOnce(first);
    await session.refresh();
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.phase).toBe("planning");
    expect(session.takeResolved()).toBeNull();
  });

  it("равная ревизия освежает часы, но не план и не черновик", async () => {
    const v1 = projectMatch(early, 0);
    const first = snapshot(v1, { revision: 3, turn: { number: v1.turn, version: 0, deadlineAt: null, secondsLeft: 60 } });
    const io = transport({ roomState: vi.fn(async () => snapshot(v1, { revision: 3, turn: { number: v1.turn, version: 0, deadlineAt: null, secondsLeft: 17 } })) });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit] });
    const before = session.deadline!;
    await session.refresh();
    expect(session.snapshot.turn.secondsLeft).toBe(17);
    expect(session.deadline!).toBeLessThan(before);
    expect(session.planOf(0)).toHaveLength(1);
  });

  it("двойное подтверждение отправляет один submit, повтор после сбоя переиспользует nonce", async () => {
    const v1 = projectMatch(early, 0);
    const v2 = projectMatch(afterOne, 0);
    const first = snapshot(v1, { revision: 1 });
    const ready = snapshot(v2, {
      revision: 5,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
    });
    const putPlan = vi.fn(async (_h: RoomHandles, _turn: number, _nonce: string) => {
      if (putPlan.mock.calls.length === 1) throw new NetError("сеть пропала", "offline", 0);
    });
    const io = transport({
      putPlan,
      setReady: vi.fn(async () => ready),
    });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit] });

    // Два подтверждения подряд не создают второй pending.
    session.closeRound(1);
    session.closeRound(1);
    expect(io.putPlan).toHaveBeenCalledTimes(1);
    await flush();
    await flush();
    expect(session.phase).toBe("planning");
    expect(session.lastError).toContain("План не принят");
    expect(session.snapshot.turn.version).toBe(0);
    const failedNonce = putPlan.mock.calls[0]![2];

    session.closeRound(1);
    await flush();
    await flush();
    expect(io.putPlan).toHaveBeenCalledTimes(2);
    expect(io.putPlan.mock.calls[1]![2]).toBe(failedNonce);
    expect(io.setReady).toHaveBeenCalledTimes(1);
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.takeResolved()).toMatchObject({ version: 1, turn: v1.turn });
  });

  it("plan-sealed после потерянного ответа не показывается как отказ плана", async () => {
    const v1 = projectMatch(early, 0);
    const first = snapshot(v1, { revision: 1 });
    const sealed = snapshot(v1, {
      revision: 3,
      you: { seat: 0, isHost: true, ready: true, submitted: true },
      seats: [
        { seat: 0, kind: "human", joined: true, ready: true },
        { seat: 1, kind: "human", joined: true, ready: false },
      ],
    });
    const io = transport({
      putPlan: vi.fn(async () => {
        throw new NetError("Plan is sealed", "plan-sealed", 409);
      }),
      setReady: vi.fn(async () => sealed),
    });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit] });
    session.closeRound(1);
    await flush();
    await flush();
    expect(session.lastError).toBeNull();
    expect(session.phase).toBe("waiting");
    expect(session.snapshot.you.ready).toBe(true);
    expect(io.setReady).toHaveBeenCalledTimes(1);
  });

  it("новый ход отправляется, пока ответ ready прошлого хода ещё задержан", async () => {
    const v1 = projectMatch(early, 0);
    const v2 = projectMatch(afterOne, 0);
    const first = snapshot(v1, { revision: 1 });
    const turn2 = snapshot(v2, {
      revision: 5,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
      you: { seat: 0, isHost: true, ready: false, submitted: false },
    });
    const turn2Ready = snapshot(v2, {
      revision: 6,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
      you: { seat: 0, isHost: true, ready: true, submitted: true },
      seats: [
        { seat: 0, kind: "human", joined: true, ready: true },
        { seat: 1, kind: "human", joined: true, ready: false },
      ],
    });
    let releaseOld!: (value: RoomSnapshot) => void;
    let releaseNew!: (value: RoomSnapshot) => void;
    const setReady = vi.fn((_h: RoomHandles, turn: number) => {
      if (turn === v1.turn) return new Promise<RoomSnapshot>((resolve) => (releaseOld = resolve));
      return new Promise<RoomSnapshot>((resolve) => (releaseNew = resolve));
    });
    const io = transport({ setReady });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit] });
    session.closeRound(v1.turn);
    await flush();
    expect(io.setReady).toHaveBeenCalledWith(handles, v1.turn, true);
    expect(session.phase).toBe("waiting");

    // Другой игрок закрыл ход: актуальный GET переводит место на ход 2.
    io.roomState.mockResolvedValueOnce(turn2);
    await session.refresh();
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.phase).toBe("planning");
    expect(session.planOf(0)).toHaveLength(0);
    expect(session.takeResolved()).toMatchObject({ version: 1, turn: v1.turn });

    // Прошлый раунд больше не принимает новую попытку.
    session.closeRound(v1.turn);
    await flush();
    expect(io.putPlan).toHaveBeenCalledTimes(1);

    // Непустой план и ready нового хода уходят, пока старый HTTP-ответ ещё висит.
    const unit2 = session.match.units.find((u) => u.owner === 0)!.id;
    expect(session.addCommand(0, { kind: "defend", units: [unit2] }).check.ok).toBe(true);
    session.closeRound(v2.turn);
    await flush();
    expect(io.putPlan).toHaveBeenCalledTimes(2);
    expect(io.putPlan.mock.calls[1]![1]).toBe(v2.turn);
    expect(io.putPlan.mock.calls[1]![3]).toHaveLength(1);
    expect(io.setReady).toHaveBeenCalledTimes(2);
    expect(io.setReady.mock.calls[1]![1]).toBe(v2.turn);
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);

    // Старый ответ приходит первым: он не откатывает раунд и не снимает pending нового хода.
    releaseOld(first);
    await flush();
    await flush();
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);
    expect(session.takeResolved()).toBeNull();

    releaseNew(turn2Ready);
    await flush();
    await flush();
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.snapshot.you.ready).toBe(true);
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);
    expect(io.putPlan).toHaveBeenCalledTimes(2);
    expect(io.setReady).toHaveBeenCalledTimes(2);
  });

  it("отказ и finally старой попытки не снимают pending нового хода", async () => {
    const v1 = projectMatch(early, 0);
    const v2 = projectMatch(afterOne, 0);
    const first = snapshot(v1, { revision: 1 });
    const turn2 = snapshot(v2, {
      revision: 5,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
      you: { seat: 0, isHost: true, ready: false, submitted: false },
    });
    const turn2Ready = snapshot(v2, {
      revision: 6,
      eventsTurn: v1.turn,
      turn: { number: v2.turn, version: 1, deadlineAt: null, secondsLeft: 60 },
      you: { seat: 0, isHost: true, ready: true, submitted: true },
      seats: [
        { seat: 0, kind: "human", joined: true, ready: true },
        { seat: 1, kind: "human", joined: true, ready: false },
      ],
    });
    let rejectOld!: (reason: unknown) => void;
    let releaseNew!: (value: RoomSnapshot) => void;
    const setReady = vi.fn((_h: RoomHandles, turn: number) => {
      if (turn === v1.turn) return new Promise<RoomSnapshot>((_resolve, reject) => (rejectOld = reject));
      return new Promise<RoomSnapshot>((resolve) => (releaseNew = resolve));
    });
    const io = transport({ setReady });
    session = new NetSession(handles, first, io);
    const unit = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit] });
    session.closeRound(v1.turn);
    await flush();

    io.roomState.mockResolvedValueOnce(turn2);
    await session.refresh();
    const unit2 = session.match.units.find((u) => u.owner === 0)!.id;
    session.addCommand(0, { kind: "defend", units: [unit2] });
    session.closeRound(v2.turn);
    await flush();
    expect(session.phase).toBe("waiting");

    // Старая попытка падает (например, stale-turn), пока pending нового хода не закончен.
    rejectOld(new NetError("Turn 1 is already closed", "stale-turn", 409));
    await flush();
    await flush();
    await flush();
    expect(session.lastError).toBeNull();
    expect(session.snapshot.turn.number).toBe(v2.turn);
    expect(session.snapshot.turn.version).toBe(1);
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);
    expect(io.putPlan).toHaveBeenCalledTimes(2);
    expect(io.setReady).toHaveBeenCalledTimes(2);

    releaseNew(turn2Ready);
    await flush();
    await flush();
    expect(session.snapshot.you.ready).toBe(true);
    expect(session.phase).toBe("waiting");
    expect(session.planOf(0)).toHaveLength(1);
    expect(io.setReady).toHaveBeenCalledTimes(2);
  });

  it("финальный раунд проигрывается один раз, хотя номер хода не меняется", async () => {
    const beforeFinal = state(finalRound - 1);
    const v11 = projectMatch(beforeFinal, 0);
    const vf = projectMatch(final, 0);
    const first = snapshot(v11, {
      revision: 20,
      turn: { number: finalRound, version: finalRound - 1, deadlineAt: null, secondsLeft: 60 },
    });
    const finished = snapshot(vf, {
      revision: 21,
      phase: "finished",
      eventsTurn: finalRound,
      turn: { number: finalRound, version: finalRound, deadlineAt: null, secondsLeft: null },
      result: { winner: vf.result?.winners[0] ?? null, kind: vf.result?.type ?? "draw", note: vf.result?.reason },
    });
    expect(first.turn.number).toBe(finished.turn.number);
    const io = transport({ setReady: vi.fn(async () => finished) });
    session = new NetSession(handles, first, io);
    session.closeRound(first.turn.number);
    await flush();
    await flush();
    expect(session.phase).toBe("finished");
    expect(session.match.result).not.toBeNull();
    const played = session.takeResolved();
    expect(played).toMatchObject({ version: finalRound, turn: finalRound });
    expect(played!.view.result).toMatchObject({ type: "points" });

    io.roomState.mockResolvedValueOnce(finished);
    await session.refresh();
    expect(session.takeResolved()).toBeNull();
    expect(session.snapshot.turn.version).toBe(finalRound);

    // Отставший снимок до финала не воскрешает и не проигрывает его снова.
    io.roomState.mockResolvedValueOnce(first);
    await session.refresh();
    expect(session.snapshot.turn.version).toBe(finalRound);
    expect(session.takeResolved()).toBeNull();
  });
});
