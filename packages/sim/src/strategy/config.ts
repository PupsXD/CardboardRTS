import type { MatchConfig } from "./types.ts";

/**
 * Конфигурация обновлённого ГДД: два ресурса (стройматериалы и топливо), явная добыча через
 * добытчики и сборщиков на дорогах, расширенный каталог зданий и войск (пехота, техника,
 * дроны, самолёты, морские юниты), 2–8 сторон. Все числа настраиваются через MatchConfig.
 */
export const DEFAULT_MATCH_CONFIG: MatchConfig = {
  size: 60,
  sides: 4,
  ticksPerRound: 10,
  maxGroup: 8,
  apPerRound: 6,
  startSupplies: 24,
  startFuel: 4,
  baseIncome: 2,
  homeIncome: 0,
  neutralIncome: 0,
  extractionEconomy: true,
  materialsYield: 6,
  fuelYield: 5,
  richBonus: 2,
  extractorRange: 450,
  shipyardWaterRange: 450,
  haulLoadRange: 380,
  haulRoadAttachRange: 450,
  roadBlockRadius: 260,
  pointRadius: 500,
  pointVision: 400,
  supplyRange: 1500,
  depotRange: 1000,
  buildRange: 650,
  roadRange: 1000,
  roadLength: 1800,
  repairRange: 450,
  repairBuildingHp: 200,
  repairUnitHp: 35,
  replenishHp: 15,
  queueLimit: 3,
  buildingRadius: 200,
  buildingSpacing: 400,
  routeCorridor: 150,
  roughPatches: 0,
  procedural: false,
  startSpread: 0,
  roles: {
    hq: { domain: "land", hp: 240, dmg: 30, defense: 40, speed: 0, range: 300, vision: 500, radius: 70, aoe: 0, cost: 0, fuelCost: 0, buildTurns: 0 },
    engineer: { domain: "land", hp: 90, dmg: 0, defense: 10, speed: 55, range: 0, vision: 450, radius: 50, aoe: 0, cost: 8, fuelCost: 0, buildTurns: 2 },
    harvester: { domain: "land", hp: 95, dmg: 0, defense: 15, speed: 60, range: 0, vision: 420, radius: 48, aoe: 0, cost: 6, fuelCost: 0, buildTurns: 1 },
    scout: { domain: "land", hp: 80, dmg: 20, defense: 5, speed: 80, range: 250, vision: 900, radius: 45, aoe: 0, cost: 6, fuelCost: 0, buildTurns: 2 },
    spy: { domain: "land", hp: 70, dmg: 15, defense: 5, speed: 70, range: 200, vision: 700, radius: 45, aoe: 0, cost: 8, fuelCost: 0, buildTurns: 3 },
    line: { domain: "land", hp: 110, dmg: 40, defense: 20, speed: 50, range: 300, vision: 500, radius: 50, aoe: 20, cost: 8, fuelCost: 0, buildTurns: 2 },
    armor: { domain: "land", hp: 200, dmg: 65, defense: 35, speed: 60, range: 360, vision: 550, radius: 58, aoe: 30, cost: 10, fuelCost: 6, buildTurns: 2, requiresBuilding: "factory" },
    drone: { domain: "air", hp: 55, dmg: 0, defense: 5, speed: 115, range: 0, vision: 1000, radius: 34, aoe: 0, cost: 6, fuelCost: 4, buildTurns: 1, requiresBuilding: "airfield" },
    aircraft: { domain: "air", hp: 100, dmg: 70, defense: 10, speed: 135, range: 400, vision: 750, radius: 44, aoe: 45, cost: 12, fuelCost: 8, buildTurns: 2, requiresBuilding: "airfield" },
    naval: { domain: "naval", hp: 180, dmg: 55, defense: 30, speed: 65, range: 420, vision: 650, radius: 55, aoe: 25, cost: 10, fuelCost: 6, buildTurns: 2, requiresBuilding: "shipyard" },
  },
  buildings: {
    extractor: { hp: 450, buildTurns: 1, power: 0, priority: 1, income: 0, vision: 350, fuelCost: 0 },
    depot: { hp: 600, buildTurns: 1, power: 0, priority: 1, income: 0, vision: 300, fuelCost: 0 },
    power: { hp: 600, buildTurns: 2, power: 4, priority: 0, income: 0, vision: 0, fuelCost: 0 },
    barracks: { hp: 650, buildTurns: 2, power: 0, priority: 2, income: 0, vision: 250, fuelCost: 0 },
    radar: { hp: 500, buildTurns: 2, power: 2, priority: 2, income: 0, vision: 1400, fuelCost: 0 },
    factory: { hp: 750, buildTurns: 2, power: 2, priority: 3, income: 0, vision: 0, fuelCost: 0 },
    airfield: { hp: 700, buildTurns: 2, power: 2, priority: 4, income: 0, vision: 400, fuelCost: 0 },
    shipyard: { hp: 700, buildTurns: 2, power: 1, priority: 3, income: 0, vision: 400, fuelCost: 0 },
    lab: { hp: 600, buildTurns: 2, power: 1, priority: 5, income: 0, vision: 0, fuelCost: 0 },
    market: { hp: 900, buildTurns: 3, power: 1, priority: 6, income: 0, vision: 0, fuelCost: 0 },
  },
  buildCosts: {
    extractor: 8,
    depot: 8,
    power: 10,
    barracks: 10,
    radar: 10,
    factory: 14,
    airfield: 16,
    shipyard: 14,
    lab: 14,
    market: 20,
  },
  roadCost: 4,
  repairCost: 5,
  research: {
    logistics: { supplies: 8, fuel: 0, turns: 2 },
    industry: { supplies: 8, fuel: 0, turns: 2 },
    science: { supplies: 10, fuel: 0, turns: 2 },
    warfare: { supplies: 10, fuel: 4, turns: 2, requiresBuilding: "lab" },
  },
  spy: {
    range: 1400,
    reconTurns: 2,
    sabotageTurns: 2,
    intelTurns: 2,
    reconVision: 900,
    costRecon: 3,
    costSabotage: 6,
    costInfiltrate: 4,
  },
  victory: {
    military: true,
    economic: true,
    scientific: true,
    points: true,
    turnLimit: 30,
    sharePercent: 50,
    gapRatio: 2,
    dominanceHold: 3,
    marketHold: 2,
    scienceLabs: 2,
    scienceHold: 2,
  },
  reaction: { enabled: false, factor: 50 },
  capture: { hqRadius: 400, hqTurns: 2, buildingRadius: 250, buildingTurns: 2 },
  resolve: { attackTiming: "zone", staticYield: 1 },
};

