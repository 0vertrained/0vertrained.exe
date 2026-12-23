// src/fuelPicks.js
// What to eat next, picked for what is left of the day: the athlete's own
// saved and recent foods, the next meal of the plan and the coach's quick
// adds, put in one order by how much of the gap each closes without going
// far over. Protein leads until it is in, and then calories.

const num = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const nameKey = (name) => String(name || "").trim().toLowerCase();

// A gap smaller than this isn't worth a food of its own.
const CLOSE_ENOUGH = { protein: 5, calories: 100, water: 8 };

/** The one gap to show: { key, left, target, now, unit }, or null once the day is fed. */
export function leadingGap(needs = {}, nutrition = {}, goals = {}) {
  const units = { protein: "g", calories: "kcal", water: "oz" };
  const key = ["protein", "calories", "water"].find((gap) => num(needs[gap]) > CLOSE_ENOUGH[gap]);
  return key ? { key, left: num(needs[key]), now: Math.round(num(nutrition[key])), target: Math.round(num(goals[key])), unit: units[key] } : null;
}

// How well a food fits: the share of the gap it closes, less what it spills
// over, with a nudge for food this athlete is known to eat.
function fit(pick, needs) {
  const lead = num(needs.protein) > CLOSE_ENOUGH.protein ? "protein" : "calories";
  const gap = Math.max(1, num(needs[lead]));
  const amount = pick[lead];
  const closes = Math.min(amount, gap) / gap;
  const spills = Math.max(0, amount - gap) / gap;
  const extra = Math.max(0, pick.calories - num(needs.calories)) / Math.max(300, num(needs.calories));
  return closes - spills * 0.5 - extra + (pick.kind === "quick" ? 0 : 0.05);
}

/**
 * @returns {Array<{ key, name, protein, calories, kind, source }>} best first.
 *   kind says how it is logged: "food" (saved or recent), "plan" (a planned
 *   meal, with its slot) or "quick"; source is the food as it was given.
 */
export function fuelPicks({ needs = {}, quickAdds = [], saved = [], recent = [], planned = null, limit = 4 } = {}) {
  const seen = new Set();
  const picks = [];
  const add = (kind, source, name, macros) => {
    const calories = Math.round(num(macros.calories));
    const protein = Math.round(num(macros.protein));
    if (!name || seen.has(nameKey(name)) || (!calories && !protein)) return;
    seen.add(nameKey(name));
    picks.push({ key: `${kind}:${nameKey(name)}`, name, protein, calories, kind, source });
  };
  const servings = (food) => ({ calories: num(food.calories) * (num(food.qty) || 1), protein: num(food.protein) * (num(food.qty) || 1) });
  for (const food of [...saved, ...recent]) add("food", food, food?.name, servings(food || {}));
  if (planned?.recipe) add("plan", planned, planned.recipe.name, planned.recipe.macros || {});
  for (const quick of quickAdds) add("quick", quick, quick?.label, quick || {});
  return picks.map((pick) => ({ pick, score: fit(pick, needs) })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score).slice(0, limit).map(({ pick }) => pick);
}

/**
 * What is left once the chosen foods are eaten, and that in a sentence.
 * Calories go below zero when they run over; protein stops at none left.
 */
export function leftAfter(needs = {}, chosen = []) {
  const eaten = (key) => chosen.reduce((sum, pick) => sum + pick[key], 0);
  const protein = Math.max(0, Math.round(num(needs.protein) - eaten("protein")));
  const calories = Math.round(num(needs.calories) - eaten("calories"));
  const kcal = (value) => `${Math.abs(value).toLocaleString("en-US")} kcal`;
  const says = calories < -CLOSE_ENOUGH.calories ? `That goes ${kcal(calories)} over.`
    : protein <= 0 && calories <= CLOSE_ENOUGH.calories ? (chosen.length ? "That closes the day." : "Protein and calories are in.")
    : protein <= 0 ? `Protein is closed, with ${kcal(calories)} to go.`
    : protein <= 10 ? (calories > 0 ? `Protein is nearly closed, with ${kcal(calories)} to go.` : "Protein is nearly closed, and calories are in.")
    : calories > 0 ? `Still ${protein} g of protein and ${kcal(calories)} to go.`
    : `Still ${protein} g of protein to go, and calories are in.`;
  return { protein, calories, says };
}
