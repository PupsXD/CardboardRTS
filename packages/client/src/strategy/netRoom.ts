// Тонкий HTTP-клиент комнаты CRTS-011. Правила игры здесь не живут: план — непрозрачный
// набор StrategicCommand, состояние — проекция своего места. Без токена наружу ничего не уходит.

import type { MatchEvent, MatchResult, MatchView, SideId } from "@cardboard/sim";

export interface RoomHandles {
  server: string;
  code: string;
  seat: SideId;
  token: string;
}

export interface RoomSeat {
  seat: SideId;
  kind: "human" | "bot";
  joined: boolean;
  ready: boolean;
}

export interface RoomSnapshot {
  code: string;
  phase: "lobby" | "planning" | "finished";
  expectedPlayers: number;
  planSeconds: number;
  seats: RoomSeat[];
  you: { seat: SideId; isHost: boolean; ready: boolean; submitted: boolean };
  turn: { number: number; version: number; deadlineAt: number | null; secondsLeft: number | null };
  plan: { commands: unknown[] } | null;
  view: NetView | null;
  events: MatchEvent[];
  eventsTurn: number | null;
  rejects: { seat: SideId; units: number[]; reason: string }[];
  result: { winner: SideId | null; kind: MatchResult["type"]; note?: string } | null;
  revision: number;
}

/**
 * Проекция сервера. Поля совпадают с MatchView симуляции, но описаны локально, чтобы клиент
 * не тянул серверный пакет в браузер. Структура проверяется на входе, а не предполагается.
 */
export type NetView = MatchView;

export class NetError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const STORE_PREFIX = "cardboard.room.";
const LAST_KEY = "cardboard.room.last";

/** Сохранённое место вкладки: sessionStorage — у каждой вкладки своё, переживает refresh. */
export function saveRoom(h: RoomHandles): void {
  try {
    sessionStorage.setItem(`${STORE_PREFIX}${h.code}`, JSON.stringify(h));
    sessionStorage.setItem(LAST_KEY, h.code);
  } catch {
    // Приватный режим без storage: комната работает до перезагрузки.
  }
}

export function loadRoom(code?: string): RoomHandles | null {
  try {
    const key = code ?? sessionStorage.getItem(LAST_KEY);
    if (!key) return null;
    const raw = sessionStorage.getItem(`${STORE_PREFIX}${key.toUpperCase()}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RoomHandles>;
    if (typeof parsed.server !== "string" || typeof parsed.code !== "string" || typeof parsed.seat !== "number" || typeof parsed.token !== "string") return null;
    return parsed as RoomHandles;
  } catch {
    return null;
  }
}

export function forgetRoom(code: string): void {
  try {
    sessionStorage.removeItem(`${STORE_PREFIX}${code.toUpperCase()}`);
    if (sessionStorage.getItem(LAST_KEY) === code.toUpperCase()) sessionStorage.removeItem(LAST_KEY);
  } catch {
    // нечего чистить
  }
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) return "http://127.0.0.1:4281";
  if (!/^https?:\/\//i.test(trimmed)) return `http://${trimmed}`;
  return trimmed;
}

async function request(server: string, path: string, init: { method?: string; token?: string; body?: unknown } = {}): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  let response: Response;
  try {
    response = await fetch(`${server}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new NetError(`Сервер комнаты недоступен: ${server}. Запустите «npm run server» на этом компьютере.`, "offline", 0);
  }
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new NetError(error?.message ?? `HTTP ${response.status}`, error?.code ?? String(response.status), response.status, error?.details);
  }
  return payload;
}

export async function createRoom(
  server: string,
  opts: { expectedPlayers: number; botsFill: boolean; planSeconds: number; seed?: number },
): Promise<RoomHandles> {
  const payload = (await request(server, "/api/rooms", {
    method: "POST",
    body: {
      expectedPlayers: opts.expectedPlayers,
      botsFill: opts.botsFill,
      planSeconds: opts.planSeconds,
      ...(opts.seed === undefined ? {} : { seed: opts.seed }),
    },
  })) as { summary?: { code?: string }; seat?: number; token?: string };
  if (!payload.summary?.code || typeof payload.seat !== "number" || typeof payload.token !== "string") {
    throw new NetError("Сервер вернул комнату без кода или места", "bad-response", 0);
  }
  return { server, code: payload.summary.code, seat: payload.seat, token: payload.token };
}

export async function joinRoom(server: string, code: string): Promise<RoomHandles> {
  const payload = (await request(server, `/api/rooms/${encodeURIComponent(code.trim().toUpperCase())}/join`, {
    method: "POST",
    body: {},
  })) as { summary?: { code?: string }; seat?: number; token?: string };
  if (!payload.summary?.code || typeof payload.seat !== "number" || typeof payload.token !== "string") {
    throw new NetError("Сервер вернул место без кода или токена", "bad-response", 0);
  }
  return { server, code: payload.summary.code, seat: payload.seat, token: payload.token };
}

export async function roomState(h: RoomHandles): Promise<RoomSnapshot> {
  return (await request(h.server, `/api/rooms/${encodeURIComponent(h.code)}/state`, { token: h.token })) as RoomSnapshot;
}

export async function putPlan(h: RoomHandles, turn: number, nonce: string, commands: unknown[]): Promise<void> {
  await request(h.server, `/api/rooms/${encodeURIComponent(h.code)}/plan`, {
    method: "PUT",
    token: h.token,
    body: { turn, nonce, plan: { commands } },
  });
}

export async function setReady(h: RoomHandles, turn: number, ready: boolean): Promise<RoomSnapshot> {
  return (await request(h.server, `/api/rooms/${encodeURIComponent(h.code)}/ready`, {
    method: "POST",
    token: h.token,
    body: { turn, ready },
  })) as RoomSnapshot;
}

export async function startRoom(h: RoomHandles): Promise<RoomSnapshot> {
  return (await request(h.server, `/api/rooms/${encodeURIComponent(h.code)}/start`, { method: "POST", token: h.token, body: {} })) as RoomSnapshot;
}
