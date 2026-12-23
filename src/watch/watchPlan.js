// src/watch/watchPlan.js
// What the Apple Watch gets from the phone, and what the phone does with what
// comes back. The plan is a day's runs (./runWorkouts) and its lifting, with
// every number the runner would show already worked out: what each open set
// is filled from and says so, how long to rest, how far one step of the crown
// moves each field. The watch logs sets against it and sends them back as
// events, which are written the way the runner writes them (completeSet), so
// the phone stays the only writer of the log. Nothing here talks to the
// watch; useWatchBridge does.

import { DEFAULT_PROGRAM, defaultDay, getDayName, getTodayKey } from "../constants";
import { buildCourse, validCourseDate } from "../rehearsal/course";
import { freeLiftHints, freeLiftRecord } from "./freeLiftSync";
import { rehearsalAttempt } from "../rehearsal/attempts";
import { applyRaceBuild } from "../raceBuild";
import { hasCardioResult } from "../cardioLog";
import { getProgramSessions } from "../programSessions";
import { withAdded } from "../addedExercises";
import { resolveCustomTrainingDay, sessionPrescription } from "../customTrainingDay";
import { lastSessionSets } from "../setGhosts";
import { BARBELL_RULES, barbellRulesFor, buildWarmupRamp, suggestRestSeconds, updateWarmup, warmupEntry } from "../sessionIntelligence";
import { toDisplayWeight, toStoredWeight } from "../weightUnits.js";
import { proposeSet, setFields } from "../workout/setFill";
import { answerReserve, completeSet } from "../workout/completeSet";
import { defaultWeightIncrement, isSessionHandled, reconcileExerciseSets, resolveTrackingMode, TRACKING_MODES, validateSet } from "../workoutLogging";
import { availableSwapNames, exercisePrescription, findLibraryExercise, usesStandardBarbell } from "../programExerciseLibrary";
import { getRankedSubstitutions } from "../exerciseSubstitutions";
import { entryFieldPath } from "../entryPath";
import { readSupersetPref } from "../liftLogPrefs";
import { runWorkoutsFor } from "./runWorkouts";
import { WATCH_WORKOUTS_PER_DAY, watchWorkoutRecord } from "./liftSummary";

export const WATCH_PLAN_VERSION = 1;
// What the phone sends: today's plan with the week's day plans, today first.
export const WATCH_WEEK_VERSION = 1;
export const WATCH_WEEK_DAYS = 7;

// How far the crown can take each field.
const FIELD_MAX = { weight: 1500, reps: 100, duration: 600, distance: 1000, assistance: 300 };
// Units short enough to sit under a number on the watch.
const SHORT_UNIT = { s: "sec", "reps per side": "reps/side" };
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const toNumber = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// The log keeps numbers as the strings the runner's fields produce.
const toEntry = (value, prop) => {
  const precision = prop === "weight" || prop === "assistance" ? 1e6 : 100;
  return String(Math.round(value * precision) / precision);
};

function numbers(set, fields) {
  const values = {};
  for (const field of fields) {
    const value = toNumber(set?.[field.prop]);
    if (value !== null) values[field.prop] = value;
  }
  return values;
}

function setIn(object, [key, ...rest], value) {
  const base = object && typeof object === "object" ? object : {};
  return { ...base, [key]: rest.length ? setIn(base[key], rest, value) : value };
}

// The day's lifting sessions, from the program as Today shows it, with any
// exercises added to that day (`workout` is the day's logged workout).
export function liftingSessionsFor(program, dateKey, workout = null, { data, currentDateKey = dateKey, wearableScore, readiness, unit = "lb" } = {}) {
  const dayName = getDayName(new Date(`${dateKey}T12:00:00`));
  const live = applyRaceBuild(program, dateKey) || DEFAULT_PROGRAM;
  const template = live[dayName] || DEFAULT_PROGRAM[dayName];
  const day = resolveCustomTrainingDay({ day: template,
    data: data || { [dateKey]: { workout } }, dateKey, currentDateKey, wearableScore, readiness, unit });
  const sessions = getProgramSessions(withAdded(day, workout))
    .filter((session) => (session.lifting || []).length > 0)
    .map((session) => ({ ...session, id: session.id || "main" }));
  return { dayName, template, day, sessions };
}

