// src/__tests__/progressTrends.test.js
// Progress on the iPhone Duo: the week's one finding, the trends, and what
// stands behind each point of one.
import { describe, expect, it } from "vitest";
import { behindPoint, buildTrends, openingPoint, spanLabel, weekFinding } from "../progressTrends";
import { shiftDate } from "../coachWindows";
import { buildProgressLimiters } from "../progressSummary";

const TODAY = "2026-12-25";
const day = (back) => shiftDate(TODAY, -back);
const plain = (value) => JSON.parse(JSON.stringify(value ?? null).replace(/\u00a0/g, " "));
const set = (weight, reps, rir = "", extra = {}) => ({ weight: String(weight), reps: String(reps), rir: String(rir), done: true, ...extra });
const lift = (name, ...sets) => ({ workout: { exercises: { [name]: { sets } } } });
const goals = { protein: 200, workouts: 5, miles: 15, water: 128 };

const data = {
  // A bench press once a week, four weeks running.
  [day(24)]: lift("Bench Press", set(185, 8), set(185, 8)),
  [day(17)]: lift("Bench Press", set(185, 8, 1), set(185, 8, 0)),
  [day(10)]: lift("Bench Press", set(190, 8, 2), set(190, 7, 0), set(150, 15, 0, { type: "drop" })),
  [day(4)]: { ...lift("Lat Pulldown", set(120, 10), set(120, 10)), nutrition: { calories: "3100", protein: "188", water: "96" }, body: { sleep: "6.1", weight: "184" } },
  [day(3)]: { ...lift("Bench Press", set(195, 8, 1), set(195, 7, 0)), body: { sleep: "7.4", sleepQuality: "8", energy: "7", weight: "183.6" } },
  [day(2)]: { workout: { exercises: {}, cardio: { type: "Easy run", miles: "4.5", time: "40:30", pace: "9:00" } }, nutrition: { calories: "2900", protein: "150", water: "128",
    meals: [{ id: "a", name: "Oats", qty: 2, calories: 300, protein: 12, at: "1" }, { id: "b", name: "Chicken + rice bowl", qty: 1, calories: 560, protein: 55, at: "2" }] }, body: { sleep: "6.8" } },
  [TODAY]: { nutrition: { calories: "600", protein: "40" }, body: { sleep: "7" } },
};
const review = { daysLogged: 4, workoutsDone: 3, totalMiles: 4.5, avgProtein: 126, avgSleep: "6.8", waterDays: 1 };
const trends = (options = {}) => buildTrends({ data, goals, review, todayKey: TODAY, ...options });
const trend = (key, options) => trends(options).find((item) => item.key === key);
const behind = (key, back, options = {}) => plain(behindPoint({ data, trend: trend(key, options), at: day(back) }));

describe("weekFinding", () => {
  const finding = (change = {}, held = data) => plain(weekFinding({ review: { ...review, ...change }, goals, data: held, todayKey: TODAY,
    limiter: buildProgressLimiters({ goals, review: { ...review, ...change } })[0] }));

  it("says the likely limiter in a few words, with the days it was read from", () => {
    expect(finding()).toMatchObject({ id: "training", words: "Two sessions short.", trend: "sessions", metric: "3 of 5 sessions" });
    expect(finding().days.map((entry) => entry.met)).toEqual([false, false, true, true, true, false, false]);
    expect(finding({ workoutsDone: 4 }).words).toBe("One session short.");
    const fuel = finding({ workoutsDone: 5, avgSleep: "7.5" });
    expect(fuel).toMatchObject({ words: "Protein is well under goal.", trend: "protein", goal: 200, metric: "126 of 200 g a day", next: "Get protein in earlier in the day." });
    expect(fuel.days.slice(-5).map((entry) => entry.value)).toEqual([188, 0, 150, 0, 40]);
  });

  it("doesn't invent one", () => {
    expect(finding({ workoutsDone: 5, avgSleep: "7.5", avgProtein: 210, totalMiles: 16, waterDays: 5 })).toMatchObject({
      words: "Nothing is in the way.", why: "Nothing stands out as limiting this week.", next: "Hold the pattern and progress one thing." });
    expect(finding({ daysLogged: 0 }, {})).toMatchObject({ words: "Too soon to say.", next: "Log a few more days." });
    // Two days into a first week, five sessions short would only be the calendar.
    const early = (soFar) => plain(weekFinding({ review: { ...review, daysLogged: 2, workoutsDone: 0 }, goals, data: {}, todayKey: TODAY, limiter: { id: "training", body: "", metric: "" }, soFar }));
    expect(early(2)).toMatchObject({ id: "nodata", words: "Too soon to say.", metric: "2 of 3 days logged" });
    expect(early(3).words).toBe("Five sessions short.");
  });
});

