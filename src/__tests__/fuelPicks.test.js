// src/__tests__/fuelPicks.test.js
// The gap Fuel leads with, the foods that close it, and where they leave you.
import { describe, expect, it } from "vitest";
import { fuelPicks, leadingGap, leftAfter } from "../fuelPicks";
import { buildNutritionRecommendation } from "../nutritionCoach";
import { computeStillNeeded } from "../fuelNeeds";

const goals = { calories: 3400, protein: 180, carbs: 380, fats: 95, water: 128 };
const nutrition = { calories: "1870", protein: "122" };
const needs = computeStillNeeded(nutrition, goals);
const { quickAdds } = buildNutritionRecommendation({ nutrition, goals });

describe("leadingGap", () => {
  it("is protein, then calories, then water, then nothing", () => {
    expect(leadingGap(needs, nutrition, goals)).toEqual({ key: "protein", left: 58, now: 122, target: 180, unit: "g" });
    expect(leadingGap({ protein: 4, calories: 970, water: 60 }, {}, goals).key).toBe("calories");
    expect(leadingGap({ protein: 0, calories: 40, water: 60 }, {}, goals)).toMatchObject({ key: "water", unit: "oz" });
    expect(leadingGap({ protein: 0, calories: 0, water: 0 }, {}, goals)).toBeNull();
  });
});

describe("fuelPicks", () => {
  it("puts the food that closes most of the gap first", () => {
    expect(fuelPicks({ needs, quickAdds }).map((pick) => pick.name)[0]).toBe("Chicken + rice bowl");
  });

  it("knows the athlete's own foods, counts their servings and lists each once", () => {
    const picks = fuelPicks({ needs, quickAdds, saved: [{ name: "Turkey chili", protein: 28, calories: 260, qty: 2 }], recent: [{ name: "turkey chili", protein: 28, calories: 260 }] });
    expect(picks[0]).toMatchObject({ name: "Turkey chili", protein: 56, calories: 520, kind: "food" });
    expect(picks.filter((pick) => pick.name.toLowerCase() === "turkey chili")).toHaveLength(1);
  });

  it("follows calories once protein is in, and leaves out what goes far over", () => {
    const late = { protein: 0, calories: 300, water: 0 };
    const picks = fuelPicks({ needs: late, quickAdds: [{ id: "a", label: "Rice + honey", calories: 270, protein: 4 }, { id: "b", label: "Burrito", calories: 1100, protein: 45 }] });
    expect(picks.map((pick) => pick.name)).toEqual(["Rice + honey"]);
  });

  it("offers the next planned meal with the slot it is logged to", () => {
    const planned = { slot: "dinner", recipe: { id: "r1", name: "Protein Waffle Plate", macros: { calories: 758, protein: 58 } } };
    expect(fuelPicks({ needs, planned })[0]).toMatchObject({ kind: "plan", source: planned });
  });
});

describe("leftAfter", () => {
  const pick = (protein, calories) => ({ protein, calories });
  it("takes the chosen foods off the gap", () => {
    expect(leftAfter(needs, [pick(55, 560)])).toEqual({ protein: 3, calories: 970, says: "Protein is nearly closed, with 970 kcal to go." });
    expect(leftAfter(needs, [])).toMatchObject({ protein: 58, calories: 1530, says: "Still 58 g of protein and 1,530 kcal to go." });
  });
  it("says so when it goes over, and when it closes the day", () => {
    expect(leftAfter(needs, [pick(60, 1800)])).toMatchObject({ protein: 0, calories: -270, says: "That goes 270 kcal over." });
    expect(leftAfter(needs, [pick(60, 1500)]).says).toBe("That closes the day.");
    expect(leftAfter({ protein: 0, calories: 60 }).says).toBe("Protein and calories are in.");
  });
});
