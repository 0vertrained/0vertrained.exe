import { describe, it, expect } from "vitest";
import { withAdded } from "../addedExercises";
import { applyWatchEvents, buildWatchPlan } from "../watch/watchPlan";

const date = "2026-11-26";
const owner = "order-athlete";
const exercises = ["Squat", "Row", "Curl", "Press", "Pulldown"].map(name => ({ name, sets: 2, reps: 8 }));
exercises[1].pairNext = true;
const day = { sessions: [
  { id: "am", lifting: exercises }, { id: "pm", cardio: { type: "Easy Run", miles: 3 } },
] };
const program = { Thursday: day };
const before = { [date]: { workout: { exercises: { Squat: { sets: [{ weight: "100", reps: "8", done: true }] } } } } };
const event = (names, at = "2026-11-26T12:00:00Z") => ({ type: "reorder", id: at + names.join(), owner, date, session: "am", names, at });
const apply = (events, data = before) => applyWatchEvents({ program, events, data, owner, currentDateKey: date });
const names = list => list.map(item => item.name);

describe("Watch workout order", () => {
  it("uses one dated order across the phone runner and Watch plan, retaining superset members, logged slots and template order", () => {
    const order = ["Squat", "Press", "Row", "Curl", "Pulldown"];
    const move = event(order);
    const result = apply([move, move]);
    expect(result.applied).toBe(1);
    expect(names(withAdded(day, result.days[date].workout).sessions[0].lifting)).toEqual(order);
    expect(names(buildWatchPlan({ program, dateKey: date, data: result.days }).sessions[0].exercises)).toEqual(order);
    expect(result.days[date].workout.exercises.Squat.sets).toEqual(before[date].workout.exercises.Squat.sets);
    expect(names(day.sessions[0].lifting)).toEqual(["Squat", "Row", "Curl", "Press", "Pulldown"]);
    expect(apply([event(names(exercises), "2026-11-26T11:00:00Z")], result.days).applied).toBe(0);
  });
  it("retains the surviving order after editing today’s roster, with new superset partners adjacent", () => {
    const saved = apply([event(["Squat", "Press", "Row", "Curl", "Pulldown"])]).days[date].workout;
    const changed = { sessions: [{ id: "am", lifting: [
      exercises[0], exercises[1], exercises[2],
      { ...exercises[3], pairNext: true }, { name: "Raise", sets: 2, reps: 8 },
    ] }] };
    const workout = { ...saved, added: [{ name: "Lunge", sets: 2, reps: 8, session: "am" }] };
    expect(names(withAdded(changed, workout).sessions[0].lifting)).toEqual(["Squat", "Press", "Raise", "Row", "Curl", "Lunge"]);
    expect(workout.exercises.Squat.sets[0].done).toBe(true);
  });
  it("rejects moves across completed work, split supersets, duplicate names, and a different athlete", () => {
    for (const order of [
      ["Press", "Squat", "Row", "Curl", "Pulldown"], ["Squat", "Row", "Press", "Curl", "Pulldown"],
      ["Squat", "Press", "Row", "Curl", "Curl"],
    ]) expect(apply([event(order)]).applied).toBe(0);
    expect(apply([{ ...event(names(exercises)), owner: "another" }]).applied).toBe(0);
    expect(apply([{ ...event(names(exercises)), owner: undefined }]).processed).toEqual([]);
  });
  it("the first-press schedule advances to PM after an ended lift and excludes a recorded PM run", () => {
    const fresh = buildWatchPlan({ program, dateKey: date });
    const run = fresh.cardio[0];
    expect(fresh.actionOrder).toEqual(["lift:am", "cardio:" + run.id]);
    const workout = { sessionState: { am: { status: "partial" } } };
    expect(buildWatchPlan({ program, dateKey: date, data: { [date]: { workout } } }).actionOrder).toEqual(["cardio:" + run.id]);
    workout.cardioSessions = { pm: { miles: 3 } };
    expect(buildWatchPlan({ program, dateKey: date, data: { [date]: { workout } } }).actionOrder).toEqual([]);
  });
});
