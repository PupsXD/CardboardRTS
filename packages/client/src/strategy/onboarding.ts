import type { MatchView, StrategicCommand } from "@cardboard/sim";

export type OnboardingStepId = "road" | "extractor" | "confirm-build" | "haul" | "done";

export interface OnboardingState {
  step: OnboardingStepId;
  index: number;
  total: number;
  title: string;
  body: string;
  /** CSS-селектор элемента HUD, который стоит мягко подсветить пульсом. */
  highlightSelector: string | null;
  /** Цель маяка на карте: ближайшее месторождение или свой готовый добытчик. */
  mapTarget: "deposit" | "extractor" | null;
  /** Кнопка первичного действия в карточке (например, «Понятно, играю сам» на финальном шаге). */
  ctaLabel?: string;
}

const STORAGE_KEY = "cardboard_rts_onboard_v1";

export function isOnboardingDismissed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === "done";
  } catch {
    return false;
  }
}

export function markOnboardingDone(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, "done");
  } catch {
    // приватный режим браузера
  }
}

export function resetOnboardingStorage(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Вычисляет актуальный шаг интерактивного обучения по реальному состоянию матча и плана.
 * Работает по принципу "Show, Don't Tell": не блокирует интерфейс и сам переходит дальше,
 * как только игрок выполнил действие (в любом порядке: дорога или добытчик).
 */
export function computeOnboardingStep(
  view: MatchView,
  plan: readonly StrategicCommand[],
  ui: { buildPanelOpen: boolean; activeMode: string | null },
): OnboardingState {
  const hasRoadOnMap = view.roads.length > 0;
  const hasRoadPlanned = plan.some((c) => c.kind === "road");
  const hasBuiltExtractor = view.buildings.some((b) => b.own && b.kind === "extractor" && b.active);
  const hasExtractorOnMap = view.buildings.some((b) => b.own && b.kind === "extractor");
  const hasExtractorPlanned = plan.some((c) => c.kind === "build" && c.building === "extractor");
  const hasHaul = view.hauls.some((h) => h.status === "active") || plan.some((c) => c.kind === "haul");

  if (hasHaul) {
    return {
      step: "done",
      index: 4,
      total: 4,
      title: "Отлично — добыча запущена!",
      body: "Подтвердите ход и смотрите, как сборщик довезёт груз до базы. Дальше стройте Энергостанцию, Завод, Аэродром или Верфь и следите за полосой «Цели победы» вверху.",
      highlightSelector: "#confirm",
      mapTarget: null,
      ctaLabel: "Понятно, играю сам",
    };
  }

  if (hasBuiltExtractor && hasRoadOnMap) {
    return {
      step: "haul",
      index: 4,
      total: 4,
      title: "Запустите рейс сборщика",
      body: ui.activeMode === "haul"
        ? "Теперь кликните по своему Добытчику (подсвечен зелёным кольцом) — сборщик сам поведёт груз по дороге."
        : "Добытчик готов! Нажмите «Рейс» на панели внизу, затем кликните по Добытчику — сборщик будет возить ресурсы каждый ход.",
      highlightSelector: ui.activeMode === "haul" ? null : "#haulQuick",
      mapTarget: "extractor",
    };
  }

  if (!hasRoadOnMap && !hasRoadPlanned) {
    return {
      step: "road",
      index: 1,
      total: 4,
      title: "Проложите дорогу к ресурсам",
      body: ui.activeMode === "road"
        ? "Зажмите кнопку мыши у Штаба и протяните дорогу до ближайшего месторождения Стройматериалов (отмечено маяком)."
        : "Нажмите «Дорога» на панели внизу — инженер выберется сам. Протяните тракт от Штаба к ближайшим Стройматериалам.",
      highlightSelector: ui.activeMode === "road" ? null : "#roadQuick",
      mapTarget: "deposit",
    };
  }

  if (hasRoadPlanned && !hasRoadOnMap) {
    return {
      step: "confirm-build",
      index: 1,
      total: 4,
      title: "Подтвердите ход — дорога в плане",
      body: "Инженер уже занят прокладкой дороги на этот ход. Нажмите «Подтвердить ход» (или Enter), а на следующем ходу поставим Добытчик.",
      highlightSelector: "#confirm",
      mapTarget: null,
    };
  }

  if (!hasExtractorOnMap && !hasExtractorPlanned) {
    return {
      step: "extractor",
      index: 2,
      total: 4,
      title: "Поставьте Добытчик",
      body: ui.activeMode === "build"
        ? "Кликните внутри зелёного круга у месторождения (если рядом стоит ваш инженер — он сам отойдёт к краю площадки)."
        : ui.buildPanelOpen
          ? "Выберите «Добытчик» в списке — затем кликните в зелёном круге у месторождения."
          : "Дорога готова! Откройте «Стройка» на панели внизу и выберите «Добытчик», затем кликните в зелёной зоне у месторождения.",
      highlightSelector: ui.activeMode === "build" ? null : ui.buildPanelOpen ? '[data-action="build:extractor"]' : "#buildToggle",
      mapTarget: "deposit",
    };
  }

  return {
    step: "confirm-build",
    index: 3,
    total: 4,
    title: "Подтвердите ход — Добытчик строится",
    body: "Нажмите «Подтвердить ход» (или Enter), чтобы завершить постройку Добытчика и перейти к запуску сборщика.",
    highlightSelector: "#confirm",
    mapTarget: null,
  };
}
