// src/workout/liftLog.js
// The session as a training log: every lift on one line, with the last times
// it was trained facing what is planned and logged today. The iPhone Duo
// shows it across its two pages when it is open (src/duo/WorkoutPages.jsx).
import { getExerciseSessions, prescriptionWeightAt } from "../progressionEngine";
import { sessionPrescription } from "../customTrainingDay";
import { lastSessionSets } from "../setGhosts";
import { toDisplayWeight } from "../weightUnits";
import { TRACKING_MODES, reconcileExerciseSets, resolveTrackingMode } from "../workoutLogging";
import { proposeSet } from "./setFill";

const DAY_MS = 86400000;
const number = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Each lift of the session: today's sets, and its last few sessions. */
export function buildLiftLog({ lifting = [], workoutData = {}, data = {}, todayKey, unit = "lb", limit = 4 }) {
  return lifting.map((exercise, index) => {
    const exData = workoutData?.exercises?.[exercise.name] || {};
    const name = exData.performedName || exercise.name;
    const shape = { ...exercise, name };
    const sets = reconcileExerciseSets(exercise, exData.sets || []);
    const prescription = sessionPrescription({ data, exercise, performedName: name, dateKey: todayKey, unit });
    const lastRaw = lastSessionSets(data, name, todayKey);
    return {
      index,
      exercise,
      name,
      skipped: exData.skipped || null,
      // An open set reads as it would be logged: the runner's own proposal.
      sets: sets.map((set, setIndex) => ({
        done: set.done === true,
        set: proposeSet({ set, setIndex, sets, exercise, prescription, lastRaw, unit }).set,
      })),
      targetWeight: prescriptionWeightAt(prescription, 0),
      past: getExerciseSessions(data, name, todayKey, { exercise: shape, limit }),
    };
  });
}

function loadOf(set, mode) {
  return number(mode === TRACKING_MODES.ASSISTED_REPS ? set.assistance || set.weight : set.weight);
}

function loadText(load, mode, unit) {
  const shown = toDisplayWeight(load, unit);
  if (mode === TRACKING_MODES.ASSISTED_REPS) return `−${shown}`;
  if (mode === TRACKING_MODES.BODYWEIGHT_REPS) return load > 0 ? `+${shown}` : "BW";
  if (mode === TRACKING_MODES.TIMED_HOLD) return load > 0 ? `+${shown}` : "";
  return load > 0 ? String(shown) : "—";
}

function doneWith(set, mode) {
  if (mode === TRACKING_MODES.TIMED_HOLD) return number(set.duration);
  if (mode === TRACKING_MODES.CARRY) return number(set.distance) || number(set.duration);
  return number(set.reps);
}

// The load most of the sets share, and the heavier of two that tie.
function sharedLoad(loads) {
  const times = new Map();
  for (const load of loads) times.set(load, (times.get(load) || 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
}

/**
 * Some sets of one lift as the log's columns: the load once, then what was
 * done with it, set by set. A set at another load than the line's carries its
 * own, so 155 for 8 never reads as 185 for 8.
 */
export function logLine(sets = [], exercise = {}, unit = "lb") {
  const mode = resolveTrackingMode(exercise);
  const loads = sets.map((set) => loadOf(set, mode));
  const load = sharedLoad(loads);
  return {
    load: sets.length ? loadText(load, mode, unit) : "",
    cells: sets.map((set, index) => {
      const amount = doneWith(set, mode);
      return {
        text: amount ? String(amount) : "–",
        load: loads[index] !== load ? loadText(loads[index], mode, unit) : null,
      };
    }),
    // What the columns count when it isn't reps.
    counts: mode === TRACKING_MODES.TIMED_HOLD ? "seconds" : mode === TRACKING_MODES.CARRY ? "yards" : null,
  };
}

/** The day most of the session's lifts were last trained, or null. */
export function lastTrained(log = []) {
  const days = new Map();
  for (const { past } of log) if (past[0]) days.set(past[0].date, (days.get(past[0].date) || 0) + 1);
  return [...days].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] || null;
}

/** What to call that day: Yesterday, Last Friday, or Last time once it is over a week ago. */
export function lastTrainedName(dateKey, todayKey) {
  if (!dateKey) return "Last time";
  const day = new Date(`${dateKey}T12:00:00`);
  const ago = Math.round((new Date(`${todayKey}T12:00:00`) - day) / DAY_MS);
  if (ago === 1) return "Yesterday";
  return ago > 1 && ago <= 7 ? `Last ${day.toLocaleDateString("en-US", { weekday: "long" })}` : "Last time";
}