/**
 * Ускоренный профиль для короткого плейтеста и сетевых комнат: те же правила ГДД,
 * быстрее стройка и исследования, выше стартовый запас для быстрого перехода к технике.
 */
function makeFastProfile(): MatchConfig {
  const c = structuredClone(DEFAULT_MATCH_CONFIG);
  c.apPerRound = 7;
  c.startSupplies = 32;
  c.startFuel = 8;
  c.baseIncome = 3;
  c.buildings.extractor.buildTurns = 1;
  c.buildings.depot.buildTurns = 1;
  c.buildings.power.buildTurns = 1;
  c.buildings.barracks.buildTurns = 1;
  c.buildings.radar.buildTurns = 1;
  c.buildings.factory.buildTurns = 1;
  c.buildings.airfield.buildTurns = 1;
  c.buildings.shipyard.buildTurns = 1;
  c.buildings.lab.buildTurns = 1;
  c.buildings.market.buildTurns = 2;
  c.research.logistics.turns = 1;
  c.research.industry.turns = 1;
  c.research.science.turns = 1;
  c.research.warfare.turns = 1;
  c.victory.turnLimit = 12;
  c.victory.sharePercent = 40;
  c.victory.dominanceHold = 2;
  c.victory.marketHold = 1;
  c.victory.scienceLabs = 1;
  c.victory.scienceHold = 1;
  c.capture = { hqRadius: 400, hqTurns: 1, buildingRadius: 250, buildingTurns: 1 };
  return c;
}

export const FAST_MATCH_CONFIG: MatchConfig = makeFastProfile();

/**
 * Основной профиль обычной партии: процедурная карта 96×96 (112×112 при >4 сторонах)
 * с ближними месторождениями стройматериалов и топлива, водоёмами, узким проходом,
 * запасным сухим маршрутом и прибрежной акваторией для верфей и флота.
 */
function makeProceduralProfile(): MatchConfig {
  const c = structuredClone(DEFAULT_MATCH_CONFIG);
  c.size = 96;
  c.procedural = true;
  c.startSpread = 0.03;
  return c;
}

export const PROCEDURAL_MATCH_CONFIG: MatchConfig = makeProceduralProfile();
