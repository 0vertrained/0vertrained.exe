import { cachedOwners, trimCachedHistory } from "./appDataCache";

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
// worse than none, so a write that fails keeps none.
const basesKeyFor = (userId) => `ovt-pending-bases-v${STORE_VERSION}-${userId}`;

/**
 * @param {string} userId
 * @returns {Record<string, object>} entryDate → { payload, version, sent?, attempts? } ({} on any failure)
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

/**
 * Replace the stored copies.
 * @returns {boolean} whether they were stored (when not, none are kept)
 */
export function writePendingBases(userId, map) {
  if (!userId) return false;
  const key = basesKeyFor(userId);
  try {
    const entries = Object.entries(map || {}).filter(([, copy]) => copy && typeof copy === "object");
    if (!entries.length) {
      localStorage.removeItem(key);
      return true;
    }
    const serialized = JSON.stringify(Object.fromEntries(entries));
    if (serialized.length <= MAX_STORE_BYTES && storeWithRoom(key, serialized, userId)) return true;
  } catch {
    // Not stored: keep none.
  }
  try { localStorage.removeItem(key); } catch { /* Nothing more to do. */ }
  return false;
}

// A queued day usually waits as one edit: the journaled day, with the copy
// it was built on beside it. Windows of one browser share the queue; an edit
// a window makes on its own view of a day another window's edit already
// waits for is built on another copy, so it waits as an edit of its own,
// saved after the earlier ones (entrySaveQueue). A day's edits:
// [{ id, payload, copy }], oldest first. The newest is the journaled day;
// its copy record also holds its id (`pair`) and the earlier ones (`queue`).
// copy is null when unknown.
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** The copy part of a stored record (null when unknown). */
export function pendingCopy(record) {
  if (!isRecord(record) || !Object.hasOwn(record, "payload")) return null;
  const { pair: _pair, queue: _queue, ...copy } = record;
  void _pair; void _queue;
  return copy;
}

/**
 * A day's waiting edits in `journal` and `bases` (as read from storage).
 * @returns {{ id: string, payload: object, copy: object|null }[]} oldest first (an edit stored
 *   before edits had ids is "journaled")
 */
export function pendingEdits(journal, bases, date) {
  if (!isRecord(journal?.[date])) return [];
  const record = isRecord(bases?.[date]) ? bases[date] : {};
  const queue = Array.isArray(record.queue)
    ? record.queue.filter(edit => isRecord(edit) && isRecord(edit.payload) && (edit.copy === null || isRecord(edit.copy)))
    : [];
  return [...queue, { id: record.pair ?? "journaled", payload: journal[date], copy: pendingCopy(record) }];
}

/** Put a day's waiting edits into `journal` and `bases` (none: the day leaves both). */
export function setPendingEdits(journal, bases, date, edits) {
  if (!edits.length) {
    delete journal[date];
    delete bases[date];
    return;
  }
  const newest = edits[edits.length - 1];
  journal[date] = newest.payload;
  const record = { ...(newest.copy || {}), pair: newest.id };
  if (edits.length > 1) record.queue = edits.slice(0, -1);
  bases[date] = record;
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
  const journal = readPendingSaves(userId);
  const bases = readPendingBases(userId);
  const edits = pendingEdits(journal, bases, date);
  const key = userId + "/" + date;
  const edit = sending.has(key) ? edits.find(each => each.id === sending.get(key)) : edits[edits.length - 1];
  if (!edit?.copy) return false;
  edit.copy = copy;
  setPendingEdits(journal, bases, date, edits);
  return writePendingBases(userId, bases);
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
  } catch {
    // Ignore — absence of the key is the goal either way.
  }
}
