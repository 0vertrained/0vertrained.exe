import { mergeEntryDay, restoreServerDays, serverDayRecords, settleServerDay } from "./entrySync";
import { readPendingBases, readPendingSaves, writePendingBases, writePendingSaves } from "./pendingSavesStore";

const DEBOUNCE_MS = 700;
const RETRY_MAX_MS = 60_000;

// The entries of `map` for these days (a list, or the keys of a map).
const pickDays = (map, days) => Object.fromEntries((Array.isArray(days) ? days : Object.keys(days || {}))
  .filter(day => Object.hasOwn(map, day)).map(day => [day, map[day]]));

// Journal first, throttle the network second. Keep each day's request in order;
// an acknowledgement belongs to the exact payload and account that sent it.
// An upload may answer { ok, payload } when the server merged another device's
// changes into the day: queue.onMerged(handler) hears (day, sent, merged) so
// the caller can show them.
// Each journaled day is kept with the server copy it was built on
// (entrySync), so a save after a relaunch still merges.
export function createEntrySaveQueue({ upload, notify, online = () => navigator.onLine }) {
  let mergedHandler = null;
  let owner = null;
  let enabled = false;
  let entries = {};
  let bootEdits = null;
  let storageRisk = false;
  let failed = false;
  const timers = new Map();
  const pauses = new Set();
  const attempts = new Map();
  const flights = new Map();

  function status() {
    notify({ owner, pending: entries, uploading: [...flights.values()].some(f => f.owner === owner), storageRisk, failed });
  }

  function suspend() {
    enabled = false;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  function open(nextOwner) {
    suspend();
    if (nextOwner !== owner) {
      owner = nextOwner;
      pauses.clear();
      entries = readPendingSaves(owner);
      failed = false;
      storageRisk = false;
      attempts.clear();
    }
    // The copies an earlier launch's edits were built on, unless this page
    // knows newer ones.
    if (owner) restoreServerDays(owner, pickDays(readPendingBases(owner), entries));
    bootEdits = { ...entries };
    status();
    return entries;
  }

  function write(next) {
    const written = writePendingSaves(owner, next);
    const days = Object.keys(next).filter(day => next[day] != null);
    // A day this page has no copy of keeps the one another window stored.
    const copies = { ...pickDays(readPendingBases(owner), days), ...serverDayRecords(owner, days) };
    // A journal that couldn't be written may hold older edits than the copies.
    writePendingBases(owner, written ? copies : {});
    return written;
  }

  function schedule(day, delay) {
    clearTimeout(timers.get(day));
    timers.delete(day);
    if (!enabled || pauses.size || !online() || !entries[day]) return;
    timers.set(day, setTimeout(() => {
      timers.delete(day);
      send(day);
    }, delay));
  }

  function send(day) {
    const payload = entries[day];
    const sendingOwner = owner;
    const key = owner + "/" + day;
    if (!enabled || pauses.size || !online() || !payload || flights.has(key)) return;
    const promise = Promise.resolve().then(() => upload(day, payload, sendingOwner)).catch(() => ({ error: "Save failed" })).then(result => {
      flights.delete(key);
      if (owner !== sendingOwner) return;
      // The saved copy is now what the journaled day is built on: below, a
      // newer edit is carried onto it, or the acknowledged one leaves.
      if (result?.ok) settleServerDay(owner, day);
      const merged = result?.ok && result.payload && result.payload !== payload ? result.payload : null;
      if (merged && entries[day] && entries[day] !== payload) {
        // A newer edit was built on the day as sent. Carry the other device's
        // changes into it, or its upload would undo them.
        const next = { ...entries, [day]: mergeEntryDay(payload, entries[day], merged) };
        entries = next;
        storageRisk = !write({ ...readPendingSaves(owner), ...next });
      }
      // The launch read still to finish would show the day as it was sent:
      // the server copy is now the merged day, so it shows that instead.
      if (merged && bootEdits) bootEdits[day] = entries[day] && entries[day] !== payload ? entries[day] : merged;
      if (merged) mergedHandler?.(day, payload, merged);
      if (entries[day] === payload) {
        if (result?.ok) {
          // Preserve changes made by another open window while this one uploaded.
          const disk = readPendingSaves(owner);
          const newer = disk[day] && JSON.stringify(disk[day]) !== JSON.stringify(payload) && !storageRisk;
          const next = { ...entries };
          if (newer) next[day] = disk[day];
          else { delete next[day]; delete disk[day]; }
          entries = next;
          storageRisk = !write({ ...disk, ...next });
          attempts.delete(day);
          failed = attempts.size > 0;
        } else {
          const count = (attempts.get(day) || 0) + 1;
          attempts.set(day, count);
          failed = true;
          schedule(day, Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(count - 1, 6)));
        }
      }
      // The debounce may already have expired while its predecessor was in flight.
      if (entries[day] && !timers.has(day)) schedule(day, 0);
      status();
    });
    flights.set(key, { owner, promise });
    status();
  }

  function retry() {
    for (const day of Object.keys(entries)) schedule(day, 0);
  }

  function stage(expectedOwner, days, { requireDurable = false } = {}) {
    if (!owner || owner !== expectedOwner) return false;
    const next = { ...readPendingSaves(owner), ...entries, ...days };
    const written = write(next);
    if (!written && requireDurable) return false;
    entries = next;
    storageRisk = !written;
    if (bootEdits) Object.assign(bootEdits, days);
    for (const day of Object.keys(days)) schedule(day, DEBOUNCE_MS);
    status();
    return written;
  }

  return {
    open, stage, suspend, retry,
    onMerged(handler) {
      mergedHandler = handler;
      return () => { if (mergedHandler === handler) mergedHandler = null; };
    },
    isPaused: () => pauses.size > 0,
    pauseUploads() {
      const token = {};
      pauses.add(token);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      return () => {
        if (pauses.delete(token) && !pauses.size) retry();
      };
    },
    start(expectedOwner) {
      if (!owner || owner !== expectedOwner) return;
      enabled = true;
      retry();
    },
    finishBootRead() {
      const edits = { ...bootEdits, ...entries };
      bootEdits = null;
      return edits;
    },
    // Until the launch read is finished, it decides what the days show.
    awaitsBootRead: () => bootEdits !== null,
    pending: () => entries,
    whenIdle: () => Promise.all([...flights.values()].filter(f => f.owner === owner).map(f => f.promise)),
  };
}
