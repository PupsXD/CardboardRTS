import { describe, expect, it } from "vitest";
import { createMatch, PROCEDURAL_MATCH_CONFIG, projectMatch, resolveRound } from "@cardboard/sim";
import { computeOnboardingStep } from "../src/strategy/onboarding.ts";

describe("Интерактивный онбординг (computeOnboardingStep)", () => {
  it("проводит игрока по всем 4 шагам добычи без блокировки: дорога → добытчик → ход → рейс → готово", () => {
    const m = createMatch(PROCEDURAL_MATCH_CONFIG, 2026);
    const v1 = projectMatch(m, 0);
    const hq = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "hq")!;
    const eng = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "engineer")!;
    const harv = m.units.find((u) => u.owner === 0 && m.roles[u.id] === "harvester")!;
    const dep = m.points.find((p) => p.owner === 0 && p.resource === "materials")!;

    // Шаг 1: проложить дорогу.
    const s1 = computeOnboardingStep(v1, [], { buildPanelOpen: false, activeMode: null });
    expect(s1.step).toBe("road");
    expect(s1.highlightSelector).toBe("#roadQuick");
    expect(s1.mapTarget).toBe("deposit");

    // Как только дорога в плане — просит подтвердить ход (чтобы не перезаписать приказ инженера!).
    const roadCmd = { kind: "road" as const, unit: eng.id, path: [[hq.x, hq.y] as [number, number], [dep.x, dep.y] as [number, number]] };
    const s1Confirm = computeOnboardingStep(v1, [roadCmd], { buildPanelOpen: false, activeMode: null });
    expect(s1Confirm.step).toBe("confirm-build");
    expect(s1Confirm.highlightSelector).toBe("#confirm");

    // После исполнения хода (дорога на карте) — шаг 2 (Добытчик).
    const m2 = resolveRound(m, [{ side: 0, commands: [roadCmd] }]).match;
    const v2 = projectMatch(m2, 0);
    const s2Closed = computeOnboardingStep(v2, [], { buildPanelOpen: false, activeMode: null });
    expect(s2Closed.step).toBe("extractor");
    expect(s2Closed.highlightSelector).toBe("#buildToggle");

    // Когда панель стройки открыта — подсвечивает именно кнопку Добытчика.
    const s2Open = computeOnboardingStep(v2, [], { buildPanelOpen: true, activeMode: null });
    expect(s2Open.step).toBe("extractor");
    expect(s2Open.highlightSelector).toBe('[data-action="build:extractor"]');

    // Когда Добытчик в плане — шаг 3 (Подтвердить ход).
    const extCmd = { kind: "build" as const, unit: eng.id, building: "extractor" as const, at: [dep.x, dep.y] as [number, number] };
    const s3 = computeOnboardingStep(v2, [extCmd], { buildPanelOpen: false, activeMode: null });
    expect(s3.step).toBe("confirm-build");
    expect(s3.highlightSelector).toBe("#confirm");

    // После завершения хода (дорога и активный Добытчик на карте) — шаг 4 (Рейс сборщика).
    const m3 = resolveRound(m2, [{ side: 0, commands: [extCmd] }]).match;
    const v3 = projectMatch(m3, 0);
    const s4 = computeOnboardingStep(v3, [], { buildPanelOpen: false, activeMode: null });
    expect(s4.step).toBe("haul");
    expect(s4.highlightSelector).toBe("#haulQuick");
    expect(s4.mapTarget).toBe("extractor");

    // После назначения рейса — финальный шаг «Готово!».
    const ext = v3.buildings.find((b) => b.own && b.kind === "extractor")!;
    const sDone = computeOnboardingStep(v3, [{ kind: "haul", unit: harv.id, extractor: ext.id }], { buildPanelOpen: false, activeMode: null });
    expect(sDone.step).toBe("done");
    expect(sDone.ctaLabel).toBeTruthy();
  });
});
