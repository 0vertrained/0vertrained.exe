// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionComplete } from "../SessionComplete";
import { DayDetail, daySummary } from "../ProgressHistory";
import { WeightTrendFigure } from "../WeightTrendFigure";
import { LiftIntelligenceSection } from "../LiftIntelligenceSection";
import { toStoredWeight } from "../weightUnits";

afterEach(cleanup);

const days = Object.fromEntries(Array.from({ length: 5 }, (_, i) => ["2026-10-0" + (i + 1), {
  workout: { exercises: { Bench: { sets: [{ done: true, weight: "100", reps: "6" }] } } },
  body: { weight: "200" },
}]));

it("displays the set, PR, delta and tonnage from a pounds-based workout in kilograms", () => {
  const { container } = render(<SessionComplete unit="kg" boxScore={{
    prs: [{ name: "Bench", e1rm: 120, priorBest: 110, set: { weight: 100, reps: 6 } }],
    tonnage: 600, tonnageCompare: { priorDate: "2026-10-01", priorTonnage: 500 },
  }} />);
  const text = container.textContent.replaceAll("\u00a0", " ");
  for (const metric of ["54.43 kg", "45.36 kg × 6", "Up 4.54 kg from 49.9 kg", "272 kg", "227 kg"]) expect(text).toContain(metric);
  expect(text).not.toMatch(/\blb\b/);
});

it("converts historical sets and body measurements from an old log without modifying it", () => {
  const { container } = render(<DayDetail data={days} dateKey="2026-10-01" unit="kg" />);
  expect(daySummary(days["2026-10-01"], "kg")).toContain("90.72\u00a0kg");
  expect(container.textContent.replaceAll("\u00a0", " ")).toContain("45.36 kg × 6");
  expect(container.textContent).toContain("90.72");
  expect(days["2026-10-01"].body.weight).toBe("200");
});

it("converts accessible charts and writes a kilogram weigh-in back as pounds", () => {
  const save = vi.fn();
  render(<><WeightTrendFigure data={days} unit="kg" onSaveWeight={save} /><LiftIntelligenceSection data={days} unit="kg" /></>);
  expect(screen.getByRole("img", { name: /bodyweight.*90.72 to 90.72 kilograms/ })).toBeTruthy();
  expect(screen.getByRole("img", { name: /Bench estimated one-rep max.*kilograms/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add a weigh-in" }));
  fireEvent.change(screen.getByLabelText("Today’s weight (kg)"), { target: { value: "72.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(save).toHaveBeenCalledExactlyOnceWith(toStoredWeight(72.5, "kg"));
});
