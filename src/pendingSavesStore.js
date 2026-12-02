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

/**
 * Update the stored copy of one queued day (a save about to go out). Days
 * with no stored copy are left without one.
 */
export function notePendingBase(userId, date, copy) {
  const bases = readPendingBases(userId);
  if (!Object.hasOwn(bases, date) || !copy) return false;
  return writePendingBases(userId, { ...bases, [date]: copy });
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
