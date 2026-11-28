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
    localStorage.setItem(keyFor(userId), serialized);
    return true;
  } catch {
    return false;
  }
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
  } catch {
    // Ignore — absence of the key is the goal either way.
  }
}
