import { describe, expect, it } from "vitest";
import { applyWatchEvents, buildWatchWeek } from "../watch/watchPlan";
import { freeLiftSessions } from "../freeLiftHistory";
import { entryBackupError, restoreEntryBackup } from "../entryBackup";
import { computeSessionLoad, hasLoggedWorkout } from "../loadModel";
import { buildAthleteTimeline, summarizeTimeline } from "../athleteTimeline";
import { buildWeeklyMuscleVolume } from "../muscleVolume";
import { dayHasContent } from "../dayZero";
import { lastSessionSets } from "../setGhosts";
import { getExerciseSessions } from "../progressionEngine";
import { freeLiftWorkouts } from "../watch/freeLiftCatalog";

const owner = "athlete-a";
const date = "2026-11-28";
const start = date + "T23:30:00Z";
const end = "2026-11-29T00:01:00Z";
const uuid = n => "aaaaaaaa-bbbb-4ccc-8ddd-" + String(n).padStart(12, "0");
const workoutID = uuid(1);
const set = (n, movementID = "barbell-bench-press", values = { reps: 8, weight: 220.462262 }) => ({
  id: uuid(10 + n), movementID, values, at: end,
});
const event = (revision, sets, extra = {}) => ({
  v: 1, type: "freeLift", owner, date, workoutID, id: uuid(100 + revision), revision, startedAt: start,
  at: end, finished: false, sets, ...extra,
});
const apply = (events, data = {}) => applyWatchEvents({ owner, data, events, currentDateKey: date });

describe("Watch free lifting", () => {
  it("keeps free and scheduled sessions separate, deduplicates snapshots, and pins a late finish to the starting day", () => {
    const scheduled = { exercises: { Squat: { sets: [{ reps: 1, weight: 100, done: true }] } }, sessionState: { pm: { status: "skipped" } } };
    const finished = event(2, [set(1)], { finished: true, endedAt: end, durationSeconds: 1860, averageHeartRate: 108, activeEnergy: 122, templateID: freeLiftWorkouts[0].id });
    const result = apply([finished, event(1, []), JSON.stringify(finished)], { [date]: { workout: scheduled } });
    expect(result.applied).toBe(1);
    expect(result.writes).toHaveLength(1);
    expect(Object.keys(result.days)).toEqual([date]);
    const day = result.days[date];
    expect(day.workout).toMatchObject(scheduled);
    expect(day.workout.freeLifts[workoutID]).toMatchObject({ title: freeLiftWorkouts[0].name, endedAt: end, activeEnergy: 122, sets: [set(1)] });
    expect(apply([finished], result.days).writes).toEqual([]);
    expect(computeSessionLoad(day)).toMatchObject({ volume: 1864, durationSource: "mixed", hasWorkout: true });
    expect(buildWeeklyMuscleVolume(result.days)[0].totalSets).toBe(2);
    expect(summarizeTimeline(buildAthleteTimeline(result.days))).toMatchObject({ recentTrainingDays: 1, recentVolume: 1864 });
    expect(lastSessionSets(result.days, "Bench Press", "2026-11-30").sets).toEqual([{ weight: "220.462262", reps: "8" }]);
    expect(getExerciseSessions(result.days, "Barbell Bench Press", "2026-11-30")).toHaveLength(1);
    expect(entryBackupError(result.days)).toBeNull();
    expect(restoreEntryBackup(result.days)[date].workout.freeLifts).toEqual(day.workout.freeLifts);
  });

  it("uses the most recent confirmed session when the same movement was also scheduled that day", () => {
    const scheduled = at => ({ [date]: { workout: { exercises: { "Barbell Bench Press": {
      sets: [{ done: true, weight: "135", reps: "6", completedAt: at }],
    } } } } });
    const logged = at => apply([event(1, [set(1)])], scheduled(at)).days;
    expect(lastSessionSets(logged(start), "Barbell Bench Press", "2026-11-30").sets[0].weight).toBe("220.462262");
    expect(lastSessionSets(logged("2026-11-29T02:00:00Z"), "Barbell Bench Press", "2026-11-30").sets[0].weight).toBe("135");
  });

  it("hides empty undo tombstones and never resurrects stale sets on retransmission", () => {
    const saved = apply([event(1, [set(1)]), event(2, [])]).days;
    expect(freeLiftSessions(saved[date].workout)).toEqual([]);
    expect(dayHasContent(saved[date])).toBe(false);
    expect(hasLoggedWorkout(saved[date])).toBe(false);
    expect(buildAthleteTimeline(saved)).toEqual([]);
    expect(apply([event(1, [set(1)])], saved).applied).toBe(0);
    const next = apply([event(3, [set(3, "plank", { duration: 30 })])], saved);
    expect(dayHasContent(next.days[date])).toBe(true);
    expect(hasLoggedWorkout(next.days[date])).toBe(true);
  });

  it("refuses partial, malformed and foreign snapshots without releasing the Watch copy", () => {
    const events = [
      event(1, [set(1)], { owner: "another" }), event(2, [set(1)], { owner: null }),
      event(3, [set(1)], { workoutID: "__proto__" }), event(4, [set(1), set(1)]),
      event(5, [set(1), set(2, "unknown-movement")]), event(6, [set(1, "pull-up", { reps: 2.5 })]),
      event(7, [set(1, "plank", { reps: 10 })]), event(8, [set(1, "assisted-pull-up", { reps: 8 })]),
    ];
    expect(apply(events)).toEqual({ applied: 0, writes: [], days: {}, processed: [] });
  });

  it("seeds only today's Watch plan with recent confirmed values in native units for all five tracking modes", () => {
    const previous = "2026-11-27";
    const data = { [previous]: { workout: { exercises: {
      "Bench Press": { sets: [{ done: true, weight: "135", reps: "6" }, { done: false, weight: "300", reps: "2" }] },
      "Farmer Carry": { sets: [{ done: true, distance: "100", weight: "40" }] },
    } } } };
    const rows = [set(1), set(2, "pull-up", { reps: 4 }), set(3, "assisted-pull-up", { assistance: 0, reps: 5 }),
      set(4, "plank", { duration: 45 })];
    const saved = { ...data, ...apply([event(1, rows)], data).days };
    const [today, ...rest] = buildWatchWeek({ owner, data: saved, todayKey: date, weightUnit: "kg" }).days;
    expect(today.freeLiftLastValues).toEqual({
      "barbell-bench-press": rows[0].values, "pull-up": rows[1].values, "assisted-pull-up": rows[2].values,
      plank: rows[3].values, "farmer-carry": { distance: 91.44, weight: 40 },
    });
    expect(today.freeLiftLastAt["barbell-bench-press"]).toBe(end);
    expect(rest.every(day => !day.freeLiftLastValues)).toBe(true);
  });
});
