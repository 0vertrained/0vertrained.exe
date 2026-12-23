// src/__tests__/duoPages.test.jsx
// The iPhone Duo's own screens, mounted: what each shows folded and open,
// what a tap saves, and that folding or opening the phone in the middle of
// something changes the page and nothing else.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";
import { BottomNav } from "../AppBottomNav";
import { CardioSession } from "../CardioSession.jsx";
import { DAYS, DEFAULT_PROGRAM, defaultDay } from "../constants";
import { DEFAULT_SETTINGS } from "../data";
import { DuoHead } from "../duo/Page";
import { holdDuo, useDuo } from "../duo/position";
import { entryPathKeys, setEntryPath } from "../entryPath";
import { FuelTab } from "../FuelTab";
import { ProgressTab } from "../ProgressTab";
import { SessionMode } from "../SessionMode";
import { TodayTab } from "../TodayTab";
import { TrainTab } from "../TrainTab";
import { buildTrainWeek } from "../trainWeek";
import { liveTrainingWeek } from "../customTrainingDay";

vi.mock("../oura", async (importOriginal) => ({ ...(await importOriginal()), isOuraConnected: vi.fn(async () => false), loadOuraData: vi.fn(async () => ({})) }));
vi.mock("../whoop", () => ({ isWhoopConnected: vi.fn(async () => false), loadWhoopData: vi.fn(async () => ({})) }));

