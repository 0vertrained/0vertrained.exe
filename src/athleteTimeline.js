// src/athleteTimeline.js
// Athlete OS Timeline: read-only event synthesis from local entries. No network, no writes.

import { freeLiftSessions, freeLiftExercises } from "./freeLiftHistory";
import { cardioLabel, cardioResultText } from "./cardioLog";
import { getLoggedCardioBlocks } from "./loadModel";
import { manualMilesForDay } from "./runningVolume";

const n = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

function dayLabel(date) {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function exerciseSummary(exercises = {}) {
  const names = Object.keys(exercises);
  const sets = Object.values(exercises).reduce((acc, ex) => acc + (Array.isArray(ex?.sets) ? ex.sets.filter(s => s.done !== false).length : 0), 0);
  const volume = Object.values(exercises).reduce((acc, ex) => acc + (Array.isArray(ex?.sets) ? ex.sets.reduce((sum, s) => sum + n(s.weight) * n(s.reps), 0) : 0), 0);
  return { names, sets, volume: Math.round(volume) };
}

function event(date, type, title, detail, metrics = {}, tone = "neutral") {
  return { id: `${date}-${type}-${title}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"), date, dayLabel: dayLabel(date), type, title, detail, metrics, tone };
}

export function buildAthleteTimeline(entries = {}, { limit = 60 } = {}) {
  const events = [];
  const sorted = Object.entries(entries || {}).sort((a, b) => b[0].localeCompare(a[0]));

  for (const [date, entry] of sorted) {
    const workout = entry?.workout || {};
    const nutrition = entry?.nutrition || {};
    const body = entry?.body || {};
    const intelligence = entry?.intelligence || {};

    const ex = exerciseSummary(workout.exercises || {});
    const cardio = getLoggedCardioBlocks(workout);
    const miles = manualMilesForDay(entry);
    if (ex.names.length > 0 || cardio.length > 0) {
      const parts = [];
      if (ex.names.length > 0) parts.push(`${ex.names.length} lifts`, `${ex.sets} sets`);
      for (const block of cardio) parts.push(`${cardioLabel(block)}, ${cardioResultText(block)}`);
      events.push(event(date, "training", "Training", parts.join(" · "), { lifts: ex.names.length, sets: ex.sets, miles, volume: ex.volume }, "positive"));
    }

    for (const session of freeLiftSessions(workout)) {
      const lift = exerciseSummary(Object.fromEntries(freeLiftExercises(session)));
      const details = [lift.names.join(", "), lift.sets + (lift.sets === 1 ? " set" : " sets")];
      events.push({ ...event(date, "training", session.title, details.join(" · "),
        { lifts: lift.names.length, sets: lift.sets, volume: lift.volume }, "positive"), id: session.id });
    }

    if (n(nutrition.calories) > 0 || n(nutrition.protein) > 0) {
      const protein = n(nutrition.protein);
      const calories = n(nutrition.calories);
      const tone = protein >= 180 ? "positive" : protein > 0 ? "caution" : "neutral";
      events.push(event(date, "nutrition", "Fuel", `${calories || "—"} kcal · ${protein || "—"} g protein`, {
        calories, protein, carbs: n(nutrition.carbs), fats: n(nutrition.fats), water: n(nutrition.water),
      }, tone));
    }

    if (n(body.sleep) > 0 || n(body.energy) > 0 || n(body.soreness) > 0 || n(body.weight) > 0) {
      const sleep = n(body.sleep);
      const tone = sleep >= 7 ? "positive" : sleep > 0 && sleep < 6 ? "warning" : "neutral";
      const checkin = [
        n(body.weight) > 0 ? `${body.weight} lb` : "",
        sleep > 0 ? `${sleep} h sleep` : "",
        n(body.energy) > 0 ? `energy ${body.energy}` : "",
        n(body.soreness) > 0 ? `soreness ${body.soreness}` : "",
      ].filter(Boolean).join(" · ");
      events.push(event(date, "recovery", "Check-in", checkin, {
        weight: n(body.weight), sleep, energy: n(body.energy), soreness: n(body.soreness),
      }, tone));
    }

    if (workout.notes && String(workout.notes).trim()) {
      events.push(event(date, "note", "Training note", String(workout.notes).trim().slice(0, 180), {}, "neutral"));
    }

    if (intelligence.acceptedTrainingSuggestion) {
      const s = intelligence.acceptedTrainingSuggestion;
      events.push(event(date, "intelligence", "Adjustment accepted", s.title || s.mode || "Suggestion accepted", { mode: s.mode || null }, "caution"));
    }
    if (intelligence.keptOriginalTrainingPlan) {
      const s = intelligence.keptOriginalTrainingPlan;
      events.push(event(date, "intelligence", "Plan kept as written", s.title || "Original plan kept", {}, "neutral"));
    }
    if (intelligence.lastNutritionQuickAdd) {
      const s = intelligence.lastNutritionQuickAdd;
      events.push(event(date, "nutrition", "Quick add", s.label || "Quick add used", {}, "positive"));
    }
  }

  return events.slice(0, limit);
}

export function filterTimelineEvents(events = [], filter = "all") {
  if (!filter || filter === "all") return events;
  return events.filter(e => e.type === filter);
}

export function groupTimelineByDate(events = []) {
  const groups = [];
  const byDate = new Map();
  for (const ev of events) {
    if (!byDate.has(ev.date)) {
      const group = { date: ev.date, dayLabel: ev.dayLabel, events: [] };
      byDate.set(ev.date, group);
      groups.push(group);
    }
    byDate.get(ev.date).events.push(ev);
  }
  return groups;
}

export function summarizeTimeline(events = []) {
  const counts = events.reduce((acc, e) => ({ ...acc, [e.type]: (acc[e.type] || 0) + 1 }), {});
  const training = events.filter(e => e.type === "training");
  const recentDays = new Set([...new Set(training.map(e => e.date))].slice(0, 7));
  const recentTraining = training.filter(e => recentDays.has(e.date));
  const miles = recentTraining.reduce((acc, e) => acc + n(e.metrics?.miles), 0);
  const volume = recentTraining.reduce((acc, e) => acc + n(e.metrics?.volume), 0);
  return { total: events.length, counts, recentTrainingDays: recentDays.size, recentMiles: Number(miles.toFixed(1)), recentVolume: Math.round(volume) };
}

export default { buildAthleteTimeline, filterTimelineEvents, groupTimelineByDate, summarizeTimeline };
