/**
 * appDataCache.js
 *
 * Local-first data cache with stale-while-revalidate pattern for 0vertrained.
 * Stores entries, program, settings, and myUsername in localStorage, namespaced by userId.
 *
 * Design:
 * - Pure functions for read/write/clear/invalidate
 * - Version mismatch invalidates cache automatically
 * - Malformed JSON returns null (graceful degradation)
 * - Tolerates localStorage failures
 * - No secrets cached
 * - Timestamps track freshness (5-minute staleness threshold)
 * - Frequent edits coalesce (writeCacheSoon): the whole history is serialized
 *   once per pause, not on every set or keystroke. Unsent edits don't depend
 *   on it; the pending-saves journal holds those.
 * - Every cached day is the server's copy or a journaled edit: an edit the
 *   journal had no room for stays out (holdCachedDays).
 */

// Current cache format version — bump this when the schema changes to invalidate old caches
const CACHE_VERSION = "1";

// 5 minutes in milliseconds — beyond this, cache is considered stale for stale-while-revalidate
const STALENESS_THRESHOLD_MS = 5 * 60 * 1000;

export const CACHE_WRITE_DELAY_MS = 1500;
const queuedWrites = new Map(); // userId → { data, timer }
let flushesOnHide = false;

const cacheKey = (userId) => `ovt-cache-${userId}`;

function dropQueuedWrite(userId) {
  const queued = queuedWrites.get(userId);
  if (!queued) return;
  clearTimeout(queued.timer);
  queuedWrites.delete(userId);
}

// The page can be closed or frozen from the background without another
// chance to run: write what's waiting as it's hidden.
function flushWhenHidden() {
  if (flushesOnHide || typeof window === "undefined") return;
  flushesOnHide = true;
  window.addEventListener("pagehide", () => flushCacheWrites());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushCacheWrites();
  });
}

/**
 * Read cache for a user.
 * Returns null if:
 * - No cache exists
 * - Cache version mismatch
 * - JSON parse fails
 * - localStorage is unavailable
 *
 * @param {string} userId - User ID to scope the cache
 * @returns {null | object} - Cache object with {entries, program, settings, myUsername, version, timestamp} or null
 */
export function readCache(userId) {
  if (!userId) return null;
  // A reader that merges into the cache must see the newest edits.
  flushCacheWrites(userId);

  try {
    const key = cacheKey(userId);
    const stored = localStorage.getItem(key);

    if (!stored) return null;

    const parsed = JSON.parse(stored);

    // Version mismatch means the schema changed — invalidate to be safe
    if (parsed.version !== CACHE_VERSION) return null;

    // Return the cached data
    return parsed;
  } catch (err) {
    // Any error (parse, localStorage unavailable, etc.) returns null gracefully
    return null;
  }
}

/**
 * Write cache for a user with entries, program, settings, myUsername.
 * Silently fails if localStorage is unavailable or quota exceeded.
 * Replaces a write still waiting from writeCacheSoon.
 *
 * @param {string} userId - User ID to scope the cache
 * @param {object} data - {entries, program, settings, myUsername}
 * @returns {void}
 */
export function writeCache(userId, data) {
  if (!userId || !data) return;
  dropQueuedWrite(userId);
  storeCache(userId, data);
}

/**
 * Write the cache after a pause. Another call within the delay replaces this
 * one; readCache, writeCache, clearCache and the page being hidden settle it.
 *
 * @param {string} userId - User ID to scope the cache
 * @param {object} data - {entries, program, settings, myUsername}
 * @param {number} [delayMs]
 * @returns {void}
 */
export function writeCacheSoon(userId, data, delayMs = CACHE_WRITE_DELAY_MS) {
  if (!userId || !data) return;
  dropQueuedWrite(userId);
  queuedWrites.set(userId, { data, timer: setTimeout(() => flushCacheWrites(userId), delayMs) });
  flushWhenHidden();
}

/**
 * Write any cache still waiting, for one user or all.
 *
 * @param {string} [userId]
 * @returns {void}
 */
export function flushCacheWrites(userId) {
  for (const [id, queued] of [...queuedWrites]) {
    if (userId && id !== userId) continue;
    dropQueuedWrite(id);
    storeCache(id, queued.data);
  }
}

// userId → the dates whose shown edit is saved nowhere but in this window's
// memory: the pending-saves journal had no room for it. Windows of one
// browser share this cache, and a window opening takes every cached day the
// journal doesn't have for the server's copy. Cached, such an edit would be
// built on there and its changes sent twice (a glass of water counted twice,
// a food taken off there back once this window sends its edit), so the
// cache keeps what it held for those days until they are let go.
const heldDays = new Map();

