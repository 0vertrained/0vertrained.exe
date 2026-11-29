import { describe, expect, it } from "vitest";
import { weeklyStrength } from "../weeklyStrength";

const week = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"];
const planned = (weight, reps, extra = {}) => ({ weight, reps, done: true, ...extra });
const bench = (...sets) => ({ workout: { exercises: { "Bench Press": { sets } } } });
const free = (weight, reps) => ({ id: "free-a", title: "Free lifting", aliases: { bench: ["Bench Press"] },
  sets: [{ name: "Barbell Bench Press", movementID: "bench", trackingMode: "loaded_reps", values: { weight, reps } }] });

describe("confirmed weekly strength results", () => {
  it("includes a Watch workout and substitutes under the performed name, excluding drafts, warmups, assistance and empty snapshots", () => {
    const data = {
      [week[0]]: bench(planned("300", "20", { done: false }), planned("500", "1", { type: "warmup" }), planned("185", "6")),
      [week[1]]: { workout: { exercises: {
        "Leg Press": { performedName: "Hack Squat", sets: [planned("150", "10")] },
        "Assisted Pull-Up": { sets: [planned(250, 5)] }, "Farmer Carry": { sets: [{ done: true, weight: 190, distance: 25 }] },
      }, freeLifts: { a: free(185, 8), undone: { sets: [] } } } },
      [week[2]]: bench(planned("", 10), planned("999", 0), planned(75, 5, { done: false })),
    };
    const { totalVolume, bestSets } = weeklyStrength(data, week);
    expect(totalVolume).toBe(185 * 14 + 150 * 10);
    expect(bestSets).toMatchObject([{ name: "Barbell Bench Press", weight: 185, reps: 8, date: week[1], previous: { date: week[0], reps: 6 } },
      { name: "Hack Squat", reps: 10 }]);
  });
  it("compares the best reps at the same load on the nearest earlier day with the same set type", () => {
    const data = {
      "2026-10-30": bench(planned(220.462262, 9)),
      "2026-11-20": bench(planned(220.462262, 5), planned(220.462262, 6)),
      "2026-11-21": bench(planned(220.462262, 12, { type: "drop" }), planned(215, 8)),
      [week[0]]: { workout: { freeLifts: { a: free(220.462262, 8) } } },
      "2026-12-01": bench(planned(330, 20)),
    };
    const summary = weeklyStrength(data, week);
    expect(summary.bestSets[0]).toMatchObject({ date: week[0], weight: 220.462262, reps: 8, previous: { date: "2026-11-20", reps: 6 } });
    expect(summary.totalVolume).toBeCloseTo(220.462262 * 8);
  });
  it("breaks equal load and reps by newest date without comparing against a later performance", () => {
    const data = { [week[0]]: bench(planned(185, 8)), [week[2]]: bench(planned(185, 8)), [week[3]]: bench(planned(185, 5)) };
    expect(weeklyStrength(data, week).bestSets[0]).toMatchObject({ date: week[2], reps: 8, previous: { date: week[0], reps: 8 } });
  });
});
