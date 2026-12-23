// src/progressTrends.js
// Progress as something to follow back: the one thing the week points to, the
// trends as points over time, and for any one point the sets, runs, nights or
// food it is made of. Pure, and nothing here scores anything: the week's
// limiter, the averages, the estimated maxes and the weight trend are the
// ones every other screen shows.

import { cardioLabel, cardioModality, cardioResultText } from "./cardioLog";
import { shiftDate } from "./coachWindows";
import { buildLiftIntelligence } from "./e1rmTrend";
import { PROGRESS_UNLOCK_DAYS } from "./firstWeekJourney";
import { dayFoods, itemTotals, untrackedTotals } from "./foodLog";
import { loggedLiftEntries, matchesLiftName } from "./freeLiftHistory";
import { getLoggedCardioBlocks } from "./loadModel";
import { trainedOn } from "./recovery";
import { manualMilesForDay } from "./runningVolume";
import { effectiveE1RM } from "./sessionIntelligence";
import { buildWeightTrend } from "./weightTrend";
import { formatWeight, toDisplayWeight } from "./weightUnits";
import { displaySet, performedExerciseName } from "./workoutLogging";

const NBSP = "\u00a0";
const WEEKS = 8;
const DAYS = 14;
const SLEEP_GOAL = 7;
const COUNTS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven"];

const num = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const round1 = (value) => Math.round(value * 10) / 10;
const fmt = (value) => round1(value).toLocaleString("en-US");
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const onDate = (key, options) => new Date(`${key}T12:00:00`).toLocaleDateString("en-US", options).replaceAll(" ", NBSP);
const shortDay = (key) => onDate(key, { month: "short", day: "numeric" });
const longDay = (key) => onDate(key, { weekday: "short", month: "short", day: "numeric" });
const weekDay = (key) => `${onDate(key, { weekday: "short" })}${NBSP}${Number(key.slice(8))}`;

/** "Dec 19–25", or "Dec 28–Jan 3" across a month's end. */
export function spanLabel(first, last) {
  return `${shortDay(first)}–${first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) : shortDay(last)}`;
}

const daysTo = (last, count) => Array.from({ length: count }, (_, index) => shiftDate(last, index - count + 1));
const goalsFrom = (goals = {}) => ({
  sessions: num(goals.workouts) || 5, miles: num(goals.miles) || 15, sleep: SLEEP_GOAL,
  protein: num(goals.protein) || 200, water: num(goals.water) || 128,
});

// What was trained on a day, in a few words, or null.
function trainedWords(day) {
  const sets = loggedLiftEntries(day?.workout).reduce((sum, [, entry]) => sum + (entry?.sets || []).filter((set) => set?.done).length, 0);
  const cardio = getLoggedCardioBlocks(day?.workout)
    .map((block) => `${cardioLabel(block)}${num(block.miles) ? ` ${fmt(num(block.miles))}${NBSP}mi` : ""}`);
  return [sets ? plural(sets, "set").replace(" ", NBSP) : null, ...cardio].filter(Boolean).join(", ")
    || (day && trainedOn(day) ? "A workout on your watch" : null);
}

/* ── The week's one finding ─────────────────────────────────────────────────── */

const FINDINGS = {
  training: { trend: "sessions" }, recovery: { trend: "sleep", unit: "h" }, fuel: { trend: "protein", unit: "g" },
  miles: { trend: "miles", unit: "mi" }, hydration: { trend: "water", unit: "oz" },
};
const DAY_VALUE = {
  sleep: (day) => num(day?.body?.sleep), protein: (day) => num(day?.nutrition?.protein),
  water: (day) => num(day?.nutrition?.water), miles: manualMilesForDay, sessions: (day) => (day && trainedOn(day) ? 1 : 0),
};

/**
 * The likely limiter (buildProgressLimiters) as a headline, with the seven
 * days it was read from. `soFar` is how many days someone in their first
 * week has logged; nothing is read into fewer than three.
 * @returns {{ words, why, metric, next, trend, unit, days: Array<{ key, letter, value, met }>, goal }}
 */
