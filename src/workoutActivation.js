import { hasCardioResult } from "./cardioLog";
import { freeLiftSessions } from "./freeLiftHistory";
import { exercisePrescription } from "./programExerciseLibrary";
import { isCompletedSet, performedExerciseName } from "./workoutLogging";

function timestamp(value) {
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// Keys exist only in memory while comparing two versions of the same workout.
// The only additional field written to the entry is the time of the first save.
const recentResults = new WeakMap();
const noResults = new Map();
function performedResults(workout) {
  if (!workout || typeof workout !== "object") return noResults;
  if (recentResults.has(workout)) return recentResults.get(workout);
  const results = new Map();
  for (const [slot, exercise] of Object.entries(workout?.exercises || {})) {
    if (!Array.isArray(exercise?.sets)) continue;
    const name = performedExerciseName(slot, exercise);
    const added = Array.isArray(workout.added) && workout.added.find(lift => lift?.name === name || lift?.name === slot);
    const mode = exercise.trackingMode || added?.trackingMode || exercisePrescription(name)?.trackingMode;
    exercise.sets.forEach((set, index) => {
      if (set?.done && isCompletedSet(set, { name, trackingMode: set.trackingMode || set.progressionTarget?.plan?.trackingMode || mode })) {
        results.set(JSON.stringify(["set", slot, index]), timestamp(set.completedAt));
      }
    });
  }
  for (const session of freeLiftSessions(workout)) {
    for (const set of session.sets) {
      if (set?.name && set.values && isCompletedSet({ ...set.values, done: true }, set)) {
        results.set(JSON.stringify(["watch", session.id, set.id]), timestamp(set.at));
      }
    }
  }
  for (const [slot, block] of [["", workout?.cardio], ...Object.entries(workout?.cardioSessions || {})]) {
    // Apple Health can automatically fill the log on launch. Manually accepted
    // Strava results and explicitly recorded climb sessions are intentional.
    const passive = block?.activityRefs?.some(ref => ref?.source === "apple") && !block?.climbRecordingId;
    if (!passive && (hasCardioResult(block) || Number(block?.minutes) > 0)) {
      results.set(JSON.stringify(["cardio", slot]), null);
    }
  }
  for (const [id, attempt] of Object.entries(workout?.raceRehearsals || {})) {
    if (attempt && (Number(attempt.distanceMeters) > 0 || Date.parse(attempt.endedAt) > Date.parse(attempt.startedAt))) {
      results.set(JSON.stringify(["rehearsal", id]), timestamp(attempt.endedAt));
    }
  }
  recentResults.set(workout, results);
  return results;
}

export function hasActualWorkout(day) {
  return performedResults(day?.workout).size > 0;
}

export function countActualWorkoutDays(entries) {
  return Object.values(entries || {}).filter(hasActualWorkout).length;
}

// Stamping happens before the existing durable entry write. Backfills use the
// log action time rather than the selected training date. An offline Watch
// supplies the original confirmation time, even when its delivery arrives late.
export function withWorkoutReceipt(before, next, { at = new Date(), source = "manual" } = {}) {
  if (!next) return next;
  let earliest = timestamp(before?.workoutLoggedAt) || null;
  const incoming = timestamp(next.workoutLoggedAt);
  if (incoming && (!earliest || incoming < earliest)) earliest = incoming;
  const now = timestamp(at);
  if (now && source !== "import" && before?.workout !== next.workout) {
    const prior = performedResults(before?.workout);
    for (const [key, recordedAt] of performedResults(next.workout)) {
      if (prior.has(key)) continue;
      const saved = source === "watch" && recordedAt && recordedAt < now ? recordedAt : now;
      if (!earliest || saved < earliest) earliest = saved;
    }
  }
  return earliest && earliest !== next.workoutLoggedAt ? { ...next, workoutLoggedAt: earliest } : next;
}
