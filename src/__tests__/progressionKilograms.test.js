import { describe, expect, it } from "vitest";
import { buildExercisePrescription, buildProgressionDecision, evaluateSetOutcome, formatPrescription } from "../progressionEngine";
import { calcPlateMath } from "../sessionIntelligence";
import { proposeSet } from "../workout/setFill";
import { toDisplayWeight, toStoredWeight } from "../weightUnits";

// Weights are stored in pounds. A kilogram lifter enters kilograms, so a
// logged 100 kg is stored as its exact pound equivalent.
const kg = (value) => String(toStoredWeight(value, "kg"));
const NBSP = String.fromCharCode(0xa0);
const shown = (pounds) => toDisplayWeight(pounds, "kg");

function liftEntry(name, sets) {
  return { workout: { exercises: { [name]: { sets: sets.map((set) => ({ done: true, quality: "clean", rir: "2", ...set })) } } } };
}

const prescribe = (exercise, sets, unit) => buildExercisePrescription({
  data: { "2026-07-13": liftEntry(exercise.name, sets) }, exercise, todayKey: "2026-07-20", unit,
});

describe("kilogram targets", () => {
  const squat = { name: "Back Squat", sets: 3, reps: "6-8", weightIncrement: 5 };

  it("adds 2.5 kg to a kilogram lift, not 5 lb", () => {
    const out = prescribe(squat, [8, 8, 8].map((reps) => ({ weight: kg(100), reps: String(reps) })), "kg");
    expect(out.kind).toBe("add_load");
    expect(shown(out.targetWeight)).toBe(102.5);
    expect(formatPrescription(out, "kg")).toBe("102.5 kg · 6 / 6 / 6");
  });

  it("keeps a pound lifter's 5 lb step", () => {
    const out = prescribe(squat, [8, 8, 8].map((reps) => ({ weight: "225", reps: String(reps) })), "lb");
    expect(out.targetWeight).toBe(230);
    expect(prescribe(squat, [8, 8, 8].map((reps) => ({ weight: "225", reps: String(reps) }))).targetWeight).toBe(230);
  });

  it("rounds a small lift to a loadable kilogram weight", () => {
    const curl = { name: "Dumbbell Curl", sets: 2, reps: "10-12" };
    const out = prescribe(curl, [12, 12].map((reps) => ({ weight: kg(12), reps: String(reps) })), "kg");
    expect(shown(out.targetWeight)).toBe(15);
  });

  it("steps back 2.5 kg after a pain flag", () => {
    const out = prescribe(squat, [8, 8, 8].map((reps) => ({ weight: kg(100), reps: String(reps), pain: true })), "kg");
    expect(out.kind).toBe("reduce_load");
    expect(shown(out.targetWeight)).toBe(97.5);
  });

  it("moves top and back-off sets in kilogram steps", () => {
    const bench = { name: "Bench Press", sets: 3, reps: 8, rir: "1–2", weightIncrement: 5 };
    const sets = [{ weight: kg(100), reps: "8" }, { weight: kg(80), reps: "8" }, { weight: kg(80), reps: "8" }];
    expect(prescribe(bench, sets, "kg").targetWeights.map(shown)).toEqual([102.5, 82.5, 82.5]);
  });

  it("changes carries and assistance by kilogram steps", () => {
    const carry = { name: "Farmer Carry", trackingMode: "carry", sets: 2, reps: "20-40", weightIncrement: 5 };
    const carried = prescribe(carry, [{ weight: kg(40), distance: "30", pain: true }, { weight: kg(40), distance: "30" }], "kg");
    expect(carried.kind).toBe("carry_progress");
    expect(shown(carried.targetWeight)).toBe(37.5);

    const pullUp = { name: "Assisted Pull-Up", trackingMode: "assisted_reps", sets: 2, reps: "6-8", weightIncrement: 5 };
    const assisted = prescribe(pullUp, [{ assistance: kg(20), reps: "8" }, { assistance: kg(20), reps: "8" }], "kg");
    expect(assisted.kind).toBe("assistance_down");
    expect(shown(assisted.targetWeight)).toBe(17.5);
    const strained = prescribe(pullUp, [{ assistance: kg(20), reps: "6", pain: true }, { assistance: kg(20), reps: "6" }], "kg");
    expect(shown(strained.targetWeight)).toBe(22.5);
  });

  // A history logged in pounds, read by a kilogram lifter: 225 lb is
  // 102.06 kg and 185 lb is 83.91 kg. Every changed load lands on the 2.5 kg
  // grid, the same way a straight set's next load does.
  it("puts top and back-off loads logged in pounds on the kilogram grid", () => {
    const bench = { name: "Bench Press", sets: 3, reps: 8, rir: "1–2", weightIncrement: 5 };
    const sets = [{ weight: "225", reps: "8" }, { weight: "185", reps: "8" }, { weight: "185", reps: "8" }];
    expect(prescribe(bench, sets, "kg").targetWeights.map(shown)).toEqual([105, 87.5, 87.5]);
    expect(prescribe(bench, sets.map((set) => ({ ...set, pain: true })), "kg").targetWeights.map(shown)).toEqual([100, 82.5, 82.5]);
    // Pounds are unchanged: one 5 lb step each.
    expect(prescribe(bench, sets, "lb").targetWeights).toEqual([230, 190, 190]);
    expect(prescribe(bench, sets.map((set) => ({ ...set, pain: true })), "lb").targetWeights).toEqual([220, 180, 180]);
  });

  // A 10 lb lift steps 5 kg, but kilogram plates go up in 2.5 kg: a changed
  // load lands on that grid, not on a 5 kg one that would skip a plate.
  it.each(["Leg Press", "Deadlift"])("moves a %s's top and back-off sets one 5 kg step, on the 2.5 kg grid", (name) => {
    const lift = { name, sets: 3, reps: 8, rir: "1–2" };
    const sets = [{ weight: kg(102.5), reps: "8" }, { weight: kg(82.5), reps: "8" }, { weight: kg(82.5), reps: "8" }];
    expect(prescribe(lift, sets, "kg").targetWeights.map(shown)).toEqual([107.5, 87.5, 87.5]);
    expect(prescribe(lift, sets.map((set) => ({ ...set, pain: true })), "kg").targetWeights.map(shown)).toEqual([97.5, 77.5, 77.5]);
  });

  it.each(["Leg Press", "Deadlift"])("moves a %s's straight sets one 5 kg step, on the 2.5 kg grid", (name) => {
    const lift = { name, sets: 3, reps: "6-8" };
    const out = prescribe(lift, [8, 8, 8].map((reps) => ({ weight: kg(102.5), reps: String(reps) })), "kg");
    expect(out.kind).toBe("add_load");
    expect(shown(out.targetWeight)).toBe(107.5);
    const flagged = prescribe(lift, [8, 8, 8].map((reps) => ({ weight: kg(102.5), reps: String(reps), pain: true })), "kg");
    expect(flagged.kind).toBe("reduce_load");
    expect(shown(flagged.targetWeight)).toBe(97.5);
  });

  it("keeps a pound lifter's 10 lb steps exactly as before", () => {
    const legPress = { name: "Leg Press", sets: 3, reps: 8, rir: "1–2" };
    const sets = [{ weight: "225", reps: "8" }, { weight: "185", reps: "8" }, { weight: "185", reps: "8" }];
    expect(prescribe(legPress, sets, "lb").targetWeights).toEqual([235, 195, 195]);
    expect(prescribe(legPress, sets.map((set) => ({ ...set, pain: true })), "lb").targetWeights).toEqual([215, 175, 175]);
    const straight = { name: "Leg Press", sets: 3, reps: "6-8" };
    expect(prescribe(straight, [8, 8, 8].map((reps) => ({ weight: "225", reps: String(reps) })), "lb").targetWeight).toBe(240);
    expect(prescribe(straight, [8, 8, 8].map((reps) => ({ weight: "225", reps: String(reps), pain: true })), "lb").targetWeight).toBe(220);
  });

  it("keeps a load the targets leave alone exactly as logged", () => {
    const bench = { name: "Bench Press", sets: 3, reps: 8, rir: "1–2", weightIncrement: 5 };
    // Only the top set reached the ceiling; the back-off sets repeat 185 lb.
    const sets = [{ weight: "225", reps: "8" }, { weight: "185", reps: "6" }, { weight: "185", reps: "6" }];
    expect(prescribe(bench, sets, "kg").targetWeights).toEqual([Number(kg(105)), 185, 185]);
  });

  it("puts carries and assistance logged in pounds on the kilogram grid", () => {
    const carry = { name: "Farmer Carry", trackingMode: "carry", sets: 2, reps: "20-40", weightIncrement: 5 };
    const lighter = prescribe(carry, [{ weight: "90", distance: "30", pain: true }, { weight: "90", distance: "30" }], "kg");
    expect(shown(lighter.targetWeight)).toBe(37.5); // 40.82 kg − 2.5
    const twoVisits = { ...carry, progressionExposures: 2 };
    const carried = [{ weight: "90", distance: "40" }, { weight: "90", distance: "40" }];
    const heavier = (unit) => buildExercisePrescription({
      data: { "2026-07-06": liftEntry(carry.name, carried), "2026-07-13": liftEntry(carry.name, carried) },
      exercise: twoVisits, todayKey: "2026-07-20", unit,
    });
    expect(shown(heavier("kg").targetWeight)).toBe(42.5); // 40.82 kg + 2.5
    expect(heavier("lb").targetWeight).toBe(95);
    const bySet = prescribe(twoVisits, [{ weight: "90", distance: "30", pain: true }, { weight: "70", distance: "30" }], "kg");
    expect(bySet.targetWeights.map(shown)).toEqual([37.5, 30]); // 40.82 and 31.75 kg, one step down

    const pullUp = { name: "Assisted Pull-Up", trackingMode: "assisted_reps", sets: 2, reps: "6-8", weightIncrement: 5 };
    const less = prescribe(pullUp, [{ assistance: "45", reps: "8" }, { assistance: "45", reps: "8" }], "kg");
    expect(less.kind).toBe("assistance_down");
    expect(shown(less.targetWeight)).toBe(17.5); // 20.41 kg − 2.5
    const more = prescribe(pullUp, [{ assistance: "45", reps: "6", pain: true }, { assistance: "45", reps: "6" }], "kg");
    expect(shown(more.targetWeight)).toBe(22.5); // 20.41 kg + 2.5
    // Pounds keep their plain 5 lb steps.
    expect(prescribe(pullUp, [{ assistance: "45", reps: "8" }, { assistance: "45", reps: "8" }], "lb").targetWeight).toBe(40);
  });

  it("fills the exact kilogram target into the set", () => {
    const out = prescribe(squat, [8, 8, 8].map((reps) => ({ weight: kg(100), reps: String(reps) })), "kg");
    const { set } = proposeSet({ exercise: squat, prescription: out, unit: "kg" });
    expect(shown(set.weight)).toBe(102.5);
  });
});