export function weekFinding({ limiter: likely = null, review = {}, goals = {}, data = {}, todayKey, soFar = null }) {
  const limiter = soFar === null || soFar >= PROGRESS_UNLOCK_DAYS ? likely
    : { id: "nodata", body: "Log a few days this week and the likely limiter shows here.", metric: `${soFar} of ${PROGRESS_UNLOCK_DAYS} days logged` };
  const id = limiter?.id || "none";
  const { trend = "sessions", unit = "" } = FINDINGS[id] || {};
  const goal = trend === "sessions" || trend === "miles" ? null : goalsFrom(goals)[trend];
  const short = Math.max(0, goalsFrom(goals).sessions - num(review.workoutsDone));
  const severe = limiter?.tone === "warning";
  const words = {
    training: `${COUNTS[short] || short} ${short === 1 ? "session" : "sessions"} short.`,
    recovery: severe ? "Sleep is well short." : "Sleep is short.",
    fuel: severe ? "Protein is well under goal." : "Protein is under goal.",
    miles: "Miles are under target.", hydration: "Water is hit and miss.",
    nodata: "Too soon to say.", none: "Nothing is in the way.",
  }[id];
  // With nothing in the way the limiter's text is two sentences: what stands
  // out, and what to do about it.
  const [first, second] = String(limiter?.body || "").split(". ");
  const [why, next] = id === "none" && second ? [`${first}.`, second] : [limiter?.body || "", limiter?.action];
  const against = (value, name) => `${fmt(num(value))} of ${fmt(goalsFrom(goals)[trend])}${name}`;
  const metric = {
    recovery: `${fmt(num(review.avgSleep))}${NBSP}h a night, goal ${SLEEP_GOAL}`, fuel: against(review.avgProtein, `${NBSP}g a day`), miles: against(review.totalMiles, `${NBSP}mi`),
    hydration: `Goal met on ${num(review.waterDays)} of 7 days`, nodata: limiter?.metric,
  }[id] || against(review.workoutsDone, " sessions");
  return {
    id, words, why, metric, next: next || "Log a few more days.", trend, unit, goal,
    days: daysTo(todayKey, 7).map((key) => {
      const value = round1(DAY_VALUE[trend](data[key]));
      return { key, letter: onDate(key, { weekday: "narrow" }), value, met: goal ? value >= goal : value > 0 };
    }),
  };
}

/* ── The trends ─────────────────────────────────────────────────────────────── */

/**
 * Every trend Progress can draw. `now` is where it stands, `says` is one
 * sentence about it, and each point carries a label and the day it ends on.
 * `lift` is the one to follow; the most trained is used until one is chosen.
 */
export function buildTrends({ data = {}, goals = {}, review = {}, todayKey, unit = "lb", lift = null, water = false }) {
  const goal = goalsFrom(goals);
  const begun = Object.keys(data).sort()[0] || todayKey;

  const weekly = (key, name, unitName) => {
    const points = Array.from({ length: WEEKS }, (_, index) => shiftDate(todayKey, 7 * (index + 1 - WEEKS)))
      .filter((last) => last >= begun)
      .map((last) => ({ key: last, first: shiftDate(last, -6), label: spanLabel(shiftDate(last, -6), last), value: round1(daysTo(last, 7).reduce((sum, day) => sum + DAY_VALUE[key](data[day]), 0)) }));
    const hits = points.filter((point) => point.value >= goal[key]).length;
    return {
      key, name, kind: "columns", unit: unitName, goal: goal[key], points, caption: `${name} in 7 days`,
      now: `${fmt(points.at(-1)?.value || 0)} of ${fmt(goal[key])}`,
      says: points.length > 1 ? `${fmt(goal[key])} or more in ${hits} of the last ${points.length} weeks.` : "One week so far.",
    };
  };
  const daily = (key, name, unitName, average, met) => {
    const points = daysTo(todayKey, DAYS).filter((day) => day >= begun).map((day) => ({ key: day, label: longDay(day), value: round1(DAY_VALUE[key](data[day])) || null }));
    const logged = points.filter((point) => point.value);
    return {
      key, name, kind: "columns", unit: unitName, goal: goal[key], points, caption: `${name}, ${unitName}`,
      now: average ? `${fmt(average)}${NBSP}${unitName}` : "—",
      says: logged.length ? met(logged.filter((point) => point.value >= goal[key]).length, logged.length) : "Nothing logged in the last two weeks.",
    };
  };

  const { lifts } = buildLiftIntelligence(data);
  const chosen = lifts.find((item) => item.name === lift) || lifts[0] || null;
  const strength = {
    key: "strength", name: chosen?.name || "Strength", kind: "line", unit, goal: null, lifts, caption: chosen ? `${chosen.name}, estimated max` : "Estimated max",
    points: (chosen?.series || []).slice(-16).map((point) => ({ key: point.date, label: longDay(point.date), value: toDisplayWeight(point.e1rm, unit) })),
    now: chosen ? formatWeight(chosen.current, unit) : "—",
    says: chosen ? chosen.verdict.note : "Log the same lift in three sessions and its trend appears here.",
  };

  const scale = buildWeightTrend(data);
  const rate = scale?.current?.weeklyRate || 0;
  const weight = {
    key: "weight", name: "Body weight", kind: "line", unit, goal: null, caption: "Body weight: the trend, and each weigh-in",
    points: (scale?.points || []).slice(-30).map((point) => ({ key: point.date, label: longDay(point.date), value: toDisplayWeight(point.trend, unit), raw: toDisplayWeight(point.weight, unit) })),
    now: scale?.ready ? formatWeight(scale.current.trend, unit) : "—",
    says: !scale?.ready ? `${scale?.count || 0} of ${scale?.needed || 5} weigh-ins logged. The trend needs a few more.`
      : scale.current.direction === "holding" ? "Holding steady." : `${rate < 0 ? "Down" : "Up"} ${formatWeight(Math.abs(rate), unit)} a week.`,
  };

  return [
    weekly("sessions", "Sessions", ""),
    strength,
    weekly("miles", "Miles", "mi"),
    daily("sleep", "Sleep", "h", num(review.avgSleep), (hits, of) => `${SLEEP_GOAL} hours or more on ${hits} of ${of} nights.`),
    daily("protein", "Protein", "g", num(review.avgProtein), (hits, of) => `Goal met on ${hits} of ${plural(of, "day")}.`),
    ...(water ? [daily("water", "Water", "oz", 0, (hits, of) => `Goal met on ${hits} of ${plural(of, "day")}.`)] : []),
    weight,
  ];
}

