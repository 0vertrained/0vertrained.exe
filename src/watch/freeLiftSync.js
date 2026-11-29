import { freeLiftMovement, freeLiftMovements, freeLiftWorkouts } from "./freeLiftCatalog";
import { freeLiftSessions } from "../freeLiftHistory";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const stamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const bounds = { weight: 2000, assistance: 2000, reps: 1000, duration: 86400, distance: 100000 };
const fields = {
  loaded_reps: ["reps", "weight"], assisted_reps: ["reps", "assistance"],
  bodyweight_reps: ["reps", "weight"], timed_hold: ["duration", "weight"], carry: ["distance", "weight"],
};

function valuesFor(mode, input, fromHistory = false) {
  if (!input || !fields[mode] || (!fromHistory && Object.keys(input).some(key => !fields[mode].includes(key)))) return null;
  const values = {};
  for (const field of fields[mode]) {
    const raw = input[field];
    if (raw == null || raw === "") continue;
    const n = fromHistory ? Number(raw) : raw;
    if (!Number.isFinite(n) || n < 0 || n > bounds[field] || (field === "reps" && !Number.isInteger(n))) return null;
    values[field] = n;
  }
  if (!values[fields[mode][0]] || (mode === "loaded_reps" && !values.weight) ||
      (mode === "assisted_reps" && values.assistance == null)) return null;
  return values;
}

// Validate the entire snapshot before acknowledging it or replacing a prior revision.
export function freeLiftRecord(event) {
  if (event.v !== 1 || !uuid.test(event.workoutID) || !Number.isSafeInteger(event.revision) || event.revision < 1 ||
      !stamp(event.startedAt) || !stamp(event.at) || typeof event.finished !== "boolean" ||
      (event.finished && !stamp(event.endedAt)) || !Array.isArray(event.sets) || event.sets.length > 120) return null;
  const sets = [];
  const ids = new Set();
  const aliases = {};
  for (const set of event.sets) {
    const movement = freeLiftMovement(set?.movementID);
    if (!movement || !uuid.test(set.id) || ids.has(set.id) || !stamp(set.at)) return null;
    const values = valuesFor(movement.trackingMode, set.values);
    if (!values) return null;
    ids.add(set.id);
    if (movement.aliases.length && !aliases[movement.id]) {
      aliases[movement.id] = movement.aliases.filter(alias => byName.get(nameKey(alias)) === movement);
    }
    sets.push({ id: set.id, movementID: movement.id, name: movement.name, trackingMode: movement.trackingMode, at: set.at, values });
  }
  const template = freeLiftWorkouts.find(w => w.id === event.templateID);
  const record = { id: event.workoutID, revision: event.revision, startedAt: event.startedAt, updatedAt: event.at,
    finished: event.finished, title: template?.name || "Free lifting", sets };
  if (Object.keys(aliases).length) record.aliases = aliases;
  if (template) record.templateID = template.id;
  if (event.finished) {
    record.endedAt = event.endedAt;
    for (const field of ["durationSeconds", "averageHeartRate", "activeEnergy"]) {
      if (Number.isFinite(event[field]) && event[field] > 0) record[field] = event[field];
    }
  }
  return record;
}

const nameKey = value => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const byName = new Map();
for (const move of freeLiftMovements) {
  for (const alias of move.aliases) {
    const key = nameKey(alias);
    byName.set(key, byName.has(key) && byName.get(key) !== move ? null : move);
  }
}
for (const move of freeLiftMovements) byName.set(nameKey(move.name), move);

// Seed the watch once per week envelope. Only confirmed performances are useful as defaults.
export function freeLiftHints(data, todayKey) {
  const latest = new Map();
  const remember = (movement, values, at) => {
    if (!movement || !values || !stamp(at)) return;
    const previous = latest.get(movement.id);
    if (!previous || Date.parse(at) >= Date.parse(previous.at)) latest.set(movement.id, { at, values });
  };
  const dates = Object.keys(data).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= todayKey && Number.isFinite(Date.parse(day + "T00:00:00"))).sort().reverse().slice(0, 120);
  for (const day of dates) {
    const workout = data[day]?.workout;
    for (const [name, entry] of Object.entries(workout?.exercises || {})) {
      const movement = byName.get(nameKey(String(entry?.performedName || name)));
      if (!movement) continue;
      for (const set of entry?.sets || []) {
        if (!set?.done) continue;
        const source = movement.trackingMode === "carry" && Number(set.distance) > 0
          ? { ...set, distance: Number((Number(set.distance) * 0.9144).toFixed(4)) } : set;
        const at = stamp(set.completedAt) ? set.completedAt : new Date(day + "T00:00:00").toISOString();
        remember(movement, valuesFor(movement.trackingMode, source, true), at);
      }
    }
    for (const session of freeLiftSessions(workout)) {
      for (const set of session.sets) {
        const movement = freeLiftMovement(set?.movementID);
        remember(movement, valuesFor(movement?.trackingMode, set?.values), set?.at);
      }
    }
  }
  const recent = [...latest].sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, 64);
  if (!recent.length) return {};
  return { freeLiftLastValues: Object.fromEntries(recent.map(([id, item]) => [id, item.values])),
    freeLiftLastAt: Object.fromEntries(recent.map(([id, item]) => [id, item.at])) };
}
