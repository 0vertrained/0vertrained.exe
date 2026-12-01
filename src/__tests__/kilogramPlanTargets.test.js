// src/__tests__/kilogramPlanTargets.test.js
// A kilogram lifter sees exact, loadable kilogram targets wherever a target
// is worked out: the session prescription, next time's target after the last
// set, the Watch's plan and logged sets, and adaptive custom days, including
// the lighter loads a recovery day calls for.
import { describe, expect, it } from "vitest";
import { DAYS } from "../constants";
import { adaptCustomProgramDay } from "../customPlanAdaptation";
import { liveTrainingWeek, sessionPrescription, snapshotOnTrainingWrite } from "../customTrainingDay";
import { buildProgramPlan } from "../programBuilder";
import { applyWatchEvents, buildWatchPlan } from "../watch/watchPlan";
import { toDisplayWeight, toStoredWeight } from "../weightUnits";
import { completeSet } from "../workout/completeSet";
import { defaultWeightIncrement, reconcileExerciseSets, TRACKING_MODES } from "../workoutLogging";

// Weights are stored in pounds; a logged 100 kg is its exact pound equivalent.
const kg = (value) => toStoredWeight(value, "kg");
const shown = (pounds) => toDisplayWeight(pounds, "kg");
const done = (reps, weight) => reps.map((count) => ({ weight: String(weight), reps: String(count), rir: "2", done: true, quality: "clean" }));

describe("session prescriptions in kilograms", () => {
  const bench = { name: "Bench Press", sets: 3, reps: "6-8" };
  const data = { "2026-11-19": { workout: { exercises: { [bench.name]: { sets: done([8, 8, 8], kg(100)) } } } } };

  it("adds 2.5 kg to a 100 kg lift at the top of its range", () => {
    const target = sessionPrescription({ data, exercise: bench, dateKey: "2026-11-26", unit: "kg" });
    expect(target.kind).toBe("add_load");
    expect(shown(target.targetWeight)).toBe(102.5);
    expect(shown(sessionPrescription({ data, exercise: bench, dateKey: "2026-11-26" }).targetWeight)).toBe(102.06);
  });

  it("works out next time's target in kilograms once every set is logged", () => {
    const exercise = { name: "Bench Press", sets: 2, reps: "6-8" };
    const sets = reconcileExerciseSets(exercise, done([8], kg(100)));
    const result = completeSet({ exData: { sets }, sets, setIndex: 1, set: { weight: String(kg(100)), reps: "8", rir: "2", quality: "clean" },
      exercise, data: {}, todayKey: "2026-11-26", unit: "kg", completedAt: "2026-11-26T15:00:00.000Z" });
    expect(result.exerciseComplete).toBe(true);
    expect(shown(result.exData.nextPrescription.targetWeight)).toBe(102.5);
  });
});

describe("the Watch in kilograms", () => {
  const DAY = "2026-11-26"; // a Thursday
  const upper = { type: "Upper", lifting: [{ name: "Bench Press", sets: 2, reps: 8 }], cardio: null };
  const program = Object.fromEntries(DAYS.map((day) => [day, day === "Thursday" ? upper : { type: "Rest", lifting: [], cardio: null }]));
  const data = { "2026-11-19": { workout: { exercises: { "Bench Press": { sets: done([8, 8], kg(100)) } } } } };

  it("sends the kilogram target for each open set", () => {
    const plan = buildWatchPlan({ program, data, dateKey: DAY, weightUnit: "kg" });
    const sets = plan.sessions[0].exercises[0].sets;
    expect(sets.map((set) => shown(set.target.weight))).toEqual([102.5, 102.5]);
    expect(sets.map((set) => shown(set.values.weight))).toEqual([102.5, 102.5]);
  });

  it("scores Watch sets against the kilogram target and steps next time in kilograms", () => {
    const event = (id, setIndex) => JSON.stringify({ v: 1, type: "set", id, date: DAY, session: "main", exercise: "Bench Press",
      setIndex, values: { weight: kg(102.5), reps: 8 }, at: `2026-11-26T15:0${setIndex}:00.000Z` });
    const result = applyWatchEvents({ program, data, weightUnit: "kg", currentDateKey: DAY, events: [event("a", 0), event("b", 1)] });
    const log = result.days[DAY].workout.exercises["Bench Press"];
    expect(log.progressionDecision).toMatchObject({ status: "accepted", loadMatched: true });
    expect(shown(log.progressionDecision.target.weight)).toBe(102.5);
    expect(shown(log.nextPrescription.targetWeight)).toBe(105);
  });
});

