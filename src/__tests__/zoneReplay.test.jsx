import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ZoneReplay } from "../sections/ZoneReplay";
import { readZoneReplay, zoneReturns, zoneSummary } from "../watch/zoneReplay";
import { detailWrites } from "../watch/healthRuns";
import { applyWatchEvents, buildWatchWeek } from "../watch/watchPlan";
import { rehearsalAttempt } from "../rehearsal/attempts";

afterEach(cleanup);
const date = "2026-12-01";
const replay = { version: 1, spans: [[5, 25, 2, 2], [25, 35, 3, 2], [35, 45, 2, 2],
  [45, 55, 3, 0], [65, 80, 4, 3], [85, 100, 3, 3]] };
const marks = [{ checkpointId: "summit", name: "Summit aid", kind: "aid", meters: 220, elapsedSeconds: 45, departedSeconds: 65, status: "taken" },
  { checkpointId: "finish", name: "Finish", kind: "finish", meters: 440, elapsedSeconds: 100, status: "taken" }];
const event = { type: "rehearsal", id: "attempt", courseId: "hill", owner: "athlete", name: "Climb", date,
  startedAt: date + "T08:00:00Z", endedAt: date + "T08:01:50Z", distanceMeters: 440, marks, zoneReplay: replay };

it("sends per-leg prescriptions and accepts measured Watch evidence once for the right athlete", () => {
  const course = { id: "hill", name: "Climb", date, points: [{ lat: 35, lon: -106 }, { lat: 35.01, lon: -106 }],
    checkpoints: [{ id: "summit", pointIndex: 1, name: "Summit", kind: "finish", targetZone: 3 }] };
  const week = buildWatchWeek({ program: { __rehearsal: course }, todayKey: date });
  expect(week.rehearsal.checkpoints[0].targetZone).toBe(3);
  const args = { owner: "athlete", events: [event, event, { ...event, id: "wrong", owner: "other" }], currentDateKey: date };
  const first = applyWatchEvents({ ...args, data: {} });
  expect(first.writes.map(w => w.path)).toEqual(["workout.raceRehearsals.attempt"]);
  expect(first.writes[0].value.zoneReplay).toEqual({ ...replay, durationSeconds: 110 });
  expect(applyWatchEvents({ ...args, data: first.days }).writes).toEqual([]);
  expect(detailWrites({ elapsedSeconds: 110, zoneReplay: replay }, "workout.cardioSessions.pm")).toEqual([
    { path: "workout.cardioSessions.pm.zoneReplay", value: first.writes[0].value.zoneReplay }]);
});

it("preserves legacy checkpoint history and drops only malformed optional zone evidence", () => {
  for (const bad of [null, { ...replay, version: 8 }, { version: 1, spans: [[0, 3, 2, 2], [2, 4, 4, 2]] },
    { version: 1, spans: [[0, 120, 3, 2]] }, { version: 1, spans: [[0, 10, 0, 2]] }]) {
    const result = rehearsalAttempt({ ...event, zoneReplay: bad });
    expect(result.zoneReplay).toBeUndefined();
    expect(result.marks).toHaveLength(2);
  }
  expect(readZoneReplay({ version: 1, spans: Array(2049).fill([0, 1, 2, 2]) })).toBeNull();
});

it("compares only observed seconds, distinguishes gaps, and excludes station dwell from checkpoint legs", () => {
  expect(zoneSummary(replay.spans, 0, 110)).toEqual({ measured: 80, targeted: 70, on: 45, above: 25 });
  expect(zoneReturns(replay.spans)).toEqual([{ at: 35, seconds: 10 }]);
  const changedTarget = [[0, 30, 4, 2], [30, 45, 3, 3]];
  expect(zoneReturns(changedTarget)).toEqual([]);
  render(<ZoneReplay replay={replay} marks={marks} elapsedSeconds={110} />);
  fireEvent.click(screen.getByText("Heart rate zone replay"));
  expect(screen.getByText("0:45 on target · 0:25 above target")).toBeTruthy();
  expect(screen.getByText("0:30 without a zone reading")).toBeTruthy();
  const legs = within(screen.getByRole("list", { name: "Effort by checkpoint" }));
  expect(legs.getByText("0:10 above target")).toBeTruthy();
  expect(legs.getByText("0:15 above target")).toBeTruthy();
  const slider = screen.getByRole("slider");
  fireEvent.change(slider, { target: { value: "54" } });
  expect(slider.getAttribute("aria-valuetext")).toContain("No target, At Summit aid");
  fireEvent.change(slider, { target: { value: "83" } });
  expect(slider.getAttribute("aria-valuetext")).toContain("No reading, Approaching Finish");
  expect(screen.getByText("At 0:35 · back on target after 0:10 above")).toBeTruthy();
});
