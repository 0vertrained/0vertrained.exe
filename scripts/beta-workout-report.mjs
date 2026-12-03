// Aggregate-only, read-only operator report. Never request usernames, full daily
// payloads, workout types, exercises, loads, notes, locations or health data.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HOUR = 3_600_000;
const SHOWN = "first_workout_choice_shown";
const STARTED = "first_workout_logger_started";
const instant = value => typeof value === "string" ? Date.parse(value) : NaN;

// These two positional arrays contain timestamps only. Session identifiers,
// exercises, targets and the matching rules stay out of the reporting query.
export function previewReport(rows, since, until) {
  const accounts = new Set(), finishers = new Set();
  let opened = 0, completed = 0;
  for (const { user_id, opens, completions } of rows || []) {
    if (!Array.isArray(opens)) continue;
    opens.forEach((value, index) => {
      const at = instant(value);
      if (!(at >= instant(since) && at <= instant(until))) return;
      accounts.add(user_id);
      opened++;
      const done = instant(completions?.[index]);
      if (done >= at && done <= instant(until)) { completed++; finishers.add(user_id); }
    });
  }
  return { distinctPreviewsOpened: opened, recommendedSessionsCompleted: completed,
    athletesWhoPreviewed: accounts.size, athletesWhoCompleted: finishers.size };
}

export function activationReport(profiles, entries, events, since, until) {
  const start = instant(since), end = instant(until);
  if (!(start <= end)) throw Error("Provide a valid cohort start and observation end.");
  const users = new Map();
  for (const { id, created_at } of profiles) {
    const created = instant(created_at);
    if (created <= end) users.set(id, { created, anchor: created >= start ? created : Infinity, days: new Map(), seen: new Set() });
  }
  for (const { user_id, name, client_at } of events || []) {
    const user = users.get(user_id);
    const action = instant(client_at);
    if (user && user.created < start && name === SHOWN && action >= start && action <= end) {
      user.anchor = Math.min(action, user.anchor);
    }
  }
  for (const { user_id, entry_date, at } of entries) {
    const user = users.get(user_id);
    const action = instant(at);
    if (user && action >= user.anchor && action <= end) {
      user.days.set(entry_date, Math.min(action, user.days.get(entry_date) ?? Infinity));
    }
  }
  for (const { user_id, name, client_at } of events || []) {
    const user = users.get(user_id);
    const action = instant(client_at);
    if (user && action >= user.anchor && action <= Math.min(end, user.anchor + 24 * HOUR)) user.seen.add(name);
  }
  const eligible = [...users.values()].filter(user => Number.isFinite(user.anchor));
  return { cohortStart: since, observedThrough: until,
    newSignups: summarize(eligible.filter(user => user.created >= start), end, events !== null),
    returningFirstWorkoutChoosers: events === null ? null : summarize(eligible.filter(user => user.created < start), end, true) };
}

function summarize(users, end, hasEvents) {
  let mature24 = 0, mature7 = 0, shown = 0, started = 0, first = 0, second = 0;
  let firstByEnd = 0, secondByEnd = 0;
  const firstHours = [];
  for (const { anchor, days, seen } of users) {
    const ordered = [...days.values()].sort((a, b) => a - b);
    if (ordered.length > 0) firstByEnd++;
    if (ordered.length > 1) secondByEnd++;
    if (anchor + 24 * HOUR <= end) {
      mature24++;
      if (seen.has(SHOWN)) shown++;
      if (seen.has(STARTED)) started++;
      if (ordered[0] <= anchor + 24 * HOUR) {
        first++;
        firstHours.push((ordered[0] - anchor) / HOUR);
      }
    }
    if (anchor + 7 * 24 * HOUR <= end) {
      mature7++;
      if (ordered[1] <= anchor + 7 * 24 * HOUR) second++;
    }
  }
  firstHours.sort((a, b) => a - b);
  const mid = Math.floor(firstHours.length / 2);
  const median = firstHours.length % 2 ? firstHours[mid] : (firstHours[mid - 1] + firstHours[mid]) / 2;
  return { accounts: users.length, loggedFirstWorkoutByObservationEnd: firstByEnd,
    loggedSecondDistinctWorkoutDayByObservationEnd: secondByEnd,
    eligible24h: mature24, choiceShown24h: hasEvents ? shown : null, loggerStarted24h: hasEvents ? started : null,
    loggedFirstWorkout24h: first, medianHoursToFirstAmong24hSaves: firstHours.length ? Number(median.toFixed(2)) : null,
    eligible7d: mature7, loggedSecondDistinctWorkoutDay7d: second };
}

async function collect(origin, token, table, params, optional = false) {
  const url = new URL("/rest/v1/" + table, origin);
  for (const [field, value] of Object.entries(params)) url.searchParams.set(field, value);
  const rows = [];
  // Size below the default Supabase page limit. Stop only on an empty page so
  // deployments with a smaller API cap cannot silently truncate the cohort.
  for (;;) {
    url.searchParams.set("offset", String(rows.length));
    url.searchParams.set("limit", "250");
    const response = await fetch(url, { headers: { apikey: token, authorization: "Bearer " + token } });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw Error("Could not read " + table + " (HTTP " + response.status + ").");
    const page = await response.json();
    if (!Array.isArray(page)) throw Error("Unexpected " + table + " response.");
    if (!page.length) return rows;
    rows.push(...page);
  }
}

async function main() {
  const [since, until = new Date().toISOString()] = process.argv.slice(2);
  if (!(instant(since) <= instant(until))) throw Error("Usage: node scripts/beta-workout-report.mjs COHORT_START_ISO [OBSERVED_THROUGH_ISO]");
  const origin = process.env.SUPABASE_URL;
  const token = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!origin || !token) throw Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the operator environment.");
  if (new URL(origin).protocol !== "https:" && !["localhost", "127.0.0.1"].includes(new URL(origin).hostname)) throw Error("Use HTTPS for the Supabase project.");
  const [profiles, entries, events, previews] = await Promise.all([
    collect(origin, token, "profiles", { select: "id,created_at", created_at: "lte." + until, order: "id.asc" }),
    collect(origin, token, "entries", { select: "user_id,entry_date,at:payload->>workoutLoggedAt", "payload->>workoutLoggedAt": "not.is.null", order: "id.asc" }),
    collect(origin, token, "events", { select: "user_id,name,client_at", name: "in.(" + SHOWN + "," + STARTED + ")", created_at: "gte." + since, order: "id.asc" }, true),
    collect(origin, token, "entries", { select: "user_id,opens:payload->nextSessionPreviews->opened,completions:payload->nextSessionPreviews->completed",
      "payload->nextSessionPreviews": "not.is.null", order: "id.asc" }),
  ]);
  console.log(JSON.stringify({ ...activationReport(profiles, entries, events, since, until),
    recommendations: previewReport(previews, since, until) }, null, 2));
}

// Run as a command, not imported. Node loads the script at its real path, so
// compare real paths: through a symlink (macOS /tmp and /var are symlinks)
// argv[1] names the link and the report would silently not run.
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
