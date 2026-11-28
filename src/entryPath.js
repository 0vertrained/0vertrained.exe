// Simple paths keep the string form used by existing log writers. When a
// literal key contains a period, carry its segments intact all the way to disk.
export function entryFieldPath(...keys) {
  return keys.some(key => key.includes(".")) ? keys : keys.join(".");
}

export function entryPathKeys(path) {
  return Array.isArray(path) ? path : path.split(".");
}

// An immutable field edit used by the live log and its durable Watch journal.
export function setEntryPath(entry, path, value) {
  const [key, ...rest] = entryPathKeys(path);
  return { ...entry, [key]: rest.length ? setEntryPath(entry?.[key], rest, value) : value };
}

// Older writers split dotted lift names into nested objects. Treat recognized
// exercise fields as opaque, including structured prescriptions and set data.
const exerciseFields = new Set(["sets", "nextPrescription", "progressionDecision", "warmupSets",
  "performedName", "substitutionReason", "skipped", "pairNext", "watchSwapAt", "watchUndoneIDs", "watchPairAt"]);

function isExerciseLog(record) {
  return Array.isArray(record.sets) || Array.isArray(record.warmupSets) || Array.isArray(record.watchUndoneIDs) ||
    typeof record.pairNext === "boolean" || typeof record.skipped === "string" || typeof record.performedName === "string" ||
    typeof record.progressionDecision?.source === "string" || typeof record.progressionDecision?.kind === "string";
}

export function restoreExerciseNames(exercises) {
  let result = exercises;
  function recoverChildren(prefix, record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return record;
    let remaining = record;
    for (const [key, child] of Object.entries(record)) {
      if (exerciseFields.has(key) || !child || typeof child !== "object" || Array.isArray(child)) continue;
      const name = prefix + "." + key;
      const recovered = recoverChildren(name, child);
      // If a literal key also exists, keep both versions until the conflict
      // can be resolved. A repair never overwrites an athlete's other sets.
      const move = isExerciseLog(recovered) && !Object.hasOwn(result, name);
      if (!move && recovered === child) continue;
      if (remaining === record) remaining = { ...record };
      if (move) {
        if (result === exercises) result = { ...exercises };
        result[name] = recovered;
      }
      if (move || !Object.keys(recovered).length) delete remaining[key];
      else remaining[key] = recovered;
    }
    return remaining;
  }

  for (const [name, exercise] of Object.entries(exercises || {})) {
    const remaining = recoverChildren(name, exercise);
    if (exercise === remaining) continue;
    if (Object.keys(remaining).length) result[name] = remaining;
    else delete result[name];
  }
  return result;
}