const TODAY = "2026-12-25"; // a Friday
const hold = (position, half = false) => act(() => holdDuo({ position, strip: position === "upright" ? "bottom" : "right", half }));
const text = (node) => node.textContent.replace(/\u00a0/g, " ");
const done = (weight, reps, extra = {}) => ({ weight: String(weight), reps: String(reps), rir: "", done: true, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${TODAY}T10:20:00`));
  hold("folded");
});
afterEach(() => {
  cleanup();
  act(() => holdDuo({ position: null, strip: null, half: false }));
  vi.useRealTimers();
});

// A tab with the strip beside it, as the app lays them out.
function mount(Tab) {
  function Screen() {
    const duo = useDuo();
    const shell = duo.position ? { ...duo, status: { key: "synced" }, onProfile: vi.fn(), onLog: vi.fn() } : null;
    return <><main id="main"><Tab duo={shell} /></main><BottomNav currentTab="Fuel" onTabChange={vi.fn()} onQuickAction={vi.fn()} action={{ icon: "play", words: "Start", label: "Start session" }} onAction={vi.fn()} /></>;
  }
  const view = render(<ThemeProvider><ShellProvider><Screen /></ShellProvider></ThemeProvider>);
  return { ...within(view.container), strip: () => view.container.querySelector(".d-act"), container: view.container };
}

describe("the strip", () => {
  it("carries the tabs, Log and the next step, and is only on a Duo", () => {
    const ui = mount(() => null);
    expect(ui.getAllByRole("button").map((button) => button.getAttribute("aria-label") || text(button))).toEqual(["Today", "Train", "Fuel", "Progress", "Log", "Start session"]);
    expect(ui.getByRole("button", { name: "Fuel" }).getAttribute("aria-current")).toBe("page");
    act(() => holdDuo({ position: null, strip: null }));
    expect(ui.strip()).toBeNull();
    expect(ui.getByRole("navigation", { name: "Primary" }).className).toContain("tabbar");
  });

  it("keeps the heading's place for sync only when there is something to say", () => {
    const ui = render(<DuoHead title="Fuel" note="Dec 25" shell={{ status: { key: "offline", label: "Offline", sr: "Offline." }, onProfile: vi.fn() }} />);
    expect(ui.getByRole("heading", { level: 1 }).textContent).toBe("Fuel");
    expect(ui.getByRole("status").textContent).toContain("Offline");
    expect(ui.getByRole("button", { name: "Profile and settings" })).toBeTruthy();
  });
});

describe("a workout on the Duo", () => {
  const history = { "2026-12-18": { workout: { exercises: { Bench: { sets: [done(185, 8), done(185, 7)] } } } }, "2026-12-11": { workout: { exercises: { Bench: { sets: [done(180, 8), done(180, 8)] } } } } };
  const lifting = [{ name: "Bench", sets: 2, reps: 8, restSeconds: 120 }, { name: "Dip", sets: 1, reps: 10 }];
  function mountSession() {
    let workout = { exercises: {}, sessionState: {} };
    function Session() {
      const [state, setState] = useState(workout);
      workout = state;
      return (
        <SessionMode owner="athlete" open onClose={vi.fn()} onFinish={vi.fn()} lifting={lifting} workoutData={state} onUpdate={(path, value) => setState((prev) => setEntryPath(prev, entryPathKeys(path).slice(1), value))}
          todayKey={TODAY} allData={history} todayName="Friday" settings={{}} sessionLabel="Push" />
      );
    }
    const view = render(<ThemeProvider><Session /></ThemeProvider>);
    const runner = view.container.querySelector(".flow-screen") || view.container;
    return { ...within(runner), act: () => runner.querySelector(".d-act"), sets: (name = "Bench") => workout.exercises[name]?.sets || [], root: runner };
  }
  const weight = (ui) => ui.getByRole("spinbutton", { name: "Weight in pounds" }).value;
  const tapAct = (ui) => fireEvent.click(ui.act());

  it("logs a set in one tap and asks how it went while you rest", () => {
    const ui = mountSession();
    expect(ui.getByRole("heading", { level: 2 }).textContent).toBe("Bench");
    expect(ui.queryByText(/reps were left/)).toBeNull();
    tapAct(ui);
    expect(ui.sets()[0]).toMatchObject({ done: true, rir: "" });
    expect(ui.getByRole("timer").getAttribute("aria-label")).toMatch(/^Rest, 2 minutes/);
    fireEvent.click(within(ui.getByRole("group", { name: /How many reps were left/ })).getByRole("button", { name: /^1/ }));
    expect(ui.sets()[0].rir).toBe("1");
    // The answer is the set's: the rest runs on and the next set is still open.
    expect(ui.getByRole("timer")).toBeTruthy();
    expect(ui.sets()[1]?.done).not.toBe(true);
  });

  it("keeps the set, its numbers and the clock through a fold", () => {
    const ui = mountSession();
    fireEvent.click(ui.getByRole("button", { name: "More weight" }));
    const chosen = weight(ui);
    hold("opened");
    expect(weight(ui)).toBe(chosen);
    expect(ui.getByRole("button", { name: /^Bench, set 1, planned/ }).getAttribute("aria-current")).toBe("true");
    tapAct(ui);
    act(() => vi.advanceTimersByTime(30_000));
    const clock = () => text(ui.getByRole("timer")).replace(/\s/g, "");
    expect(clock()).toBe("1:30");
    hold("folded");
    expect(clock()).toBe("1:30");
    hold("upright", true);
    expect(clock()).toBe("1:30");
    expect(ui.sets()[0]).toMatchObject({ done: true, weight: chosen });
  });

  it("faces the last time with today, line by line, when it is open", () => {
    hold("opened");
    const ui = mountSession();
    expect(ui.getAllByRole("heading", { level: 2 }).map(text)).toEqual(["Last Friday", "Today"]);
    expect(ui.root.querySelector(".d-open .d-l").textContent).toMatch(/185.*8.*7.*Dec.11.*180/);
    fireEvent.click(ui.getByRole("button", { name: /^Dip, set 1/ }));
    expect(ui.root.querySelector(".d-open h3").textContent).toContain("Dip");
  });

  it("puts what to read in the half that stands up, and what to touch in the half that lies flat", () => {
    hold("upright", true);
    const ui = mountSession();
    const up = ui.root.querySelector(".d-bench-up");
    const down = ui.root.querySelector(".d-bench-down");
    expect(text(up)).toContain(`${weight(ui)}×8`);
    expect(up.querySelector("button, input")).toBeNull();
    expect(within(down).getByRole("button", { name: "More weight" })).toBeTruthy();
    tapAct(ui);
    expect(within(ui.root.querySelector(".d-bench-up")).getByRole("timer")).toBeTruthy();
    expect(ui.root.querySelector(".d-bench-up").querySelector("button, input")).toBeNull();
    expect(within(ui.root.querySelector(".d-bench-down")).getByRole("button", { name: "Pause" })).toBeTruthy();
    hold("upright", false);
    expect(ui.root.querySelector(".d-bench")).toBeNull();
    expect(ui.getAllByRole("timer")).toHaveLength(1);
  });
});

describe("intervals on the Duo", () => {
  function mountRunner() {
    const onLogTime = vi.fn();
    const view = render(<ThemeProvider><CardioSession open cardio={{ type: "Intervals", notes: "2 x 1min / 30s off" }} onLogTime={onLogTime} onClose={vi.fn()} showToast={vi.fn()} /></ThemeProvider>);
    const root = view.container;
    const parts = () => [...root.querySelectorAll(".d-part")].map((part) => `${part.dataset.done ? "[x] " : part.getAttribute("aria-current") ? "[>] " : ""}${text(part.querySelector(".grow")).replace(", done", "")} ${text(part.querySelector(".d-fig"))}`);
    return { ...within(root), root, onLogTime, parts, tap: () => fireEvent.click(root.querySelector(".d-act")), clock: () => text(within(root).getByRole("timer")) };
  }
  const run = (ms) => act(() => vi.advanceTimersByTime(ms));

  it("shows what the numbers make before it starts", () => {
    hold("opened");
    const ui = mountRunner();
    expect(ui.parts()).toEqual(["Warm-up 5:00", "Work 1 1:00", "Rest 0:30", "Work 2 1:00"]);
    fireEvent.click(ui.getByRole("button", { name: "More rounds" }));
    expect(ui.parts()).toHaveLength(6);
    expect(ui.root.querySelector(".d-act").textContent).toBe("Start");
  });

  it("is the clock when folded and the whole session when open, on the same time", () => {
    const ui = mountRunner();
    ui.tap();
    fireEvent.click(ui.getByRole("button", { name: "Skip warm-up" }));
    run(20_000);
    expect(ui.getByRole("heading", { level: 2 }).textContent).toBe("Work");
    expect(ui.clock()).toBe("0:40");
    expect(ui.root.querySelector(".d-ink")).toBeTruthy();
    hold("opened");
    expect(ui.clock()).toBe("0:40");
    expect(ui.parts()).toEqual(["[x] Warm-up 5:00", "[>] Work 1 1:00", "Rest 0:30", "Work 2 1:00"]);
    // Paused, neither the clock nor the time taken moves.
    ui.tap();
    run(30_000);
    hold("upright", true);
    expect(ui.clock()).toBe("0:40");
    expect(ui.root.querySelector(".d-bench-up").querySelector("button")).toBeNull();
    ui.tap();
    run(135_000);
    hold("folded");
    expect(ui.getByRole("heading", { level: 2 }).textContent).toBe("Session over");
    hold("opened");
    expect(ui.parts().every((part) => part.startsWith("[x]"))).toBe(true);
    ui.tap();
    expect(ui.onLogTime).toHaveBeenCalledWith("2:30");
  });
});

describe("Today on the Duo", () => {
  const rest = { type: "Rest", lifting: [], cardio: null };
  const program = { ...Object.fromEntries(DAYS.map((day) => [day, rest])), Friday: { type: "Push", lifting: [{ name: "Bench Press", sets: 3, reps: 8 }, { name: "Dip", sets: 2, reps: 10 }], cardio: null } };
  const answered = { sleepQuality: "9", soreness: "8", stress: "2", energy: "7", sleep: "7.5" };
  function mountToday({ body = {}, workout = {}, days = earlier } = {}) {
    let day;
    const ui = mount(function Today({ duo }) {
      const [state, setState] = useState({ ...defaultDay(), body, workout: { ...defaultDay().workout, ...workout } });
      day = state;
      const update = (path, value) => setState((prev) => setEntryPath(prev, entryPathKeys(path), value));
      return <TodayTab duo={duo} todayName="Friday" todayData={state} updateToday={update} showToast={vi.fn()} onExport={vi.fn()} loaded program={program} baseProgram={program}
        settings={{ ...DEFAULT_SETTINGS, onboarded: true }} allData={{ ...days, [TODAY]: state }} logDate={null} setLogDate={vi.fn()} ouraRecovery={null} setTab={vi.fn()} />;
    });
    return { ...ui, day: () => day };
  }
  // Enough days behind it that this isn't a first week.
  const earlier = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`2026-12-${String(index + 8).padStart(2, "0")}`, { body: { sleep: "7.5", weight: "184" }, nutrition: { calories: "3000", protein: "180" } }]));
  const entries = (ui) => [...ui.container.querySelectorAll(".d-entry")].map(text);

  it("asks how you feel before it shows the call, and can be asked not to", () => {
    const ui = mountToday();
    expect(ui.getByRole("heading", { level: 2, name: "How do you feel?" })).toBeTruthy();
    expect(ui.container.querySelector(".d-call")).toBeNull();
    expect(text(ui.strip())).toBe("See the call");
    fireEvent.click(ui.strip());
    expect(ui.container.querySelector(".d-call")).toBeTruthy();
    expect(text(ui.strip())).toBe("Start");
    fireEvent.click(ui.getByRole("button", { name: "Check in first" }));
    expect(ui.getByRole("heading", { level: 2, name: "How do you feel?" })).toBeTruthy();
  });

  it("is one instruction, its reason and the session once you have answered", () => {
    const ui = mountToday({ body: answered });
    expect(text(ui.container.querySelector(".d-words"))).toBe("Back off. Keep it technical.");
    expect(text(ui.getByRole("button", { name: /Why this plan/ }))).toMatch(/^You’re very sore/);
    expect(ui.getByRole("heading", { level: 3, name: "Push" })).toBeTruthy();
    expect(ui.getByRole("button", { name: /^Recovery score \d+ of 100/ })).toBeTruthy();
  });

  it("opens to the books behind the call, facing the day's entries", () => {
    hold("opened");
    const ui = mountToday({ body: answered });
    const [books, today] = ui.container.querySelectorAll(".d-spread > .d-page");
    expect(within(books).getByRole("heading", { name: "Your check-in" })).toBeTruthy();
    expect(within(books).getAllByRole("row").map((row) => text(row.querySelector("th span")))).toEqual(["Sleep", "Soreness", "Energy", "Your other answers"]);
    expect(text(books.querySelector(".d-limit"))).toMatch(/^Very sore, 8 out of 10.* becomes Easy$/);
    expect(within(today).getByRole("heading", { level: 1, name: "Today" })).toBeTruthy();
    expect(entries(ui).slice(0, 2)).toEqual(["Check-in, donevery sore", "Push, planned"]);
    fireEvent.click(within(today).getByRole("button", { name: /^Check-in/ }));
    const sheet = within(ui.getByRole("dialog", { name: "How do you feel?" }));
    fireEvent.click(within(sheet.getByRole("radiogroup", { name: "Sore" })).getAllByRole("radio")[0]);
    expect(Number(ui.day().body.soreness)).toBeLessThan(8);
    expect(books.querySelector(".d-limit").textContent).toContain("Nothing held it back");
  });

  it("asks how you feel on the left page when no wearable measured the night", () => {
    hold("opened");
    const ui = mountToday({ body: { soreness: "2" } });
    const [books] = ui.container.querySelectorAll(".d-spread > .d-page");
    expect(text(books.querySelector(".d-head"))).toBe("How do you feel?1 of 4");
    for (const [name, answer] of [["Slept", "fine"], ["Stress", "low"], ["Energy", "high"]]) fireEvent.click(within(within(books).getByRole("radiogroup", { name })).getByRole("radio", { name: answer }));
    expect(within(books).getByRole("heading", { name: "Your check-in" })).toBeTruthy();
    expect(within(books).queryByRole("radiogroup")).toBeNull();
  });

  it("puts a new account's next step on the call and the whole checklist behind an entry", () => {
    const ui = mountToday({ body: answered, days: {} });
    fireEvent.click(within(ui.container.querySelector(".d-call")).getByRole("button", { name: /^Choose your recovery mode/ }));
    const sheet = within(ui.getByRole("dialog", { name: "Baseline week" }));
    expect(sheet.getAllByRole("listitem")).toHaveLength(6);
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    hold("opened");
    expect(entries(ui).slice(0, 2)).toEqual(["Baseline week, planned3 of 6", "Check-in, donevery sore"]);
  });

  it("keeps the plan row by row one level down from its entry", () => {
    hold("opened");
    const ui = mountToday({ body: answered });
    fireEvent.click(ui.getByRole("button", { name: /^Push, planned/ }));
    expect(ui.getByRole("heading", { name: "Today’s plan" })).toBeTruthy();
    expect(ui.container.querySelector(".d-spread")).toBeNull();
    expect(text(ui.container.querySelector(".today-plan"))).toContain("0 of 2 exercises done");
    expect(ui.getByRole("button", { name: "Quick edit" })).toBeTruthy();
  });

  it("sends you to eat once the training is done, and to close the day in the evening", () => {
    const sets = (count) => ({ sets: Array.from({ length: count }, () => done(185, 8)) });
    const trained = { exercises: { "Bench Press": sets(3), Dip: sets(2) } };
    expect(text(mountToday({ body: answered, workout: trained }).strip())).toBe("Eat next");
    cleanup();
    vi.setSystemTime(new Date(`${TODAY}T20:30:00`));
    const ui = mountToday({ body: answered, workout: trained });
    expect(text(ui.strip())).toBe("Close day");
    expect(entries(ui)[1]).toBe("Push, done2 of 2");
  });
});

describe("Fuel on the Duo", () => {
  const goals = { calories: 3400, protein: 200, carbs: 380, fats: 95, water: 128 };
  function mountFuel({ nutrition = { calories: "1870", protein: "122", water: "64" }, dayMode = null, stored = null } = {}) {
    let day;
    const showToast = vi.fn();
    const ui = mount(function Fuel({ duo }) {
      const [state, setState] = useState({ nutrition, intelligence: { physiqueOS: { mode: stored } } });
      day = state;
      const update = (path, value) => setState((prev) => { const [head, ...rest] = path.split("."); return rest.length ? { ...prev, [head]: { ...prev[head], [rest[0]]: value } } : { ...prev, [head]: value }; });
      return <FuelTab duo={duo} dayMode={dayMode} settings={{ goals }} todayData={state} updateToday={update} showToast={showToast} todayKey={TODAY} loaded data={{ [TODAY]: state }} />;
    });
    return { ...ui, day: () => day, undo: () => act(() => showToast.mock.calls.at(-1)[1].onAction()) };
  }
  const ticked = (ui) => ui.getAllByRole("button", { pressed: true }).map((button) => button.getAttribute("aria-label").split(",")[0]);
  const totals = (ui) => [...ui.container.querySelectorAll(".d-sum")].map(text);

  it("is one number and one food when folded, and logs that food once however fast it is tapped", () => {
    const ui = mountFuel();
    expect(ui.getByRole("heading", { level: 1 }).textContent).toBe("Protein");
    expect(text(ui.getByRole("heading", { level: 2 }))).toBe("78 grams to go");
    const food = text(ui.getByRole("heading", { level: 3 }));
    fireEvent.click(ui.strip());
    fireEvent.click(ui.strip());
    expect(ui.day().nutrition.meals.map((meal) => meal.name)).toEqual([food]);
    expect(Number(ui.day().nutrition.protein)).toBeGreaterThan(122);
    ui.undo();
    expect(ui.day().nutrition).toMatchObject({ protein: "122", calories: "1870", meals: [] });
  });

  it("lets foods be tried against the gap without logging them, and keeps the choice through a fold", () => {
    hold("opened");
    const ui = mountFuel();
    const first = ticked(ui);
    expect(first).toHaveLength(1);
    expect(totals(ui)[0]).toBe("So far1221,870");
    const before = totals(ui)[1];
    fireEvent.click(ui.getByRole("button", { name: /^Greek yogurt bowl/ }));
    expect(ticked(ui)).toHaveLength(2);
    expect(totals(ui)[1]).not.toBe(before);
    expect(ui.day().nutrition.meals).toBeUndefined();
    hold("folded");
    expect(text(ui.getByRole("heading", { level: 3 }))).toBe(`${first[0]} and 1 more`);
    hold("opened");
    fireEvent.click(ui.strip());
    expect(ui.day().nutrition.meals.map((meal) => meal.name).sort()).toEqual([...first, "Greek yogurt bowl"].sort());
    ui.undo();
    expect(ui.day().nutrition.meals).toEqual([]);
  });

  it("moves on to calories, then water, then says the day is done", () => {
    expect(mountFuel({ nutrition: { calories: "1870", protein: "200", water: "128" } }).getByRole("heading", { level: 1 }).textContent).toBe("Calories");
    cleanup();
    const water = mountFuel({ nutrition: { calories: "3400", protein: "200", water: "112" } });
    expect(text(water.getByRole("heading", { level: 2 }))).toBe("16 ounces to go");
    fireEvent.click(water.strip());
    expect(water.day().nutrition.water).toBe("128");
    expect(text(water.getByRole("heading", { level: 2 }))).toContain("Done.");
  });

  it("asks for the protein Today asks for on a lighter day, on this phone and on any other", () => {
    const lighter = mountFuel({ dayMode: "minimum" });
    expect(text(lighter.container.querySelector(".d-head"))).toContain("122 of 180 g");
    cleanup();
    // A mode the athlete chose for the day outranks the one Today suggested.
    expect(text(mountFuel({ dayMode: "minimum", stored: "full" }).container.querySelector(".d-head"))).toContain("122 of 200 g");
    cleanup();
    act(() => holdDuo({ position: null, strip: null }));
    const phone = mountFuel({ dayMode: "minimum" });
    expect(text(phone.getByRole("img", { name: /^Protein/ }).closest(".kv"))).toBe("Protein122/180 g58 g to go. Minimum day, down from 200 g");
  });
});

describe("Train on the Duo", () => {
  function mountTrain() {
    const saved = vi.fn(async () => true);
    const ui = mount(({ duo }) => {
      const live = (dateKey) => liveTrainingWeek({ program: DEFAULT_PROGRAM, data: {}, dateKey, currentDateKey: TODAY });
      return <TrainTab duo={duo} program={DEFAULT_PROGRAM} liveProgram={live(TODAY)} nextProgram={duo?.position === "opened" ? live("2027-01-01") : null} entries={{}} settings={{}}
        onSaveProgram={saved} onApplyGeneratedProgram={vi.fn()} onStartToday={vi.fn()} onOpenDay={vi.fn()} />;
    });
    return { ...ui, saved };
  }
  const names = (page) => [...page.querySelectorAll(".d-day-name b")].map(text);

  it("is this week when folded and faces it with the next one when open", () => {
    const ui = mountTrain();
    expect(ui.container.querySelectorAll(".d-day-row")).toHaveLength(7);
    hold("opened");
    const pages = ui.container.querySelectorAll(".d-page");
    expect([...pages].map((page) => text(page.querySelector(".d-head")))).toEqual(["This weekDec 21–27", "Next weekDec 28–Jan 3"]);
    expect(names(pages[0])).toEqual(names(pages[1]));
  });

  it("swaps two days of the week they are in, and leaves the other week alone", async () => {
    hold("opened");
    const ui = mountTrain();
    const next = ui.container.querySelectorAll(".d-page")[1];
    const grips = within(next).getAllByRole("button", { name: /^Move / });
    fireEvent.click(grips[0]);
    const sheet = within(ui.getByRole("dialog", { name: /^Swap / }));
    await act(async () => { fireEvent.click(sheet.getAllByRole("button").find((button) => /^(Sat|Sun)/.test(text(button)))); });
    expect(ui.saved).toHaveBeenCalledTimes(1);
    const program = ui.saved.mock.calls[0][0];
    const week = (dateKey) => buildTrainWeek({ program: liveTrainingWeek({ program, data: {}, dateKey, currentDateKey: TODAY }), entries: {}, todayKey: TODAY, weekOf: dateKey }).map((day) => day.title);
    const planned = buildTrainWeek({ program: liveTrainingWeek({ program: DEFAULT_PROGRAM, data: {}, dateKey: TODAY, currentDateKey: TODAY }), entries: {}, todayKey: TODAY }).map((day) => day.title);
    expect(week(TODAY)).toEqual(planned);
    expect(week("2027-01-01")).not.toEqual(planned);
    expect(week("2027-01-01").toSorted()).toEqual(planned.toSorted());
  });
});

describe("Progress on the Duo", () => {
  const entry = (weight, extra = {}) => ({ workout: { exercises: { "Bench Press": { sets: [done(weight, 8), done(weight, 7)] } } }, nutrition: { calories: "3000", protein: "150" }, body: { sleep: "7.5" }, ...extra });
  const data = { "2026-12-04": entry(185), "2026-12-11": entry(190), "2026-12-18": entry(195), "2026-12-22": entry(200) };
  const mountProgress = () => mount(({ duo }) => (
    <ProgressTab duo={duo} progressInfo={{ isZero: false }} data={data} settings={{ goals: { protein: 200, calories: 3400, water: 128 } }} program={DEFAULT_PROGRAM} loaded updateEntryAtDate={vi.fn()} showToast={vi.fn()} onOpenDay={vi.fn()} onOpenBlock={vi.fn()} />
  ));
  const facing = (ui) => ui.container.querySelectorAll(".d-follow > .d-page")[1];

  it("is the week's one finding when folded, with the review a tap away", () => {
    const ui = mountProgress();
    expect(ui.getByRole("heading", { level: 2 }).textContent).toBe("Four sessions short.");
    expect(ui.getByRole("img", { name: "Trained on 1 of the last 7 days" })).toBeTruthy();
    expect(ui.getByRole("button", { name: "Open the block" })).toBeTruthy();
  });

  it("follows a trend back to what is behind each point, and finds the place again", () => {
    const ui = mountProgress();
    hold("opened");
    // It opens on what the week points to.
    expect(ui.getByRole("button", { pressed: true }).textContent).toContain("Sessions");
    fireEvent.click(ui.getByRole("button", { name: /^Bench Press/ }));
    expect(text(facing(ui).querySelector("h1"))).toBe("Tue, Dec 22");
    expect(text(facing(ui))).toContain("200 lb × 8");
    const chart = ui.getByRole("slider", { name: "Bench Press, estimated max, by day" });
    expect(chart.getAttribute("aria-valuetext").replace(/\u00a0/g, " ")).toMatch(/^Tue, Dec 22: \d+ lb$/);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    fireEvent.click(ui.getByRole("button", { name: /^Earlier: / }));
    expect(text(facing(ui).querySelector("h1"))).toBe("Fri, Dec 11");
    expect(text(facing(ui))).toContain("190 lb × 8");
    fireEvent.click(ui.getByRole("button", { name: "Open the day" }));
    expect(facing(ui)).toBeUndefined();
    expect(ui.container.querySelector("[data-section=day-detail]")).toBeTruthy();
  });
});
