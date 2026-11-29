import { describe, expect, it } from "vitest";
import { activationReport } from "../../scripts/beta-workout-report.mjs";

const since = "2026-11-29T00:00:00.000Z";
const end = "2026-12-07T00:00:00.000Z";
const later = "2026-11-29T04:00:00.000Z";
const profiles = [
  { id: "new", created_at: since }, { id: "return", created_at: "2026-01-12" },
  { id: "unseen", created_at: "2026-01-12" }, { id: "recent", created_at: "2026-12-06T12:00:00Z" },
];
const event = (user_id, name, client_at) => ({ user_id, name: "first_workout_" + name, client_at });
const receipt = (user_id, entry_date, at) => ({ user_id, entry_date, at });

describe("aggregate beta workout report", () => {
  it("counts unique accounts, distinct training dates and the original save time, including backfills", () => {
    const events = [event("new", "choice_shown", later), event("new", "logger_started", later),
      event("new", "logger_started", later), event("return", "choice_shown", later)];
    const result = activationReport(profiles, [
      receipt("new", "2026-10-22", later), receipt("new", "2026-10-22", "2026-11-30"),
      receipt("new", "2026-10-23", "2026-12-01"), receipt("unseen", "2026-11-29", later),
      receipt("return", "2026-11-25", since), receipt("return", "2026-11-26", later),
      receipt("recent", "2026-12-06", end),
    ], events, since, end);
    expect(result.newSignups).toMatchObject({ accounts: 2, eligible24h: 1, eligible7d: 1,
      loggedFirstWorkoutByObservationEnd: 2, loggedSecondDistinctWorkoutDayByObservationEnd: 1,
      choiceShown24h: 1, loggerStarted24h: 1, loggedFirstWorkout24h: 1, medianHoursToFirstAmong24hSaves: 4, loggedSecondDistinctWorkoutDay7d: 1 });
    expect(result.returningFirstWorkoutChoosers).toMatchObject({ accounts: 1, eligible24h: 1,
      loggedFirstWorkout24h: 1, loggedSecondDistinctWorkoutDay7d: 0 });
    expect(JSON.stringify(result)).not.toContain("2026-10-22");
  });

  it("exposes missing optional event storage separately from a measured zero and ignores missing legacy timestamps", () => {
    const result = activationReport(profiles, [receipt("new", "2026-11-29", null)], null, since, end);
    expect(result.returningFirstWorkoutChoosers).toBeNull();
    expect(result.newSignups).toMatchObject({ choiceShown24h: null, loggerStarted24h: null,
      loggedFirstWorkout24h: 0, medianHoursToFirstAmong24hSaves: null, loggedSecondDistinctWorkoutDay7d: 0 });
  });
});
