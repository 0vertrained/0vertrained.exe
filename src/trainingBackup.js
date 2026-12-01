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

// The program editor has saved exercises without a name or with no sets, and
// the backup carries them. Restore what can be read: leave out an exercise
// with no name and bring each set count into 1 to 100.
function repairLifts(lifts, fixes) {
  if (!Array.isArray(lifts) || !lifts.every(record)) return null;
  const kept = [];
  for (const lift of lifts) {
    if (typeof lift.name !== "string" || !lift.name.trim()) { fixes.unnamed++; continue; }
    const sets = Number(lift.sets);
    if (Number.isInteger(sets) && sets > 0 && sets <= 100) { kept.push(lift); continue; }
    fixes.sets++;
    kept.push({ ...lift, sets: Number.isFinite(sets) ? Math.min(100, Math.max(1, Math.round(sets))) : 1 });
  }
  return kept;
}

function repairDay(day, fixes) {
  if (!record(day) || (day.cardio != null && !record(day.cardio))) return null;
  const lifting = repairLifts(day.lifting, fixes);
  if (!lifting) return null;
  if (day.sessions == null) return { ...day, lifting };
  if (!Array.isArray(day.sessions)) return null;
  const sessions = day.sessions.map(s => {
    if (!record(s) || typeof s.id !== "string" || (s.cardio != null && !record(s.cardio))) return null;
    if (s.lifting == null) return s;
    const sessionLifting = repairLifts(s.lifting, fixes);
    return sessionLifting && { ...s, lifting: sessionLifting };
  });
  return sessions.includes(null) ? null : { ...day, lifting, sessions };
}

// A program with anything else unreadable is left out, never the daily logs.
const PROGRAM_SKIPPED = "The weekly program in this file can’t be read, so your current program stays. Daily logs and preferences will be restored.";
function readProgram(program) {
  if (!record(program)) return { program: null, notice: PROGRAM_SKIPPED };
  const fixes = { unnamed: 0, sets: 0 };
  const days = {};
  for (const name of DAYS) {
    days[name] = repairDay(program[name], fixes);
    if (!days[name]) return { program: null, notice: PROGRAM_SKIPPED };
  }
  if (!fixes.unnamed && !fixes.sets) return { program, notice: null };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const notes = [];
  if (fixes.unnamed) notes.push(`${plural(fixes.unnamed, "exercise", "exercises")} without a name will be left out of the program.`);
  if (fixes.sets) notes.push(`Set counts on ${plural(fixes.sets, "exercise", "exercises")} will be corrected to between 1 and 100.`);
  return { program: { ...program, ...days }, notice: notes.join(" ") };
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
  if (!record(preferences) || Object.entries(preferences).some(([key, value]) => !portable.has(key) ||
    (value != null && (keys.array.includes(key) ? !Array.isArray(value) : keys.object.includes(key) ? !record(value) : typeof value !== "string")) ||
    (key === "weightUnit" && !["lb", "kg"].includes(value)))) return { error: "This backup contains invalid preferences." };
  const restored = readProgram(program);
  return { legacy: false, entries: portableEntries(restoreEntryBackup(entries)), program: restored.program, programNotice: restored.notice,
    preferences, partial: raw.completeHistory === false };
}