describe("buildTrends", () => {
  it("counts weeks back from today, so the last one is the seven days the finding reads", () => {
    const sessions = trend("sessions");
    expect(plain(sessions.points.map((point) => [point.label, point.value]))).toEqual([["Nov 28–Dec 4", 1], ["Dec 5–11", 1], ["Dec 12–18", 1], ["Dec 19–25", 3]]);
    expect(plain(sessions.now)).toBe("3 of 5");
    expect(trend("miles").points.at(-1).value).toBe(4.5);
    // No week from before the log began is counted as an empty one.
    expect(trend("sessions").points[0].key >= day(24)).toBe(true);
  });

  it("follows the most trained lift until another is chosen, on the numbers Strength shows", () => {
    expect(trend("strength")).toMatchObject({ name: "Bench Press", kind: "line" });
    expect(trend("strength").points).toHaveLength(4);
    const both = { ...data, [day(12)]: lift("Lat Pulldown", set(110, 10)), [day(19)]: lift("Lat Pulldown", set(100, 10)) };
    expect(buildTrends({ data: both, goals, review, todayKey: TODAY, lift: "Lat Pulldown" })[1].name).toBe("Lat Pulldown");
    const kilos = trend("strength", { unit: "kg" });
    expect(kilos.points[0].value).toBeLessThan(trend("strength").points[0].value / 2);
  });

  it("says what it can't draw yet, and draws nothing for it", () => {
    const [sessions, strength, , , , weight] = buildTrends({ data: {}, goals, review: {}, todayKey: TODAY });
    expect(sessions.points).toHaveLength(1);
    expect(strength).toMatchObject({ points: [], says: "Log the same lift in three sessions and its trend appears here." });
    expect(weight.points).toEqual([]);
    expect(openingPoint(strength, TODAY)).toBeNull();
    expect(behindPoint({ data: {}, trend: strength, at: null }).rows).toEqual([]);
  });

  it("opens food on the last whole day, and everything else on the last point", () => {
    expect(openingPoint(trend("protein"), TODAY)).toBe(day(2));
    expect(openingPoint(trend("sleep"), TODAY)).toBe(TODAY);
    expect(openingPoint(trend("sessions"), TODAY)).toBe(TODAY);
  });
});

describe("behindPoint", () => {
  it("shows the week's training day by day, each day a way in", () => {
    const week = behind("sessions", 0);
    expect(week.rows.map((row) => [row.name, row.words, row.day])).toEqual([
      ["Sat 19", "—", null], ["Sun 20", "—", null], ["Mon 21", "2 sets", day(4)], ["Tue 22", "2 sets", day(3)], ["Wed 23", "Easy run 4.5 mi", day(2)], ["Thu 24", "—", null], ["Fri 25", "—", TODAY]]);
    expect(week).toMatchObject({ day: null, total: { value: "3 of 5" } });
  });

  it("shows the sets behind an estimate, which one it came from, and what the lift went into", () => {
    const session = behind("strength", 3);
    expect(session.rows.map((row) => [row.value, row.strong, row.note])).toEqual([["195 lb × 8", true, "1 left, the estimate comes from this one"], ["195 lb × 7", false, "0 left"]]);
    expect(session.around.rows.map((row) => [row.name, row.value || row.words])).toEqual([["Slept", "7.4 h"], ["Protein the day before", "188 g"], ["Trained the day before", "2 sets"]]);
    expect(session).toMatchObject({ title: "Tue, Dec 22", day: day(3), total: { name: "Estimated max", value: "254 lb", note: "+1 lb on Dec 15" } });
    // A drop set is shown and never the one the estimate rests on.
    expect(behind("strength", 10).rows.map((row) => row.strong)).toEqual([true, false, false]);
  });

  it("shows a day's food, its nights and its runs", () => {
    const food = behind("protein", 2);
    expect(food.rows.map((row) => [row.name, row.value])).toEqual([["Oats", "24 g"], ["Chicken + rice bowl", "55 g"], ["Entered as totals", "71 g"]]);
    expect(food).toMatchObject({ total: { value: "150 of 200 g" }, around: { title: "That day" } });
    const night = behind("sleep", 3);
    expect(night.rows.map((row) => [row.name, row.value || row.words])).toEqual([["Sleep quality", "8 of 10"], ["Energy after it", "7 of 10"], ["Trained after it", "2 sets"]]);
    expect(night.around.rows.map((row) => row.value || row.words)).toEqual(["2 sets", "3,100 kcal"]);
    expect(behind("miles", 0).rows).toMatchObject([{ name: "Wed 23", value: "4.5 mi", note: "Easy run, 40:30, 9:00 /mi", day: day(2) }]);
  });
});

it("writes a span of days once per month it touches", () => {
  expect(plain([spanLabel("2026-12-19", "2026-12-25"), spanLabel("2026-12-28", "2027-01-03")])).toEqual(["Dec 19–25", "Dec 28–Jan 3"]);
});
