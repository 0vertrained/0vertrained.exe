// Progress, mounted: the home leads with the likely limiter and the doors to
// each trend; every trend is a screen with its own Back; History finds a day,
// opens it read-only and hands editing to Today.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider, useShellBar } from "../ui/shell";
import { ProgressTab } from "../ProgressTab";
import { daySummary } from "../ProgressHistory";
import { getTodayKey } from "../constants";

const GOALS = { calories: 3400, protein: 200, carbs: 380, fats: 95, water: 128, workouts: 5, miles: 15 };
const pad = (value) => String(value).padStart(2, "0");
const keyDaysAgo = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const set = (weight, reps) => ({ weight: String(weight), reps: String(reps), rir: "2", done: true });

// Fourteen logged days ending today: a bench session every other day that
// gets heavier, a run on the days between, food and a check-in every day.
function logged() {
  const data = {};
  for (let offset = 13; offset >= 0; offset--) {
    const lifting = offset % 2 === 0;
    data[keyDaysAgo(offset)] = {
      workout: {
        exercises: lifting ? { "Bench Press": { sets: [set(225 - offset * 2, 5), set(205, 6), set(205, 6)] } } : {},
        cardio: lifting ? {} : { miles: "3", time: "27:00", pace: "9:00" },
        notes: offset === 3 ? "Left knee felt stiff on the warm-up" : "",
      },
      nutrition: { calories: "2800", protein: offset === 0 ? "205" : "170", carbs: "300", fats: "80", water: "100" },
      body: { weight: String(182 + offset * 0.1), sleep: "7.5", energy: "7", soreness: "3" },
    };
  }
  return data;
}

// The shell's top bar, reduced to what a screen asked it to show.
function Bar() {
  const bar = useShellBar();
  if (!bar) return null;
  return <header data-testid="bar"><h1>{bar.title}</h1>{bar.back && <button type="button" onClick={bar.onBack}>{`Back to ${bar.back}`}</button>}</header>;
}

function mount(props = {}) {
  const calls = { updateEntryAtDate: vi.fn(), showToast: vi.fn(), onOpenDay: vi.fn() };
  const view = render(
    <ThemeProvider>
      <ShellProvider>
        <Bar />
        <ProgressTab data={logged()} settings={{ goals: GOALS }} program={{}} loaded {...calls} {...props} />
      </ShellProvider>
    </ThemeProvider>
  );
  return { ui: within(view.container), container: view.container, ...calls };
}

describe("Progress home", () => {
  it("leads with one likely limiter and a way into the weekly review", () => {
    const { ui, container } = mount();
    const card = within(container.querySelector('[data-section="ov-verdict"]'));
    expect(card.getByText("The last 7 days · likely limiter")).toBeTruthy();
    expect(card.getByRole("heading", { level: 2 }).textContent).toBe("Protein and fueling");
    expect(card.getByText(/^17\d g a day on average against a 200 g goal · Get protein in earlier in the day\.$/)).toBeTruthy();
    expect(ui.getByRole("button", { name: "Open the weekly review" })).toBeTruthy();
    // No top bar of its own: the tab's title stands.
    expect(ui.queryByTestId("bar")).toBeNull();
  });

  it("lists the five trends, each with a fact from the log", () => {
    const { container } = mount();
    const rows = [...container.querySelectorAll('[data-section="ov-trends"] button')].map((row) => row.textContent);
    expect(rows.map((text) => text.match(/^(Strength|Running|Body|Recovery|History)/)?.[1])).toEqual(["Strength", "Running", "Body", "Recovery", "History"]);
    expect(rows[0]).toMatch(/Heaviest in the last 7 days: Bench Press, 225\slb/);
    expect(rows[4]).toMatch(/14 days logged, searchable/);
  });

  it("offers the Sunday Edition only while one is out", () => {
    const onOpenEdition = vi.fn();
    const out = mount({ onOpenEdition });
    fireEvent.click(out.ui.getByRole("button", { name: /^The Sunday Edition is out/ }));
    expect(onOpenEdition).toHaveBeenCalledTimes(1);
    expect(mount().ui.queryByRole("button", { name: /Sunday Edition/ })).toBeNull();
  });

  it("states the streak as a fact, with no pressure attached", () => {
    const { ui } = mount();
    expect(ui.getByText("Logging streak: 14 days.")).toBeTruthy();
    expect(ui.queryByText(/don.t break|keep it alive|at risk|lose your streak/i)).toBeNull();
  });
});

