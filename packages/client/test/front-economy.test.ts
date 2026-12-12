import { it, expect } from "vitest";
import { createFront, frontView, SECTOR } from "@cardboard/sim";
import type { Field } from "../src/front/field";
import { baseActions, report } from "../src/front/economy";

it("recommends an adjacent starter well before remote allied land and honors a manual choice", () => {
  for (const mode of ["open", "coop", "private"] as const) {
    const w = createFront(mode, mode === "coop" ? 6 : 2, 37);
    for (const g of w.generals) {
      const f = {
        areas: w.areas,
        n: w.n,
        v: frontView(w, g.id),
        inspect: g.home,
        roster: w.generals,
      } as unknown as Field;
      expect(report(f)).toContain("Освоить топливо");
      const d = w.areas[f.surveyTarget],
        base = w.areas[g.home];
      expect(Math.hypot(d.x - base.x, d.y - base.y)).toBe(SECTOR);
      expect(d.reserves).toBe(5);
      expect(baseActions(f)).toContain("Нужна биржа");
      if (mode === "private") {
        const empty = w.areas.find(
          (a) => !a.resource && a.owner < 0 && !a.star && Math.hypot(a.x - base.x, a.y - base.y) === SECTOR,
        );
        if (empty) {
          f.inspect = empty.id;
          expect(report(f)).toContain("Проложить тракт");
          expect(f.surveyTarget).toBe(empty.id);
        }
      }
    }
  }
});