// The runner's title for a session.
function sessionTitle(session, fallback) {
  const label = session.label && session.label !== "Session" ? session.label : null;
  return [label, session.title || null].filter(Boolean).join(" · ") || fallback || "Lifting";
}

// Keep the planned slot stable. Only offer movements measured in the same
// units so historical logs, the iPhone editor and the crown all agree.
function swapNames(exercise, preferences) {
  const library = findLibraryExercise(exercise.name);
  if (!exercise.swapOptions && library && preferences?.equipment) return availableSwapNames(library, preferences);
  const names = exercise.swapOptions ?? (library ? library.alternatives : (getRankedSubstitutions(exercise.name)?.subs || []).map(s => s.name));
  const options = names.map(name => {
    const match = findLibraryExercise(name) || findLibraryExercise(name.replace(/\bDB\b/gi, "Dumbbell"));
    return match?.name || name;
  });
  return [...new Set(options)].filter(name => name.toLowerCase() !== exercise.name.toLowerCase() &&
    resolveTrackingMode(exercisePrescription(name) || { name }) === resolveTrackingMode(exercise)).slice(0, 4);
}

function planExercise({ owner, data, exercise, exData, dateKey, adaptive, dayName, reduced, unit }) {
  const performedName = exData.performedName || exercise.name;
  const swapped = performedName !== exercise.name;
  const movement = swapped ? { ...exercise, name: performedName, notes: exercisePrescription(performedName)?.notes } : exercise;
  const prescription = sessionPrescription({ exercise, data, performedName, dateKey, unit });
  const lastRaw = lastSessionSets(data, performedName, dateKey);
  const fields = setFields(movement);
  const increment = defaultWeightIncrement(movement);
  const sets = reconcileExerciseSets(exercise, exData.sets || []);
  const barbell = usesStandardBarbell(performedName);
  const warmupSets = barbell && Array.isArray(exData.warmupSets) ? exData.warmupSets.filter(step =>
    Number.isFinite(step?.weight) && Number.isInteger(step.reps) && typeof step.done === "boolean")
    .slice(-64).map(({ weight, reps, done, at, workingWeight }) => ({ weight, reps, done,
      ...(typeof at === "string" && { at }), ...(Number.isFinite(workingWeight) && { workingWeight }),
    })) : [];
  return {
    name: exercise.name,
    display: performedName,
    ...(exData.skipped ? { skipped: true } : {}),
    restSeconds: suggestRestSeconds(exercise),
    ...((exData.pairNext ?? (readSupersetPref(owner, dayName, exercise.name) || exercise.pairNext)) && { pairNext: true }),
    ...(exercise.rir != null && { targetRir: String(exercise.rir) }),
    ...(barbell && { barbell: true }),
    ...(warmupSets.length > 0 && { warmupSets }),
    fields: fields.map((field) => ({
      prop: field.prop,
      label: field.label,
      unit: SHORT_UNIT[field.unit] || field.unit,
      step: field.step ?? increment,
      max: FIELD_MAX[field.prop] ?? 1000,
      // Assistance can be zero; it just can't go below it.
      required: !field.optional && field.prop !== "assistance",
    })),
    sets: sets.map((set, setIndex) => {
      // Reps left the set already has goes with it, done or open. An open set
      // has it when it was entered on the phone or left by a Watch set that
      // was undone, and logging from the Watch without one keeps it. So the
      // Watch shows it instead of a blank. The number itself is sent when it
      // is a whole number from 0 up, or any number of 4 or more. From 4 up
      // the phone lights 4+ whether the number is whole or not, and so does
      // the Watch, where a tap on the lit 4+ leaves the set's number as it
      // is. A fraction below 4, such as a 2.5 from the quick edit box or
      // imported data, is not sent: the phone lights no choice for it, and
      // the Watch would light the choice below it and ignore a tap on that
      // choice. A negative is not sent either; it lights nothing on the
      // phone or the Watch.
      const held = toNumber(set.rir);
      const reserve = held !== null && (held >= 4 || (Number.isInteger(held) && held >= 0)) ? { rir: held } : {};
      if (set.done === true) return { done: true, values: { ...numbers(set, fields), ...reserve },
        ...(set.watchEventID && { watchEventID: set.watchEventID, completedAt: set.completedAt }) };
      const proposal = proposeSet({ set, setIndex, sets, exercise: movement, prescription, lastRaw });
      const target = proposal.options.find(option => option.key === "target");
      const targetInfo = target ? { target: numbers(target.values, fields) } : {};
      // A substituted lift can show its own recent working load. When
      // recovery reduced today's work, leave unfamiliar weights to the lifter.
      if (swapped && adaptive && !reduced && !proposal.set.weight && lastRaw?.date >= addDays(dateKey, -42)) {
        const previous = lastRaw.sets[setIndex] || lastRaw.sets.at(-1);
        return { done: false, ...targetInfo, values: { ...numbers(previous, fields), ...reserve }, source: "last", sourceLabel: "Last time" };
      }
      return {
        done: false,
        ...targetInfo, values: { ...numbers(proposal.set, fields), ...reserve },
        ...(proposal.source ? { source: proposal.source.key, sourceLabel: proposal.source.name } : {}),
      };
    }),
  };
}

