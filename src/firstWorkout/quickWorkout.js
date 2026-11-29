import { addToDay } from "../addedExercises";
import { defaultDay } from "../constants";
import { cardioLabel } from "../cardioLog";
import { loggedLiftEntries, matchesLiftName } from "../freeLiftHistory";
import { validDateKey } from "../plans/hybridAlignmentDates";
import { exercisePrescription } from "../programExerciseLibrary";
import { formatDuration, parseRunTime } from "../runPaces";
import { toStoredWeight } from "../weightUnits";
import { isCompletedSet, performedExerciseName, resolveTrackingMode, TRACKING_MODES, validateSet } from "../workoutLogging";

export const ACTIVITIES = ["run", "walk", "bike", "hike", "row", "swim", "stairs", "elliptical", "ski", "cross", "cardio"];

export function liftMode(name, bodyweight) {
  const mode = resolveTrackingMode(exercisePrescription(name) || { name });
  return bodyweight && mode === TRACKING_MODES.LOADED_REPS ? TRACKING_MODES.BODYWEIGHT_REPS : mode;
}

export function recentQuickSet(entries, query, date) {
  const needle = query.trim();
  for (const key of Object.keys(entries).filter(day => day <= date).sort().reverse()) {
    let latest;
    for (const [slot, entry] of loggedLiftEntries(entries[key]?.workout)) {
      const name = performedExerciseName(slot, entry);
      if (needle && !matchesLiftName(name, entry, needle)) continue;
      const mode = entry?.trackingMode || liftMode(name, false);
      for (const set of entry?.sets || []) {
        if (set?.type === "warmup" || !isCompletedSet(set, { name, trackingMode: mode })) continue;
        if (!latest || (set.completedAt || "") >= (latest.set.completedAt || "")) latest = { date: key, name, mode, set };
      }
    }
    if (latest) return latest;
  }
  return null;
}

const numeric = value => String(value ?? "").trim() !== "" && Number.isFinite(Number(value));

export function prepareQuickLog(draft, { id, completedAt, todayKey, unit }) {
  if (!validDateKey(draft.date) || draft.date > todayKey) throw Error("Choose today or an earlier workout date.");
  if (draft.kind === "cardio") {
    if (!ACTIVITIES.includes(draft.activity)) throw Error("Choose an activity.");
    const miles = String(draft.miles || "").trim();
    const minutes = String(draft.minutes || "").trim();
    if (miles && (!numeric(miles) || Number(miles) <= 0)) throw Error("Enter a distance greater than zero, or leave it blank.");
    const time = minutes ? formatDuration(Number(minutes) * 60) : "";
    if (minutes && (!numeric(minutes) || Number(minutes) <= 0 || !parseRunTime(time))) throw Error("Enter a duration greater than zero, or leave it blank.");
    if (!time && !miles) throw Error("Enter a duration or distance to save your workout.");
    return { id, kind: "cardio", date: draft.date, block: {
      quickLogID: id, unplanned: true, modality: draft.activity, type: cardioLabel({ modality: draft.activity }), time, miles,
    } };
  }
  const typed = String(draft.name || "").trim();
  if (!typed || typed.length > 60 || typed in Object.prototype) throw Error("Enter an exercise name (up to 60 characters).");
  const name = exercisePrescription(typed)?.name || typed;
  const mode = liftMode(name, draft.bodyweight);
  const isHold = mode === TRACKING_MODES.TIMED_HOLD;
  const isCarry = mode === TRACKING_MODES.CARRY;
  const isAssisted = mode === TRACKING_MODES.ASSISTED_REPS;
  const reps = String(draft.reps || "").trim();
  if (!isHold && !isCarry && (!Number.isInteger(Number(reps)) || Number(reps) < 1)) throw Error("Enter a positive whole number of reps.");
  const weight = String(draft.weight || "").trim();
  if (weight && (!numeric(weight) || Number(weight) < 0)) throw Error("Enter a valid load.");
  const set = { quickLogID: id, done: true, completedAt, weight: "", reps: "" };
  const pounds = draft.storedWeight ?? toStoredWeight(weight, unit);
  if (isAssisted) set.assistance = String(pounds || 0);
  else set.weight = String(pounds);
  if (isHold) set.duration = String(draft.seconds || "").trim();
  else if (isCarry) set.distance = String(draft.yards || "").trim();
  else set.reps = reps;
  const validation = validateSet(set, { name, trackingMode: mode });
  if (!validation.valid) throw Error(validation.message);
  return { id, kind: "lift", date: draft.date, name, mode, set };
}

