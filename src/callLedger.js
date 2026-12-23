// src/callLedger.js
// How today's call was arrived at, as an account: what the night earned out
// of 100, signal by signal, then the score, then whatever made the call more
// cautious than the score alone. The recovery engine already keeps that
// ledger (wearables/recoveryEngine.js) and the check-in's score is built the
// same way (recovery.js). This puts either one in words and scores nothing.
import { buildRecoveryChangeSummary } from "./recoverySummary";
import { describeCall, formatDebtHours, numericRecoveryScore, scoreForRecoveryDay } from "./recovery/verdictResolver";
import { CALL_ORDER } from "./sharedCall";

const NBSP = "\u00a0";
const num = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const lowerFirst = (text) => /^[A-Z]{2}/.test(text) ? text : text.replace(/^./, (first) => first.toLowerCase());
const upperFirst = (text) => text.replace(/^./, (first) => first.toUpperCase());
const joined = (...parts) => parts.filter(Boolean).join(", ");

// The words follow the thresholds Recovery already uses for the same signals.
function hrvNote(hrv, value) {
  if (/readiness/.test(hrv?.source || "")) return "From Oura’s readiness";
  const z = num(hrv?.zScore);
  return joined(value, z === null ? null : z >= 0.5 ? "above baseline" : z <= -1 ? "well below baseline" : z <= -0.5 ? "below baseline" : "near baseline");
}

function rhrNote(rhr, value) {
  if (/readiness/.test(rhr?.source || "")) return "From Oura’s readiness";
  const delta = num(rhr?.delta);
  return joined(value, delta === null ? null
    : delta > 3 ? `${delta.toFixed(1)} above baseline`
    : delta <= -2 ? `${Math.abs(delta).toFixed(1)} below baseline` : "steady");
}

function sleepNote(sleep, value, sleepDebt) {
  if (/readiness/.test(sleep?.source || "")) return "From Oura’s readiness";
  const debt = num(sleepDebt?.debtHours);
  return joined(value, debt === null ? null : debt < 0.5 ? "no debt" : `${debt.toFixed(1)}${NBSP}h of debt`);
}

function tempNote(temp) {
  if (temp?.consecutiveNights > 0) return `Raised for ${temp.consecutiveNights} night${temp.consecutiveNights === 1 ? "" : "s"}`;
  const deviation = num(temp?.deviation);
  if (deviation === null || Math.abs(deviation) <= 0.3) return "Near your usual";
  return `${Math.abs(deviation).toFixed(1)}°C ${deviation > 0 ? "above" : "below"} your usual`;
}

// Last night's own numbers, from the wearable that was scored.
function nightValues(load) {
  const snapshot = load?.snapshot || {};
  const spaced = (text) => String(text).replace(/(\d)\s?(ms|bpm)\b/, `$1${NBSP}$2`);
  const whoop = load?.whoopGrouped?.[snapshot.recovery?.scoredDay];
  const fromWhoop = (metric) => /whoop/i.test(metric?.source || "");
  const raw = snapshot.rawMetrics || {};
  const read = whoop?.recovery?.score || {};
  const slept = String(raw.sleep || "").match(/([\d.]+)h slept/)?.[1];
  const performance = num(whoop?.sleep?.score?.sleep_performance_percentage);
  return {
    hrv: fromWhoop(snapshot.hrv) ? (num(read.hrv_rmssd_milli) ? `${Math.round(read.hrv_rmssd_milli)}${NBSP}ms` : null)
      : raw.hrv && !raw.hrvMeta?.isFallback && !raw.hrvMeta?.isStale ? spaced(raw.hrv) : null,
    rhr: fromWhoop(snapshot.rhr) ? (num(read.resting_heart_rate) ? `${Math.round(read.resting_heart_rate)}${NBSP}bpm` : null)
      : /bpm/.test(raw.rhr || "") ? spaced(raw.rhr) : null,
    sleep: fromWhoop(snapshot.sleep) ? (performance ? `${Math.round(performance)}% of what you needed` : null) : slept ? `${slept}${NBSP}h` : null,
  };
}

function nightRows(load) {
  const { recovery, hrv, rhr, sleep, temp, sleepDebt } = load.snapshot;
  const values = nightValues(load);
  const notes = { hrv: hrvNote(hrv, values.hrv), rhr: rhrNote(rhr, values.rhr), sleep: sleepNote(sleep, values.sleep, sleepDebt), temp: tempNote(temp) };
  const names = { hrv: "HRV", rhr: "Resting heart rate", sleep: "Sleep", temp: "Temperature" };
  return recovery.ledger.map(({ key, points, max, counted }) => ({
    key, name: names[key] || key, max, counted, points: counted ? Math.round(points) : 0,
    note: counted ? notes[key] || "" : "Not measured",
  }));
}

// The check-in scores out of 100 too: sleep, soreness and energy. The other
// answers then move it a few points either way.
function checkinRows(recovery) {
  const words = {
    sleep: (value) => value.replace(/hrs?\b/, `${NBSP}h`).replace(" (60% acute + 40% 7d)", ", with your week").replace(" (7d avg)", ", 7-day average"),
    soreness: (value) => value.replace("/10", " out of 10"),
    energy: (value) => value.replace("/10", " out of 10"),
  };
  const rows = ["sleep", "soreness", "energy"].filter((key) => recovery.components[key]).map((key) => {
    const { score, max, label, value } = recovery.components[key];
    const counted = value !== "not logged";
    return { key, name: label, note: counted ? words[key](String(value)) : "Not logged", points: counted ? score : 0, max, counted };
  });
  const moved = num(recovery.score) - num(recovery.baseScore ?? recovery.score);
  if (moved) rows.push({ key: "answers", name: "Your other answers", note: "Sleep quality, stress, motivation", points: moved, max: null, counted: true });
  return rows;
}

