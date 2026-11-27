export * from "./types.ts";
export { DEFAULT_MATCH_CONFIG, FAST_MATCH_CONFIG, PROCEDURAL_MATCH_CONFIG } from "./config.ts";
export { createMatch, makeUnit } from "./create.ts";
export { auditMatchMap, hqPointOf, nearestNeutralPoint, planProceduralLayout } from "./map.ts";
export type { MapLayout } from "./map.ts";
export {
  buildingUnlocked,
  checkCommand,
  commandCost,
  commandUnits,
  attackCapableUnits,
  researchUnlocked,
  roleUnlocked,
  unitActionHints,
  validatePlan,
} from "./validate.ts";
export {
  effectiveQueueLimit,
  findRoadRoute,
  findTerrainRoute,
  freeDepositNear,
  hasActiveBuilding,
  pathLength,
  trimPathToLength,
  truceTurnsBetween,
} from "./util.ts";
export { resolveRound, scoreOf, trimRoute } from "./round.ts";
export { projectMatch } from "./project.ts";
export { planStrategicBot, planStrategicBotFromView, strategicBotTuning } from "./bot.ts";
export type { StrategicBotMap, StrategicBotTuning } from "./bot.ts";
export { createScenarioMatch, getScenarioMeta, isScenarioId, SCENARIOS } from "./scenarios.ts";
export type { ScenarioId, ScenarioMeta } from "./scenarios.ts";
