import { describe, expect, it } from "vitest";
import { withAdded } from "../addedExercises";
import { defaultDay } from "../constants";
import { getLoggedCardioBlocks } from "../loadModel";
import { weeklyStrength } from "../weeklyStrength";
import { completedSetCount } from "../workoutLogging";
import { prepareQuickLog, mergeQuickLog, recentQuickSet } from "./quickWorkout";

const todayKey = "2026-11-29";
const draft = { kind: "lift", name: "Bench Press", date: todayKey, reps: "6", weight: "80" };
const log = (patch = {}, id = "one") => prepareQuickLog({ ...draft, ...patch }, { todayKey, id, unit: "kg", completedAt: "2026-11-29T12:00:00Z" });
const cardio = (patch = {}, id) => log({ kind: "cardio", activity: "run", ...patch }, id);

describe("recording real first workouts", () => {
  it("creates a day-only exercise and uses canonical storage pounds in Progress", () => {
    const day = mergeQuickLog(null, log());
    const [ex] = withAdded({ lifting: [] }, day.workout).lifting;
    expect(ex.name).toBe("Bench Press");
    expect(completedSetCount(ex, day.workout.exercises[ex.name])).toBe(1);
    expect(weeklyStrength({ [todayKey]: day }, [todayKey]).totalVolume).toBeCloseTo(80 / 0.45359237 * 6);
  });

  it("preserves another writer's set, the original completion time, and other day fields across retry, add and correction", () => {
    const recorded = { weight: "100", reps: "5", done: true, watchID: "a" };
    const partial = { weight: "85", reps: "", done: false };
    let day = mergeQuickLog({ nutrition: { protein: 70 }, workout: { notes: "Long day", exercises: {
      "Bench Press": { sets: [recorded, partial, { weight: "", reps: "", done: false }], warmupSets: [1] },
    } } }, log());
    day = mergeQuickLog(day, log());
    day = mergeQuickLog(day, log({ reps: "4" }, "two"));
    day = mergeQuickLog(day, { ...log({ reps: "7" }), set: { ...log({ reps: "7" }).set, completedAt: "later" } }, log());
    const { sets, warmupSets } = day.workout.exercises["Bench Press"];
    expect(sets).toHaveLength(4);
    expect(sets.slice(0, 2)).toEqual([recorded, partial]);
    expect(sets[2]).toMatchObject({ reps: "7", completedAt: "2026-11-29T12:00:00Z" });
    expect(sets[3].reps).toBe("4");
    expect(warmupSets).toEqual([1]);
    expect(day.nutrition.protein).toBe(70);
    expect(day.workout.notes).toBe("Long day");
    expect(day.workout.added[0].sets).toBe(4);
    expect(() => mergeQuickLog(defaultDay(), log(), log())).toThrow(/changed/);
  });

  it.each([
    [{ name: "Push-Up", weight: "", reps: "10" }, "bodyweight_reps"],
    [{ name: "My floor exercise", bodyweight: true, weight: "" }, "bodyweight_reps"],
    [{ name: "Plank", seconds: "25", weight: "" }, "timed_hold"],
    [{ name: "Farmer Carry", yards: "20" }, "carry"],
    [{ name: "Assisted Pull-Up", weight: "10" }, "assisted_reps"],
  ])("records the actual measurement for %o", (patch, mode) => {
    const record = log(patch);
    expect(record.mode).toBe(mode);
    const day = mergeQuickLog(null, record);
    const [exercise] = withAdded({ lifting: [] }, day.workout).lifting;
    expect(completedSetCount(exercise, day.workout.exercises[exercise.name])).toBe(1);
  });

  it("preserves occupied or imported cardio, allows distance-only and duration-only and edits the correct activity", () => {
    const original = { miles: "2", time: "18:00", modality: "run", activityRefs: [{ source: "apple" }] };
    let day = mergeQuickLog({ workout: { cardio: original } }, cardio({ activity: "stairs", minutes: "20" }));
    day = mergeQuickLog(day, cardio({ activity: "stairs", minutes: "22" }), cardio({ activity: "stairs", minutes: "20" }));
    expect(day.workout.cardio).toEqual(original);
    expect(day.workout.cardioSessions["quick-one"]).toMatchObject({ modality: "stairs", time: "22:00", miles: "" });
    const simple = mergeQuickLog(null, cardio({ miles: "3.1" }));
    expect(getLoggedCardioBlocks(simple.workout)).toHaveLength(1);
    expect(simple.workout.cardio).toMatchObject({ modality: "run", miles: "3.1", time: "", unplanned: true });
    expect(mergeQuickLog(simple, cardio({ miles: "3.1" }))).toEqual(simple);
  });

  it("keeps subsequent phone and Watch corrections on stale edits or retries", () => {
    const first = log();
    const liftDay = mergeQuickLog(null, first);
    liftDay.workout.exercises[first.name].sets[0].weight = "150";
    expect(() => mergeQuickLog(liftDay, log({ reps: "7" }), first)).toThrow(/set has changed/);
    expect(() => mergeQuickLog(liftDay, first)).toThrow(/set has changed/);
    expect(liftDay.workout.exercises[first.name].sets[0].weight).toBe("150");

    const run = cardio({ minutes: "20" });
    const runDay = mergeQuickLog(null, run);
    runDay.workout.cardio.time = "21:00";
    expect(() => mergeQuickLog(runDay, cardio({ miles: "3" }), run)).toThrow(/cardio log has changed/);
    expect(runDay.workout.cardio.time).toBe("21:00");
  });

  it("finds the latest confirmed bodyweight set even with a pending set or later warmup", () => {
    const day = mergeQuickLog(null, log({ name: "Push-Up", reps: "12", weight: "" }));
    day.workout.exercises["Push-Up"].sets.push({ reps: "10", done: false }, { reps: "4", done: true, type: "warmup" });
    const previous = recentQuickSet({ [todayKey]: day }, "", todayKey);
    expect(previous).toMatchObject({ name: "Push-Up", mode: "bodyweight_reps", set: { reps: "12" } });
    expect(recentQuickSet({ [todayKey]: day }, "", "2026-11-28")).toBeNull();
  });

  it.each([{ name: "constructor" }, { date: "2027-01-01" }, { date: "2026-02-30" }, { reps: "1.5" },
    { name: "Plank", seconds: "" }, { weight: "" }, { kind: "cardio", activity: "run", miles: "-1" },
    { kind: "cardio", activity: "run" }, { kind: "cardio", activity: "run", minutes: "abc" }])(
    "rejects invalid input %o", patch => expect(() => log(patch)).toThrow()
  );
});
