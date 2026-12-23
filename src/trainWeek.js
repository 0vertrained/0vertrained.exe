// src/trainWeek.js
// A week of the plan as Train lists it: seven days, each with what is planned
// and what has been logged against it.
import { DAYS } from "./constants";
import { getProgramSessions, flattenProgramLifting, usesProgramSessions } from "./programSessions";
import { summarizeProgramDay } from "./programSummary";
import { isExerciseHandled } from "./workoutLogging";
import { mondayKeyOf } from "./raceBuild";
import { hasSessionEditOn, movedFrom, raceMoveLock } from "./weekMoves";
import { legacyCardioSessionId } from "./cardioLog";
import { workoutStarted } from "./sessionMoves";

const NBSP = "\u00a0";

function keyOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// The seven days of the week that holds `weekOf` (today's, unless it says
// otherwise), Monday first, each with its planned day and what has been
// logged against it. `program` is the plan as it stands for that week.
export function buildTrainWeek({ program, entries, todayKey, weekOf = todayKey }) {
  const monday = new Date(`${mondayKeyOf(weekOf)}T12:00:00`);
  return DAYS.map((dayName, index) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + index);
    const dateKey = keyOf(date);
    const day = program?.[dayName] || {};
    const summary = summarizeProgramDay(day);
    const lifting = flattenProgramLifting(day);
    const logged = entries?.[dateKey]?.workout || {};
    const doneLifts = lifting.filter((exercise) => isExerciseHandled(exercise, logged.exercises?.[exercise.name] || {})).length;
    const sessions = getProgramSessions(day);
    const cardios = sessions.filter(session => session.cardio);
    const hasCardio = cardios.length > 0;
    const split = usesProgramSessions(day);
    const legacyId = split ? legacyCardioSessionId(sessions, logged) : null;
    const recorded = session => {
      const block = split && session.id !== legacyId ? logged.cardioSessions?.[session.id] : logged.cardio;
      return (parseFloat(block?.miles) || 0) > 0 || String(block?.time || "").trim() !== "";
    };
    const isRest = lifting.length === 0 && !hasCardio;
    const done = !isRest && doneLifts === lifting.length && cardios.every(recorded);
    const when = dateKey === todayKey ? "today" : dateKey < todayKey ? "past" : "ahead";
    const from = movedFrom(program, dateKey);
    const parts = from ? [`From ${from}`] : [];
    if (lifting.length) parts.push(done ? "Lifting" : when === "ahead" ? `${lifting.length}${NBSP}exercises` : `${doneLifts} of ${lifting.length}${NBSP}exercises`);
    for (const session of cardios) {
      parts.push(summarizeProgramDay({ cardio: session.cardio }).cardioLabel);
    }
    if (done) parts.push("done");
    return {
      dayName, dateKey, when, isRest, done,
      split, started: workoutStarted(logged),
      label: `${dayName.slice(0, 3)}${NBSP}${date.getDate()}`,
      title: isRest ? "Rest day" : (summary.label || dayName),
      detail: isRest ? [...parts, "No training planned"].join(" · ") : parts.join(" · "),
      liftCount: lifting.length, doneCount: doneLifts, from, sessions, type: typeof day.type === "string" ? day.type.trim() : "", moveLock: raceMoveLock(program, dateKey) || (hasSessionEditOn(program, dateKey) ? "Individual session rescheduled" : null),
    };
  });
}

/**
 * A day on two lines. Most programs name one as "Upper B — Pull + Biceps":
 * what it is called, then what it is.
 */
export function dayLines(day) {
  const moved = day.from ? `moved from ${day.from}` : null;
  if (day.isRest) return { name: "Rest", about: moved ? moved.replace(/^m/, "M") : "" };
  const [name, about] = (day.type || day.title).split(/\s+[—–]\s+/, 2);
  const cardio = day.sessions.filter((session) => session.cardio)
    .map(({ cardio: { miles, minutes } }) => Number(miles) > 0 ? `${miles}${NBSP}mi` : Number(minutes) > 0 ? `${minutes}${NBSP}min` : null);
  const parts = [about || (day.liftCount ? `${day.liftCount}${NBSP}exercises` : null), ...cardio, moved].filter(Boolean);
  return { name, about: parts.join(", ") };
}

// What a day still asks for, in the words that fit the iPhone Duo's strip.
// Null on a rest day, and once everything planned is logged.
export function trainingStep(day) {
  if (!day || day.isRest || day.done) return null;
  return day.started
    ? { icon: "play", words: "Resume", label: "Resume session" }
    : { icon: "play", words: "Start", label: "Start session" };
}
