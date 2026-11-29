import { DAYS } from "./constants";
import { entryBackupError, restoreEntryBackup, unsafeBackupProperty } from "./entryBackup";

export const PASTE_LIMIT_BYTES = 50 * 1024 * 1024;
const FORMAT = "0vertrained.training";
const keys = {
  array: ["supplements", "savedFoods", "dietaryRestrictions"],
  object: ["goals", "setup", "trainingCues", "programBuilder", "coachPreferences", "macroTargets", "coachingSystem", "coachingPhase", "periodization", "physiqueOS"],
  string: ["theme", "weightUnit", "startDate", "hrvSource"],
};
const portable = new Set(Object.values(keys).flat());
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

function portableSettings(settings) {
  return Object.fromEntries(Object.entries(settings || {}).filter(([key]) => portable.has(key)));
}

export function createTrainingBackup({ entries, program, settings, complete, now = new Date() }) {
  return { format: FORMAT, version: 1, exportedAt: now.toISOString(), completeHistory: complete,
    entries: portableEntries(entries), program, preferences: portableSettings(settings) };
}

// A backup can move workouts between accounts. Receipts describe actions
// taken in the original account and must never be imported as new logs.
function portableEntries(entries) {
  let result = entries;
  for (const [day, record] of Object.entries(entries)) {
    if (!Object.hasOwn(record, "workoutLoggedAt")) continue;
    if (result === entries) result = { ...entries };
    result[day] = { ...record };
    delete result[day].workoutLoggedAt;
  }
  return result;
}

function validLifts(lifts) {
  return Array.isArray(lifts) && lifts.every(lift => record(lift) && typeof lift.name === "string" && lift.name.trim() &&
    Number.isInteger(Number(lift.sets)) && Number(lift.sets) > 0 && Number(lift.sets) <= 100);
}

function validDay(day) {
  return record(day) && validLifts(day.lifting) && (day.cardio == null || record(day.cardio)) &&
    (day.sessions == null || (Array.isArray(day.sessions) && day.sessions.every(s => record(s) &&
      typeof s.id === "string" && (s.lifting == null || validLifts(s.lifting)) && (s.cardio == null || record(s.cardio)))));
}

export function readTrainingBackup(raw) {
  if (!record(raw)) return { error: "Choose a 0vertrained JSON backup." };
  if (!Object.hasOwn(raw, "format") && !Object.hasOwn(raw, "version")) {
    const error = entryBackupError(raw);
    return error ? { error } : { legacy: true, entries: portableEntries(restoreEntryBackup(raw)), preferences: {}, program: null };
  }
  if (raw.format !== FORMAT || raw.version !== 1) return { error: "This backup format or version is unsupported." };
  const { entries, program, preferences } = raw;
  const error = unsafeBackupProperty(raw) || entryBackupError(entries, { allowEmpty: true, maxDays: 36600 });
  if (error) return { error };
  if (!record(program) || !DAYS.every(day => validDay(program[day]))) return { error: "This backup contains an invalid weekly program." };
  if (!record(preferences) || Object.entries(preferences).some(([key, value]) => !portable.has(key) ||
    (value != null && (keys.array.includes(key) ? !Array.isArray(value) : keys.object.includes(key) ? !record(value) : typeof value !== "string")) ||
    (key === "weightUnit" && !["lb", "kg"].includes(value)))) return { error: "This backup contains invalid preferences." };
  return { legacy: false, entries: portableEntries(restoreEntryBackup(entries)), program, preferences, partial: raw.completeHistory === false };
}
