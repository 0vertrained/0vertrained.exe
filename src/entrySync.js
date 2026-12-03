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

// A lift's sets (workout.exercises[name].sets), a grid the logging screens
// edit in place. A lift's name can hold a period, so only the ends are matched.
const SET_GRID = /^workout\.exercises\..+\.sets$/;
// The plan frozen for the day at its first lift edit is one plan: when each
// device froze its own, a mix of the two would list a lift twice.
const WHOLE = new Set(["workout.customPlanSnapshot"]);

function mergeValue(base, local, server, path) {
  if (sameValue(base, local)) return server;
  if (sameValue(base, server)) return local;
  // The same change on both devices is one change, except a total both
  // moved by the same amount (a glass of water on each): both count.
  if (sameValue(local, server) && !movedTotals(base, local, path)) return local;
  if (WHOLE.has(path)) return local;
  if (isRecord(local) && isRecord(server)) return mergeRecords(isRecord(base) ? base : {}, local, server, path);
  if (Array.isArray(local) && Array.isArray(server)) {
    if (keyedRows(local) && keyedRows(server)) return mergeRows(Array.isArray(base) && keyedRows(base) ? base : [], local, server, path);
    // Only a lift's sets merge item by item. Any other list without ids (a
    // session's order of lifts, a list of names) is one value: a mix of two
    // orders can name a lift twice.
    if (SET_GRID.test(path) && local.every(isRecord) && server.every(isRecord)) return mergeList(Array.isArray(base) ? base : [], local, server, path);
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

// A set is stamped (completedAt) when ticked done and keeps its stamp
// through edits, so a stamp names one set wherever it stands.
const stampOf = item => isRecord(item) && item.completedAt ? item.completedAt : undefined;

// How `list` came from `base`: for each item of base, kept, changed in place
// (value) or taken off; and the items added before each of base's places
// (added[base.length]: after the last). Of the ways with the fewest changes,
// an item changed in place counts less than one taken off and another added,
// so a grid of sets edited where it stands pairs place by place, and items
// added or taken off elsewhere in the list don't move the rest. A set is
// only ever paired with its own stamp: a set with the same stamp is the
// cheapest change, and one with another stamp, or with a stamp found
// elsewhere in base, is a different set.
function alignList(base, list) {
  const [n, m] = [base.length, list.length];
  const stamps = new Set(base.map(stampOf).filter(Boolean));
  const change = (before, after) => {
    if (!isRecord(before) || !isRecord(after)) return Infinity;
    const [was, now] = [stampOf(before), stampOf(after)];
    if (was && now) return was === now ? 1 : Infinity;
    return now && stamps.has(now) ? Infinity : 3;
  };
  const pair = base.map(item => list.map(other => sameValue(item, other) ? 0 : change(item, other)));
  // cost[i][j]: the least cost of turning base from i on into list from j on.
  const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n || j === m) cost[i][j] = 2 * (n - i + m - j);
      else cost[i][j] = Math.min(cost[i + 1][j + 1] + pair[i][j], cost[i + 1][j] + 2, cost[i][j + 1] + 2);
    }
  }
  const places = [];
  const added = Array.from({ length: n + 1 }, () => []);
  let [i, j] = [0, 0];
  while (i < n || j < m) {
    if (i < n && j < m && pair[i][j] !== Infinity && cost[i][j] === cost[i + 1][j + 1] + pair[i][j]) {
      places.push(pair[i][j] === 0 ? { kept: true } : { value: list[j] });
      [i, j] = [i + 1, j + 1];
    } else if (i < n && cost[i][j] === cost[i + 1][j] + 2) {
      places.push({ dropped: true });
      i += 1;
    } else {
      added[i].push(list[j]);
      j += 1;
    }
  }
  return { places, added };
}

// An open slot of a set grid: nothing typed in it, not ticked done.
const isBlank = item => isRecord(item) && Object.values(item).every(value => value === "" || value === false || value == null);