function watchExercise(args) {
  const planned = planExercise(args);
  const choices = [args.exercise.name, ...swapNames(args.exercise, args.builderPreferences)].filter(name => name !== planned.display);
  if (choices.length) {
    planned.swaps = choices.map(name => {
      const variant = planExercise({ ...args, exData: { performedName: name } });
      return { name: variant.display, fields: variant.fields, sets: variant.sets, ...(variant.barbell && { barbell: true }) };
    });
  }
  return planned;
}

// `seen` is the ids of watch events the phone has dealt with, so the watch
// can stop showing them as its own.
export function buildWatchPlan({ owner = null, weightUnit = "lb", builderPreferences, data = {}, program = null, dateKey, currentDateKey = dateKey, wearableScore, readiness, sentAt = new Date().toISOString(), seen = [] } = {}) {
  const unit = weightUnit === "kg" ? "kg" : "lb";
  const { dayName, day, sessions } = liftingSessionsFor(program, dateKey, data[dateKey]?.workout, { data, currentDateKey, wearableScore, readiness, unit });
  const exercises = (data[dateKey] || defaultDay()).workout?.exercises || {};
  const cardio = ["rest", "safety"].includes(day.adaptation?.status) && !getProgramSessions(day).some(session => session.cardio)
    ? [] : runWorkoutsFor(program, dateKey);
  let rehearsal;
  if (program?.__rehearsal?.date === dateKey) {
    try { rehearsal = buildCourse(program.__rehearsal); } catch { /* An invalid saved course cannot be run on the Watch. */ }
  }
  const workout = data[dateKey]?.workout;
  const actionOrder = [];
  for (const session of getProgramSessions(withAdded(day, workout))) {
    const slot = session.id;
    if (["complete", "partial", "skipped"].includes(workout?.sessionState?.[slot]?.status)) continue;
    if (session.lifting.length && !isSessionHandled(session.lifting, workout || {})) actionOrder.push("lift:" + slot);
    const run = cardio.find(spec => spec.sessionId === slot);
    const log = day.sessions?.length ? workout?.cardioSessions?.[slot] : workout?.cardio;
    if (run && !hasCardioResult(log) && !log?.skipped) actionOrder.push("cardio:" + run.id);
  }
  if (rehearsal && !Object.values(workout?.raceRehearsals || {}).some(attempt => attempt?.courseId === rehearsal.id)) {
    actionOrder.push("rehearsal:" + rehearsal.id);
  }
  return {
    actionOrder,
    ...(rehearsal && { rehearsal }),
    ...(weightUnit === "kg" && { weightUnit, metricBarbellRules: barbellRulesFor("kg") }),
    v: WATCH_PLAN_VERSION,
    ...(sessions.length > 0 && { barbellRules: BARBELL_RULES }),
    ...(owner && { owner }),
    date: dateKey,
    sentAt,
    title: dayName,
    ...(day.adaptation?.reason && { adaptationReason: day.adaptation.reason }),
    seen: seen.slice(-50),
    sessions: sessions.filter(session => data[dateKey]?.workout?.sessionState?.[session.id]?.status !== "partial").map((session) => ({
      id: session.id,
      title: sessionTitle(session, dayName),
      exercises: session.lifting.map((exercise) => watchExercise({
        owner, data, exercise, exData: exercises[exercise.name] || {}, dateKey, dayName, adaptive: day.adaptivePlan?.version === 1,
        builderPreferences: day.adaptivePlan ? builderPreferences : null,
        reduced: ["reduce", "hold", "rest", "safety"].includes(day.adaptation?.status), unit,
      })),
    })),
    // Older Watch apps open everything in 'runs' as a running workout.
    runs: cardio.filter(activity => !activity.activity || activity.activity === "run"),
    cardio,
  };
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const safeName = value => typeof value === "string" && value.trim().length > 0 && value.length <= 120 &&
  !value.includes(".") && !["__proto__", "prototype", "constructor"].includes(value) &&
  [...value].every(char => char.charCodeAt(0) >= 32);

// A phone schedule may have been replaced while the watch was offline.
// Only restore the small validated part of the dated plan needed to log it.
function offlineSessions(event) {
  if (!safeName(event.workoutID) || !Array.isArray(event.offlinePlan?.sessions)) return [];
  return event.offlinePlan.sessions.slice(0, 8).filter(s => safeName(s?.id) && Array.isArray(s.exercises)).map(s => ({
    id: s.id,
    lifting: s.exercises.slice(0, 40).filter(e => safeName(e?.name) && Number.isInteger(e.count) && e.count >= 1 && e.count <= 50).map(e => {
      const fields = Array.isArray(e.fields) ? e.fields : [];
      const mode = fields.includes("duration") ? TRACKING_MODES.TIMED_HOLD : fields.includes("distance") ? TRACKING_MODES.CARRY :
        fields.includes("assistance") ? TRACKING_MODES.ASSISTED_REPS : resolveTrackingMode(exercisePrescription(e.display || e.name) || { name: e.name });
      return { name: e.name, sets: e.count, reps: Number(e.reps) > 0 ? e.reps : exercisePrescription(e.name)?.reps || 8, trackingMode: mode,
        offlineSwaps: [e.display, ...(Array.isArray(e.swaps) ? e.swaps.slice(0, 5) : [])].filter(safeName),
        ...(String(e.targetRir ?? "").trim() !== "" && { rir: e.targetRir }) };
    }),
  }));
}

/**
 * Today's plan and the next six days', so the watch has a day's lifts and
 * runs even when the iPhone app isn't opened that day. Every day is worked
 * out from the log as it stands; the phone sends the week again whenever
 * anything in it changes.
 *
 * The top level is today's plan as a single-day watch app reads it, so a
 * watch app built before weeks keeps working until it's rebuilt; `days`
 * holds the week, and `week` says which version of it this is.
 */
export function buildWatchWeek({ owner = null, weightUnit = "lb", builderPreferences, data = {}, program = null, todayKey, wearableScore, readiness, sentAt = new Date().toISOString(), seen = [], days = WATCH_WEEK_DAYS } = {}) {
  const today = buildWatchPlan({ owner, weightUnit, builderPreferences, data, program, dateKey: todayKey, currentDateKey: todayKey, wearableScore, readiness, sentAt, seen });
  const plans = [];
  for (let offset = 0; offset < days; offset += 1) {
    const { sentAt: omitSentAt, seen: omitSeen, ...plan } = offset === 0
      ? today
      : buildWatchPlan({ owner, weightUnit, builderPreferences, data, program, dateKey: addDays(todayKey, offset), currentDateKey: todayKey, sentAt });
    void omitSentAt;
    void omitSeen;
    plans.push(offset === 0 ? { ...plan, ...freeLiftHints(data, todayKey) } : plan);
  }
  return { ...today, week: WATCH_WEEK_VERSION, days: plans };
}

export function parseWatchEvent(raw) {
  let event = raw;
  if (typeof raw === "string") {
    try { event = JSON.parse(raw); } catch { return null; }
  }
  if (!event || typeof event !== "object") return null;
  if (typeof event.id !== "string" || !event.id) return null;
  if (!["set", "reserve", "finish", "swap", "undo", "pair", "warmup", "reorder", "rehearsal", "freeLift"].includes(event.type)) return null;
  if (typeof event.date !== "string" || !DATE_KEY.test(event.date)) return null;
  if (["rehearsal", "freeLift", "reorder"].includes(event.type) && (!event.owner || !validCourseDate(event.date))) return null;
  return event;
}

// Applies events in order. Returns the writes to make (one per path, the
// last value wins), the days as they stand after them, and the ids dealt
// with: applied, or set aside because the phone already has that set or the
// exercise isn't in that day's program anymore. `weightUnit` is the athlete's,
// so targets and next time's prescription step in the plates they load.
export function applyWatchEvents({ owner = null, acceptLegacy = true, weightUnit = "lb", data = {}, program = null, events = [], currentDateKey = getTodayKey(), wearableScore, readiness } = {}) {
  const unit = weightUnit === "kg" ? "kg" : "lb";
  const working = { ...data };
  const writes = new Map();
  const processed = [];
  let applied = 0;

  const write = (dateKey, parts, value) => {
    working[dateKey] = setIn(working[dateKey] || defaultDay(), parts, value);
    writes.set(JSON.stringify([dateKey, ...parts]), { dateKey, path: entryFieldPath(...parts), value });
  };

  const applySet = (event) => {
    const { sessions, day: projected, template } = liftingSessionsFor(program, event.date, working[event.date]?.workout,
      { data: working, currentDateKey, wearableScore, readiness, unit });
    const paused = ["rest", "safety"].includes(projected.adaptation?.status);
    const baseSession = projected.adaptivePlan?.version === 1 && template.adaptivePlan?.version === 1
      ? getProgramSessions(template).find(session => session.lifting.some(ex => ex.name === event.exercise)) : null;
    const baseExercise = baseSession?.lifting.find(ex => ex.name === event.exercise);
    const offline = offlineSessions(event).find(s => s.id === event.session)?.lifting.find(ex => ex.name === event.exercise);
    const planned = sessions.find(s => !event.session || s.id === event.session)?.lifting.find(ex => ex.name === event.exercise) || (paused && baseExercise);
    const exercise = planned || offline;
    if (!exercise) return false;
    const day = working[event.date] || defaultDay();
    let exData = day.workout?.exercises?.[exercise.name] || {};
    if (exData.watchUndoneIDs?.includes(event.id)) return false;
    const performed = event.performedName;
    if (performed != null && performed !== (exData.performedName || exercise.name)) {
      if (exData.sets?.some(s => s.done) || exData.watchSwapAt ||
          ![exercise.name, ...swapNames(exercise), ...(offline?.offlineSwaps || [])].includes(performed)) return false;
      exData = { ...exData, performedName: performed, substitutionReason: "equipment", warmupSets: [], sets: [], progressionDecision: null, nextPrescription: null };
    }
    const setIndex = event.setIndex;
    if (!Number.isInteger(setIndex) || setIndex < 0) return false;
    let count = Math.max(exercise.sets, offline?.sets || 0);
    const custom = projected.adaptivePlan?.version === 1 && Boolean(baseExercise || exercise.adaptivePrescription);
    if (custom) {
      // An offline watch may still have a larger, valid prescription from
      // before today's check-in. The adaptive planner can add one base set.
      const base = Number(exercise.adaptivePrescription?.baseSets ?? baseExercise?.sets ?? exercise.sets);
      const maximum = Math.max(base + 1, offline?.sets || 0, exData.sets?.length || 0);
      if (setIndex >= maximum) return false;
      count = Math.max(count, exData.sets?.length || 0, setIndex + 1);
    }
    if (paused && custom) count = Math.max(exData.sets?.length || 0, setIndex + 1);
    const sets = reconcileExerciseSets({ ...exercise, sets: count }, exData.sets || []);
    if (setIndex >= sets.length) return false;
    // Already logged, here or by an earlier copy of this event.
    if (sets[setIndex].done === true) return false;

    const entered = { ...sets[setIndex], watchEventID: event.id };
    for (const field of setFields(exercise)) {
      const value = Number(event.values?.[field.prop]);
      const usable = Number.isFinite(value) && (value > 0 || (field.prop === "assistance" && value === 0));
      entered[field.prop] = usable ? toEntry(value, field.prop) : "";
    }
    const reserve = event.values?.rir;
    if ((custom || exercise.rir != null || offline?.rir != null) && Number.isInteger(reserve) && reserve >= 0 && reserve <= 10) entered.rir = String(reserve);
    if (!validateSet(entered, exercise).valid) return false;

    const performedName = exData.performedName || exercise.name;
    const progressionExercise = { ...exercise, name: performedName };
    const prescription = paused ? null : sessionPrescription({ data: working, exercise, performedName, dateKey: event.date, unit });
    const at = typeof event.at === "string" && !Number.isNaN(Date.parse(event.at)) ? event.at : new Date().toISOString();
    const { exData: logged } = completeSet({
      exData, sets, setIndex, set: entered, exercise, progressionExercise, prescription,
      data: working, todayKey: event.date, performedName, completedAt: at, unit,
    });
    if (!planned && offline) {
      const added = Array.isArray(day.workout?.added) ? day.workout.added : [];
      if (!added.some(e => e.name === exercise.name)) {
        const { name, sets: count, reps, trackingMode } = offline;
        write(event.date, ["workout", "added"], [...added, { name, sets: count, reps, trackingMode, session: event.session }]);
      }
    }
    let snapshotDay = projected;
    if (paused && baseSession && baseExercise) {
      // Keep a completed offline lift visible even when the phone subsequently
      // called for rest. Only its recorded slots belong in the day's snapshot.
      const previous = getProgramSessions(projected);
      const session = previous.find(s => s.id === baseSession.id) || { ...baseSession, lifting: [], cardio: null };
      const loggedExercise = { ...baseExercise, sets: count };
      const keep = session.lifting.some(ex => ex.name === exercise.name)
        ? session.lifting.map(ex => ex.name === exercise.name ? loggedExercise : ex) : [...session.lifting, loggedExercise];
      const sessions = [...previous.filter(s => s.id !== session.id), { ...session, lifting: keep }];
      snapshotDay = { ...projected, lifting: sessions.flatMap(s => s.lifting),
        ...(Array.isArray(template.sessions) && { sessions }) };
    }
    if (projected.adaptation?.dateKey === event.date && (!day.workout?.customPlanSnapshot || snapshotDay !== projected)) {
      write(event.date, ["workout", "customPlanSnapshot"], { dateKey: event.date, day: snapshotDay });
    }
    write(event.date, ["workout", "exercises", exercise.name], logged);
    return true;
  };

  function applyReorder(event) {
    const { names, session: id } = event;
    if (!safeName(id) || !Array.isArray(names) || !names.length || names.length > 100 ||
        !names.every(safeName) || new Set(names).size !== names.length || !Number.isFinite(Date.parse(event.at))) return false;
    const workout = working[event.date]?.workout || {};
    const prior = workout.exerciseOrder?.[id];
    if (prior && Date.parse(prior.at) >= Date.parse(event.at)) return false;
    const { sessions, dayName } = liftingSessionsFor(program, event.date, workout,
      { data: working, currentDateKey, wearableScore, readiness, unit });
    const exercises = sessions.find(session => session.id === id)?.lifting;
    if (!exercises || exercises.length !== names.length) return false;
    // Completed and skipped blocks anchor their original slots. A superset is
    // indivisible, including when one half was logged on the iPhone offline.
    let stretch = [];
    const sameStretch = (start, end) => names.slice(start, end).every(name => stretch.includes(name));
    for (let i = 0; i < exercises.length;) {
      const first = exercises[i], log = workout.exercises?.[first.name] || {};
      const paired = (log.pairNext ?? (readSupersetPref(owner, dayName, first.name) || first.pairNext)) && i + 1 < exercises.length;
      const group = exercises.slice(i, i + (paired ? 2 : 1));
      const at = names.indexOf(first.name);
      if (at < 0 || group.some((exercise, offset) => names[at + offset] !== exercise.name)) return false;
      if (group.some(exercise => {
        const entry = workout.exercises?.[exercise.name];
        return entry?.skipped || entry?.sets?.some(set => set.done);
      })) {
        if (at !== i || !sameStretch(i - stretch.length, i)) return false;
        stretch = [];
      } else stretch.push(...group.map(exercise => exercise.name));
      i += group.length;
    }
    if (!sameStretch(names.length - stretch.length, names.length)) return false;
    write(event.date, ["workout", "exerciseOrder", id], { names: [...names], at: event.at });
    return true;
  }

  function applyGymEdit(event) {
    if (!safeName(event.exercise) || !safeName(event.session)) return false;
    const workout = working[event.date]?.workout || {};
    const path = ["workout", "exercises", event.exercise];
    const log = workout.exercises?.[event.exercise] || {};
    if (event.type === "undo") {
      if (!safeName(event.targetID) || !Number.isInteger(event.setIndex) || event.setIndex < 0 || event.setIndex >= 50 ||
          log.watchUndoneIDs?.includes(event.targetID)) return false;
      // Tombstone the original operation even if its transfer arrives late.
      const updated = { ...log, watchUndoneIDs: [...(log.watchUndoneIDs || []), event.targetID].slice(-64) };
      if (log.sets?.[event.setIndex]?.watchEventID === event.targetID) {
        const { completedAt, progressionTarget, targetSource, watchEventID, ...open } = log.sets[event.setIndex];
        void completedAt; void progressionTarget; void targetSource; void watchEventID;
        updated.sets = log.sets.map((s, i) => i === event.setIndex ? { ...open, done: false } : s);
        updated.nextPrescription = null;
        if (log.progressionDecision?.setIndex === event.setIndex) updated.progressionDecision = null;
        const session = workout.sessionState?.[event.session];
        if (session?.status === "complete") write(event.date, ["workout", "sessionState", event.session], { ...session, status: "active", completedAt: null });
      }
      write(event.date, path, updated);
      return true;
    }
    const actual = liftingSessionsFor(program, event.date, workout, { data: working, currentDateKey, wearableScore, readiness, unit }).sessions;
    const offline = offlineSessions(event);
    const session = [...actual, ...offline].find(s => s.id === event.session && s.lifting.some(ex => ex.name === event.exercise));
    if (!session || !Number.isFinite(Date.parse(event.at))) return false;
    const i = session.lifting.findIndex(ex => ex.name === event.exercise);
    const ex = session.lifting[i];
    if (event.type === "reserve") {
      // Reps left, asked on the Watch during the rest. It names the set it
      // was asked about, so it can't land on one that was undone, or logged
      // again since. A choice the set already holds changes nothing: 4+ is
      // sent as 4, and must not rewrite a 7.
      const reps = event.repsLeft;
      const set = log.sets?.[event.setIndex];
      const held = toNumber(set?.rir);
      const asked = [ex, ...offline.flatMap(s => s.id === event.session ? s.lifting.filter(e => e.name === ex.name) : [])].some(e => e.rir != null);
      if (!asked || !Number.isInteger(reps) || reps < 0 || reps > 10 || !set?.done || !event.targetID ||
          set.watchEventID !== event.targetID || held === reps || (reps === 4 && held > 4)) return false;
      const performedName = log.performedName || ex.name;
      write(event.date, path, answerReserve({ exData: log, sets: log.sets, setIndex: event.setIndex, rir: String(reps), exercise: ex,
        progressionExercise: { ...ex, name: performedName }, data: working, todayKey: event.date, performedName, unit }));
      return true;
    }
    if (event.type === "warmup") {
      if (event.performedName !== (log.performedName || ex.name) || !usesStandardBarbell(event.performedName) ||
          typeof event.enabled !== "boolean" || !Number.isFinite(event.workingWeight) ||
          event.workingWeight > FIELD_MAX.weight || !Number.isInteger(event.setIndex)) return false;
      const unit = event.weightUnit === "kg" ? "kg" : "lb";
      const rampWeight = unit === "kg" ? toDisplayWeight(event.workingWeight, unit) : event.workingWeight;
      const displayStep = buildWarmupRamp(rampWeight, undefined, unit)?.steps[event.setIndex];
      const step = displayStep && { ...displayStep, weight: Number(toStoredWeight(displayStep.weight, unit)) };
      if (!step) return false;
      const previous = warmupEntry(log.warmupSets, step);
      if ([previous?.at, log.watchSwapAt].some(at => at && Date.parse(at) >= Date.parse(event.at))) return false;
      write(event.date, path, { ...log, warmupSets: updateWarmup(log.warmupSets, step, event.enabled, event.at, event.workingWeight) });
      return true;
    }
    if (event.type === "pair") {
      if (typeof event.enabled !== "boolean" || session.lifting[i + 1]?.name !== event.partner ||
          (log.watchPairAt && Date.parse(log.watchPairAt) >= Date.parse(event.at))) return false;
      write(event.date, path, { ...log, pairNext: event.enabled, watchPairAt: event.at });
      return true;
    }
    const pinned = offline.find(s => s.id === event.session)?.lifting.find(e => e.name === ex.name);
    if (![ex.name, ...swapNames(ex), ...(pinned?.offlineSwaps || [])].includes(event.performedName) ||
        log.sets?.some(s => s.done) || (log.watchSwapAt && Date.parse(log.watchSwapAt) >= Date.parse(event.at))) return false;
    write(event.date, path, { ...log, performedName: event.performedName === ex.name ? null : event.performedName,
      substitutionReason: event.performedName === ex.name ? null : "equipment", warmupSets: [], sets: [], nextPrescription: null,
      progressionDecision: null, watchSwapAt: event.at });
    return true;
  }

  // The watch's End marks each of the day's sessions finished whose every
  // exercise is logged or skipped, as Finish does in the runner.
  const applyFinish = (event) => {
    const { sessions } = liftingSessionsFor(program, event.date, working[event.date]?.workout,
      { data: working, currentDateKey, wearableScore, readiness, unit });
    const at = typeof event.at === "string" && !Number.isNaN(Date.parse(event.at)) ? event.at : new Date().toISOString();
    let changed = false;
    const pinned = offlineSessions(event);
    for (const session of pinned.length ? pinned : sessions) {
      const workout = (working[event.date] || defaultDay()).workout || {};
      if (!isSessionHandled(session.lifting, workout)) continue;
      const current = workout.sessionState?.[session.id] || {};
      if (current.status === "complete") continue;
      write(event.date, ["workout", "sessionState", session.id], { ...current, status: "complete", completedAt: at });
      changed = true;
    }
    return changed;
  };

  // What the watch measured over its workout (time, heart rate, calories) is
  // kept on the day once per workout, whether or not a session finished.
  const keepWorkout = (event) => {
    const record = watchWorkoutRecord(event);
    if (!record) return false;
    const workout = (working[event.date] || defaultDay()).workout || {};
    const kept = Array.isArray(workout.watchWorkouts) ? workout.watchWorkouts : [];
    if (kept.some((item) => item?.id === record.id)) return false;
    write(event.date, ["workout", "watchWorkouts"], [...kept, record].slice(-WATCH_WORKOUTS_PER_DAY));
    return true;
  };

  for (const raw of events) {
    const event = parseWatchEvent(raw);
    if (!event || (event.owner == null ? !acceptLegacy : event.owner !== owner)) continue;
    if (event.type === "freeLift") {
      const record = freeLiftRecord(event);
      if (!record) continue;
      const prior = working[event.date]?.workout?.freeLifts?.[record.id];
      if (!prior || (record.revision > prior.revision && !prior.finished)) {
        write(event.date, ["workout", "freeLifts", record.id], record);
        applied += 1;
      }
      processed.push(event.id);
      continue;
    }
    processed.push(event.id);
    let done;
    if (event.type === "set") done = applySet(event);
    else if (event.type === "reorder") done = applyReorder(event);
    else if (event.type === "rehearsal") {
      const attempt = rehearsalAttempt(event);
      if (attempt && !working[event.date]?.workout?.raceRehearsals?.[attempt.id]) {
        write(event.date, ["workout", "raceRehearsals", attempt.id], attempt);
        done = true;
      }
    } else if (event.type === "finish") {
      const finished = applyFinish(event);
      const kept = keepWorkout(event);
      done = finished || kept;
    } else done = applyGymEdit(event);
    if (done) applied += 1;
  }

  const days = {};
  for (const { dateKey } of writes.values()) days[dateKey] = working[dateKey];
  return { writes: [...writes.values()], days, processed, applied };
}

export default { buildWatchPlan, applyWatchEvents, parseWatchEvent, liftingSessionsFor };
