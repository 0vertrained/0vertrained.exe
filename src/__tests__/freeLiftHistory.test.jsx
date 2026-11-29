import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DayDetail, daySummary } from "../ProgressHistory";

afterEach(cleanup);

it("shows confirmed movements and metric loads in day history alongside a separate planned lift", () => {
  const date = "2026-11-28";
  const day = { workout: { exercises: { Squat: { sets: [{ done: true, weight: "225", reps: "5" }] } }, freeLifts: {
    free1: { id: "free1", title: "Free lifting", startedAt: date + "T10:00:00Z", finished: true,
      durationSeconds: 1800, averageHeartRate: 115, activeEnergy: 152, sets: [
        { name: "Barbell Bench Press", movementID: "barbell-bench-press", trackingMode: "loaded_reps", values: { weight: 220.462262, reps: 8 } },
        { name: "Farmer Carry", movementID: "farmer-carry", trackingMode: "carry", values: { weight: 44.092452, distance: 25 } },
      ] },
    undone: { id: "undone", title: "Undone lift", sets: [] },
  } } };
  render(<DayDetail dateKey={date} data={{ [date]: day }} unit="kg" />);
  expect(daySummary(day)).toContain("3 sets");
  const section = within(screen.getByRole("region", { name: "Free lifting" }));
  expect(section.getByText("2 sets")).toBeTruthy();
  expect(section.getByText("100 kg × 8")).toBeTruthy();
  expect(section.getByText("25 m · 20 kg")).toBeTruthy();
  expect(section.getByText(/30 min · 115 bpm avg · 152 kcal/)).toBeTruthy();
  expect(screen.queryByText("Undone lift")).toBeNull();
  expect(screen.queryByText(/Nothing was logged/)).toBeNull();
});