function matchesSavedFields(current, expected) {
  return current && Object.entries(expected).every(([key, value]) =>
    key === "completedAt" || current[key] === value);
}

function mergeLift(workout, log, previous) {
  const exercises = workout.exercises || {};
  const names = Object.keys(exercises);
  // A substituted exercise lives in the original slot but belongs to the
  // movement performed. Resolve that slot before appending another real set.
  const sameName = value => String(value).toLowerCase() === log.name.toLowerCase();
  const slot = names.find(name => sameName(exercises[name]?.performedName || name)) || log.name;
  const entry = exercises[slot] || {};
  if (entry.performedName && !sameName(entry.performedName)) throw Error("This exercise was swapped in the day’s workout. Edit that session on Today.");
  if (entry.trackingMode && entry.trackingMode !== log.mode) throw Error("Use the tracking mode already logged for this exercise.");
  const sets = [...(entry.sets || [])];
  const found = sets.findIndex(set => set?.quickLogID === log.id);
  if (found >= 0 && matchesSavedFields(sets[found], log.set)) return workout;
  if ((previous || found >= 0) && (!previous || !matchesSavedFields(sets[found], previous.set))) {
    throw Error("That set has changed. Reopen the workout to see the latest log.");
  }
  // Blank planned slots can be filled. Preserve unfinished sets that already
  // hold a load, reps, an RIR or other input from the phone or Watch.
  const open = sets.findIndex(set => !set || (!set.done && Object.entries(set).every(([key, value]) =>
    key === "done" || value === "" || value == null)));
  const index = found >= 0 ? found : open >= 0 ? open : sets.length;
  sets[index] = { ...sets[index], ...log.set, completedAt: sets[index]?.completedAt || log.set.completedAt };
  let added = workout.added || [];
  const target = log.set.reps || log.set.duration || log.set.distance;
  if (!added.some(item => item.name === slot)) {
    const expanded = addToDay(workout, { name: slot, sets: index + 1, reps: target, trackingMode: log.mode });
    if (!Object.hasOwn(exercises, slot) && expanded.length === added.length) throw Error("This day is full. Choose an existing exercise from Today.");
    added = expanded;
  }
  added = added.map(item => item.name === slot ? { ...item, sets: Math.max(Number(item.sets) || 1, index + 1) } : item);
  return { ...workout, added, exercises: { ...exercises, [slot]: { ...entry, skipped: undefined, trackingMode: log.mode, sets } } };
}

function mergeCardio(workout, log, previous) {
  const plain = workout.cardio || {};
  const sessions = workout.cardioSessions || {};
  const key = "quick-" + log.id;
  const ownPlain = plain.quickLogID === log.id;
  const existing = ownPlain ? plain : sessions[key];
  if (matchesSavedFields(existing, log.block)) return workout;
  if ((previous || existing) && (!previous || !matchesSavedFields(existing, previous.block))) {
    throw Error("That cardio log has changed. Reopen the workout to see the latest log.");
  }
  // An imported, active or partially filled block belongs to the athlete even
  // when its distance and duration have not arrived yet.
  const occupied = Object.values(plain).some(value => Array.isArray(value) ? value.length > 0 : Boolean(value));
  if (ownPlain || (!occupied && !sessions[key])) return { ...workout, cardio: { ...plain, ...log.block } };
  return { ...workout, cardioSessions: { ...sessions, [key]: { ...sessions[key], ...log.block } } };
}

export function mergeQuickLog(day, log, previous = null) {
  const current = day || defaultDay();
  const workout = current.workout || {};
  const updated = log.kind === "cardio" ? mergeCardio(workout, log, previous) : mergeLift(workout, log, previous);
  return updated === workout ? current : { ...current, workout: updated };
}
