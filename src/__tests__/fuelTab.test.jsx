// Fuel, mounted: what is still needed leads, a log is confirmed with an Undo
// that takes exactly that log back, and the meal plan logs through the same
// totals.
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";
import { FuelTab } from "../FuelTab";
import { generateMealPlans, SLOTS, SLOT_LABELS } from "../mealPlan";

const GOALS = { calories: 3400, protein: 200, carbs: 380, fats: 95, water: 128 };

function setPath(object, keys, value) {
  if (!keys.length) return value;
  const [head, ...rest] = keys;
  return { ...(object || {}), [head]: setPath(object?.[head], rest, value) };
}

function mountFuel(nutrition = { calories: "1000", protein: "60", carbs: "100", fats: "30", water: "32" }, { dayMode = null, chosen = null } = {}) {
  const showToast = vi.fn();
  let latest = null;
  function Harness({ settings }) {
    const [day, setDay] = useState({ nutrition, ...(chosen && { intelligence: { physiqueOS: { mode: chosen } } }) });
    latest = day;
    const updateToday = (path, value) => setDay((prev) => setPath(prev, path.split("."), value));
    return (
      <ThemeProvider>
        <ShellProvider>
          <FuelTab settings={settings} todayData={day} updateToday={updateToday} showToast={showToast} todayKey="2026-11-27" loaded data={{}} dayMode={dayMode} />
        </ShellProvider>
      </ThemeProvider>
    );
  }
  const view = render(<Harness settings={{ goals: GOALS }} />);
  return {
    ui: within(view.container), showToast, day: () => latest,
    refreshSettings: settings => view.rerender(<Harness settings={settings} />),
  };
}

