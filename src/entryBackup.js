import { defaultDay } from "./constants";
import { restoreExerciseNames } from "./entryPath";
import { validDateKey } from "./plans/hybridAlignmentDates";

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const optionalRecord = value => value == null || isRecord(value);
const optionalRows = value => value == null || (Array.isArray(value) && value.every(isRecord));

function validFreeLifts(sessions) {
  if (sessions == null) return true;
  return isRecord(sessions) && Object.values(sessions).every(session => isRecord(session) &&
    typeof session.id === "string" && typeof session.title === "string" && typeof session.startedAt === "string" &&
    Array.isArray(session.sets) && session.sets.every(set => isRecord(set) && typeof set.name === "string" &&
      typeof set.movementID === "string" && isRecord(set.values) && Object.values(set.values).every(Number.isFinite)) &&
    (session.aliases == null || (isRecord(session.aliases) && Object.values(session.aliases).every(list =>
      Array.isArray(list) && list.every(alias => typeof alias === "string")))));
}

export function entryBackupError(value, { allowEmpty = false, maxDays = 3000 } = {}) {
  if (!isRecord(value)) return "Expected a backup keyed by date.";
  const days = Object.entries(value);
  if (!allowEmpty && !days.length) return "The backup contains no days.";
  if (days.length > maxDays) return `Import too large (max ${maxDays} days).`;
  for (const [date, day] of days) {
    if (!validDateKey(date) || !isRecord(day)) return "Each backup entry must be a day object with a valid date.";
    const { workout, body, nutrition } = day;
    if (![workout, body, nutrition, day.activity, day.intelligence, day.supplements].every(optionalRecord) ||
        !validFreeLifts(workout?.freeLifts) || !optionalRecord(workout?.cardio) || !optionalRecord(workout?.exercises) ||
        !Object.values(workout?.exercises || {}).every(ex => isRecord(ex) && (ex.sets == null ||
          (Array.isArray(ex.sets) && ex.sets.every(optionalRecord)))) ||
        !optionalRows(nutrition?.meals)) return `Invalid daily log on ${date}. Check the backup before importing.`;
  }
  return unsafeBackupProperty(value);
}

export function unsafeBackupProperty(value) {
  const stack = [[value, 0]];
  while (stack.length) {
    const [record, depth] = stack.pop();
    if (depth > 128) return "The backup contains an excessively nested entry.";
    for (const [key, field] of Object.entries(record)) {
      if (key === "__proto__" || key === "prototype" || key === "constructor") return "Unsupported property in the backup.";
      if (field !== null && typeof field === "object") stack.push([field, depth + 1]);
    }
  }
  return null;
}

// JSON represents empty array slots as null. Preserve their set index while
// giving log screens an explicit unfinished set to read.
export function restoreEntryBackup(value) {
  let restored = value;
  for (const [date, day] of Object.entries(value)) {
    const original = day?.workout?.exercises;
    const exercises = restoreExerciseNames(original);
    let updated = exercises;
    for (const [name, exercise] of Object.entries(exercises || {})) {
      if (!Array.isArray(exercise?.sets) || !exercise.sets.includes(null)) continue;
      if (updated === exercises) updated = { ...exercises };
      updated[name] = { ...exercise, sets: Array.from(exercise.sets, set => set ?? { done: false }) };
    }
    if (updated !== original) {
      if (restored === value) restored = { ...value };
      restored[date] = { ...day, workout: { ...day.workout, exercises: updated } };
    }
  }
  return restored;
}

// Complete the read shape for older/imported days. Keep the original backup
// payload available for transfer and leave existing logs and extra fields intact.
function withDayDefaults(value, defaults) {
  if (Array.isArray(defaults)) return Array.isArray(value) ? value : defaults;
  if (!isRecord(defaults)) return value === undefined ? defaults : value;
  if (!isRecord(value)) return defaults;
  let result = value;
  for (const [key, fallback] of Object.entries(defaults)) {
    const field = withDayDefaults(value[key], fallback);
    if (field === value[key]) continue;
    if (result === value) result = { ...value };
    result[key] = field;
  }
  return result;
}

export function hydrateEntryDays(entries) {
  const restored = restoreEntryBackup(entries);
  let days = restored;
  for (const [date, entry] of Object.entries(restored)) {
    const day = withDayDefaults(entry, defaultDay());
    if (day === entry) continue;
    if (days === restored) days = { ...restored };
    days[date] = day;
  }
  return days;
}

function csvCell(value) {
  if (value == null || typeof value === "object") return "";
  let text = String(value);
  // Spreadsheet text can begin with an expression even inside CSV quotes.
  if (typeof value === "string" && /^[=+@-]/.test(text.trimStart()) && !/^[+-]?\d+(?:\.\d+)?$/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function entryStatsCsv(history) {
  const rows = [["Date","Weight","Calories","Protein","Carbs","Fats","Water","Sleep","Energy","Soreness","Miles","Workout Done"]];
  for (const date of Object.keys(history).sort()) {
    const { body, nutrition, workout } = history[date] || {};
    rows.push([date, body?.weight, nutrition?.calories, nutrition?.protein, nutrition?.carbs,
      nutrition?.fats, nutrition?.water, body?.sleep, body?.energy, body?.soreness,
      workout?.cardio?.miles, workout?.completed ? "Yes" : "No"]);
  }
  return rows.map(row => row.map(csvCell).join(",")).join("\r\n");
}
