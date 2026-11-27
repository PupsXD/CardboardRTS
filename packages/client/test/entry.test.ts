import { describe, expect, it } from "vitest";
import { buildConfig, DEFAULT_SETUP } from "../src/strategy/matchController.ts";
import { nextMatchSetup, randomSeed } from "../src/strategy/session.ts";
import type { StrategySetup } from "../src/strategy/session.ts";
import { setupFromParams } from "../src/startScreen.ts";

const setup = (over: Partial<StrategySetup> = {}): StrategySetup => ({ ...DEFAULT_SETUP, ...over });

describe("основной вход и ключ карты", () => {
  it("обычный профиль играет на процедурной карте, быстрый остаётся фиксированным", () => {
    const normal = buildConfig(setup({ profile: "normal" }));
    expect(normal.procedural).toBe(true);
    const fast = buildConfig(setup({ profile: "fast" }));
    expect(fast.procedural).toBe(false);
    expect(normal.size ** 2).toBeGreaterThanOrEqual(fast.size ** 2 * 2);
    expect(fast.size).toBe(60);
  });

  it("новая обычная партия без закреплённого ключа получает новый seed", () => {
    const first = setup({ profile: "normal", seed: 100, seedPinned: false });
    const next = nextMatchSetup(first, () => 500);
    expect(next.seed).toBe(500);
    expect(next.seedPinned).toBeFalsy();
    expect(next.profile).toBe("normal");
  });

  it("закреплённый ключ и тестовый профиль сохраняют карту при новой партии", () => {
    const pinned = setup({ profile: "normal", seed: 100, seedPinned: true });
    expect(nextMatchSetup(pinned, () => 500)).toBe(pinned);
    const fast = setup({ profile: "fast", seed: 100, seedPinned: false });
    expect(nextMatchSetup(fast, () => 500)).toBe(fast);
  });

  it("явный seed в адресной строке закрепляется, без него выбирается новый", () => {
    const explicit = setupFromParams(new URLSearchParams("mode=strategy&seed=42&sides=3"));
    expect(explicit.seed).toBe(42);
    expect(explicit.seedPinned).toBe(true);
    expect(explicit.sides).toBe(3);

    const auto = setupFromParams(new URLSearchParams("mode=strategy"));
    expect(auto.seedPinned).toBe(false);
    expect(Number.isInteger(auto.seed)).toBe(true);
    expect(auto.seed).toBeGreaterThan(0);
    expect(auto.seed).toBeLessThan(2_147_483_648);
  });

  it("случайный ключ лежит в диапазоне генератора", () => {
    for (let i = 0; i < 20; i++) {
      const seed = randomSeed();
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThan(0);
      expect(seed).toBeLessThan(2_147_483_648);
    }
  });

  it("основной вход по умолчанию — 4 стороны, обычный профиль, все победы", () => {
    expect(DEFAULT_SETUP.sides).toBe(4);
    expect(DEFAULT_SETUP.profile).toBe("normal");
    expect(DEFAULT_SETUP.victory).toEqual({ military: true, economic: true, scientific: true, points: true });
  });

  it("поддерживает до 8 сторон в параметрах и конфигурации матча", () => {
    const eight = setupFromParams(new URLSearchParams("mode=strategy&seed=99&sides=8"));
    expect(eight.sides).toBe(8);
    const cfg = buildConfig(eight);
    expect(cfg.sides).toBe(8);
    const clamped = setupFromParams(new URLSearchParams("mode=strategy&sides=12"));
    expect(clamped.sides).toBe(8);
  });

  it("поддерживает быстрые тестовые сценарии через URL и сохраняет сценарий при рестарте", () => {
    const sc = setupFromParams(new URLSearchParams("mode=strategy&scenario=naval"));
    expect(sc.scenario).toBe("naval");
    expect(sc.planSeconds).toBe(0);
    expect(nextMatchSetup(sc, () => 999)).toBe(sc);
  });
});