describe("scoring a set against its target", () => {
  const plan = { kind: "add_load", mode: "loaded_reps", value: 6, rir: null };

  it("counts the nearest kilogram load as the target, not a miss", () => {
    // 225 lb was an older target; 102.5 kg is the plate load closest to it.
    expect(evaluateSetOutcome({ ...plan, weight: 225 }, { done: true, weight: kg(102.5), reps: "6" })).toBe("met");
    expect(evaluateSetOutcome({ ...plan, weight: 225 }, { done: true, weight: kg(100), reps: "6" })).toBe("missed");
  });

  it("still tells a pound lifter's next plate apart", () => {
    expect(evaluateSetOutcome({ ...plan, weight: 225 }, { done: true, weight: "225", reps: "6" })).toBe("met");
    expect(evaluateSetOutcome({ ...plan, weight: 225 }, { done: true, weight: "227.5", reps: "6" })).toBe("missed");
    expect(evaluateSetOutcome({ ...plan, weight: 225, plan: { weightIncrement: 10 } }, { done: true, weight: "229", reps: "6" })).toBe("met");
  });

  it("records a kilogram target loaded as kilograms as accepted", () => {
    const prescription = { kind: "add_load", sourceDate: "2026-07-13", targetWeight: Number(kg(102.5)), targetReps: [6, 6, 6] };
    expect(buildProgressionDecision(prescription, { weight: kg(102.5), reps: "6", done: true })).toMatchObject({ status: "accepted", outcome: "met" });
    expect(buildProgressionDecision({ ...prescription, targetWeight: 225 }, { weight: kg(102.5), reps: "6", done: true }).status).toBe("accepted");
  });
});

describe("plate math", () => {
  it("names the unit of a load the plates cannot make", () => {
    expect(calcPlateMath(137).label).toBe(`45 / side (+1${NBSP}lb short)`);
    expect(calcPlateMath(61, undefined, "kg").label).toBe(`20 / side (+0.5${NBSP}kg short)`);
    expect(calcPlateMath(21, undefined, "kg").label).toBe(`empty bar (+0.5${NBSP}kg short / side)`);
  });
});