describe("Progress screens", () => {
  it("opens the weekly review with one recommendation, the numbers and a way back", () => {
    const { ui } = mount();
    fireEvent.click(ui.getByRole("button", { name: "Open the weekly review" }));
    expect(within(ui.getByTestId("bar")).getByRole("heading").textContent).toBe("Weekly review");
    expect(ui.getByText("One recommendation")).toBeTruthy();
    expect(ui.getByRole("table", { name: "The week in numbers" })).toBeTruthy();
    // Adherence has room either side, so it is called on target and says what that means.
    expect(ui.getByRole("rowheader", { name: "Protein on target" })).toBeTruthy();
    expect(ui.getByText("On target means protein at 90% of your goal or more, and calories within 10% of it.")).toBeTruthy();
    expect(ui.getByText(/^Likely limiter: protein and fueling\.$/)).toBeTruthy();
    expect(ui.getByText("This review never changes a target. You change them yourself in Settings.")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Back to Progress" }));
    expect(ui.getByRole("button", { name: "Open the weekly review" })).toBeTruthy();
    expect(ui.queryByTestId("bar")).toBeNull();
  });

  it("records an intention today and a separate follow-through on last week's recommendation", () => {
    const data = logged();
    const priorDate = keyDaysAgo(7);
    const prior = { response: "approved", title: "Protect recovery next week", recommendationKind: "recovery", recordedOn: priorDate };
    data[priorDate].intelligence = { weeklyCoachReviewResponse: prior };
    const { ui, updateEntryAtDate } = mount({ data });
    fireEvent.click(ui.getByRole("button", { name: "Open the weekly review" }));
    fireEvent.click(ui.getByRole("button", { name: "I’ll try it" }));
    const [date, path, intent] = updateEntryAtDate.mock.calls[0];
    expect(date).toBe(getTodayKey());
    expect(path).toBe("intelligence.weeklyCoachReviewResponse");
    expect(intent).toMatchObject({ response: "approved", goals: { calories: GOALS.calories, protein: GOALS.protein },
      recordedOn: date, baseline: { weightCount: 7 } });
    expect(intent.followThrough).toBeUndefined();
    fireEvent.click(ui.getByRole("button", { name: "I followed it" }));
    expect(updateEntryAtDate).toHaveBeenLastCalledWith(priorDate, path, { ...prior, followThrough: "followed", followThroughOn: date });
    fireEvent.click(ui.getByRole("button", { name: "I didn’t follow it" }));
    expect(updateEntryAtDate).toHaveBeenLastCalledWith(priorDate, path, { ...prior, followThrough: "skipped", followThroughOn: date });
  });

  it("keeps the selected recommendation and its evidence on screen until the follow-up", () => {
    const data = logged();
    const recordedOn = keyDaysAgo(4);
    const recommendation = { title: "Protect recovery next week", kind: "recovery", summary: "Hold optional cardio.",
      evidence: ["Sleep fell in your previous week."], authority: "suggest" };
    data[recordedOn].intelligence = { weeklyCoachReviewResponse: { response: "approved", recordedOn,
      recommendationKind: recommendation.kind, title: recommendation.title, recommendation, confidence: "medium" } };
    const { ui } = mount({ data });
    fireEvent.click(ui.getByRole("button", { name: "Open the weekly review" }));
    expect(ui.getByRole("heading", { name: "Protect recovery next week." })).toBeTruthy();
    expect(ui.getByText("Hold optional cardio.")).toBeTruthy();
    expect(ui.getByText("Sleep fell in your previous week.")).toBeTruthy();
    expect(ui.queryByRole("button", { name: "I’ll try it" })).toBeNull();
    expect(ui.queryByRole("button", { name: "I followed it" })).toBeNull();
  });

  it("saves this week's waist from the review, and says what is wrong with a bad entry", () => {
    const { ui, updateEntryAtDate, showToast } = mount();
    fireEvent.click(ui.getByRole("button", { name: "Open the weekly review" }));
    const field = ui.getByLabelText("This week’s waist (in)");
    fireEvent.change(field, { target: { value: "abc" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(ui.getByRole("alert").textContent).toBe("Enter your waist in inches, for example 32.5.");
    expect(updateEntryAtDate).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "32.5" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(updateEntryAtDate).toHaveBeenCalledWith(getTodayKey(), "body.waist", "32.5");
    expect(showToast).toHaveBeenCalledWith("Waist measurement saved");
  });

  it("opens the dated history behind a confirmed Watch strength result and returns to Strength", async () => {
    const day = keyDaysAgo(1);
    const data = logged();
    data[day].workout.freeLifts = { lift: { id: "lift", title: "Free lifting", startedAt: day + "T12:00:00Z",
      sets: [{ name: "Test press", movementID: "press", trackingMode: "loaded_reps", values: { weight: 440.924524, reps: 8 } }] } };
    const { ui, container } = mount({ data, settings: { goals: GOALS, weightUnit: "kg" } });
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:first-child button'));
    const weekly = within(await ui.findByRole("region", { name: "Heaviest in the last 7 days" }));
    const set = weekly.getByRole("button", { name: /Test press.*200\s*kg × 8/ });
    fireEvent.click(set);
    expect(ui.getByRole("region", { name: "Free lifting" })).toBeTruthy();
    expect(ui.getByText("200 kg × 8")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Back to Strength" }));
    expect(await ui.findByRole("region", { name: "Heaviest in the last 7 days" })).toBeTruthy();
  });

  it("shows one lift at a time on Strength, as a chart and as a table", async () => {
    const { ui, container } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(1) button'));
    expect(within(ui.getByTestId("bar")).getByRole("heading").textContent).toBe("Strength");
    expect(await ui.findByRole("heading", { name: "Estimated one-rep max" })).toBeTruthy();
    expect(ui.getByRole("button", { name: /^Lift\s+Bench Press$/ })).toBeTruthy();
    expect(ui.getByRole("img", { name: /^Line chart of Bench Press estimated one-rep max over 7 sessions, from \d+ to \d+ pounds\.$/ })).toBeTruthy();
    fireEvent.click(ui.getAllByRole("button", { name: "Show as table" })[0]);
    expect(ui.getByRole("table", { name: "Bench Press: estimated one-rep max by session" })).toBeTruthy();
    expect(await ui.findByRole("heading", { name: "Sets this week" })).toBeTruthy();
  });

  it("adds a weigh-in for today from Body", async () => {
    const { ui, container, updateEntryAtDate, showToast } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(3) button'));
    expect(await ui.findByRole("heading", { name: "Bodyweight" })).toBeTruthy();
    expect(ui.getByRole("img", { name: /^Line chart of bodyweight trend over 14 weigh-ins/ })).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Add a weigh-in" }));
    fireEvent.change(ui.getByLabelText("Today’s weight (lb)"), { target: { value: "181.4" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(updateEntryAtDate).toHaveBeenCalledWith(getTodayKey(), "body.weight", "181.4");
    expect(showToast).toHaveBeenCalledWith("Weigh-in saved");
    // Protein for the last seven days, in words as well as bars.
    expect(ui.getByText(/^175\sg a day on average against a 200\sg goal\. Goal met on 1 of 7 logged days\. Filled bars met the goal\.$/)).toBeTruthy();
  });

  it("counts weekly miles, lists recent runs and keeps races on Running", async () => {
    const { ui, container } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(2) button'));
    expect(await ui.findByRole("heading", { name: "Weekly miles" })).toBeTruthy();
    expect(ui.getByRole("heading", { name: "Recent runs" })).toBeTruthy();
    // Pace is no longer one average over every kind of run.
    expect(ui.queryByRole("heading", { name: "Pace" })).toBeNull();
    expect(await ui.findByText(/Mark a run as a race on Today/)).toBeTruthy();
  });
});

describe("History", () => {
  it("opens a day from the calendar and hands editing to Today", () => {
    const { ui, container, onOpenDay } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(5) button'));
    expect(within(ui.getByTestId("bar")).getByRole("heading").textContent).toBe("History");
    const today = container.querySelector('.dayc[aria-current="date"]');
    expect(today.getAttribute("aria-label")).toMatch(/: lifting$/);
    expect(today.getAttribute("aria-pressed")).toBe("true");
    // The picked day shows as one line first.
    const row = ui.getByRole("button", { name: /Lifting, 3 sets · 2,800\skcal, 205\sg protein · 182\slb/ });
    fireEvent.click(row);
    expect(ui.getByRole("button", { name: "Back to History" })).toBeTruthy();
    expect(ui.getByText("Bench Press")).toBeTruthy();
    expect(ui.getByText(/225\slb\s×\s5 · RIR\s2/)).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Edit this day" }));
    expect(onOpenDay).toHaveBeenCalledWith(getTodayKey());
    fireEvent.click(ui.getByRole("button", { name: "Back to History" }));
    expect(container.querySelector(".cal")).toBeTruthy();
  });

  it("searches dates, lifts and notes", () => {
    const { ui, container } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(5) button'));
    fireEvent.change(ui.getByLabelText("Search your log"), { target: { value: "knee" } });
    expect(ui.getByRole("status").textContent).toBe("1 day matches “knee”.");
    fireEvent.change(ui.getByLabelText("Search your log"), { target: { value: "bench" } });
    expect(ui.getByRole("status").textContent).toBe("7 days match “bench”.");
    fireEvent.change(ui.getByLabelText("Search your log"), { target: { value: "zzz" } });
    expect(ui.getByRole("status").textContent).toBe("0 days match “zzz”.");
    expect(container.querySelector(".cal")).toBeNull();
  });

  it("filters the timeline by kind of event", () => {
    const { ui, container } = mount();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(5) button'));
    fireEvent.click(ui.getByRole("radio", { name: "Timeline" }));
    expect(ui.getAllByText("Check-in").length).toBeGreaterThan(0);
    fireEvent.click(ui.getByRole("button", { name: "Notes" }));
    expect(ui.getByRole("button", { name: "Notes" }).getAttribute("aria-pressed")).toBe("true");
    expect(ui.queryByText("Check-in")).toBeNull();
    expect(ui.getByText("Left knee felt stiff on the warm-up")).toBeTruthy();
  });

  it("summarises a day in one line, and says so when there is nothing", () => {
    expect(daySummary(undefined)).toBe("Nothing logged");
    expect(daySummary({ workout: { cardio: { miles: "4.6" } } })).toBe("Run, 4.6\u00a0mi");
  });
});

describe("Tapping Progress while it shows", () => {
  function mountWithRequests() {
    const props = { data: logged(), settings: { goals: GOALS }, program: {}, loaded: true,
      updateEntryAtDate: vi.fn(), showToast: vi.fn(), onOpenDay: vi.fn() };
    const ui = (homeRequest) => (
      <ThemeProvider>
        <ShellProvider>
          <Bar />
          <ProgressTab homeRequest={homeRequest} {...props} />
        </ShellProvider>
      </ThemeProvider>
    );
    const view = render(ui(0));
    return { ui: within(view.container), container: view.container, request: (n) => act(() => { view.rerender(ui(n)); }) };
  }
  const onHome = (container) => Boolean(container.querySelector('[data-section="ov-trends"]'));

  it("comes back to Progress in one tap from a lift's day under Strength", async () => {
    const { ui, container, request } = mountWithRequests();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:first-child button'));
    const weekly = within(await ui.findByRole("region", { name: "Heaviest in the last 7 days" }));
    fireEvent.click(weekly.getAllByRole("button")[0]);
    expect(ui.getByRole("button", { name: "Back to Strength" })).toBeTruthy();
    request(1);
    expect(onHome(container)).toBe(true);
    expect(ui.queryByTestId("bar")).toBeNull();
  });

  it("comes back to Progress in one tap from a day under History", () => {
    const { ui, container, request } = mountWithRequests();
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(5) button'));
    fireEvent.click(ui.getByRole("button", { name: /Lifting, 3 sets/ }));
    expect(ui.getByRole("button", { name: "Back to History" })).toBeTruthy();
    request(1);
    expect(onHome(container)).toBe(true);
    // History opens on its calendar again, not on the day left open.
    fireEvent.click(container.querySelector('[data-section="ov-trends"] li:nth-child(5) button'));
    expect(ui.queryByRole("button", { name: "Back to History" })).toBeNull();
    expect(within(ui.getByTestId("bar")).getByRole("heading").textContent).toBe("History");
  });
});
