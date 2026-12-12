import { randomInt } from "node:crypto";
import { bindFriends, STEP_MS, createFront, frontOrder, frontView, stepFront } from "@cardboard/sim";
import type { Front, FrontMode, FrontOrder } from "@cardboard/sim";
import { badRequest, forbidden, notFound, roomClosed, serverBusy, unauthorized } from "./errors.ts";
import { digestMatches, newRoomCode, newSeatToken, tokenDigest } from "./tokens.ts";

interface Member {
  digest: Buffer;
  name: string;
  seen: number;
  acted: number;
  delegated: boolean;
  seat: number;
  seq: number;
  commands: number;
  window: number;
}
interface Battle {
  id: string;
  world: Front;
  mode: FrontMode;
  humans: Map<number, Member>;
  next: number;
  touched: number;
}
interface Party {
  code: string;
  mode: FrontMode;
  capacity: number;
  minutes: number;
  members: Member[];
  battle?: Battle;
  touched: number;
}
const MAX_BATTLES = 16;
const IDLE = 15000;
const AFK = 90000;
const isPublic = (mode: FrontMode) => mode === "open" || mode === "world";
function controller(m: Member | undefined, now: number) {
  if (!m) return "bot";
  if (m.delegated) return "delegate";
  if (now - m.seen >= IDLE) return "offline";
  if (now - m.acted >= AFK) return "idle";
  return "player";
}
// A replacement inherits the land and treaties, never private messages or pending promises.
function seatPlayer(b: Battle, m: Member) {
  const d = b.world.diplomacy,
    id = m.seat;
  d.offers = d.offers.filter((o) => o.from !== id && o.to !== id);
  d.notes = d.notes.filter((n) => n.to !== id);
  d.muted[id] = [];
  d.last[id] = -100;
  b.humans.set(id, m);
}
const TTL = 15 * 60 * 1000;

function nickname(raw: unknown) {
  const name =
    typeof raw === "string"
      ? raw
          .replace(/[^\p{L}\p{N} _.-]/gu, "")
          .trim()
          .slice(0, 16)
      : "";
  return name || "Капитан";
}

export class Fronts {
  private parties = new Map<string, Party>();
  private battles = new Set<Battle>();
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  listing() {
    const open = [...this.battles].filter((b) => isPublic(b.mode) && b.world.winner === null);
    return {
      active: open.length,
      online: open.reduce((n, b) => n + [...b.humans.values()].filter((m) => this.now() - m.seen < IDLE).length, 0),
    };
  }

  private add(p: Party, raw: unknown) {
    if (p.members.length >= p.capacity) throw roomClosed("В группе нет мест");
    const token = newSeatToken();
    const m: Member = {
      name: nickname(raw),
      seen: this.now(),
      acted: this.now(),
      delegated: false,
      digest: tokenDigest(token),
      seat: -1,
      seq: 0,
      commands: 0,
      window: 0,
    };
    if (p.battle) {
      if (isPublic(p.battle.mode) || p.battle.world.winner !== null) throw roomClosed("Группа уже в бою");
      const seat = Array.from({ length: p.capacity }, (_, i) => i).find((i) => !p.battle!.humans.has(i));
      if (seat === undefined) throw roomClosed("В группе нет мест");
      m.seat = seat;
      seatPlayer(p.battle, m);
    }
    p.members.push(m);
    p.touched = m.seen;
    return { code: p.code, token };
  }

  create(body: Record<string, unknown>) {
    const { mode, capacity } = body;
    if (mode !== "private" && mode !== "open" && mode !== "world" && mode !== "coop")
      throw badRequest("Неизвестный формат");
    if (
      typeof capacity !== "number" ||
      !Number.isInteger(capacity) ||
      capacity < (isPublic(mode) ? 1 : 2) ||
      capacity > 6
    )
      throw badRequest("В группе от 2 до 6 командиров");
    if (this.parties.size >= 256) throw serverBusy(256);
    let code = newRoomCode();
    while (this.parties.has(code)) code = newRoomCode();
    const minutes = body.minutes ?? (mode === "world" ? 12 : mode === "open" ? 8 : 5);
    if (typeof minutes !== "number" || ![5, 8, 12, 20].includes(minutes)) throw badRequest("Неизвестный темп");
    const p: Party = { code, mode, capacity, minutes, members: [], touched: this.now() };
    const result = this.add(p, body.name);
    if (capacity === 1) this.deploy(p);
    this.parties.set(code, p);
    return result;
  }