describe("Fuel", () => {
  it("leads with what is still needed, in numbers and in words", () => {
    const { ui } = mountFuel();
    expect(ui.getByText("Still needed today")).toBeTruthy();
    expect(ui.getByRole("img", { name: "Protein: 60 of 200 g" })).toBeTruthy();
    expect(ui.getByText(/^140\sg to go$/)).toBeTruthy();
    expect(ui.getByText(/^2,400\skcal to go$/)).toBeTruthy();
    expect(ui.getByRole("button", { name: "Log food" })).toBeTruthy();
  });

  it("asks for the protein Today asks for on a lighter day, and says why it is less", () => {
    const { ui } = mountFuel(undefined, { dayMode: "minimum" });
    expect(ui.getByRole("img", { name: "Protein: 60 of 180 g" })).toBeTruthy();
    expect(ui.getByText(/^120\sg to go\. Minimum day, down from 200\sg$/)).toBeTruthy();
    expect(ui.getByText(/^2,400\skcal to go$/)).toBeTruthy();
    // The meal plan is still built for the usual day.
    fireEvent.click(ui.getByRole("button", { name: /^Meal plan/ }));
    expect(ui.getByRole("img", { name: /^Protein: \d+ of 200 g$/ })).toBeTruthy();
  });

  it("lets the mode chosen for the day outrank the one Today suggested", () => {
    expect(mountFuel(undefined, { dayMode: "minimum", chosen: "full" }).ui.getByRole("img", { name: "Protein: 60 of 200 g" })).toBeTruthy();
  });

  it("logs the suggested add in one tap, confirms it, and Undo takes exactly that back", () => {
    const { ui, showToast, day } = mountFuel();
    const before = { ...day().nutrition };
    const card = ui.getByText("Next fuel action · closes the gap best").closest("section");
    fireEvent.click(within(card).getAllByRole("button", { name: /^Add / })[0]);
    const after = day().nutrition;
    expect(Number(after.calories)).toBeGreaterThan(Number(before.calories));
    expect(Number(after.protein)).toBeGreaterThan(Number(before.protein));
    const [message, options] = showToast.mock.calls.at(-1);
    expect(message).toMatch(/ added to today$/);
    expect(options.action).toBe("Undo");
    // Something else is logged before Undo is tapped: only the first log comes off.
    fireEvent.click(ui.getByRole("button", { name: "Add 16 ounces of water" }));
    act(() => options.onAction());
    const undone = day().nutrition;
    expect(undone.calories).toBe(before.calories);
    expect(undone.protein).toBe(before.protein);
    expect(undone.water).toBe(String(Number(before.water) + 16));
  });

  it("the meal plan logs a meal onto today's totals and unlogs it again", () => {
    const { ui, showToast, day } = mountFuel();
    fireEvent.click(ui.getByRole("button", { name: /^Meal plan/ }));
    expect(ui.getByText("Today’s meals")).toBeTruthy();
    const checks = ui.getAllByRole("button", { name: /, logged$/ });
    expect(checks.length).toBe(5);
    expect(checks[0].getAttribute("aria-pressed")).toBe("false");
    const before = Number(day().nutrition.calories);
    fireEvent.click(checks[0]);
    expect(Number(day().nutrition.calories)).toBeGreaterThan(before);
    expect(Object.values(day().nutrition.plannedMeals).filter(Boolean)).toHaveLength(1);
    expect(ui.getAllByRole("button", { name: /, logged$/ })[0].getAttribute("aria-pressed")).toBe("true");
    expect(showToast.mock.calls.at(-1)[1].action).toBe("Undo");
    fireEvent.click(ui.getAllByRole("button", { name: /, logged$/ })[0]);
    expect(Number(day().nutrition.calories)).toBe(before);
    expect(Object.values(day().nutrition.plannedMeals).filter(Boolean)).toHaveLength(0);
  });

  it("keeps each plan's snack linked to the food actually eaten, including Undo across plans", () => {
    const { ui, day, showToast } = mountFuel();
    const [one, two] = generateMealPlans(GOALS, []);
    const slot = SLOTS.find(key => one.meals[key].id !== two.meals[key].id);
    const toggle = plan => ui.getByRole("button", { name: `${plan.meals[slot].name}, ${SLOT_LABELS[slot]}, logged` });
    const choose = number => fireEvent.click(ui.getByRole("radio", { name: `Plan ${number}` }));
    fireEvent.click(ui.getByRole("button", { name: /^Meal plan/ }));
    const initial = Number(day().nutrition.calories);

    fireEvent.click(toggle(one));
    const undoFirst = showToast.mock.calls.at(-1)[1].onAction;
    const [first] = day().nutrition.meals;
    choose(2);
    expect(toggle(two).getAttribute("aria-pressed")).toBe("false");
    expect(ui.getByText("0 of 5 logged")).toBeTruthy();
    fireEvent.click(toggle(two));
    const second = day().nutrition.meals[1];
    expect(second.planId).toBe(two.meals[slot].id);
    expect(Number(day().nutrition.calories)).toBe(initial + first.calories + second.calories);

    fireEvent.click(toggle(two));
    expect(day().nutrition.meals).toEqual([first]);
    fireEvent.click(toggle(two));
    act(undoFirst);
    expect(toggle(two).getAttribute("aria-pressed")).toBe("true");
    expect(day().nutrition.meals.map(item => item.planId)).toEqual([second.planId]);
    expect(Number(day().nutrition.calories)).toBe(initial + second.calories);
    choose(1);
    expect(toggle(one).getAttribute("aria-pressed")).toBe("false");
  });

  it("swaps a suggested meal without removing its logged food or changing totals", () => {
    const { ui, day, refreshSettings } = mountFuel();
    fireEvent.click(ui.getByRole("button", { name: /^Meal plan/ }));
    fireEvent.click(ui.getAllByRole("button", { name: /, logged$/ })[0]);
    const eaten = day().nutrition;
    const old = eaten.meals[0];
    fireEvent.click(ui.getByRole("button", { name: `Swap ${old.name}` }));
    const chooser = ui.getByRole("region", { name: "Swap Breakfast" });
    const alternate = within(chooser).getAllByRole("button")[0];
    const name = alternate.querySelector(".t-bs").textContent;
    fireEvent.click(alternate);
    const checkbox = () => ui.getByRole("button", { name: `${name}, Breakfast, logged` });
    expect(checkbox().getAttribute("aria-pressed")).toBe("false");
    expect(day().nutrition).toEqual(eaten);
    refreshSettings({ goals: { ...GOALS, water: 100 }, dietaryRestrictions: [], theme: "light" });
    expect(checkbox().getAttribute("aria-pressed")).toBe("false");
  });

  it("refreshes recipes and targets in an open plan while preserving the food diary", () => {
    const { ui, day, refreshSettings } = mountFuel();
    fireEvent.click(ui.getByRole("button", { name: /^Meal plan/ }));
    const original = generateMealPlans(GOALS, [])[0];
    const slot = SLOTS.find(key => !original.meals[key].tags.includes("nut-free"));
    const recipe = original.meals[slot];
    fireEvent.click(ui.getByRole("button", { name: `${recipe.name}, ${SLOT_LABELS[slot]}, logged` }));
    const eaten = day().nutrition;
    const assertPlan = expected => {
      for (const key of SLOTS) {
        expect(ui.getByRole("button", { name: `${expected.meals[key].name}, ${SLOT_LABELS[key]}, logged` })).toBeTruthy();
      }
    };
    refreshSettings({ goals: GOALS, dietaryRestrictions: ["nut-free"] });
    const nutFree = generateMealPlans(GOALS, ["nut-free"])[0];
    assertPlan(nutFree);
    expect(ui.queryByRole("button", { name: `Recipe for ${recipe.name}` })).toBeNull();
    const changedGoals = { calories: 2500, protein: 130, carbs: 300, fats: 75, water: 100 };
    const updated = generateMealPlans(changedGoals, ["nut-free"])[0];
    expect(updated.meals).not.toEqual(nutFree.meals);
    refreshSettings({ goals: changedGoals, dietaryRestrictions: ["nut-free"] });
    assertPlan(updated);
    expect(day().nutrition).toEqual(eaten);
  });

  it("totals can be corrected by hand from Log food", () => {
    const { ui, day } = mountFuel();
    fireEvent.click(ui.getByRole("button", { name: "Log food" }));
    expect(ui.getByRole("searchbox", { name: "Search foods" })).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: /^Add by hand/ }));
    fireEvent.change(ui.getByRole("spinbutton", { name: "Protein (g)" }), { target: { value: "75" } });
    expect(day().nutrition.protein).toBe("75");
  });
});
