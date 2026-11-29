import { loggedLiftEntries, matchesLiftName } from "./freeLiftHistory";
import { performedExerciseName, resolveTrackingMode, TRACKING_MODES } from "./workoutLogging";

function confirmedLoadedSets(workout) {
  const rows = [];
  for (const [slot, entry] of loggedLiftEntries(workout)) {
    const name = performedExerciseName(slot, entry);
    const mode = resolveTrackingMode({ ...entry, name });
    if (mode !== TRACKING_MODES.LOADED_REPS && mode !== TRACKING_MODES.BODYWEIGHT_REPS) continue;
    for (const set of entry?.sets || []) {
      if (set?.done !== true || set.type === "warmup") continue;
      const weight = Number(set.weight);
      const reps = Number(set.reps);
      if (!Number.isFinite(weight) || weight <= 0 || !Number.isInteger(reps) || reps <= 0) continue;
      rows.push({ name, slot, sessionID: entry.freeLiftSessionID, mode, type: set.type || "straight", weight, reps, aliases: entry.freeLiftAliases });
    }
  }
  return rows;
}

function sameMovement(a, b) {
  return matchesLiftName(a.name, { freeLiftAliases: a.aliases }, b.name) ||
    matchesLiftName(b.name, { freeLiftAliases: b.aliases }, a.name);
}

// Rank actual sets. A tie goes to more reps, then the most recent date.
// Compare with the best equivalent set on the nearest earlier training day.
export function weeklyStrength(data, weekKeys) {
  const weekly = weekKeys.flatMap(date => confirmedLoadedSets(data[date]?.workout).map(set => ({ ...set, date })));
  const totalVolume = weekly.reduce((sum, set) => sum + set.weight * set.reps, 0);
  const ranked = weekly.sort((a, b) => b.weight - a.weight || b.reps - a.reps || b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  // Resolve known Watch aliases before ranking. A light Watch set can establish
  // that two heavier planned entries refer to the exact same movement.
  const catalogNames = new Map();
  for (const set of weekly) {
    if (set.aliases?.length) {
      for (const name of [set.name, ...set.aliases]) catalogNames.set(name.toLowerCase(), set);
    }
  }
  const bestSets = [];
  const seen = new Set();
  for (const set of ranked) {
    const catalog = catalogNames.get(set.name.toLowerCase());
    const key = (catalog?.name || set.name).toLowerCase();
    if (seen.has(key)) continue;
    bestSets.push({ ...set, aliases: catalog ? [catalog.name, ...catalog.aliases] : set.aliases });
    seen.add(key);
    if (bestSets.length === 3) break;
  }

  const missing = new Set(bestSets);
  for (const date of Object.keys(data).filter(key => key < weekKeys.at(-1)).sort().reverse()) {
    if (!missing.size) break;
    const candidates = [...missing].filter(best => date < best.date);
    if (!candidates.length) continue;
    const sets = confirmedLoadedSets(data[date]?.workout);
    for (const best of candidates) {
      const matches = sets.filter(set => sameMovement(set, best) && set.mode === best.mode &&
        set.type === best.type && Math.abs(set.weight - best.weight) < 0.00001);
      if (matches.length) {
        best.previous = { date, reps: Math.max(...matches.map(set => set.reps)) };
        missing.delete(best);
      }
    }
  }
  return { totalVolume, bestSets };
}