  private deploy(p: Party) {
    if (p.battle && p.battle.world.winner === null) throw roomClosed("Бой уже начался");
    let battle: Battle | undefined;
    let chosen: number[] = [];
    if (isPublic(p.mode)) {
      for (const b of this.battles) {
        if (
          b.mode !== p.mode ||
          b.world.duration !== p.minutes * 120 ||
          b.world.winner !== null ||
          b.world.tick > b.world.duration * 0.75 ||
          this.now() - b.touched > IDLE
        )
          continue;
        if (p.mode === "world") {
          // Adjacent independent countries for friends. Avoid inheriting another group's alliances.
          const free = b.world.generals.filter(
            (g) =>
              !b.humans.has(g.id) &&
              !b.world.diplomacy.pacts.some((t) => t.kind === "alliance" && (t.a === g.id || t.b === g.id)),
          );
          if (free.length < p.members.length) continue;
          const start = free[0],
            home = b.world.areas[start.home];
          const distance = (i: number) => Math.hypot(home.x - b.world.areas[i].x, home.y - b.world.areas[i].y);
          chosen = free
            .sort((a, c) => distance(a.home) - distance(c.home))
            .slice(0, p.members.length)
            .map((g) => g.id);
          battle = b;
          break;
        }
        const teams = b.world.scores
          .map((score, id) => ({
            score,
            free: b.world.generals.filter((g) => g.team === id && !b.humans.has(g.id)).map((g) => g.id),
          }))
          .filter((t) => t.free.length >= p.members.length);
        const best = teams.sort((a, b) => b.free.length - a.free.length || a.score - b.score)[0];
        if (best) {
          battle = b;
          chosen = best.free;
          break;
        }
      }
    }
    if (!battle) {
      if (this.battles.size >= MAX_BATTLES) throw serverBusy(MAX_BATTLES);
      const world = createFront(p.mode, p.capacity, randomInt(1, 2147483647));
      world.duration = p.minutes * 120;
      battle = {
        id: newRoomCode(),
        world,
        mode: p.mode,
        humans: new Map(),
        next: this.now() + STEP_MS,
        touched: this.now(),
      };
      this.battles.add(battle);
      chosen = world.generals.map((g) => g.id);
    }
    const prev = p.battle;
    p.battle = battle;
    battle.touched = this.now();
    p.members.forEach((m, index) => {
      prev?.humans.delete(m.seat);
      m.seat = chosen[index];
      m.seq = 0;
      m.acted = this.now();
      m.delegated = false;
      seatPlayer(battle, m);
    });
    if (p.mode === "world") bindFriends(battle.world, chosen.slice(0, p.members.length));
    if (prev && !prev.humans.size) this.battles.delete(prev);
  }

  request(code: string, action: string, token: string, body: Record<string, unknown>) {
    const p = this.parties.get(code.toUpperCase());
    if (!p) throw notFound("Группа не найдена или время подключения истекло");
    if (action === "join") return this.add(p, body.name);
    const digest = tokenDigest(token);
    const m = p.members.find((m) => digestMatches(digest, m.digest));
    if (!m) throw unauthorized("Нет доступа к месту");
    const now = this.now();
    if (now - m.window >= 1000) {
      m.commands = 0;
      m.window = now;
    }
    if (++m.commands > 30) throw badRequest("Слишком много запросов");
    m.seen = p.touched = now;
    const host = p.members.find((other) => now - other.seen < IDLE) === m;
    const b = p.battle;
    if (b) b.touched = now;
    if (action === "leave") {
      b?.humans.delete(m.seat);
      if (b) b.world.diplomacy.offers = b.world.diplomacy.offers.filter((o) => o.from !== m.seat && o.to !== m.seat);
      p.members = p.members.filter((other) => other !== m);
      if (!p.members.length) this.parties.delete(p.code);
      if (b && !b.humans.size) this.battles.delete(b);
      return { ok: true };
    }
    if (action === "start") {
      if (!host) throw forbidden("Запустить может командир группы");
      this.deploy(p);
      return { ok: true };
    }
    if (action === "control") {
      if (!b || body.battle !== b.id || b.world.winner !== null) throw roomClosed("Партия завершена");
      if (body.mode === "delegate") m.delegated = true;
      else if (body.mode === "resume") {
        m.delegated = false;
        m.acted = now;
      } else if (body.mode === "active") {
        if (controller(m, now) === "player") m.acted = now;
      } else throw badRequest("Неизвестное действие");
      return { control: controller(m, now) };
    }
    if (action === "command") {
      if (controller(m, now) !== "player") throw forbidden("Сначала верните управление");
      if (!b || body.battle !== b.id) throw roomClosed("Бой сменился");
      if (!Number.isSafeInteger(body.seq) || Number(body.seq) <= m.seq) throw badRequest("Приказ устарел");
      const error = frontOrder(b.world, m.seat, body.order as FrontOrder);
      if (error) throw badRequest(error);
      m.acted = now;
      m.seq = Number(body.seq);
      return { seq: m.seq };
    }
    if (action !== "state") throw notFound("Неизвестная команда");
    const party = {
      mode: p.mode,
      capacity: p.capacity,
      minutes: p.minutes,
      host,
      seq: m.seq,
      group: p.members.map((member) => ({
        name: member.name,
        me: m === member,
        active: now - member.seen < IDLE,
      })),
    };
    if (!b) return party;
    const w = b.world;
    return {
      ...party,
      battle: b.id,
      control: controller(m, now),
      idleLeft: Math.max(0, Math.ceil((AFK - now + m.acted) / 1000)),
      seed: w.seed,
      roster: w.generals.map((g) => {
        const human = b.humans.get(g.id);
        return {
          team: g.team,
          home: g.home,
          name: human?.name ?? "Бот " + (g.id + 1),
          bot: controller(human, now) !== "player",
          control: controller(human, now),
        };
      }),
      view: frontView(w, m.seat),
    };
  }

  sweep(now = this.now()) {
    for (const p of this.parties.values())
      if (now - p.touched > TTL) {
        this.parties.delete(p.code);
        for (const m of p.members) p.battle?.humans.delete(m.seat);
      }
    for (const b of this.battles) {
      if (!b.humans.size) {
        this.battles.delete(b);
        continue;
      }
      if (b.world.winner !== null) continue;
      if (now - b.touched > IDLE && [...b.humans.values()].every((m) => now - m.seen > IDLE)) {
        b.next = now + STEP_MS;
        continue;
      }
      const bots = new Set(
        b.world.generals.filter((g) => controller(b.humans.get(g.id), now) !== "player").map((g) => g.id),
      );
      for (let steps = 0; steps < 3 && b.next <= now; steps++) {
        stepFront(b.world, bots, b.humans);
        b.next += STEP_MS;
      }
      if (b.next <= now) b.next = now + STEP_MS;
    }
  }
}
