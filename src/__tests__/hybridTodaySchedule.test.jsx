// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { defaultDay, getDayName } from "../constants";
import { DEFAULT_SETTINGS } from "../data";
import { ThemeProvider } from "../theme";
import { TodayTab } from "../TodayTab";
import { liveTrainingWeek } from "../customTrainingDay";
import { ROAD_TRAIL_HYBRID, startRoadTrailHybrid } from "../plans/roadTrailHybrid";
import { flattenProgramLifting } from "../programSessions";

vi.mock("../oura", async (original) => ({ ...(await original()), isOuraConnected: async () => false }));
vi.mock("../whoop", async (original) => ({ ...(await original()), isWhoopConnected: async () => false }));
vi.mock("../strava/dataLoading", async (original) => ({ ...(await original()), isStravaConnected: async () => false }));

const friday = "2026-11-27";
const race = {
  kind: "runPlan", raceName: "January 10K", distance: "10k", raceDate: "2027-01-16", startDate: "2026-10-26",
  runsPerWeek: 4, longRunDay: "Saturday", qualityDay: "Tuesday", crossTraining: "none", startLongRunMin: 35,
  benchmark: null, benchmarkTest: "none",
};

afterEach(() => { cleanup(); vi.useRealTimers(); });

function mountSchedule({ dateKey = friday, start = "2026-11-23", racePlan = null, liftingComplete = false, partial = false, cardioComplete = false, onChangeStartDate = null, onSaveProgram = null } = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${dateKey}T12:00:00`));
  const todayName = getDayName(new Date());
  const day = defaultDay();
  const base = startRoadTrailHybrid(ROAD_TRAIL_HYBRID.program, start);
  if (racePlan) base.__raceBuild = racePlan;
  const data = { [dateKey]: day };
  const live = liveTrainingWeek({ program: base, data, dateKey, currentDateKey: dateKey });
  if (partial) {
    day.workout.sessionState = { am: { status: "partial" } };
    const [firstLift] = flattenProgramLifting(live[todayName]);
    day.workout.exercises[firstLift.name] = { sets: [{ done: true, weight: "50", reps: "8" }] };
  }
  if (liftingComplete) {
    for (const exercise of flattenProgramLifting(live[todayName])) {
      day.workout.exercises[exercise.name] = { sets: Array.from({ length: exercise.sets }, () => ({ done: true, weight: "50", reps: "8" })) };
    }
  }
  if (cardioComplete) day.workout.cardioSessions = { pm: { time: "27:30", modality: "run" } };
  function Harness() {
    const [program, setProgram] = useState(base);
    const resolved = liveTrainingWeek({ program, data, dateKey, currentDateKey: dateKey });
    return <ThemeProvider>
      <TodayTab todayName={todayName} todayData={day} updateToday={vi.fn()} showToast={vi.fn()} loaded
        program={resolved} baseProgram={program} onSaveProgram={onSaveProgram && (async (updated, options) => {
          if (await onSaveProgram(updated, options) === false) return false;
          setProgram(updated);
          return true;
        })} onChangeStartDate={onChangeStartDate} settings={{ ...DEFAULT_SETTINGS, onboarded: true }} allData={data}
        logDate={null} setLogDate={vi.fn()} ouraRecovery={null} setTab={vi.fn()} />
    </ThemeProvider>;
  }
  const { container } = render(<Harness />);
  return within(container.querySelector('[data-section="physique-os"]'));
}

describe("Road & Trail Hybrid on Today", () => {
  it.each([
    ["during week one", "2026-11-23", null],
    ["with a generated race plan", "2026-11-23", race],
    ["when the block starts today", friday, null],
  ])("offers Friday's upper-body session %s", async (_, start, racePlan) => {
    const card = mountSchedule({ start, racePlan });
    expect(card.getByRole("button", { name: "Start AM lift" })).toBeTruthy();
    expect(card.queryByText("Rest day, protected")).toBeNull();
    expect(card.getByRole("listitem", { name: "AM · Upper bodybuilding" })).toBeTruthy();
    if (!racePlan) expect(card.getByRole("button", { name: "Start PM run" })).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Start AM lift" }));
    const runner = await screen.findByRole("dialog", { name: /workout session/ });
    expect(within(runner).getByRole("heading", { name: "Plate-Loaded Incline Press" })).toBeTruthy();
  });

  it("offers the remaining run after Friday's lifts have been logged", () => {
    const card = mountSchedule({ liftingComplete: true });
    expect(card.getByRole("button", { name: "Start PM run" })).toBeTruthy();
    expect(card.getByRole("button", { name: "Box Score" })).toBeTruthy();
    expect(card.queryByRole("button", { name: "Start AM lift" })).toBeNull();
  });

  it("preserves Friday PM and the true AM exercise count after ending the lift early", () => {
    const card = mountSchedule({ partial: true });
    expect(card.getByRole("button", { name: "Start PM run" })).toBeTruthy();
    expect(card.getByText("Ended early · 1 set logged")).toBeTruthy();
    expect(card.queryByRole("button", { name: /(?:Start|Resume) session/ })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "Box Score" }));
    const summary = within(screen.getByRole("dialog", { name: "The Box Score" }));
    expect(summary.getByText("1 set logged in this session.")).toBeTruthy();
    expect(summary.queryByText(/1 of 1 exercises done/i)).toBeNull();
  });

  it.each(["move", "skip"])("keeps a completed AM lift when the athlete chooses to %s only the PM run, retries and undoes", async action => {
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const card = mountSchedule({ liftingComplete: true, onSaveProgram: save });
    const am = within(card.getByRole("listitem", { name: "AM · Upper bodybuilding" }));
    const completion = am.getByText(/^Completed · \d+ sets logged$/).textContent;
    expect(am.queryByRole("button", { name: /Move|Skip/ })).toBeNull();
    expect(card.getAllByRole("button", { name: "Start PM run" })).toHaveLength(1);
    const pm = within(card.getByRole("listitem", { name: "PM · Easy shakeout run" }));
    expect(pm.getByRole("button", { name: "Start PM run" })).toBeTruthy();
    fireEvent.click(pm.getByRole("button", { name: action === "move" ? "Move PM run" : "Skip PM run" }));
    const sheet = within(screen.getByRole("dialog", { name: "PM · Easy shakeout run" }));
    expect(sheet.queryByRole("button", { name: "Choose another session" })).toBeNull();
    expect(sheet.getByText(/after this change/).textContent).toMatch(/AM · Upper bodybuilding/);
    if (action === "move") fireEvent.change(sheet.getByRole("combobox"), { target: { value: "2026-11-28" } });
    else expect(sheet.queryByRole("combobox")).toBeNull();
    const confirm = sheet.getByRole("button", { name: action === "move" ? "Move this session" : "Skip this session" });
    fireEvent.click(confirm);
    expect(await sheet.findByRole("alert")).toBeTruthy();
    fireEvent.click(confirm);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(save.mock.calls[1][0].__sessionEdits.items).toMatchObject([{ from: friday, id: "pm", to: action === "move" ? "2026-11-28" : null }]);
    expect(card.getByText(action === "move" ? "Moved to Sat, Nov 28" : "Skipped")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Start PM run" })).toBeNull();
    expect(am.getByText(completion)).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Undo Easy shakeout run" }));
    await card.findByRole("button", { name: "Start PM run" });
    expect(save.mock.calls[2][0].__sessionEdits).toBeUndefined();
    expect(am.getByText(completion)).toBeTruthy();
  });

  it("keeps a recorded PM run and the completed AM lift visible without rescheduling or restarting either", () => {
    const card = mountSchedule({ liftingComplete: true, cardioComplete: true, onSaveProgram: vi.fn() });
    const pm = within(card.getByRole("listitem", { name: "PM · Easy shakeout run" }));
    expect(pm.getByText("Logged · 27:30")).toBeTruthy();
    expect(pm.queryByRole("button")).toBeNull();
    expect(card.getByText(/^Completed · \d+ sets logged$/)).toBeTruthy();
  });

  it("shows the selected midweek start on an empty day and offers to change it", () => {
    const onChangeStartDate = vi.fn();
    const card = mountSchedule({ dateKey: "2026-12-01", start: "2026-12-02", onChangeStartDate });
    expect(card.getByText("Road & Trail Hybrid starts Wed, Dec 2.")).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Change start date" }));
    expect(onChangeStartDate).toHaveBeenCalledOnce();
    expect(card.queryByText("Rest day, protected")).toBeNull();
    expect(card.queryByRole("button", { name: "Start AM lift" })).toBeNull();
  });

  it("keeps a current race run actionable while showing when the hybrid block starts", () => {
    const card = mountSchedule({ dateKey: "2026-11-24", start: "2026-11-30", racePlan: race });
    expect(card.getByText("Road & Trail Hybrid starts Mon, Nov 30.")).toBeTruthy();
    expect(card.getByRole("button", { name: "Start run" })).toBeTruthy();
    expect(card.queryByText("Rest day, protected")).toBeNull();
  });

  it("still identifies a scheduled rest day during the block", () => {
    const card = mountSchedule({ dateKey: "2026-11-29" });
    expect(card.getByText("Rest day, protected")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Start session" })).toBeNull();
  });
});
