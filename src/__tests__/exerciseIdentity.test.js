import { describe, expect, it } from "vitest";
import { entryFieldPath, restoreExerciseNames, setEntryPath } from "../entryPath";
import { buildWatchPlan, applyWatchEvents } from "../watch/watchPlan";
import { writeSupersetPref } from "../liftLogPrefs";

const name = "1.5 Rep Squat";
const date = "2026-11-26";
const program = { Thursday: { lifting: [{ name, sets: 1, reps: 8 }, { name: "Row", sets: 1, reps: 8 }] } };

describe("literal exercise names", () => {
  it("preserves separate fields and the exercise with the same dotted suffix", () => {
    const path = entryFieldPath("workout", "exercises", name, "progressionDecision");
    const namePath = entryFieldPath("workout", "exercises", name + ".progressionDecision");
    const day = setEntryPath(setEntryPath({}, path, { kind: "hold" }), namePath, { sets: [] });
    expect(day.workout.exercises).toEqual({ [name]: { progressionDecision: { kind: "hold" } }, [name + ".progressionDecision"]: { sets: [] } });
  });

  it("recovers nested sets without losing a prefix lift or interpreting prescription metadata as an exercise", () => {
    const sets = [{ weight: "100", reps: "8", done: true }];
    const prefix = { sets: [], nextPrescription: { exercise: { sets } } };
    const original = { 1: { ...prefix, "5 Rep Squat": { sets }, 2: { "5 Rep Press": { skipped: "Time" } } } };
    const restored = restoreExerciseNames(original);
    expect(restored).toEqual({ 1: prefix, [name]: { sets }, "1.2.5 Rep Press": { skipped: "Time" } });
    expect(restoreExerciseNames(restored)).toBe(restored);
    expect(original[1]["5 Rep Squat"].sets).toBe(sets);
  });

  it("leaves both records untouched when a matching literal key already exists", () => {
    const existing = { 1: { "5 Rep Squat": { sets: [] } }, [name]: { sets: [{ done: true }] } };
    expect(restoreExerciseNames(existing)).toBe(existing);
  });

  it("writes a dotted offline Watch lift to the same key in the journal and the phone update", () => {
    const result = applyWatchEvents({ program, currentDateKey: date, events: [{
      type: "set", id: "set-1", date, at: date + "T12:00:00Z", session: "main",
      exercise: name, setIndex: 0, values: { weight: 100, reps: 8 },
    }] });
    expect(result.applied).toBe(1);
    const written = result.writes.reduce((entry, { path, value }) => setEntryPath(entry, path, value), {});
    expect(written.workout.exercises).toEqual(result.days[date].workout.exercises);
    expect(written.workout.exercises[name].sets[0]).toMatchObject({ done: true, weight: "100", reps: "8" });
  });

  it("sends only the paired athlete’s superset preference to the Watch", () => {
    localStorage.clear();
    expect(writeSupersetPref(null, "Thursday", name, true)).toBe(false);
    writeSupersetPref("athlete-a", "Thursday", name, true);
    const first = owner => buildWatchPlan({ owner, dateKey: date, program }).sessions[0].exercises[0];
    expect(first("athlete-a").pairNext).toBe(true);
    expect(first("athlete-b").pairNext).toBeUndefined();
    expect(first(null).pairNext).toBeUndefined();
  });
});
