// Публичная поверхность серверного workspace: интегратору достаточно этого файла.
export type {
  MatchEngine,
  MatchResult,
  MatchSetup,
  PlanCheck,
  PlanReject,
  ResolveOutcome,
  SeatId,
} from "./types.ts";
export { RoomError } from "./errors.ts";
export type { ErrorCode } from "./errors.ts";
export { Room } from "./room.ts";
export type {
  CreateRoomInput,
  CreateRoomResult,
  JoinResult,
  PlanInput,
  PlanResult,
  ReadyInput,
  RoomPhase,
  RoomSnapshot,
  RoomSummary,
  SeatKind,
  SeatSnapshot,
  TurnSnapshot,
} from "./room.ts";
export { RoomManager, normalizeCode } from "./manager.ts";
export type { RoomManagerOptions } from "./manager.ts";
export { createRoomServer, isLocalOrigin, DEFAULT_HOST, DEFAULT_PORT, DEFAULT_MAX_BODY_BYTES } from "./server.ts";
export type { ListenResult, RoomServer, RoomServerOptions } from "./server.ts";
export {
  createTacticalEngine,
  createTacticalState,
  MAP_SIZE,
  UNITS_PER_PLAYER,
} from "./tactical-adapter.ts";
export type { TacticalPlan, TacticalUnitView, TacticalView } from "./tactical-adapter.ts";
export { createStrategicEngine, sideUnitIds, STRATEGIC_PROFILE } from "./strategic-adapter.ts";
export type { StrategicPlan } from "./strategic-adapter.ts";
