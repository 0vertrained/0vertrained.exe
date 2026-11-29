import { describe, expect, it } from "vitest";
import { hasActualWorkout, withWorkoutReceipt, countActualWorkoutDays } from "../workoutActivation";
import { readTrainingBackup, createTrainingBackup } from "../trainingBackup";

const at = "2026-11-30T08:00:00.000Z";
const earlier = "2026-11-29T14:00:00.000Z";
const lift = (set, name = "Back squat") => ({ workout: { exercises: { [name]: { sets: [set] } } } });
const set = { done: true, weight: "95", reps: "5" };
const run = { workout: { cardio: { time: "32:00" } } };

describe("actual workout activation", () => {
  it("counts completed prescribed or unscheduled work, including zero-load bodyweight and stationary cardio", () => {
    expect(countActualWorkoutDays({
      a: lift(set), b: lift({ done: true, reps: 12 }, "Push-up"), c: run,
      d: { workout: { cardioSessions: { pm: { miles: 2 } } } },
      e: { workout: { cardio: { minutes: 8 } } },
    })).toBe(5);
  });

  it("excludes a rest note, passive health data, scaffolding, and unconfirmed or invalid sets", () => {
    for (const day of [null, { workout: { notes: "rest" } }, lift({ ...set, done: false }),
      lift({ ...set, reps: "" }), { body: { sleep: 7 }, workout: { exercises: { Bench: {} } } },
      { workout: { cardio: { miles: 3, activityRefs: [{ source: "apple" }] } } }]) {
      expect(hasActualWorkout(day)).toBe(false);
      expect(withWorkoutReceipt({}, day, { at })?.workoutLoggedAt).toBeUndefined();
    }
  });

  it("retains the earliest receipt through retries and unrelated edits and never fabricates one from legacy history", () => {
    const saved = withWorkoutReceipt({}, run, { at });
    expect(saved.workoutLoggedAt).toBe(at);
    expect(withWorkoutReceipt(saved, { ...run, nutrition: { water: 20 } }, { at: "2027-01-01" }).workoutLoggedAt).toBe(at);
    expect(withWorkoutReceipt(run, { ...run, body: { weight: 185 } }, { at }).workoutLoggedAt).toBeUndefined();
    expect(withWorkoutReceipt({}, run, { at, source: "import" }).workoutLoggedAt).toBeUndefined();
    expect(withWorkoutReceipt({}, lift({ ...set, completedAt: earlier }), { at }).workoutLoggedAt).toBe(at);
  });

  it("attributes delayed Watch deliveries to the real set time, including free lifting", () => {
    const watchDay = { workout: { freeLifts: { free: { id: "free", sets: [
      { id: "a", name: "Push-up", trackingMode: "bodyweight_reps", values: { reps: 8 }, at: earlier },
    ] } } } };
    expect(hasActualWorkout(watchDay)).toBe(true);
    expect(withWorkoutReceipt({}, watchDay, { at, source: "watch" }).workoutLoggedAt).toBe(earlier);
    const mixed = { workout: { ...watchDay.workout, ...run.workout } };
    expect(withWorkoutReceipt({ ...run, workoutLoggedAt: at }, mixed, { at, source: "watch" }).workoutLoggedAt).toBe(earlier);
  });

  it("keeps original-account receipts out of portable and legacy imports", () => {
    const entries = { "2026-11-20": { ...run, workoutLoggedAt: at } };
    const backup = createTrainingBackup({ entries, settings: {}, program: null, complete: true });
    expect(backup.entries["2026-11-20"].workoutLoggedAt).toBeUndefined();
    expect(readTrainingBackup(entries).entries["2026-11-20"]).toEqual(run);
    expect(entries["2026-11-20"].workoutLoggedAt).toBe(at);
  });
});
