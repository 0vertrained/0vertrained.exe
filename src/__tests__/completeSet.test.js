// src/__tests__/completeSet.test.js
// One way to log a set, shared by the runner and the watch: done with its
// time, skipped cleared, the first logged set's progression decision kept,
// and next time's prescription only once every set is in.
import { describe, expect, it } from "vitest";
import { answerReserve, completeSet } from "../workout/completeSet";
import { buildExercisePrescription, buildProgressionDecision } from "../progressionEngine";
import { reconcileExerciseSets } from "../workoutLogging";

const exercise = { name: "Bench Press", sets: 2, reps: "6-8" };
const todayKey = "2026-11-26";

function start(exData = {}) {
  const sets = reconcileExerciseSets(exercise, exData.sets || []);
  const prescription = buildExercisePrescription({ data: {}, exercise, todayKey });
  return { exData, sets, prescription };
}

describe("completeSet", () => {
  it("marks the set done at the time given and clears a skip", () => {
    const { exData, sets, prescription } = start({ skipped: { reason: "time" } });
    const result = completeSet({
      exData, sets, setIndex: 0, set: { ...sets[0], weight: "185", reps: "8" },
      exercise, prescription, data: {}, todayKey, completedAt: "2026-11-26T15:00:00.000Z",
    });
    expect(result.completed).toMatchObject({ weight: "185", reps: "8", done: true, completedAt: "2026-11-26T15:00:00.000Z" });
    expect(result.completed.progressionTarget.plan).toMatchObject({ name: "Bench Press", sets: 2, reps: "6-8" });
    expect(result.nextSets[1].done).not.toBe(true);
    expect(result.exerciseComplete).toBe(false);
    expect(result.exData.skipped).toBeUndefined();
    expect(result.exData.progressionDecision).toBeTruthy();
    expect(result.exData.nextPrescription).toBeUndefined();
  });

  it("scores a chosen target when the athlete actually logs the set", () => {
    const prescription = { kind: "add_reps", targetWeight: 185, targetReps: [8, 8], targetRir: "1-2" };
    const chosen = buildProgressionDecision(prescription, { weight: "185" }, { selectedSource: "target" });
    const initial = start({ progressionDecision: chosen });
    const result = completeSet({ ...initial, prescription, exercise, todayKey, setIndex: 0,
      set: { weight: "185", reps: "7", rir: "2" }, selectedSource: "target" });
    expect(chosen.outcome).toBe("unknown");
    expect(result.exData.progressionDecision).toMatchObject({ selectedSource: "target", loadMatched: true, outcome: "missed" });
    expect(result.completed.progressionTarget).toMatchObject({ value: 8, rir: "1-2", plan: { sets: 2, reps: "6-8" } });
  });

  it("keeps the decision from the first set and adds next time once every set is in", () => {
    const first = start();
    const one = completeSet({ ...first, setIndex: 0, set: { ...first.sets[0], weight: "185", reps: "8" }, exercise, data: {}, todayKey });
    const decision = one.exData.progressionDecision;
    const two = completeSet({
      exData: one.exData, sets: one.nextSets, setIndex: 1, set: { ...one.nextSets[1], weight: "185", reps: "7" },
      exercise, prescription: first.prescription, data: {}, todayKey,
    });
    expect(two.exData.progressionDecision).toBe(decision);
    expect(two.exerciseComplete).toBe(true);
    expect(two.exData.nextPrescription).toBeTruthy();
    expect(two.exData.sets.map((set) => set.done)).toEqual([true, true]);
  });
});

describe("answerReserve", () => {
  const curl = { name: "Incline DB Curl", sets: 2, reps: "10", rir: "2" };
  const last = { "2026-11-19": { workout: { exercises: { "Incline DB Curl": { sets: [
    { weight: "30", reps: "10", rir: "2", done: true }, { weight: "30", reps: "10", rir: "2", done: true },
  ] } } } } };
  const at = "2026-11-26T15:00:00.000Z";
  const log = (exData, setIndex, set) => {
    const sets = reconcileExerciseSets(curl, exData.sets || []);
    const prescription = buildExercisePrescription({ data: last, exercise: curl, todayKey });
    return completeSet({ exData, sets, setIndex, set: { ...sets[setIndex], ...set }, exercise: curl, prescription, data: last, todayKey, completedAt: at, selectedSource: "target" });
  };
  const answer = (exData, setIndex, rir) => answerReserve({ exData, sets: exData.sets, setIndex, rir, exercise: curl, data: last, todayKey });

  it("reads as if the first set had been logged with the answer", () => {
    for (const rir of ["0", "2", "4"]) {
      const before = log({}, 0, { weight: "35", reps: "10", rir }).exData;
      const after = answer(log({}, 0, { weight: "35", reps: "10" }).exData, 0, rir);
      expect(after).toEqual(before);
    }
    const outcome = (rir) => answer(log({}, 0, { weight: "35", reps: "10" }).exData, 0, rir).progressionDecision.outcome;
    expect(log({}, 0, { weight: "35", reps: "10" }).exData.progressionDecision.outcome).toBe("unknown");
    expect([outcome("2"), outcome("0")]).toEqual(["met", "missed"]);
  });

  it("works next time's target out again from the last set's answer", () => {
    const one = log({}, 0, { weight: "35", reps: "10", rir: "2" }).exData;
    const grind = answer(log(one, 1, { weight: "35", reps: "10" }).exData, 1, "0");
    const easy = answer(log(one, 1, { weight: "35", reps: "10" }).exData, 1, "2");
    expect(grind).toEqual(log(one, 1, { weight: "35", reps: "10", rir: "0" }).exData);
    expect(easy).toEqual(log(one, 1, { weight: "35", reps: "10", rir: "2" }).exData);
    expect(grind.nextPrescription.kind).not.toBe(easy.nextPrescription.kind);
  });

  it("leaves the first set's decision alone when a later set is answered", () => {
    const one = log({}, 0, { weight: "35", reps: "10", rir: "2" }).exData;
    const two = answer(log(one, 1, { weight: "35", reps: "8" }).exData, 1, "1");
    expect(two.progressionDecision).toBe(one.progressionDecision);
    expect(two.sets.map((set) => set.rir)).toEqual(["2", "1"]);
  });
});
