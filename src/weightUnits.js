// Workouts, PRs and progression share pounds as their storage unit. Convert
// only at input, presentation and physical plate-selection boundaries.
const KG_PER_POUND = 0.45359237;
export const weightUnit = settings => settings?.weightUnit === "kg" ? "kg" : "lb";
export const weightField = prop => prop === "weight" || prop === "assistance";

function numericWeight(value) {
  if (value == null || String(value).trim() === "") return null;
  const weight = Number(value);
  return Number.isFinite(weight) ? weight : null;
}

export function toDisplayWeight(pounds, unit = "lb") {
  const value = numericWeight(pounds);
  if (value === null) return "";
  return Math.round((unit === "kg" ? value * KG_PER_POUND : value) * 100) / 100;
}

export function toStoredWeight(displayWeight, unit = "lb") {
  const value = numericWeight(displayWeight);
  if (value === null) return "";
  return unit === "kg" ? Math.round(value / KG_PER_POUND * 1e6) / 1e6 : value;
}

export const formatWeight = (pounds, unit = "lb") => `${toDisplayWeight(pounds, unit)}\u00a0${unit}`;

// A 5 lb step corresponds to a standard 2.5 kg gym increment.
export const displayWeightIncrement = (pounds, unit = "lb") => unit === "kg" ? pounds / 2 : pounds;

export function weightText(text, unit = "lb") {
  return unit === "kg" && typeof text === "string"
    ? text.replace(/(\d+(?:\.\d+)?)\s*lb\b/g, (_, pounds) => formatWeight(pounds, unit)) : text;
}
