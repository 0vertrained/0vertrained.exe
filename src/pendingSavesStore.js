import { cachedOwners, trimCachedHistory } from "./appDataCache";
import { sameValue } from "./entrySync";

// Pending workouts are owner-scoped and survive logout. Acknowledgement or
// explicit account deletion removes them; a size limit must never evict the
// athlete's only durable copy of an older workout.
const STORE_VERSION = "1";
const keyFor = (userId) => `ovt-pending-saves-v${STORE_VERSION}-${userId}`;

// Total serialized ceiling. A legitimate day's payload is well under 10KB and
// saveEntry rejects anything over 100KB, so this comfortably holds weeks of
// queued days while bounding a pathological localStorage bloat.
const MAX_STORE_BYTES = 400_000;

/**
 * Read the pending queue for a user.
 * @param {string} userId
 * @returns {Record<string, object>} map of entryDate → day payload ({} on any failure)
 */
export function readPendingSaves(userId) {
  if (!userId) return {};
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

export function writePendingSaves(userId, map) {
  if (!userId) return false;
  try {
    const entries = Object.entries(map || {}).filter(([, payload]) => payload != null);
    if (!entries.length) {
      localStorage.removeItem(keyFor(userId));
      return true;
    }
    const serialized = JSON.stringify(Object.fromEntries(entries));
    if (serialized.length > MAX_STORE_BYTES) return false;
    return storeWithRoom(keyFor(userId), serialized, userId);
  } catch {
    return false;
  }
}

// Browser storage fills up (WebKit allows about 5 MB), and the cached history
// is most of it. That cache is a copy of the server's; this journal may be
// the only copy of a workout. When storage is full, make room from the cache:
// first this account's older days, then all its days, then other accounts'
// cached histories.
function storeWithRoom(key, serialized, userId) {
  const attempts = [
    () => true,
    () => trimCachedHistory(userId, 30),
    () => trimCachedHistory(userId, 0),
    () => cachedOwners().filter((owner) => owner !== userId).map((owner) => trimCachedHistory(owner, 0)).some(Boolean),
  ];
  for (const madeRoom of attempts) {
    if (!madeRoom()) continue;
    try {
      localStorage.setItem(key, serialized);
      return true;
    } catch {
      // Full: make room and try again.
    }
  }
  return false;
}

// Beside the queue: the server copy each queued day was built on (entrySync's
// record, with any send whose answer never came), so a relaunch still merges
// another device's changes into the day instead of replacing them. A day
// without one is saved as this device's day, as before; a stale one would be
// worse than none, so a write that fails keeps none. Each also holds the id
// of its day's journaled edit (`pair`), which is kept even then.
const basesKeyFor = (userId) => `ovt-pending-bases-v${STORE_VERSION}-${userId}`;

// The copies keep each send still waiting for an answer with the day it sent,
// and the earlier edits below keep whole days: both can outgrow the journal's
// ceiling while still worth their room (the cache gives way first).
const MAX_SIDE_BYTES = 1_500_000;

/**
 * @param {string} userId
 * @returns {Record<string, object>} entryDate → { payload, version, sent?, attempts?, pair? } ({} on any failure)
 */
export function readPendingBases(userId) {
  if (!userId) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(basesKeyFor(userId)) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// A stored record without its copy: only its edit's id.
const idOnly = record => typeof record?.pair === "string" ? { pair: record.pair } : null;

/**
 * Replace the stored copies. Over the ceiling, the largest give way first;
 * when they can't be stored at all, none are kept. Either way each edit's
 * id stays: an edit is told from another by it, not by where it's stored.
 * @returns {boolean} whether every copy was stored
 */
export function writePendingBases(userId, map) {
  if (!userId) return false;
  const key = basesKeyFor(userId);
  try {
    const records = Object.fromEntries(Object.entries(map || {}).filter(([, copy]) => isRecord(copy)));
    if (!Object.keys(records).length) {
      localStorage.removeItem(key);
      return true;
    }
    let serialized = JSON.stringify(records);
    let whole = true;
    const largestFirst = Object.keys(records).map(day => [day, JSON.stringify(records[day]).length]).sort((a, b) => b[1] - a[1]);
    for (const [day] of largestFirst) {
      if (serialized.length <= MAX_SIDE_BYTES) break;
      whole = false;
      if (idOnly(records[day])) records[day] = idOnly(records[day]);
      else delete records[day];
      serialized = JSON.stringify(records);
    }
    if (serialized.length <= MAX_SIDE_BYTES && storeWithRoom(key, serialized, userId)) return whole;
    const ids = Object.fromEntries(Object.entries(records).map(([day, record]) => [day, idOnly(record)]).filter(([, record]) => record));
    if (Object.keys(ids).length && storeWithRoom(key, JSON.stringify(ids), userId)) return false;
  } catch {
    // Not stored: keep none.
  }
  try { localStorage.removeItem(key); } catch { /* Nothing more to do. */ }
  return false;
}

// ── Edits waiting before the journaled one ─────────────────────────────────
// A queued day usually waits as one edit: the journaled day, with the copy
// it was built on beside it. Windows of one browser share the queue; an edit
// a window makes on its own view of a day another window's edit already
// waits for is built on another copy, so it waits as an edit of its own,
// saved after the earlier ones (entrySaveQueue). A day's edits:
// [{ id, payload, copy }], oldest first. The newest is the journaled day,
// its copy beside it (with its id, `pair`); the earlier ones are kept whole
// in their own key, as durably as the journal. copy is null when unknown.
const queuedKeyFor = (userId) => `ovt-pending-queued-v${STORE_VERSION}-${userId}`;
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

// The id of a journaled edit whose own id isn't stored (it was journaled
// before edits had ids, or even its id couldn't be stored). Never the id of
// an earlier edit: one moving there gets an id of its own. (So the queue
// gives an edit an id of its own before it sends it: see entrySaveQueue.)
export const NO_ID = "journaled";
let editIds = 0;
/** A new id for a waiting edit. */
export const newEditId = () => `${Date.now().toString(36)}-${(++editIds).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const validEdit = edit => isRecord(edit) && typeof edit.id === "string" && isRecord(edit.payload) && (edit.copy === null || isRecord(edit.copy));

/** @returns {Record<string, object[]>} entryDate → the edits waiting before the journaled one ({} on any failure) */
export function readQueuedEdits(userId) {
  if (!userId) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(queuedKeyFor(userId)) || "{}");
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** @returns {boolean} whether they were stored (when not, the earlier ones stay) */
export function writeQueuedEdits(userId, map) {
  if (!userId) return false;
  try {
    const entries = Object.entries(map || {}).filter(([, edits]) => Array.isArray(edits) && edits.length);
    if (!entries.length) {
      localStorage.removeItem(queuedKeyFor(userId));
      return true;
    }
    const serialized = JSON.stringify(Object.fromEntries(entries));
    return serialized.length <= MAX_SIDE_BYTES && storeWithRoom(queuedKeyFor(userId), serialized, userId);
  } catch {
    return false;
  }
}

/** The copy part of a stored record (null when unknown). */
export function pendingCopy(record) {
  if (!isRecord(record) || !Object.hasOwn(record, "payload")) return null;
  const { pair: _pair, ...copy } = record;
  void _pair;
  return copy;
}

/** Everything stored about the account's waiting edits, to read and change. */
export function readPendingEdits(userId) {
  return { journal: readPendingSaves(userId), bases: readPendingBases(userId), queued: readQueuedEdits(userId) };
}

/**
 * A day's waiting edits in what readPendingEdits read.
 * @returns {{ id: string, payload: object, copy: object|null }[]} oldest first (a journaled
 *   edit whose id isn't stored is "journaled")
 */
export function pendingEdits({ journal, bases, queued }, date) {
  if (!isRecord(journal?.[date])) return [];
  const earlier = Array.isArray(queued?.[date]) ? queued[date].filter(validEdit) : [];
  const record = isRecord(bases?.[date]) ? bases[date] : {};
  const newest = { id: record.pair ?? NO_ID, payload: journal[date], copy: pendingCopy(record) };
  // Stored both ways (a write that stopped halfway): the earlier one is it.
  // That one has the same content, and the same id unless the journaled
  // one's was lost; two edits of the same content are two edits otherwise.
  // One with the journaled one's own id but other content was left among
  // the earlier edits by a write that stopped before dropping it, after the
  // journal took the edit as changed since: the journaled one is it.
  const current = newest.id === NO_ID ? earlier : earlier.filter(edit => edit.id !== newest.id || sameValue(edit.payload, newest.payload));
  const twice = current.some(edit => sameValue(edit.payload, newest.payload) && (edit.id === newest.id || newest.id === NO_ID));
  return twice ? current : [...current, newest];
}

/**
 * Put a day's waiting edits into what readPendingEdits read (none: the day
 * leaves it). An edit without an id that becomes an earlier one is given one.
 */
export function setPendingEdits({ journal, bases, queued }, date, edits) {
  if (!edits.length) {
    delete journal[date];
    delete bases[date];
    delete queued[date];
    return;
  }
  const newest = edits[edits.length - 1];
  journal[date] = newest.payload;
  bases[date] = { ...(newest.copy || {}), pair: newest.id };
  if (edits.length > 1) {
    for (const edit of edits.slice(0, -1)) {
      if (edit.id === NO_ID) edit.id = newEditId();
    }
    queued[date] = edits.slice(0, -1);
  } else delete queued[date];
}

/**
 * Store what readPendingEdits read, changed. An edit moving between the
 * journal and the earlier edits is stored in both for a moment (a read sees
 * it once): first the earlier edits gain what they gain, then the journal
 * and the copies are written, then the earlier edits lose what they lose.
 * Whichever write fails, every edit stays stored; one left among the earlier
 * edits after it was saved is sent again, and its receipt says it was saved.
 * An earlier edit stored without an id of its own that was given one is
 * stored under it at once (two ids would be two edits). A journal that
 * couldn't be written keeps its copies.
 * @returns {boolean} whether the edits were stored (the copies may not be)
 */
export function writePendingEdits(userId, { journal, bases, queued }) {
  const days = Object.keys(journal).filter(day => journal[day] != null);
  const only = map => Object.fromEntries(days.filter(day => Object.hasOwn(map, day)).map(day => [day, map[day]]));
  const before = readQueuedEdits(userId);
  const after = only(queued);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (changed) {
    const both = { ...before };
    for (const [day, edits] of Object.entries(after)) {
      const stored = Array.isArray(both[day]) ? both[day] : [];
      // The edits given an id of their own here, each for one stored without.
      const named = edits.filter(edit => !stored.some(each => each?.id === edit.id));
      const take = edit => {
        const index = named.findIndex(each => sameValue(each.payload, edit.payload));
        return index < 0 ? null : named.splice(index, 1)[0];
      };
      const kept = stored.map(edit => edits.find(each => each.id === edit?.id) || (edit?.id === NO_ID && take(edit)) || edit);
      both[day] = [...kept, ...edits.filter(edit => !kept.some(each => each.id === edit.id))];
    }
    if (!writeQueuedEdits(userId, both)) return false;
  }
  if (!writePendingSaves(userId, journal)) return false;
  writePendingBases(userId, only(bases));
  if (changed) writeQueuedEdits(userId, after);
  return true;
}

// The waiting edit of each day a save is sending now (the queue's), by
// account and day: its copy is the one a save notes its sends with.
const sending = new Map();
export function noteSendingEdit(userId, date, id) {
  if (id == null) sending.delete(userId + "/" + date);
  else sending.set(userId + "/" + date, id);
}

/**
 * Update the stored copy of one queued day (a save about to go out): the copy
 * of the edit being sent, or else of the journaled day. Edits with no stored
 * copy are left without one.
 */
export function notePendingBase(userId, date, copy) {
  if (!copy) return false;
  const stored = readPendingEdits(userId);
  const edits = pendingEdits(stored, date);
  const key = userId + "/" + date;
  const edit = sending.has(key) ? edits.find(each => each.id === sending.get(key)) : edits[edits.length - 1];
  if (!edit?.copy) return false;
  edit.copy = copy;
  setPendingEdits(stored, date, edits);
  return writePendingEdits(userId, stored);
}

/**
 * Remove the stored queue for a user. Not called on logout (see header note);
 * exists for explicit account-deletion / data-wipe paths.
 * @param {string} userId
 */
export function clearPendingSaves(userId) {
  if (!userId) return;
  try {
    localStorage.removeItem(keyFor(userId));
    localStorage.removeItem(basesKeyFor(userId));
    localStorage.removeItem(queuedKeyFor(userId));
  } catch {
    // Ignore — absence of the key is the goal either way.
  }
}
