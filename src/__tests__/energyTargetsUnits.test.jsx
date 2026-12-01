import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EnergyIntelligence } from "../EnergyIntelligence";
import { buildDriftCheck, GOAL_RATES, goalRateLabel } from "../adaptiveTDEE";
import { getTodayKey } from "../constants";

// Four weeks of confirmed food logs ending today, losing a pound a week.
function fourWeeks() {
  const data = {};
  const today = new Date(getTodayKey() + "T12:00:00");
  for (let i = 0; i < 28; i++) {
    const day = new Date(today);
    day.setDate(day.getDate() - 27 + i);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    data[key] = {
      body: { weight: String(185 - i / 7) },
      nutrition: { calories: "2500", foodLogConfirmation: { calories: 2500, confirmedOn: key } },
    };
  }
  return data;
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Fuel targets in the athlete's weight unit", () => {
  it("labels goal rates and drift in kilograms", () => {
    expect(GOAL_RATES.map((goal) => goalRateLabel(goal, "kg"))).toEqual([
      "Cut fast · −0.45 kg a week", "Cut · −0.23 kg a week", "Maintain", "Lean bulk · +0.11 kg a week", "Bulk · +0.23 kg a week",
    ]);
    expect(goalRateLabel(GOAL_RATES[0])).toBe("Cut fast · −1 lb a week");
    expect(buildDriftCheck(-0.5, 0.2, "kg").note).toMatch(/^Trending 0\.32 kg a week heavier than goal/);
    expect(buildDriftCheck(-0.5, 0.2).note).toMatch(/^Trending 0\.7 lb a week heavier than goal/);
  });

  it("shows the trend, goals and protein anchor in kilograms", () => {
    render(<EnergyIntelligence data={fourWeeks()} settings={{ weightUnit: "kg" }} />);
    expect(screen.getByTestId("method-tdee").textContent).toMatch(/changed by −?-?\d+(\.\d)?\skg over 27 days/);
    expect(screen.queryByText(/\blb\b/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Bulk · +0.23 kg a week" }));
    expect(screen.getByText("2.2 g per kg of trend weight")).toBeTruthy();
    expect(screen.getByText(/kg a week lighter than goal/)).toBeTruthy();
  });

  it("keeps pounds for a pound lifter", () => {
    render(<EnergyIntelligence data={fourWeeks()} settings={{}} />);
    expect(screen.getByTestId("method-tdee").textContent).toMatch(/-?\d+(\.\d)?\slb over 27 days/);
    fireEvent.click(screen.getByRole("radio", { name: "Bulk · +0.5 lb a week" }));
    expect(screen.getByText("1 g per lb of trend weight")).toBeTruthy();
  });
});
