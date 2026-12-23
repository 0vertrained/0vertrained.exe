// src/__tests__/liftLog.test.js
// The session as a training log: what each line says, and which day the
// facing page is headed with.
import { describe, expect, it } from "vitest";
import { buildLiftLog, lastTrained, lastTrainedName, logLine } from "../workout/liftLog";

const done = (weight, reps, extra = {}) => ({ weight: String(weight), reps: String(reps), done: true, ...extra });
const day = (exercises) => ({ workout: { exercises: Object.fromEntries(Object.entries(exercises).map(([name, sets]) => [name, { sets }])) } });
const todayKey = "2026-12-25";
const data = {
  "2026-11-27": day({ "Barbell Row": [done(172.5, 5), done(172.5, 6)] }),
  "2026-12-04": day({ "Barbell Row": [done(175, 6), done(175, 6)] }),
  "2026-12-11": day({ "Barbell Row": [done(177.5, 6), done(177.5, 5)], "Face Pulls": [done(40, 20)] }),
  "2026-12-18": day({ "Barbell Row": [done(180, 5), done(180, 5)], "Weighted Pull-Ups": [done(25, 8), done(25, 7)] }),
};
const lifting = [{ name: "Barbell Row", sets: 2, reps: "4-6" }, { name: "Weighted Pull-Ups", sets: 2, reps: "8" }, { name: "Face Pulls", sets: 1, reps: "20" }, { name: "Hammer Curls", sets: 2, reps: "12" }];

describe("buildLiftLog", () => {
  const log = buildLiftLog({ lifting, workoutData: { exercises: { "Barbell Row": { sets: [done(180, 6)] } } }, data, todayKey });

  it("puts a lift's last sessions beside today's sets", () => {
    expect(log[0].past.map((session) => session.date)).toEqual(["2026-12-18", "2026-12-11", "2026-12-04", "2026-11-27"]);
    expect(log[0].sets.map((set) => set.done)).toEqual([true, false]);
    // The open set reads as it would be logged, from today's target.
    expect(log[0].sets[1].set).toMatchObject({ weight: "180" });
    expect(Number(log[0].sets[1].set.reps)).toBeGreaterThan(0);
  });

  it("follows a swap to the lift that is being done", () => {
    const [row] = buildLiftLog({ lifting: [lifting[3]], workoutData: { exercises: { "Hammer Curls": { performedName: "Face Pulls", sets: [] } } }, data, todayKey });
    expect(row).toMatchObject({ name: "Face Pulls" });
    expect(row.past[0].date).toBe("2026-12-11");
  });

  it("heads the page with the day most of the lifts share", () => {
    expect(lastTrained(log)).toBe("2026-12-18");
    expect(lastTrained([{ past: [] }])).toBeNull();
    expect(lastTrainedName("2026-12-18", todayKey)).toBe("Last Friday");
    expect(lastTrainedName("2026-12-24", todayKey)).toBe("Yesterday");
    expect(lastTrainedName("2026-12-17", todayKey)).toBe("Last time");
    expect(lastTrainedName(null, todayKey)).toBe("Last time");
  });
});

describe("logLine", () => {
  const text = (sets, exercise, unit) => {
    const line = logLine(sets, exercise, unit);
    return [line.load, ...line.cells.map((cell) => cell.load ? `${cell.text}@${cell.load}` : cell.text)].join(" ");
  };

  it("says the load once", () => {
    expect(text([done(180, 5), done(180, 6)], { name: "Barbell Row" })).toBe("180 5 6");
    expect(text([done(100, 5)], { name: "Barbell Row" }, "kg")).toBe("45.36 5");
  });

  it("gives a set at another load its own", () => {
    expect(text([done(185, 5), done(155, 8)], { name: "Barbell Row" })).toBe("185 5 8@155");
    expect(text([done(180, 6), done(195, 4), done(180, 6)], { name: "Barbell Row" })).toBe("180 6 4@195 6");
  });

  it("reads every way a lift is tracked", () => {
    expect(text([done(25, 8)], { name: "Weighted Pull-Ups" })).toBe("+25 8");
    expect(text([done("", 12)], { name: "Push-Up" })).toBe("BW 12");
    expect(text([{ assistance: "40", reps: "8" }], { name: "Assisted Dip" })).toBe("−40 8");
    expect(logLine([{ weight: "70", distance: "40" }], { name: "Farmer Carry" })).toMatchObject({ load: "70", counts: "yards", cells: [{ text: "40" }] });
    expect(logLine([{ duration: "45" }], { name: "Plank" })).toMatchObject({ load: "", counts: "seconds", cells: [{ text: "45" }] });
  });

  it("shows a dash for what isn't known yet", () => {
    expect(text([{ weight: "", reps: "8" }], { name: "Barbell Row" })).toBe("— 8");
    expect(text([], { name: "Barbell Row" })).toBe("");
  });
});
