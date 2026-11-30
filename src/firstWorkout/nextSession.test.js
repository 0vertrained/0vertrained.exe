import { describe, expect, it } from "vitest";
import { previewReport } from "../../scripts/beta-workout-report.mjs";
import { completePreviews, matchingSessionDate, nextSessionPreview, recordPreview, wasPreviewed } from "./nextSession";

const today = "2026-11-29";
const tomorrow = "2026-11-30";
const opened = today + "T14:10:00Z";
const finished = tomorrow + "T16:10:00Z";
const set = { done: true, reps: 8, weight: 100 };
const saved = { date: today, kind: "lift", name: "Bench Press", mode: "loaded_reps", set };
const lift = { name: saved.name, sets: 1, reps: "6-8" };
const session = { id: "bench", title: "Upper strength", lifting: [lift] };
const run = { id: "pm", title: "Easy evening", cardio: { type: "Easy Run", miles: 3 } };
const day = (workout = {}) => ({ workout });
const planned = { Sunday: { sessions: [session, run] }, Monday: { sessions: [session] } };
const logged = { exercises: { [saved.name]: { sets: [set] } } };

describe("training preview", () => {
  it("offers the remaining PM run and explains the comparison to real recorded distance", () => {
    const entries = { [today]: day(logged), "2026-11-26": day({ cardio: { modality: "run", miles: 4 } }) };
    const next = nextSessionPreview({ program: planned, today, entries });
    expect(next).toMatchObject({ title: "Easy evening", date: today, rule: { session: "pm" } });
    expect(next.lines[0].reason).toMatch(/logged 4 mi.*shorter/);
    const withWorkout = workout => matchingSessionDate(next.rule, { [today]: day(workout) }, today);
    expect(withWorkout({ cardioSessions: { pm: { type: "Row", miles: 3 } } })).toBeNull();
    expect(withWorkout({ cardioSessions: { other: { type: "Run", miles: 3 } } })).toBeNull();
    expect(withWorkout({ cardio: { type: "Run", miles: 3, unplanned: true } })).toBeNull();
    expect(withWorkout({ cardio: { type: "Run", miles: 3, activityRefs: [{ source: "apple" }] } })).toBeNull();
    expect(withWorkout({ cardioSessions: { pm: { type: "Easy Run", time: "25:00" } } })).toBe(today);
  });

  it("uses the same progression prescription as the runner, preserves units, and never completes a partial or empty session", () => {
    const program = { Sunday: { sessions: [session] }, Monday: { sessions: [session] } };
    const entries = { [today]: day(logged) };
    const next = nextSessionPreview({ program, today, entries, unit: "kg" });
    expect(next.date).toBe(tomorrow);
    expect(next.lines[0].target).toContain("kg");
    expect(next.lines[0].reason).toMatch(/reached 8 reps/);
    expect(next.lines[0].basis).toMatch(/Nov 29/);
    expect(matchingSessionDate(next.rule, { [tomorrow]: day({ sessionState: { bench: { status: "complete" } } }) }, tomorrow)).toBeNull();
    expect(matchingSessionDate(next.rule, { [tomorrow]: day({ ...logged, sessionState: { bench: { status: "partial" } } }) }, tomorrow)).toBeNull();
    expect(matchingSessionDate(next.rule, { [tomorrow]: day(logged) }, tomorrow)).toBe(tomorrow);
  });

  it("tracks an unscheduled first lift only after a later matching set, surviving reload, retries and reordered JSON", () => {
    const next = nextSessionPreview({ today, saved, entries: {}, unit: "kg" });
    expect(next.lines[0].target).toContain("45.36");
    expect(next.lines[0].reason).toMatch(/baseline/);
    const source = recordPreview(day(logged), next.rule, opened);
    expect(recordPreview(source, Object.fromEntries(Object.entries(next.rule).reverse()), opened)).toBe(source);
    expect(wasPreviewed({ [today]: source }, next.rule)).toBe(true);
    expect(completePreviews(source, { [today]: source }, today, opened)).toBe(source);
    const lower = day({ exercises: { "Bench Press": { sets: [{ ...set, weight: 75 }] } } });
    expect(completePreviews(source, { [tomorrow]: lower }, tomorrow, finished)).toBe(source);
    const completed = completePreviews(JSON.parse(JSON.stringify(source)), { [tomorrow]: day(logged) }, tomorrow, finished);
    expect(completed.nextSessionPreviews.completed).toEqual([finished]);
    expect(completePreviews(completed, { [tomorrow]: day(logged) }, tomorrow, finished)).toBe(completed);
  });

  it("matches a timed carry against logged seconds and load", () => {
    const name = "Suitcase Carry";
    const carry = { done: true, weight: 35, duration: 40 };
    const next = nextSessionPreview({ today, saved: { date: today, kind: "lift", name, mode: "carry", set: carry } });
    expect(next.rule).toMatchObject({ measure: "duration", amount: 40 });
    const match = duration => matchingSessionDate(next.rule, { [tomorrow]: day({ exercises: {
      [name]: { trackingMode: "carry", sets: [{ ...carry, duration }] },
    } }) }, tomorrow);
    expect(match(35)).toBeNull();
    expect(match(40)).toBe(tomorrow);
  });

  it("gives a setup-free run a baseline, ignores shorter sessions, other sports and old results", () => {
    const next = nextSessionPreview({ today, saved: { date: today, kind: "cardio", block: { type: "Run", time: "26:00" } } });
    expect(next.lines[0].target).toBe("26 min");
    const entries = { [today]: day({ cardio: { type: "Run", time: "35:00" } }), [tomorrow]: day({ cardio: { type: "Bike", time: "40:00" },
      cardioSessions: { short: { type: "Run", time: "05:00" } } }) };
    expect(matchingSessionDate(next.rule, entries, tomorrow)).toBeNull();
    entries[tomorrow].workout.cardioSessions.newRun = { type: "Run", time: "26:00" };
    expect(matchingSessionDate(next.rule, entries, tomorrow)).toBe(tomorrow);
    expect(nextSessionPreview({ program: { Sunday: { type: "Rest" } }, today, entries })).toBeNull();
  });

  it("counts distinct opened recommendations and completions using only the receipt timestamps", () => {
    const rows = [{ user_id: "a", opens: [opened, opened], completions: [finished, null] },
      { user_id: "b", opens: [opened], completions: ["2027-01-01"] },
      { user_id: "c", opens: ["2026-10-01"], completions: [finished] }];
    expect(previewReport(rows, today, finished)).toEqual({ distinctPreviewsOpened: 3, recommendedSessionsCompleted: 1,
      athletesWhoPreviewed: 2, athletesWhoCompleted: 1 });
  });
});
