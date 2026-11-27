// Стандартные ошибки API: статус + машиночитаемый код + детали. Один формат на все ручки.

export type ErrorCode =
  | "bad-request"
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "method-not-allowed"
  | "room-closed"
  | "stale-turn"
  | "plan-sealed"
  | "not-full"
  | "invalid-plan"
  | "too-large"
  | "server-busy"
  | "internal";

export class RoomError extends Error {  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, status: number, message: string, details?: unknown) {
    super(message);
    this.name = "RoomError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown): RoomError =>
  new RoomError("bad-request", 400, message, details);

export const unauthorized = (message = "Seat token is missing or not valid for this room"): RoomError =>
  new RoomError("unauthorized", 401, message);

export const forbidden = (message: string): RoomError => new RoomError("forbidden", 403, message);

export const notFound = (message: string): RoomError => new RoomError("not-found", 404, message);

export const roomClosed = (message = "Match is not accepting plans"): RoomError =>
  new RoomError("room-closed", 409, message);

export const staleTurn = (message: string, currentTurn: number): RoomError =>
  new RoomError("stale-turn", 409, message, { currentTurn });

export const planSealed = (turn: number): RoomError =>
  new RoomError("plan-sealed", 409, "Plan is sealed by ready; un-ready before editing", { turn });

export const notFull = (expectedPlayers: number): RoomError =>
  new RoomError("not-full", 409, "Room has empty seats and bots are not allowed to fill them", { expectedPlayers });

export const invalidPlan = (rejects: unknown): RoomError =>
  new RoomError("invalid-plan", 422, "Plan was rejected before the turn started", { rejects });

export const tooLarge = (limit: number): RoomError =>
  new RoomError("too-large", 413, `Request body exceeds ${limit} bytes`, { limit });

export const methodNotAllowed = (method: string, allowed: readonly string[]): RoomError =>
  new RoomError("method-not-allowed", 405, `${method} is not allowed here`, { allowed });

export const serverBusy = (maxRooms: number): RoomError =>
  new RoomError("server-busy", 503, "Too many rooms in this process", { maxRooms });

export const internal = (): RoomError => new RoomError("internal", 500, "Internal server error");
