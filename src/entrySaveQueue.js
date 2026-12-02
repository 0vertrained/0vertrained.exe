import {
  forgetServerDays, mergeEntryDay, rememberServerDays, restoreServerDays, sameValue, serverCopy, serverDayRecords, settleServerDay,
} from "./entrySync";
import { readPendingBases, readPendingSaves, writePendingBases, writePendingSaves } from "./pendingSavesStore";

const DEBOUNCE_MS = 700;
const RETRY_MAX_MS = 60_000;

// The entries of `map` for these days (a list, or the keys of a map).
const pickDays = (map, days) => Object.fromEntries((Array.isArray(days) ? days : Object.keys(days || {}))
  .filter(day => Object.hasOwn(map, day)).map(day => [day, map[day]]));
const omitDay = (map, day) => Object.fromEntries(Object.entries(map).filter(([key]) => key !== day));

// Journal first, throttle the network second. Keep each day's request in order;
// an acknowledgement belongs to the exact payload and account that sent it.
// An upload may answer { ok, payload } when the server merged another device's
// changes into the day: queue.onMerged(handler) hears (day, sent, merged) so
// the caller can show them (sent: the day as this window showed it).
// Each journaled day is kept with the server copy it was built on and its
// sends still waiting for an answer (entrySync), so a save after a relaunch
// still merges and still recognises a send that was saved.
//
// Windows of one browser share the journal and those copies. Each window
// keeps the days it has waiting as it shows them (`entries`); the journal
// holds each day with every window's changes: a window that stages a day
// another window changed since carries its own change onto the journaled
// day. A day uploads under the browser's lock for that account and day,
// reading the journaled day, its copy and its waiting sends inside it and
// storing them again before letting go, so two windows never send a day at
// once and each knows what the other sent. A day another window has saved
// meanwhile isn't sent again. Without Web Locks a day just uploads.
export function createEntrySaveQueue({ upload, notify, online = () => navigator.onLine, locks = () => globalThis.navigator?.locks }) {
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

  // Store the journal with the copies its days were built on. A journal that
  // couldn't be written may hold older edits than the copies: keep none.
  function store(journal, copies) {
    const written = writePendingSaves(owner, journal);
    writePendingBases(owner, written ? pickDays(copies, Object.keys(journal).filter(day => journal[day] != null)) : {});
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

  function backOff(day) {
    const count = (attempts.get(day) || 0) + 1;
    attempts.set(day, count);
    failed = true;
    schedule(day, Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(count - 1, 6)));
  }

  function send(day) {
    const sendingOwner = owner;
    const key = owner + "/" + day;
    if (!enabled || pauses.size || !online() || !entries[day] || flights.has(key)) return;
    const manager = locks();
    const run = () => owner === sendingOwner && enabled && !pauses.size ? uploadDay(day) : undefined;
    const promise = Promise.resolve()
      .then(() => manager?.request ? manager.request(`ovt-entry-upload-${sendingOwner}/${day}`, run) : run())
      .catch(() => {})
      .then(() => {
        flights.delete(key);
        if (owner !== sendingOwner) return;
        // The debounce may already have expired while its predecessor was in flight.
        if (entries[day] && !timers.has(day)) schedule(day, 0);
        status();
      });
    flights.set(key, { owner, promise });
    status();
  }

  // Runs under the day's lock.
  async function uploadDay(day) {
    const view = entries[day];
    if (!view) return;
    const sendingOwner = owner;
    // What is stored is current: another window may have sent or changed the
    // day while this one waited. (When this window's journal writes fail, its
    // own days are all there is.)
    let payload = view;
    if (!storageRisk) {
      const waiting = readPendingSaves(owner)[day];
      if (!waiting) {
        // Another window saved the day, this window's changes with it. Its
        // next edit is built on the day the server took them in from.
        entries = omitDay(entries, day);
        rememberServerDays(owner, { [day]: view });
        attempts.delete(day);
        failed = attempts.size > 0;
        return;
      }
      const stored = readPendingBases(owner)[day];
      if (stored) restoreServerDays(owner, { [day]: stored }, { replace: true });
      else if (!sameValue(waiting, view)) forgetServerDays(owner, [day]);
      payload = waiting;
    }
    const result = await Promise.resolve().then(() => upload(day, payload, sendingOwner)).catch(() => ({ error: "Save failed" }));
    if (owner !== sendingOwner) return;
    if (result?.ok) saved(day, view, payload, result);
    else {
      // Keep this send's record with the day, for whichever window sends it next.
      const journal = readPendingSaves(owner);
      if (!storageRisk && journal[day] && sameValue(journal[day], payload)) {
        const record = serverDayRecords(owner, [day])[day];
        if (record) writePendingBases(owner, pickDays({ ...readPendingBases(owner), [day]: record }, Object.keys(journal)));
      }
      if (entries[day] === view) backOff(day);
    }
  }

  // The server saved `payload` (the journaled day) for this window's `view`.
  function saved(day, view, payload, result) {
    const savedDay = result.payload ?? payload;
    // The copy as saved: a day staged meanwhile was built on `payload`.
    const record = serverDayRecords(owner, [day])[day];
    // This window's day is now built on the saved copy.
    settleServerDay(owner, day);
    const current = entries[day];
    const changed = savedDay !== view && !sameValue(savedDay, view);
    // A newer edit was built on the day as this window showed it. Carry the
    // server's day into it, or its upload would undo the other changes.
    const carried = current === view ? null : changed ? mergeEntryDay(view, current, savedDay) : current;
    const journal = readPendingSaves(owner);
    const copies = readPendingBases(owner);
    if (storageRisk || !journal[day] || sameValue(journal[day], payload) || sameValue(journal[day], current)) {
      // Nothing another window staged is waiting: the journal holds this
      // window's newer edit, on the saved copy, or nothing.
      if (carried) {
        journal[day] = carried;
        copies[day] = serverDayRecords(owner, [day])[day];
      } else {
        delete journal[day];
        delete copies[day];
      }
    } else if (record) {
      // Changes staged meanwhile (another window's, or this one's carried onto
      // them) were built on the day as sent: carry them onto the saved copy.
      copies[day] = record;
    }
    entries = carried ? { ...entries, [day]: carried } : omitDay(entries, day);
    storageRisk = !store(journal, copies);
    attempts.delete(day);
    failed = attempts.size > 0;
    if (changed) {
      // The launch read still to finish would show the day as it was: the
      // server copy is now the saved day, so it shows that instead.
      if (bootEdits) bootEdits[day] = carried ?? savedDay;
      mergedHandler?.(day, view, savedDay);
    }
  }

  function retry() {
    for (const day of Object.keys(entries)) schedule(day, 0);
  }

  function stage(expectedOwner, days, { requireDurable = false } = {}) {
    if (!owner || owner !== expectedOwner) return false;
    // Other windows' days stay as stored; they aren't this window's to send.
    const journal = readPendingSaves(owner);
    const copies = readPendingBases(owner);
    for (const [day, edit] of Object.entries(days)) {
      const view = entries[day];
      const waiting = journal[day];
      if (waiting && !storageRisk && !(view && sameValue(waiting, view))) {
        // Another window changed this day and its edit waits: carry this
        // window's change onto it. The journaled day stays built on its copy.
        // (While this window's writes fail, what is stored may be its own
        // older edit: its days are all there is.)
        journal[day] = mergeEntryDay(view ?? serverCopy(owner, day)?.payload ?? null, edit, waiting);
        continue;
      }
      if (!waiting && view && !storageRisk) {
        // Another window saved this window's waiting day: the server took it
        // in, so this edit is built on that day.
        rememberServerDays(owner, { [day]: view });
      }
      journal[day] = edit;
      if (!waiting) {
        const record = serverDayRecords(owner, [day])[day];
        if (record) copies[day] = record;
        else delete copies[day];
      }
    }
    const written = store(journal, copies);
    if (!written && requireDurable) return false;
    entries = { ...entries, ...days };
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
