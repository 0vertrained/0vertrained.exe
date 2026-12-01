import { cardioLabel, cardioModality, hasCardioResult, legacyCardioSessionId } from "../cardioLog";
import { shiftDate } from "../coachWindows";
import { resolveCustomTrainingDay, sessionPrescription } from "../customTrainingDay";
import { loggedLiftEntries, matchesLiftName } from "../freeLiftHistory";
import { getProgramSessions, samePrescription, usesProgramSessions } from "../programSessions";
import { formatPrescription } from "../progressionEngine";
import { applyRaceBuild } from "../raceBuild";
import { parseRunTime } from "../runPaces";
import { weekdayOf } from "../weekMoves";
import { displaySet, isCompletedSet, performedExerciseName, resolveTrackingMode, TRACKING_MODES } from "../workoutLogging";
import { weightText } from "../weightUnits";

const shortDate = key => new Date(key + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
const usableSet = (set, exercise) => set?.type !== "warmup" && isCompletedSet(set, exercise);
const intentionalCardio = block => hasCardioResult(block) && (block.climbRecordingId || !block.activityRefs?.some(ref => ref?.source === "apple"));
const minutes = seconds => (Math.round(seconds / 6) / 10) + " min";
const sportOf = block => cardioModality(block).replace(/^stairs$/, "stair");

function plannedResult(rule, workout) {
  if (rule.kind === "cardio") {
    const block = rule.keyed ? workout.cardioSessions?.[rule.session] : workout.cardio;
    const result = block || (rule.allowPlain ? workout.cardio : null);
    return !result?.unplanned && intentionalCardio(result) && sportOf(result) === rule.sport;
  }
  // A finish tap or an unrelated workout with the same slot ID is insufficient.
  // Require a real working set from each prescribed movement and the logged
  // volume, or a genuine session finish (which also supports adjusted sets).
  if (!Array.isArray(rule.lifts) || !rule.lifts.every(ex => ex?.name && ex.sets > 0)) return false;
  const state = workout.sessionState?.[rule.session];
  if (state?.status === "partial") return false;
  const counts = rule.lifts.map(ex => (workout.exercises?.[ex.name]?.sets || [])
    .filter(set => usableSet(set, { ...ex, trackingMode: workout.exercises[ex.name].trackingMode || ex.trackingMode })).length);
  return counts.length > 0 && counts.every((n, i) => n > 0 && (state?.status === "complete" || n >= rule.lifts[i].sets));
}

function baselineResult(rule, workout) {
  if (rule.kind === "cardio") {
    return [workout.cardio, ...Object.values(workout.cardioSessions || {})].some(block =>
      intentionalCardio(block) && sportOf(block) === rule.sport &&
      (rule.seconds ? parseRunTime(block.time) >= rule.seconds : Number(block.miles) >= rule.miles));
  }
  if (!rule.name || !rule.measure || !(rule.amount > 0)) return false;
  return loggedLiftEntries(workout).some(([slot, entry]) => {
    const name = performedExerciseName(slot, entry);
    if (!matchesLiftName(name, entry, rule.name) || (entry.trackingMode && entry.trackingMode !== rule.mode)) return false;
    return (entry.sets || []).some(set => usableSet(set, { name, trackingMode: rule.mode }) &&
      Number(set[rule.measure]) >= rule.amount &&
      (rule.mode === TRACKING_MODES.ASSISTED_REPS
        ? Number(set.assistance ?? set.weight ?? 0) <= rule.weight
        : Number(set.weight || 0) >= rule.weight));
  });
}

export function matchingSessionDate(rule, entries, through) {
  if (!rule || !rule.from || !rule.until) return null;
  return Object.keys(entries || {}).sort().find(date => {
    if (date < rule.from || date > rule.until || date > through) return false;
    const workout = entries[date]?.workout;
    return workout && (rule.session ? plannedResult(rule, workout) : baselineResult(rule, workout));
  }) || null;
}

function latestCardio(entries, sport, before) {
  for (const date of Object.keys(entries).filter(date => date <= before).sort().reverse()) {
    const workout = entries[date]?.workout;
    const block = [workout?.cardio, ...Object.values(workout?.cardioSessions || {})]
      .find(block => intentionalCardio(block) && sportOf(block) === sport);
    if (block) return { date, block };
  }
}

function scheduledCardio(session, date, keyed, plainEligible, entries, today, saved) {
  const c = session.cardio;
  const sport = sportOf(c);
  const rule = { from: date, until: date, session: session.id, kind: "cardio", keyed, allowPlain: plainEligible, sport };
  const prior = saved?.kind === "cardio" && sportOf(saved.block) === sport ? saved : latestCardio(entries, sport, today);
  const byTime = Number(c.minutes) > 0;
  const amount = byTime ? Number(c.minutes) : Number(c.miles);
  const unit = byTime ? "min" : "mi";
  const priorAmount = byTime ? parseRunTime(prior?.block?.time) / 60 : Number(prior?.block?.miles);
  const target = [amount > 0 && amount + " " + unit, c.effort, c.targetPace].filter(Boolean).join(" · ");
  const comparison = priorAmount > 0 && amount > 0
    ? "You logged " + Number(priorAmount.toFixed(1)) + " " + unit + " on " + shortDate(prior.date) + ". Your plan " +
      (amount === priorAmount ? "keeps that target." : amount > priorAmount ? "calls for a longer session this time." : "calls for a shorter session this time.")
    : "This is the next cardio session on your training calendar.";
  return { rule, title: session.title, date, lines: [{ name: cardioLabel(c), target, reason: comparison }] };
}

function starterPreview(saved, today, unit) {
  if (!saved) return null;
  const window = { from: shiftDate(today, 1), until: shiftDate(today, 14) };
  if (saved.kind === "cardio" && hasCardioResult(saved.block)) {
    const seconds = parseRunTime(saved.block.time);
    const target = seconds ? minutes(seconds) : Number(saved.block.miles) + " mi";
    return { rule: { ...window, kind: "cardio", sport: sportOf(saved.block), ...(seconds ? { seconds } : { miles: Number(saved.block.miles) }) },
      title: "Next " + cardioLabel(saved.block).toLowerCase(), lines: [{ name: cardioLabel(saved.block), target,
        reason: "You logged " + target + " on " + shortDate(saved.date) + ". Repeat that baseline when you feel ready before building volume." }] };
  }
  if (saved.kind !== "lift" || !usableSet(saved.set, { name: saved.name, trackingMode: saved.mode })) return null;
  let measure = "reps";
  if (saved.mode === TRACKING_MODES.TIMED_HOLD) measure = "duration";
  if (saved.mode === TRACKING_MODES.CARRY) measure = Number(saved.set.distance) > 0 ? "distance" : "duration";
  const rule = { ...window, kind: "lift", name: saved.name, mode: saved.mode, measure, amount: Number(saved.set[measure]),
    weight: Number(saved.set.assistance ?? saved.set.weight ?? 0) };
  return { rule, title: "Next lifting session", lines: [{ name: saved.name, target: "1 working set · " + displaySet(saved.set, { name: saved.name, trackingMode: saved.mode }, unit),
    reason: "This is the working set you logged on " + shortDate(saved.date) + ". Repeat it with controlled form to establish a baseline before increasing the load." }] };
}

// Use the same dated calendar and prescriptions as Today, including moved PM
// sessions. Future readiness is unknown until the athlete checks in that day.
export function nextSessionPreview({ program, entries = {}, today, saved, unit = "lb", currentDay }) {
  if (!program) return starterPreview(saved, today, unit);
  for (let offset = 0; offset <= 14; offset++) {
    const date = shiftDate(today, offset);
    const template = applyRaceBuild(program, date)?.[weekdayOf(date)];
    const day = (offset === 0 && currentDay) || resolveCustomTrainingDay({ day: template, data: entries, dateKey: date, currentDateKey: today, unit });
    const sessions = getProgramSessions(day);
    const workout = entries[date]?.workout || {};
    for (const session of sessions) {
      if (session.lifting.length) {
        const lifts = session.lifting.map(ex => ({ name: ex.name, sets: Number(ex.sets) || 1, trackingMode: resolveTrackingMode(ex) }));
        const rule = { from: date, until: date, kind: "lift", session: session.id, lifts };
        const started = workout.sessionState?.[session.id] || lifts.some(ex => (workout.exercises?.[ex.name]?.sets || []).some(set => usableSet(set, ex)));
        if (!started) {
          const lines = session.lifting.map(ex => {
            const p = sessionPrescription({ data: entries, exercise: ex, dateKey: date, unit });
            return { name: ex.name, target: formatPrescription(p, unit), reason: weightText(p.rationale, unit),
              basis: p.last?.sets?.length ? "Last time · " + shortDate(p.sourceDate) + " · " +
                displaySet(p.last.sets[0], ex, unit) : "Starting target" };
          });
          return { rule, title: session.title, date, lines, provisional: date > today && Boolean(day?.adaptivePlan) };
        }
      }
      if (session.cardio) {
        const keyed = usesProgramSessions(day);
        const plainEligible = sessions.filter(s => s.cardio).length === 1;
        const logged = keyed && session.id !== legacyCardioSessionId(sessions, workout) ? workout.cardioSessions?.[session.id] : workout.cardio;
        if (!hasCardioResult(logged)) return scheduledCardio(session, date, keyed, plainEligible, entries, today, saved);
      }
    }
  }
  return null;
}

const validReceipt = value => Array.isArray(value?.rules) && Array.isArray(value.opened) && Array.isArray(value.completed) &&
  value.opened.length === value.rules.length && value.completed.length === value.rules.length;

export function wasPreviewed(entries, rule) {
  return Object.values(entries).some(day => validReceipt(day?.nextSessionPreviews) && day.nextSessionPreviews.rules.some(prior => samePrescription(prior, rule)));
}

export function recordPreview(day, rule, at) {
  if (!rule) return day;
  const receipt = validReceipt(day.nextSessionPreviews) ? day.nextSessionPreviews : { rules: [], opened: [], completed: [] };
  if (receipt.rules.some(prior => samePrescription(prior, rule))) return day;
  return { ...day, nextSessionPreviews: { rules: [...receipt.rules, rule], opened: [...receipt.opened, at], completed: [...receipt.completed, null] } };
}

export function completePreviews(day, entries, through, at) {
  const receipt = day.nextSessionPreviews;
  if (!validReceipt(receipt)) return day;
  const completed = receipt.rules.map((rule, index) => receipt.completed[index] ||
    (matchingSessionDate(rule, entries, through) ? at : null));
  return completed.some((value, index) => value !== receipt.completed[index])
    ? { ...day, nextSessionPreviews: { ...receipt, completed } } : day;
}
