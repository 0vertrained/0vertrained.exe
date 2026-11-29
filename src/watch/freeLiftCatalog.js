// Free-lift events carry a stable movement ID. Both clients resolve it from the
// same resource, including on a Watch that hasn't recently synced a plan.
import catalog from "../../ios/App/WatchApp/FreeLiftCatalog.json";

export const freeLiftMovements = catalog.movements;
export const freeLiftWorkouts = catalog.workouts.map(workout => ({
  ...workout, movementIDs: workout.steps.map(step => step.movementID),
}));

const byID = new Map(freeLiftMovements.map(movement => [movement.id, movement]));
export const freeLiftMovement = id => byID.get(id) || null;

const shortEquipment = new Map([["db", "dumbbell"], ["kb", "kettlebell"], ["bb", "barbell"]]);
const pluralTerms = new Set([
  "barbells", "dumbbells", "kettlebells", "cables", "machines", "bands", "squats", "rows", "curls", "raises",
  "deadlifts", "pullups", "pushups", "chinups", "pulldowns", "extensions", "lunges", "holds", "ups",
]);
function normalizedWord(word) {
  if (word === "presses") return "press";
  if (word === "carries") return "carry";
  return shortEquipment.get(word) || (pluralTerms.has(word) ? word.slice(0, -1) : word);
}
function normalized(text) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter(Boolean).map(normalizedWord).join(" ");
}

// Build the index only when an athlete actually searches the library.
let searchIndex;
export function searchFreeLiftMovements(query = "") {
  const terms = normalized(query).split(" ").filter(Boolean);
  if (!terms.length) return freeLiftMovements;
  searchIndex ??= freeLiftMovements.map(move => {
    const labels = [move.name, move.group, move.equipment, ...move.aliases];
    if (move.perSide) labels.push("unilateral per side");
    return normalized(labels.join(" "));
  });
  return freeLiftMovements.filter((_, index) => terms.every(term => searchIndex[index].includes(term)));
}