const BY_SCORE = [[85, "push"], [70, "train"], [55, "capped"], [40, "easy"]];
const callForScore = (score) => score === null ? null : BY_SCORE.find(([least]) => score >= least)?.[1] || "recover";

// What made the call more cautious than the score, in a few words.
function whatHeldIt({ call, verdict, decision, body }) {
  const soreness = num(body?.soreness);
  const limiter = verdict?.limiter?.key;
  const flagged = body?.illnessOrInjury === true || body?.illnessOrInjury === "true";
  if (call.source !== "recovery") {
    if (flagged) return "Illness or injury flagged";
    if (soreness !== null && soreness >= 7) return `${soreness >= 8 ? "Very sore" : "Sore"}, ${soreness} out of 10`;
    if (/disagree/.test(decision?.engineNote || "")) return "Your wearables disagree";
    if ((decision?.reasons || []).some((line) => /^Load is the limiter/.test(line))) return "Training load is running high";
  }
  if (limiter === "illness") return "Several illness markers";
  if (limiter === "checkin") return flagged ? "Illness or injury flagged" : "A rough check-in";
  if (limiter === "warning") return "A recovery warning is up";
  if (limiter === "load") return "Training load is running high";
  if (limiter === "sleep") return `Sleep debt of ${formatDebtHours(verdict.sleepDebtHours || 2)}`;
  if (limiter === "confidence") return "Too few signals to push on";
  return "Your recent training and check-in";
}

/**
 * @param {object} opts
 * @param {object|null} opts.call - the app's one call (sharedCall.js).
 * @param {object|null} opts.recovery - Today's score, from resolveRecovery.
 * @param {object|null} opts.load - what loadRecoveryData returned.
 * @param {object|null} opts.verdict - Recovery's verdict.
 * @param {object|null} opts.decision - Today's decision.
 * @returns {{ title, night, rows, score, outOf, limit: { cause, effect } | null }}
 *   night is whether a wearable measured it. outOf is the points that could
 *   be earned when a signal went unmeasured.
 */
export function buildCallLedger({ call = null, recovery = null, load = null, verdict = null, decision = null, body = {}, todayKey } = {}) {
  const night = load?.snapshot?.recovery;
  const measured = night?.ledger && scoreForRecoveryDay(night, todayKey) !== null;
  const score = numericRecoveryScore(call ? call.score : recovery?.score);
  const own = !measured && recovery?.source !== "oura" && recovery?.source !== "whoop" && recovery?.components;
  const alone = callForScore(score);
  const steppedDown = call && alone && CALL_ORDER.indexOf(call.call) > CALL_ORDER.indexOf(alone);
  return {
    title: own ? "Your check-in" : "Overnight",
    night: Boolean(measured),
    rows: measured ? nightRows(load) : own ? checkinRows(recovery) : [],
    score,
    outOf: measured && night.availableMax < 100 ? night.availableMax : null,
    limit: !call || score === null ? null
      : steppedDown ? { cause: whatHeldIt({ call, verdict: verdict && { ...verdict, sleepDebtHours: load?.snapshot?.sleepDebt?.debtHours }, decision, body }), effect: `${describeCall(alone).stamp} becomes ${call.stamp}` }
      : { cause: "Nothing held it back", effect: `${call.stamp} stands` },
  };
}

const FEELS = {
  illness_or_injury: "you flagged illness or injury",
  very_sore: "you’re very sore",
  slept_poorly: "you slept poorly",
  low_energy: "your energy is low",
  high_stress: "your stress is high",
};

/** The call's one reason, in one sentence: how you feel first, then the night. */
export function callReason({ call = null, checkin = null, load = null, verdict = null, decision = null, todayKey } = {}) {
  const snapshot = load?.snapshot || {};
  const fresh = scoreForRecoveryDay(snapshot.recovery, todayKey) !== null;
  const { rows } = buildRecoveryChangeSummary(fresh ? snapshot : {});
  const signals = rows.filter((row) => row.key !== "alerts" && row.key !== "none" && row.sentence);
  const strained = signals.filter((row) => row.tone !== "good").map((row) => lowerFirst(row.sentence.replace(/\.$/, "")));
  const good = signals.filter((row) => row.tone === "good").map((row) => row.sentence);
  const feels = Object.keys(FEELS).filter((flag) => checkin?.flags?.includes(flag)).map((flag) => FEELS[flag]);
  const cautious = CALL_ORDER.indexOf(call?.call) >= CALL_ORDER.indexOf("capped");
  if (cautious || feels.length || strained.length) {
    const said = [feels[0], strained[0] || feels[1]].filter(Boolean);
    if (said.length) return `${upperFirst(said.join(", and "))}.`;
    if (verdict?.limiter?.detail) return verdict.limiter.detail;
  } else if (good.length) return good[0];
  const own = (decision?.reasons || []).find((line) => line && !/^Recovery \d+\/100|^Normal recovery|ACWR/.test(line));
  if (cautious && own) return own;
  return fresh ? "Last night’s signals are close to your usual." : decision?.primaryAction || "";
}
