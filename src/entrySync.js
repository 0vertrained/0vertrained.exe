// src/entrySync.js
// Two devices can edit the same day: breakfast logged on the web while the
// phone, open since the morning, logs a set. Each save names the server copy
// its day was built on. When the server has moved on since then, the save
// keeps both devices' changes instead of replacing the day.
//
// This module remembers, per shown day, the server copy it was built on, and
// does the three-way merge. Days are compared in their filled-in shape
// (hydrateEntryDays), the same shape every screen edits.
import { defaultDay } from "./constants";
import { hydrateEntryDays } from "./entryBackup";
import { MACRO_KEYS, itemTotals } from "./foodLog";

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

// JSON equality: key order doesn't matter, and an undefined field is absent.
export function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length &&
    keys.every(key => sameValue(a[key], b[key]));
}

// Nutrition totals that each device moves by an amount: a food's share, a
// glass of water, calories typed in by hand. When both devices changed one,
// both amounts count.
const ADDITIVE = ["calories", "protein", "carbs", "fats", "water"];
const amount = value => value === "" || value == null ? 0 : Number(value);
const round2 = value => Math.round(value * 100) / 100;

const keyedRows = rows => rows.every(row => isRecord(row) && (typeof row.id === "string" || typeof row.id === "number"));

// Whether `local` moved a nutrition total from `base` (path: the day, or its nutrition).
function movedTotals(base, local, path) {
  const [before, after] = path === "" ? [base?.nutrition, local?.nutrition] : path === "nutrition" ? [base, local] : [];
  return isRecord(after) && ADDITIVE.some(key => amount(before?.[key]) !== amount(after[key]));
}

function mergeValue(base, local, server, path) {
  if (sameValue(base, local)) return server;
  if (sameValue(base, server)) return local;
  // The same change on both devices is one change, except a total both
  // moved by the same amount (a glass of water on each): both count.
  if (sameValue(local, server) && !movedTotals(base, local, path)) return local;
  if (isRecord(local) && isRecord(server)) return mergeRecords(isRecord(base) ? base : {}, local, server, path);
  if (Array.isArray(local) && Array.isArray(server) && keyedRows(local) && keyedRows(server)) {
    return mergeRows(Array.isArray(base) && keyedRows(base) ? base : [], local, server, path);
  }
  // Both devices changed the same value: this device's edit is the newer intent.
  return local;
}

function mergeRecords(base, local, server, path) {
  const result = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(server)])) {
    const value = mergeValue(base[key], local[key], server[key], path ? path + "." + key : key);
    if (value !== undefined) result[key] = value;
  }
  if (path === "nutrition") mergeTotals(base, local, server, result);
  return result;
}

// What a day's logged foods add to one of its totals (foodLog moves the
// total by each item's share as it's added, changed or taken off).
function foodsAmount(nutrition, key) {
  if (!MACRO_KEYS.includes(key) || !Array.isArray(nutrition?.meals)) return 0;
  let total = 0;
  for (const item of nutrition.meals) {
    if (isRecord(item) && item.id && item.name) total += itemTotals(item)[key];
  }
  return total;
}