/**
 * The point a trend opens on: the last one, except that a day still under way
 * hasn't had its food yet, so those open on the last whole day.
 */
export function openingPoint(trend, todayKey) {
  const logged = trend.points.filter((point) => point.value);
  const whole = ["protein", "water"].includes(trend.key) ? logged.filter((point) => point.key !== todayKey) : logged;
  return (whole.at(-1) || logged.at(-1) || trend.points.at(-1))?.key || null;
}

/* ── What is behind one point ───────────────────────────────────────────────── */

/**
 * What a point is made of, and what was around it.
 * @returns {{ title, day: string|null, rows: Row[], around: { title, rows: Row[] }|null, total: { name, note?, value }|null }}
 *   Row: { key, name, note?, value?, words?, strong?, day? }. `value` is a
 *   figure and `words` are not; `day` is one that can be opened.
 */
export function behindPoint({ data = {}, trend, at, unit = "lb" }) {
  const index = trend.points.findIndex((point) => point.key === at);
  const point = trend.points[index];
  if (!point) return { title: trend.name, day: null, rows: [], around: null, total: null };
  const day = data[at] || {};
  const eve = data[shiftDate(at, -1)] || {};
  const last = trend.points[index - 1];
  const figure = (name, value, unitName, extra) => (num(value) ? { key: name, name, value: `${fmt(num(value))}${unitName ? `${NBSP}${unitName}` : ""}`, ...extra } : null);
  const said = (name, words) => (words ? { key: name, name, words } : null);
  const outOf = (name, value) => figure(name, value, `of${NBSP}10`);
  const change = (now, then, name) => (now === then ? `Level with ${name}` : `${now > then ? "+" : "−"}${fmt(Math.abs(now - then))}${NBSP}${trend.unit} on ${name}`);
  const page = (rows, { around = null, total, on = at }) => ({
    title: point.label, day: on, rows: rows.filter(Boolean),
    around: around?.rows.some(Boolean) ? { ...around, rows: around.rows.filter(Boolean) } : null, total,
  });

  if (trend.key === "sessions") {
    return page(daysTo(at, 7).map((key) => {
      const words = trainedWords(data[key]);
      return { key, name: weekDay(key), words: words || "—", strong: Boolean(words), day: data[key] ? key : null };
    }), { on: null, total: { name: "Sessions", value: `${fmt(point.value)} of ${fmt(trend.goal)}` } });
  }
  if (trend.key === "miles") {
    return page(daysTo(at, 7).flatMap((key) => getLoggedCardioBlocks(data[key]?.workout).filter((block) => cardioModality(block) === "run" && num(block.miles))
      .map((block, nth) => ({
        key: `${key}-${nth}`, name: weekDay(key), day: key, value: `${fmt(num(block.miles))}${NBSP}mi`,
        note: [cardioLabel(block), cardioResultText({ time: block.time }), block.pace ? `${String(block.pace).replace(/\s*\/mi(le)?$/, "")}${NBSP}/mi` : ""].filter(Boolean).join(", "),
      }))), { on: null, total: { name: "Miles", value: `${fmt(point.value)} of ${fmt(trend.goal)}` } });
  }
  if (trend.key === "strength") {
    const sets = loggedLiftEntries(day.workout).flatMap(([slot, entry]) => {
      const name = performedExerciseName(slot, entry);
      return matchesLiftName(name, entry, trend.name) ? (entry.sets || []).filter((set) => set?.done).map((set) => ({ set, exercise: { ...entry, name } })) : [];
    });
    const estimate = ({ set }) => (!set.type || set.type === "straight" ? effectiveE1RM(set.weight, set.reps, set.rir) || 0 : 0);
    const best = sets.reduce((top, item) => (estimate(item) > (top ? estimate(top) : 0) ? item : top), null);
    return page(sets.map((item, nth) => ({
      key: `set-${nth}`, name: `Set ${nth + 1}`, value: displaySet({ ...item.set, rir: "" }, item.exercise, unit), strong: item === best,
      note: [String(item.set.rir ?? "").trim() !== "" ? `${item.set.rir} left` : null, item === best ? "the estimate comes from this one" : null].filter(Boolean).join(", ").replace(/^t/, "T") || null,
    })), {
      around: { title: "Going into it", rows: [figure("Slept", day.body?.sleep, "h"), figure("Protein the day before", eve.nutrition?.protein, "g"), said("Trained the day before", trainedWords(eve))] },
      total: { name: "Estimated max", note: last ? change(point.value, last.value, shortDay(last.key)) : null, value: `${fmt(point.value)}${NBSP}${unit}` },
    });
  }
  if (trend.key === "sleep") {
    return page([outOf("Sleep quality", day.body?.sleepQuality), outOf("Energy after it", day.body?.energy), outOf("Soreness", day.body?.soreness), outOf("Stress", day.body?.stress), said("Trained after it", trainedWords(day))], {
      around: { title: "The day before", rows: [said("Trained", trainedWords(eve)), figure("Eaten", eve.nutrition?.calories, "kcal")] },
      total: { name: "Slept", value: point.value ? `${fmt(point.value)}${NBSP}h` : "—" },
    });
  }
  if (trend.key === "protein") {
    const extra = untrackedTotals(day.nutrition);
    const foods = dayFoods(day.nutrition).map((food) => ({ key: food.id, name: food.name, value: `${Math.round(itemTotals(food).protein)}${NBSP}g` }));
    return page([...foods, extra?.protein ? { key: "extra", name: "Entered as totals", value: `${extra.protein}${NBSP}g` } : null], {
      around: { title: "That day", rows: [said("Trained", trainedWords(day)), figure("Calories", day.nutrition?.calories, "kcal")] },
      total: { name: "Protein", value: `${fmt(point.value || 0)} of ${fmt(trend.goal)}${NBSP}g` },
    });
  }
  if (trend.key === "water") {
    return page([said("Trained", trainedWords(day)), figure("Calories", day.nutrition?.calories, "kcal")], { total: { name: "Water", value: `${fmt(point.value || 0)} of ${fmt(trend.goal)}${NBSP}oz` } });
  }
  return page([
    { key: "scale", name: "Weigh-in", value: `${fmt(point.raw)}${NBSP}${unit}`, note: last ? change(point.raw, last.raw, shortDay(last.key)) : null },
  ], {
    around: { title: "The day before", rows: [figure("Eaten", eve.nutrition?.calories, "kcal"), figure("Protein", eve.nutrition?.protein, "g"), figure("Water", eve.nutrition?.water, "oz"), said("Trained", trainedWords(eve))] },
    total: { name: "Trend", note: last ? change(point.value, last.value, shortDay(last.key)) : null, value: `${fmt(point.value)}${NBSP}${unit}` },
  });
}
