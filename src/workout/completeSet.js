// src/workout/completeSet.js
// Logging one set, the same way wherever it is logged: the session runner
// and the Apple Watch both come through here. The set is marked done, the
// progression decision taken at the exercise's first logged set is kept, and
// once every set is in, next time's prescription is worked out.
//
// Reps in reserve can come afterwards. The Watch and the iPhone Duo ask for
// it during the rest, and answerReserve puts it on the set they logged.

import { buildExercisePrescription, buildProgressionDecision, evaluateSetOutcome } from "../progressionEngine";
import { defaultWeightIncrement, resolveTrackingMode, validateSet } from "../workoutLogging";

// Next time's prescription, once every set of the exercise is in.
function nextTime({ exercise, progressionExercise, sets, data, todayKey, performedName, unit }) {
  const complete = sets.every((item) => item.done && validateSet(item, exercise).valid);
  return {
    complete,
    prescription: complete && !exercise.adaptivePrescription
      ? buildExercisePrescription({ data, exercise: progressionExercise, todayKey, currentSession: { date: todayKey, sets, performedName }, unit })
      : undefined,
  };
}

export function completeSet({
  exData = {},
  sets = [],
  setIndex,
  set,
  exercise,
  progressionExercise = exercise,
  prescription = null,
  selectedSource = null,
  data = {},
  todayKey,
  performedName = exercise?.name,
  completedAt = new Date().toISOString(),
  // The athlete's weight unit: next time's target steps in it.
  unit = "lb",
}) {
  const completed = { ...set, done: true, completedAt };
  const decision = buildProgressionDecision(prescription, completed, { acceptedAt: completedAt, setIndex, selectedSource });
  if (decision) {
    completed.progressionTarget = { ...decision.target, plan: {
      name: performedName, sets: progressionExercise.sets, reps: progressionExercise.reps,
      trackingMode: resolveTrackingMode(progressionExercise), weightIncrement: defaultWeightIncrement(progressionExercise),
      rir: progressionExercise.rir ?? null,
    } };
    completed.targetSource = selectedSource;
  }
  const nextSets = sets.map((item, index) => index === setIndex ? completed : item);
  const chosen = exData.progressionDecision;
  const progressionDecision = chosen?.target && chosen.setIndex === setIndex
    ? { ...chosen, outcome: evaluateSetOutcome(chosen.target, completed) }
    : chosen || decision;
  const { complete: exerciseComplete, prescription: generatedNext } = nextTime({ exercise, progressionExercise, sets: nextSets, data, todayKey, performedName, unit });
  return {
    completed,
    nextSets,
    exerciseComplete,
    exData: {
      ...exData,
      sets: nextSets,
      skipped: undefined,
      progressionDecision,
      ...(generatedNext ? { nextPrescription: generatedNext } : exercise.adaptivePrescription ? { nextPrescription: null } : {}),
    },
  };
}

/**
 * Reps in reserve for a set that is already logged. The exercise's log comes
 * back as it would read had the set been logged with the answer on it: how
 * the set came out against its target, and next time's prescription.
 */
export function answerReserve({
  exData = {},
  sets = [],
  setIndex,
  rir,
  exercise,
  progressionExercise = exercise,
  data = {},
  todayKey,
  performedName = exercise?.name,
  unit = "lb",
}) {
  const answered = { ...sets[setIndex], rir };
  const nextSets = sets.map((item, index) => index === setIndex ? answered : item);
  const decision = exData.progressionDecision;
  const { prescription } = nextTime({ exercise, progressionExercise, sets: nextSets, data, todayKey, performedName, unit });
  return {
    ...exData,
    sets: nextSets,
    ...(decision?.target && decision.setIndex === setIndex
      ? { progressionDecision: { ...decision, outcome: evaluateSetOutcome(decision.target, answered) } } : {}),
    ...(prescription ? { nextPrescription: prescription } : {}),
  };
}

export default completeSet;
