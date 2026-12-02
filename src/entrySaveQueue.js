import {
  forgetServerDays, mergeEntryDay, rememberServerDays, restoreServerDays, sameValue, serverDayRecords, settleServerDay,
} from "./entrySync";
import {
  noteSendingEdit, pendingCopy as copyOf, pendingEdits as pairsOf, readPendingBases, readPendingSaves, setPendingEdits as setPairs,
  writePendingBases, writePendingSaves,
} from "./pendingSavesStore";

const DEBOUNCE_MS = 700;
const RETRY_MAX_MS = 60_000;

// The entries of `map` for these days (a list, or the keys of a map).
const pickDays = (map, days) => Object.fromEntries((Array.isArray(days) ? days : Object.keys(days || {}))
  .filter(day => Object.hasOwn(map, day)).map(day => [day, map[day]]));
const omitDay = (map, day) => Object.fromEntries(Object.entries(map).filter(([key]) => key !== day));

// An id for each waiting edit of a day (pendingSavesStore keeps a day's
// edits: usually one, more when windows of one browser each waited on their
// own view of the day).
let pairs = 0;
const pairId = () => `${Date.now().toString(36)}-${(++pairs).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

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
// keeps the days it has waiting as it shows them (`entries`). A day uploads
// under the browser's lock for that account and day: inside it the window
// reads the day's waiting edits, their copies and their waiting sends from
// storage, saves them oldest first (another window's too: they come before
// its own) and stores what is left before letting go. So two windows never
// send a day at once, each knows what the other sent, and a day another
// window saved isn't sent again. Without Web Locks a day just uploads.
export function createEntrySaveQueue({ upload, notify, online = () => navigator.onLine, locks = () => globalThis.navigator?.locks }) {
  let mergedHandler = null;
  let owner = null;
  let enabled = false;
  let entries = {};
  // day → id of the stored edit this window's waiting day is.
  let mine = new Map();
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

  function forget(day) {
    entries = omitDay(entries, day);
    mine.delete(day);
  }

  function open(nextOwner) {
    suspend();
    if (nextOwner !== owner) {
      owner = nextOwner;
      pauses.clear();
      entries = readPendingSaves(owner);
      const journal = readPendingSaves(owner);
      const bases = readPendingBases(owner);
      mine = new Map(Object.keys(entries).map(day => [day, pairsOf(journal, bases, day).at(-1)?.id]));
      failed = false;
      storageRisk = false;
      attempts.clear();
    }
    // The copies an earlier launch's edits were built on, unless this page
    // knows newer ones.
    if (owner) {
      const bases = pickDays(readPendingBases(owner), entries);
      restoreServerDays(owner, Object.fromEntries(Object.entries(bases).map(([day, record]) => [day, copyOf(record)]).filter(([, copy]) => copy)));
    }
    bootEdits = { ...entries };
    status();
    return entries;
  }

  // Store the journal with the copies its days were built on. A journal that
  // couldn't be written may hold older edits than the copies: keep none.
  function store(journal, bases) {
    const written = writePendingSaves(owner, journal);
    writePendingBases(owner, written ? pickDays(bases, Object.keys(journal).filter(day => journal[day] != null)) : {});
    return written;
  }

  // Change one day's waiting edits as stored now.
  function updatePairs(day, change) {
    const journal = readPendingSaves(owner);
    const bases = readPendingBases(owner);
    const list = pairsOf(journal, bases, day);
    if (change(list) === false) return !storageRisk;
    setPairs(journal, bases, day, list);
    return store(journal, bases);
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

  function settled(day) {
    attempts.delete(day);
    failed = attempts.size > 0;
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

  // A save notes its sends with the copy of the edit it sends (pair).
  const attempt = (day, payload, sendingOwner, pair) => {
    noteSendingEdit(sendingOwner, day, pair?.id ?? null);
    return Promise.resolve().then(() => upload(day, payload, sendingOwner)).catch(() => ({ error: "Save failed" }))
      .finally(() => noteSendingEdit(sendingOwner, day, null));
  };

  // Whether `edit` (stored) is this window's waiting day as it shows it.
  const isMine = (day, edit, view) => edit.id === mine.get(day) && sameValue(edit.payload, view);

  // Runs under the day's lock.
  async function uploadDay(day) {
    const view = entries[day];
    if (!view) return;
    const sendingOwner = owner;
    if (storageRisk) {
      // This window's journal writes fail: its own days are all there is.
      const result = await attempt(day, view, sendingOwner);
      if (owner !== sendingOwner) return;
      if (result?.ok) savedOwn(day, view, result, null);
      else if (entries[day] === view) backOff(day);
      return;
    }
    // This page's copy of the day, for what it shows: saving another window's
    // edit doesn't change it.
    const shownCopy = serverDayRecords(owner, [day])[day] ?? null;
    const keepShownCopy = () => {
      if (shownCopy) restoreServerDays(owner, { [day]: shownCopy }, { replace: true });
      else forgetServerDays(owner, [day]);
    };
    let waiting = pairsOf(readPendingSaves(owner), readPendingBases(owner), day);
    if (!waiting.some(edit => isMine(day, edit, view))) {
      // Another window saved this window's edit of the day, or carried it in
      // its own. Its next edit is built on the day the server takes it in from.
      forget(day);
      rememberServerDays(owner, { [day]: view });
      settled(day);
      return;
    }
    while (waiting.length) {
      const pair = waiting[0];
      const own = isMine(day, pair, view);
      if (pair.copy) restoreServerDays(owner, { [day]: pair.copy }, { replace: true });
      else forgetServerDays(owner, [day]);
      // Each change to the copy (a send noted, an answer settled) is stored
      // with this edit before anything goes out.
      const result = await attempt(day, pair.payload, sendingOwner, pair);
      if (owner !== sendingOwner) return;
      if (!result?.ok) {
        if (!own) keepShownCopy();
        if (entries[day] === view) backOff(day);
        return;
      }
      if (own) {
        savedOwn(day, view, result, pair);
        return;
      }
      // Another window's earlier edit is saved. Its window, if still open,
      // finds it gone and builds on the day it showed.
      const sent = serverDayRecords(owner, [day])[day];
      storageRisk = !updatePairs(day, list => {
        const index = list.findIndex(each => each.id === pair.id);
        if (index < 0) return false;
        if (sameValue(list[index].payload, pair.payload)) list.splice(index, 1);
        else list[index].copy = sent;
      });
      keepShownCopy();
      waiting = pairsOf(readPendingSaves(owner), readPendingBases(owner), day);
    }
  }

  // The server saved this window's edit `view` (stored as `pair`, or null
  // while this window's writes fail).
  function savedOwn(day, view, result, pair) {
    const savedDay = result.payload ?? view;
    // The copy as saved: an edit staged on `view` meanwhile is built on it.
    const sent = serverDayRecords(owner, [day])[day];
    // This window's day is now built on the saved copy.
    settleServerDay(owner, day);
    const current = entries[day];
    const changed = savedDay !== view && !sameValue(savedDay, view);
    // A newer edit was built on the day as this window showed it. Carry the
    // server's day into it, or its upload would undo the other changes.
    const carry = () => changed ? mergeEntryDay(view, current, savedDay) : current;
    let carried = null;
    if (pair) {
      storageRisk = !updatePairs(day, list => {
        const index = list.findIndex(each => each.id === pair.id);
        if (index < 0) return false;
        const stored = list[index];
        if (sameValue(stored.payload, view)) list.splice(index, 1);
        else if (current !== view && isMine(day, stored, current)) {
          carried = carry();
          stored.payload = carried;
          stored.copy = serverDayRecords(owner, [day])[day];
        } else stored.copy = sent;
      });
    } else {
      if (current !== view) carried = carry();
      const journal = readPendingSaves(owner);
      const bases = readPendingBases(owner);
      if (carried) {
        journal[day] = carried;
        bases[day] = serverDayRecords(owner, [day])[day];
      } else {
        delete journal[day];
        delete bases[day];
      }
      storageRisk = !store(journal, bases);
    }
    settled(day);
    if (current !== view && !carried) {
      // This window's newer edit waits as an edit of its own, after one
      // another window staged: its save shows the server's day.
      return;
    }
    if (carried) entries = { ...entries, [day]: carried };
    else forget(day);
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
    const bases = readPendingBases(owner);
    const ids = new Map();
    for (const [day, edit] of Object.entries(days)) {
      const view = entries[day];
      const list = pairsOf(journal, bases, day);
      const newest = list[list.length - 1];
      if (newest && view && (storageRisk || isMine(day, newest, view))) {
        // This window's waiting edit, built on the same copy.
        newest.payload = edit;
        ids.set(day, newest.id);
      } else {
        // This window's waiting edit waits before another window's, or was
        // saved: it reaches the server first, so this edit is built on the
        // day as this window shows it. (This page's copy may be in use by a
        // save of the day under way: it stays as it is.)
        const copy = view ? { payload: view, version: undefined } : serverDayRecords(owner, [day])[day] ?? null;
        const id = pairId();
        list.push({ id, payload: edit, copy });
        ids.set(day, id);
      }
      setPairs(journal, bases, day, list);
    }
    const written = store(journal, bases);
    if (!written && requireDurable) return false;
    entries = { ...entries, ...days };
    for (const [day, id] of ids) mine.set(day, id);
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