describe("adaptive custom days in kilograms", () => {
  const dateKey = "2026-11-23";
  const press = { name: "Barbell Bench Press", sets: 3, repMin: 6, reps: 10, rir: 2, restSeconds: 180, progressionExposures: 2 };
  const base = { type: "Upper", code: "UPPER", lifting: [press], cardio: null,
    adaptivePlan: { version: 1, goal: "bodybuilding", experience: "intermediate", sessionLength: 60 } };
  const entry = (name, sets) => ({ workout: { exercises: { [name]: { sets } } } });
  const first = (day) => day.lifting[0].adaptivePrescription;

  it("adds 2.5 kg after two clean sessions at the top of the range", () => {
    const data = { "2026-11-10": entry(press.name, done([10, 10, 10], kg(100))), "2026-11-18": entry(press.name, done([10, 10, 10], kg(100))) };
    const day = adaptCustomProgramDay({ day: base, dateKey, data, unit: "kg" });
    expect(first(day).kind).toBe("add_load");
    expect(shown(first(day).targetWeight)).toBe(102.5);
    expect(shown(first(adaptCustomProgramDay({ day: base, dateKey, data })).targetWeight)).toBe(102.06);
  });

  it("lightens a recovery day to a loadable kilogram weight", () => {
    const data = { "2026-11-19": entry(press.name, done([8, 8, 8], kg(100))) };
    const day = adaptCustomProgramDay({ day: base, dateKey, data, readiness: "pull_back", unit: "kg" });
    expect(day.adaptation.status).toBe("reduce");
    expect(shown(first(day).targetWeight)).toBe(90);
    // In pounds, 90% of 220.46 lb rounds to 200 lb: 90.72 kg.
    expect(shown(first(adaptCustomProgramDay({ day: base, dateKey, data, readiness: "pull_back" })).targetWeight)).toBe(90.72);
  });

  it("adds one kilogram step of assistance on a recovery day", () => {
    const assisted = { name: "Assisted Pull-Up", sets: 2, repMin: 6, reps: 10, trackingMode: TRACKING_MODES.ASSISTED_REPS };
    const sets = done([9, 9], "").map((set) => ({ ...set, weight: "", assistance: String(kg(20)) }));
    const day = adaptCustomProgramDay({ day: { ...base, lifting: [assisted] }, dateKey, data: { "2026-11-18": entry(assisted.name, sets) },
      readiness: "pull_back", unit: "kg" });
    expect(shown(first(day).targetWeight)).toBe(22.5);
  });

  it("projects and freezes the athlete's kilogram targets for the day", () => {
    const inputs = { goal: "bodybuilding", equipment: "machines", experience: "intermediate", trainingDaysPerWeek: 3,
      restDays: ["Tuesday", "Thursday", "Saturday", "Sunday"], sessionLength: 60, adaptiveTraining: true };
    const program = buildProgramPlan(inputs).program;
    const lift = program.Monday.lifting[0];
    const history = Object.fromEntries(["2026-11-09", "2026-11-16"].map((date) => [date, entry(lift.name,
      Array.from({ length: lift.sets }, () => ({ done: true, reps: lift.reps, weight: kg(40), rir: 3, quality: "clean" })))]));
    const options = { program, data: history, dateKey, currentDateKey: dateKey, wearableScore: 92, unit: "kg" };
    // One step of this machine in kilograms: half its pound step.
    const next = 40 + defaultWeightIncrement(lift) / 2;
    const target = liveTrainingWeek(options).Monday.lifting[0].adaptivePrescription;
    expect(shown(target.targetWeight)).toBe(next);
    const started = snapshotOnTrainingWrite({ ...options, entry: { workout: { exercises: {} } }, path: "workout.sessionState.main" });
    expect(shown(started.workout.customPlanSnapshot.day.lifting[0].adaptivePrescription.targetWeight)).toBe(next);
    expect(shown(liveTrainingWeek({ ...options, unit: undefined }).Monday.lifting[0].adaptivePrescription.targetWeight)).not.toBe(next);
  });
});