// The items both sides added in one place, each { value, side }: the
// server's, with this device's sets in its open slots (a grid both filled in
// from an empty day: the logging screens show only as many slots as the
// lift prescribes), then the rest after them. An item added on both (the
// same, or a set with the same stamp) is there once, and this device's own
// open slots only make up the length of its grid.
function mergeAdded(theirs, ours, path) {
  const result = theirs.map(value => ({ value, side: "server" }));
  const taken = result.map(() => false);
  const find = fits => result.findIndex((entry, i) => !taken[i] && fits(entry.value));
  for (const item of ours) {
    if (isBlank(item)) continue;
    const twin = find(other => sameValue(other, item) || (Boolean(stampOf(item)) && stampOf(item) === stampOf(other)));
    const slot = twin >= 0 ? twin : find(isBlank);
    if (slot < 0) {
      result.push({ value: item, side: "local" });
      taken.push(true);
    } else {
      result[slot] = twin >= 0 ? { value: mergeValue(undefined, item, result[slot].value, path), side: "both" } : { value: item, side: "local" };
      taken[slot] = true;
    }
  }
  const blanks = ours.filter(isBlank);
  while (result.length < ours.length && blanks.length) result.push({ value: blanks.shift(), side: "local" });
  return result;
}

// A lift's sets, which have no ids (a grid the logging screens edit in
// place), merge item by item, each found in the other lists by its place
// and content. An item one device changed and the other left keeps the
// change; one both changed merges field by field, unless one side ticked a
// set done there (a stamp its place didn't have) and the other has a
// different set: then both stay, the server's first. An item a device took
// off stays off unless the other changed it. Items added in a place come
// after it (mergeAdded). So an edit from a view older than the server's day
// (or from none, an empty day) takes off only sets it showed, and a set
// logged in a slot it showed open doesn't take the place of one the other
// device logged there.
function mergeList(base, local, server, path) {
  const ours = alignList(base, local);
  const theirs = alignList(base, server);
  const entries = [];
  const put = (value, side) => entries.push({ value, side });
  for (let k = 0; k <= base.length; k++) {
    entries.push(...mergeAdded(theirs.added[k], ours.added[k], path));
    if (k === base.length) break;
    const [mine, other] = [ours.places[k], theirs.places[k]];
    const ticked = item => Boolean(stampOf(item)) && stampOf(item) !== stampOf(base[k]);
    if (mine.kept) { if (!other.dropped) put(other.kept ? base[k] : other.value, other.kept ? "both" : "server"); }
    else if (other.kept) { if (!mine.dropped) put(mine.value, "local"); }
    else if (mine.dropped) { if (!other.dropped) put(other.value, "server"); }
    else if (other.dropped) put(mine.value, "local");
    else if ((ticked(mine.value) || ticked(other.value)) && stampOf(mine.value) !== stampOf(other.value)) {
      put(other.value, "server");
      put(mine.value, "local");
    } else put(mergeValue(base[k], mine.value, other.value, path), "both");
  }
  // A set both sides have in different places (one took it for an open
  // slot, the other kept it where it stood) stays once, where it comes
  // first, with both sides' changes to it.
  const result = [];
  const first = new Map();
  for (const { value, side } of entries) {
    const stamp = stampOf(value);
    if (!stamp || !first.has(stamp)) {
      if (stamp) first.set(stamp, result.length);
      result.push(value);
      continue;
    }
    const at = first.get(stamp);
    const [mineValue, theirValue] = side === "local" ? [value, result[at]] : [result[at], value];
    result[at] = mergeValue(base.find(item => stampOf(item) === stamp), mineValue, theirValue, path);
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
 *   ids merge by id, a lift's sets set by set with both sides' added sets
 *   kept, nutrition totals add both amounts, and otherwise (another list, the
 *   day's frozen plan, a value) this device's value is kept.
 */
export function mergeEntryDay(base, local, server) {
  return mergeValue(filledDay(base), filledDay(local), filledDay(server), "");
}

// ── Server copies ───────────────────────────────────────────────────────────
// owner → { days: date → copy | { unknown, at }, coveredFrom }
// copy: { payload, version, at, sent?, attempts? }
// version: the row's updated_at as the server wrote it (compared, never parsed);
// undefined when only the content is known (this device's cache); null when
// the day had no row.
// sent: the day this device sent that the copy took in, until the save queue
// has carried its waiting edit onto the copy. That edit was built on `sent`.
// attempts: sends whose answers never came ({ id, expected, saving, local? }:
// the send's id, the version it was sent over, the day sent and the waiting
// edit it was sent for, kept only when it isn't the day sent). The server
// keeps a receipt for each id it saved; the next answer about the day says
// which of these were saved. A day's version only moves forward, so one sent
// over an earlier version than that answer's never will be. One sent over
// that same version still can be: its request may reach the server after the
// answer left it.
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
 * A day edited on this device without having it on screen (not loaded yet,
 * not kept on the device, or dropped when the cached days were shown again)
 * starts from an empty day, so that is the copy it was built on, whatever was
 * known of the day before: its save then keeps a row another device made
 * instead of replacing it. Call only for a day that isn't shown.
 */
export function rememberEmptyDay(owner, date) {
  if (owner && date) rememberServerDays(owner, { [date]: null }, { [date]: null });
}

/**
 * The launch read arrived: the shown days are now the cached ones, the
 * read's rows over them, and the edits waiting to upload over both. Record
 * what each was built on. A cached day the read didn't return (it failed, or
 * the day is older) is shown as cached again, so it's built on the cached
 * content, whatever was learned of it meanwhile. Waiting edits keep theirs.
 * @param {{ cached?: object, recent?: object, versions?: object, edits?: object }} read
 */
export function rememberLaunchRead(owner, { cached, recent, versions, edits }) {
  rememberServerDays(owner, omitDays(omitDays(cached, recent), edits));
  rememberServerDays(owner, omitDays(recent, edits), versions);
}

/**
 * The server saved `payload` (version: its updated_at, or undefined when the
 * content is all that's known) for this device's day `sent`.
 * @param {object[]} [attempts] sends of the day that may still be saved
 *   (settleSaveAttempts keeps them); none when the answer is to a save
 * @returns {object} the new copy
 */
export function rememberSavedDay(owner, date, payload, version, sent, attempts) {
  const copy = { payload: payload ?? null, version, at: ++clock };
  if (sent !== undefined) copy.sent = sent;
  if (attempts?.length) copy.attempts = attempts;
  if (owner) account(owner).days.set(date, copy);
  return copy;
}

/** The save queue has carried the day's waiting edit (if any) onto its saved copy. */
export function settleServerDay(owner, date) {
  const known = accounts.get(owner)?.days;
  const copy = known?.get(date);
  if (copy && !copy.unknown && copy.sent !== undefined) {
    const { sent: _sent, ...settled } = copy;
    void _sent;
    known.set(date, settled);
  }
}

/**
 * This device's day as it would be on its copy: a day built on a send the
 * copy took in carries only its later changes onto it.
 */
export function onServerCopy(copy, local) {
  if (!copy || copy.sent === undefined) return local;
  return sameValue(local, copy.sent) ? copy.payload : mergeEntryDay(copy.sent, local, copy.payload);
}

// The most sends of a day that may wait for an answer. ovt_save_entry looks
// up at most 64 of them; with this many waiting, the next save reads which
// were saved before it sends anything new, so none is forgotten unread. The
// ones that read can't rule out were all sent over the version it found, so
// at most one of them can be saved: the newest 64 are kept, the oldest having
// had the longest to arrive.
export const MAX_WAITING_SENDS = 64;

/**
 * A save is about to send `saving` over the version `expected` for the
 * waiting edit `local`. Kept with the copy until an answer about the day
 * comes. Sending the same day over the same version again is a retry of that
 * send and keeps its id, so the server can tell it was saved.
 * @param {() => string} newId makes an id for a send not made before
 * @returns {{ id: string, copy: object }|null} null when no copy is known
 */
export function noteSaveAttempt(owner, date, { expected, local, saving }, newId) {
  const copy = owner ? serverCopy(owner, date) : null;
  if (!copy) return null;
  const attempts = copy.attempts || [];
  const same = attempts.find(sent => sent.expected === expected && sameValue(sent.saving, saving) && sameValue(sent.local ?? sent.saving, local));
  if (same) return { id: same.id, copy };
  const id = newId();
  const sent = { id, expected, saving, ...(!sameValue(local, saving) && { local }) };
  const noted = { ...copy, attempts: [...attempts, sent] };
  account(owner).days.set(date, noted);
  return { id, copy: noted };
}

/** The ids of a copy's sends still waiting for an answer, oldest first. */
export function waitingSends(copy) {
  return (copy?.attempts || []).map(sent => sent.id);
}

/**
 * An answer about the day came after every waiting send: the server's day is
 * `serverPayload` at `version`, and of those sends it saved the ones in
 * `savedIds`. Each of the rest sent over an earlier version never will be
 * saved, and is forgotten. One sent over `version` may still reach the server
 * and be saved there: it stays with the copy (the newest MAX_WAITING_SENDS of
 * them), so the next send names it.
 * At most one can have been saved (each was sent over a version no longer
 * current once an earlier one saved); should more be listed, the latest wins.
 * The receipts are read after the day, so one sent over `version` can be
 * listed though the day was read before it was saved: the server's day is
 * then that send's or a later one, at a version not known yet.
 * @param {string[]} savedIds the ids the server holds receipts for
 * @param {object|null} serverPayload the server's day now
 * @param {string|null} [version] its updated_at (null: no row); undefined
 *   when no save can be saved any more (a whole-day replace)
 * @returns {{ local, saving, exact, behind }|null} the saved send; exact: the
 *   server's day is still the day that send saved; behind: `serverPayload`
 *   is the day that send was sent over, read before it was saved
 */
export function settleSaveAttempts(owner, date, savedIds, serverPayload, version) {
  const known = accounts.get(owner)?.days;
  const copy = known?.get(date);
  if (!copy?.attempts) return null;
  const ids = Array.isArray(savedIds) ? savedIds : [];
  const saved = copy.attempts.filter(sent => ids.includes(sent.id)).pop();
  const live = copy.attempts.filter(sent => !ids.includes(sent.id) && sent.expected === version).slice(-MAX_WAITING_SENDS);
  const { attempts: _attempts, ...rest } = copy;
  void _attempts;
  known.set(date, live.length ? { ...rest, attempts: live } : rest);
  if (!saved) return null;
  const { saving, local = saving } = saved;
  const behind = saved.expected === version;
  return { local, saving, exact: !behind && Boolean(serverPayload) && sameValue(serverPayload, saving), behind };
}

/**
 * The copies of these days, to keep with the edits waiting to upload.
 * @returns {Record<string, object>} date → { payload, version, sent?, attempts? }; unknown days left out
 */
export function serverDayRecords(owner, dates) {
  const records = {};
  for (const date of dates || []) {
    const copy = serverCopy(owner, date);
    if (!copy) continue;
    const { at: _at, ...record } = copy;
    void _at;
    records[date] = record;
  }
  return records;
}

const validRecord = record => isRecord(record) && (record.payload === null || isRecord(record.payload)) &&
  (record.version === undefined || record.version === null || typeof record.version === "string") &&
  (record.sent === undefined || isRecord(record.sent)) &&
  (record.attempts === undefined || (Array.isArray(record.attempts) && record.attempts.every(sent => isRecord(sent) &&
    typeof sent.id === "string" && (sent.expected === null || typeof sent.expected === "string") &&
    (sent.local === undefined || isRecord(sent.local)) && isRecord(sent.saving))));

/**
 * Restore the copies kept with waiting edits by an earlier launch, for days
 * this page knows nothing newer about.
 * @param {{ replace?: boolean }} [options] replace: take the stored copies
 *   over this page's (another window of the browser may have sent the day).
 * @returns {boolean} whether every record was valid
 */
export function restoreServerDays(owner, records, { replace = false } = {}) {
  if (!owner) return false;
  const { days: known } = account(owner);
  let valid = true;
  for (const [date, record] of Object.entries(records || {})) {
    const current = known.get(date);
    if (!validRecord(record)) valid = false;
    else if (replace || !current || current.unknown) known.set(date, { ...record, at: ++clock });
  }
  return valid;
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
