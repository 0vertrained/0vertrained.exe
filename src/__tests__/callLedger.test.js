// src/__tests__/callLedger.test.js
// The call as an account: each signal's points, the score they add up to, and
// what made the call more cautious than the score alone.
import { describe, expect, it } from "vitest";
import { buildCallLedger, callReason } from "../callLedger";
import { calcRecoveryScore } from "../recovery";

const todayKey = "2026-12-25";
const night = (overrides = {}) => ({
  snapshot: {
    recovery: {
      score: 76, scoredDay: todayKey, availableMax: 100,
      ledger: [
        { key: "hrv", points: 19, max: 35, counted: true }, { key: "rhr", points: 20, max: 25, counted: true },
        { key: "sleep", points: 22, max: 25, counted: true }, { key: "temp", points: 15, max: 15, counted: true },
      ],
    },
    rawMetrics: { hrv: "53 ms", hrvMeta: { isFallback: false, isStale: false }, rhr: "60 bpm", sleep: "7.3h slept · 0.0h debt · 83/100 Oura sleep score" },
    hrv: { score: 19, zScore: "-1.48", confidence: "high", source: "raw sleep HRV" }, rhr: { score: 20, delta: "0.5", source: "raw sleep RHR" },
    sleep: { nightly: 22, source: "raw sleep components" }, temp: { deviation: "0.30", consecutiveNights: 0 }, sleepDebt: { debtHours: 0 },
    ...overrides,
  },
});
const easy = { call: "easy", stamp: "Easy", source: "today", score: 76 };
const oura = { score: 76, source: "oura" };

describe("buildCallLedger", () => {
  it("adds the night up to the score", () => {
    const { title, rows, score, outOf } = buildCallLedger({ call: easy, recovery: oura, load: night(), body: { soreness: "8" }, todayKey });
    expect(title).toBe("Overnight");
    expect(rows.map(({ name, note, points, max }) => `${name}: ${note}, ${points}/${max}`.replace(/\u00a0/g, " "))).toEqual([
      "HRV: 53 ms, well below baseline, 19/35", "Resting heart rate: 60 bpm, steady, 20/25",
      "Sleep: 7.3 h, no debt, 22/25", "Temperature: Near your usual, 15/15",
    ]);
    expect(rows.reduce((sum, row) => sum + row.points, 0)).toBe(score);
    expect(outOf).toBeNull();
  });

  it("says what turned the score's call into a more cautious one", () => {
    const limit = (options) => buildCallLedger({ call: easy, recovery: oura, load: night(), todayKey, ...options }).limit;
    expect(limit({ body: { soreness: "8" } })).toEqual({ cause: "Very sore, 8 out of 10", effect: "Train becomes Easy" });
    expect(limit({ body: { illnessOrInjury: true } }).cause).toBe("Illness or injury flagged");
    expect(limit({ call: { call: "capped", stamp: "Train — capped", source: "recovery", score: 90 }, verdict: { limiter: { key: "sleep" } }, load: night({ sleepDebt: { debtHours: 3.5 } }) }))
      .toEqual({ cause: "Sleep debt of 3h 30m", effect: "Push becomes Train — capped" });
    expect(limit({ call: { call: "train", stamp: "Train", source: "both", score: 76 } })).toEqual({ cause: "Nothing held it back", effect: "Train stands" });
  });

  it("keeps a signal that wasn't measured on the page, and says what the score is out of", () => {
    const load = night();
    load.snapshot.recovery = { ...load.snapshot.recovery, score: 72, availableMax: 85, ledger: load.snapshot.recovery.ledger.map((row) => row.key === "temp" ? { ...row, counted: false } : row) };
    const ledger = buildCallLedger({ call: { ...easy, score: 72 }, recovery: { ...oura, score: 72 }, load, todayKey });
    expect(ledger.rows[3]).toMatchObject({ note: "Not measured", points: 0, counted: false });
    expect(ledger.outOf).toBe(85);
  });

  it("does not add up another night's signals", () => {
    const load = night();
    load.snapshot.recovery.scoredDay = "2026-12-24";
    expect(buildCallLedger({ call: { ...easy, score: null }, recovery: null, load, todayKey }).rows).toEqual([]);
  });

  it("adds up the check-in when there is no wearable", () => {
    const body = { sleep: "8", soreness: "3", energy: "7", sleepQuality: "9", stress: "2", motivation: "7" };
    const recovery = calcRecoveryScore({ body }, null, todayKey);
    const ledger = buildCallLedger({ call: { call: "push", stamp: "Push", source: "today", score: recovery.score }, recovery, todayKey });
    expect(ledger.title).toBe("Your check-in");
    expect(ledger.rows.map((row) => row.name)).toEqual(["Sleep", "Soreness", "Energy", "Your other answers"]);
    // Each row is rounded for the page, so the sum can be a point out.
    expect(Math.abs(ledger.rows.reduce((sum, row) => sum + row.points, 0) - ledger.score)).toBeLessThanOrEqual(1);
  });

  it("reads WHOOP's own numbers when WHOOP was scored", () => {
    const load = night({ hrv: { zScore: "0.8", source: "whoop recovery HRV (fallback)" }, rhr: { delta: "-2.4", source: "whoop recovery RHR (fallback)" }, sleep: { source: "whoop sleep performance (fallback)" }, rawMetrics: {} });
    load.whoopGrouped = { [todayKey]: { recovery: { score: { hrv_rmssd_milli: 61.4, resting_heart_rate: 52 } }, sleep: { score: { sleep_performance_percentage: 82 } } } };
    const notes = buildCallLedger({ call: easy, recovery: { score: 76, source: "whoop" }, load, todayKey }).rows.map((row) => row.note.replace(/\u00a0/g, " "));
    expect(notes.slice(0, 3)).toEqual(["61 ms, above baseline", "52 bpm, 2.4 below baseline", "82% of what you needed, no debt"]);
  });
});

describe("callReason", () => {
  it("gives how you feel, then the night", () => {
    expect(callReason({ call: easy, checkin: { flags: ["very_sore"] }, load: night(), todayKey })).toBe("You’re very sore, and last night’s HRV was well below your baseline.");
    expect(callReason({ call: easy, checkin: { flags: [] }, load: night(), todayKey })).toBe("Last night’s HRV was well below your baseline.");
    expect(callReason({ call: easy, checkin: { flags: ["very_sore", "slept_poorly"] }, todayKey })).toBe("You’re very sore, and you slept poorly.");
  });

  it("has something true to say on an ordinary day and on a good one", () => {
    const train = { call: "train", stamp: "Train" };
    expect(callReason({ call: train, checkin: { flags: [] }, load: night({ hrv: { score: 24, zScore: "0" } }), todayKey })).toBe("Last night’s signals are close to your usual.");
    expect(callReason({ call: { call: "push" }, checkin: { flags: [] }, load: night({ hrv: { score: 32, zScore: "1.2" } }), todayKey })).toBe("Last night’s HRV was above your baseline.");
    expect(callReason({ call: train, decision: { primaryAction: "Keep the plan." }, todayKey })).toBe("Keep the plan.");
  });
});