/**
 * The days whose shown edit only this window holds (the save queue's
 * unstored days). Until they are let go (a call without them), cache writes
 * keep what the cache held for each, or leave it out.
 *
 * @param {string} userId
 * @param {string[]} dates
 * @returns {void}
 */
export function holdCachedDays(userId, dates) {
  if (!userId) return;
  if (dates?.length) heldDays.set(userId, new Set(dates));
  else heldDays.delete(userId);
}

function withHeldDays(userId, entries) {
  const held = heldDays.get(userId);
  if (!held?.size) return entries;
  let stored = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(cacheKey(userId)) || "null");
    if (parsed?.version === CACHE_VERSION && parsed.entries && typeof parsed.entries === "object") stored = parsed.entries;
  } catch {
    // Unreadable: the held days are left out.
  }
  const kept = { ...entries };
  for (const date of held) {
    if (Object.hasOwn(stored, date)) kept[date] = stored[date];
    else delete kept[date];
  }
  return kept;
}

function storeCache(userId, data) {
  try {
    const key = cacheKey(userId);
    const cacheObject = {
      version: CACHE_VERSION,
      timestamp: Date.now(),
      entries: withHeldDays(userId, data.entries || {}),
      program: data.program || null,
      settings: data.settings || {},
      myUsername: data.myUsername || null,
    };

    localStorage.setItem(key, JSON.stringify(cacheObject));
  } catch (err) {
    // QuotaExceededError, localStorage disabled, etc. — fail silently.
    // The app will still work, just without cached data on next load.
  }
}

/**
 * Clear cache for a user.
 * Safe to call even if no cache exists.
 *
 * @param {string} userId - User ID to scope the cache
 * @returns {void}
 */
export function clearCache(userId) {
  if (!userId) return;
  // A write still waiting would put the history back after sign-out.
  dropQueuedWrite(userId);

  try {
    const key = cacheKey(userId);
    localStorage.removeItem(key);
  } catch (err) {
    // Ignore errors — fail silently
  }
}

function daysAgoKey(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Make room in storage for something with no other copy (an unsent workout).
 * The cached history is a copy of the server's, re-read at the next launch.
 * Keeps the settings, program and the last `keepDays` days, so the app still
 * opens offline.
 *
 * @param {string} userId - User ID to scope the cache
 * @param {number} [keepDays] - recent days to keep (0 keeps none)
 * @returns {boolean} whether anything was removed
 */
export function trimCachedHistory(userId, keepDays = 0) {
  if (!userId) return false;
  const key = cacheKey(userId);
  let stored;
  try { stored = localStorage.getItem(key); } catch { return false; }
  if (!stored) return false;
  let trimmed = null;
  try {
    const parsed = JSON.parse(stored);
    const entries = parsed?.entries && typeof parsed.entries === "object" ? parsed.entries : {};
    const cutoff = keepDays > 0 ? daysAgoKey(keepDays) : null;
    const kept = cutoff ? Object.fromEntries(Object.entries(entries).filter(([date]) => date >= cutoff)) : {};
    if (Object.keys(kept).length === Object.keys(entries).length) return false;
    trimmed = JSON.stringify({ ...parsed, entries: kept });
  } catch {
    // Unreadable: remove it whole.
  }
  dropQueuedWrite(userId);
  try { localStorage.removeItem(key); } catch { return false; }
  if (trimmed) {
    try { localStorage.setItem(key, trimmed); } catch { /* Stays removed. */ }
  }
  return true;
}

/**
 * Accounts with a cache on this device.
 *
 * @returns {string[]}
 */
export function cachedOwners() {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith("ovt-cache-")).map((key) => key.slice("ovt-cache-".length));
  } catch {
    return [];
  }
}

/**
 * Invalidate cache for a user (same as clearCache, explicit naming for semantic clarity).
 *
 * @param {string} userId - User ID to scope the cache
 * @returns {void}
 */
export function invalidateCache(userId) {
  clearCache(userId);
}

/**
 * Get cache status for a user (for optional UI display of sync status).
 *
 * @param {string} userId - User ID to scope the cache
 * @returns {object} - {cached: boolean, timestamp?: number, stale?: boolean}
 */
export function getCacheStatus(userId) {
  const cache = readCache(userId);

  if (!cache) {
    return { cached: false };
  }

  const ageMs = Date.now() - cache.timestamp;
  const isStale = ageMs > STALENESS_THRESHOLD_MS;

  return {
    cached: true,
    timestamp: cache.timestamp,
    stale: isStale,
  };
}