// A total is its foods' shares plus what was added without a food (typed
// in, or water). The foods come from the merged list, so a food both devices
// added, removed or changed counts once. The rest takes the side that changed
// it, and when both did, both amounts count.
function mergeTotals(base, local, server, merged) {
  for (const key of ADDITIVE) {
    const totals = [base, local, server].map(side => amount(side?.[key]));
    if (!totals.every(Number.isFinite)) continue;
    const [before, here, there] = [base, local, server].map((side, i) => round2(totals[i] - foodsAmount(side, key)));
    const extra = before === there ? here : before === here ? there : here + there - before;
    const exact = foodsAmount(merged, key) + extra;
    const total = Math.max(0, totals.every(Number.isInteger) ? Math.round(exact) : round2(exact));
    // Keep a side's own spelling ("" or "400") when it already says this.
    const value = total === totals[1] ? local[key] : total === totals[2] ? server[key] : String(total);
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
}

// Lists of items with ids (meals, foods) merge item by item. An item removed
// on one device stays removed unless the other device changed it meanwhile.
function mergeRows(base, local, server, path) {
  const byId = rows => new Map(rows.map(row => [row.id, row]));
  const before = byId(base);
  const ours = byId(local);
  const theirs = byId(server);
  if (ours.size !== local.length || theirs.size !== server.length) return local;
  const result = [];
  for (const row of local) {
    const original = before.get(row.id);
    if (theirs.has(row.id)) result.push(mergeValue(original, row, theirs.get(row.id), path));
    else if (!original || !sameValue(original, row)) result.push(row);
  }
  for (const row of server) {
    if (ours.has(row.id)) continue;
    const original = before.get(row.id);
    if (!original || !sameValue(original, row)) result.push(row);
  }
  return result;
}

const filledDay = payload => hydrateEntryDays({ day: payload ?? defaultDay() }).day;

/**
 * Combine this device's day with the server's.
 * @param {object|null} base   the server copy `local` was built on (null: no row then)
 * @param {object} local       this device's day
 * @param {object|null} server the server's day now (null: no row)
 * @returns {object} the day with both sides' changes. Per field, the side that
 *   changed it wins; when both did, records merge field by field, lists with
 *   ids merge by id, nutrition totals add both amounts, and otherwise this
 *   device's value is kept.
 */
export function mergeEntryDay(base, local, server) {
  return mergeValue(filledDay(base), filledDay(local), filledDay(server), "");
}

// ── Server copies ───────────────────────────────────────────────────────────
// owner → { days: date → { payload, version, at } | { unknown, at }, coveredFrom }
// version: the row's updated_at as the server wrote it (compared, never parsed);
// undefined when only the content is known (this device's cache); null when
// the day had no row.
const accounts = new Map();
let clock = 0;

function account(owner) {
  let known = accounts.get(owner);
  if (!known) {
    known = { days: new Map(), coveredFrom: null };
    accounts.set(owner, known);
  }
  return known;
}

/**
 * One account is shown at a time: forget every other account's copies.
 * The account's own stay when it loads again on this page (after an offline
 * start or a retry), since edits still waiting to upload were built on them.
 * Pass null at sign-out to forget them all.
 */
export function forgetOtherAccounts(owner) {
  for (const known of [...accounts.keys()]) {
    if (known !== owner) accounts.delete(known);
  }
}

/**
 * Record the server copies the shown days now come from.
 * @param {Record<string, object|null>} days date → payload (null: no row)
 * @param {Record<string, string|null>} [versions] date → updated_at; omitted
 *   when only the content is known (a cached day).
 */
export function rememberServerDays(owner, days, versions) {
  if (!owner) return;
  const { days: known } = account(owner);
  const at = ++clock;
  for (const [date, payload] of Object.entries(days || {})) {
    known.set(date, { payload: payload ?? null, version: versions ? versions[date] : undefined, at });
  }
}

/** The days in `days` that `shown` doesn't have. */
export function omitDays(days, shown) {
  return Object.fromEntries(Object.entries(days || {}).filter(([date]) => !Object.hasOwn(shown || {}, date)));
}

/** Days shown from this device's own unsent edits: no server copy is known. */
export function forgetServerDays(owner, dates) {
  if (!owner) return;
  const { days: known } = account(owner);
  const at = ++clock;
  for (const date of dates) known.set(date, { unknown: true, at });
}

/** A complete read returned every row from `fromDate` on: any other day in that range had none. */
export function coverServerDays(owner, fromDate) {
  if (owner && fromDate) account(owner).coveredFrom = fromDate;
}

/**
 * The server copy a shown day was built on.
 * @returns {{ payload: object|null, version: string|null|undefined } | null} null when unknown
 */
export function serverCopy(owner, date) {
  const known = accounts.get(owner);
  const day = known?.days.get(date);
  if (day) return day.unknown ? null : day;
  if (known?.coveredFrom && date >= known.coveredFrom) return { payload: null, version: null, at: 0 };
  return null;
}

/** Increases with every record; a read compares it to skip days saved while it was out. */
export function serverClock() {
  return clock;
}

/**
 * Days to show from a fresh read of server rows ({ entry_date, payload, updated_at }).
 * A day with edits still waiting to upload keeps them (its save merges), as
 * does one saved or read again after `since`. Other days take the server's
 * changes on top of any local change not yet saved. Records the new copies.
 * @returns {Record<string, object>} date → day for the days that change
 */
export function adoptServerRows(owner, shown, rows, { pending = {}, since = 0 } = {}) {
  const updates = {};
  if (!owner) return updates;
  for (const row of rows || []) {
    const date = row?.entry_date;
    if (!date || pending[date]) continue;
    const known = account(owner).days.get(date);
    if (known && known.at > since) continue;
    if (known && !known.unknown && known.version != null && known.version === row.updated_at) continue;
    const base = serverCopy(owner, date);
    const current = shown[date];
    const next = current && base ? mergeEntryDay(base.payload, current, row.payload) : filledDay(row.payload);
    rememberServerDays(owner, { [date]: row.payload }, { [date]: row.updated_at ?? undefined });
    if (!current || !sameValue(next, current)) updates[date] = next;
  }
  return updates;
}
