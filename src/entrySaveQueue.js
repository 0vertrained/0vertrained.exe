import {
  forgetServerDays, mergeEntryDay, rememberServerDays, restoreServerDays, sameValue, serverDayRecords, settleServerDay,
} from "./entrySync";
import {
  NO_ID, newEditId as pairId, noteSendingEdit, pendingCopy as copyOf, pendingEdits as pairsOf, readPendingBases, readPendingEdits,
  readPendingSaves, setPendingEdits as setPairs, writePendingEdits,
} from "./pendingSavesStore";

const DEBOUNCE_MS = 700;
const RETRY_MAX_MS = 60_000;
// Refusals of a lock that may pass (a document not fully active, an aborted
// request): the day backs off and asks again.
const PASSING_REFUSALS = ["InvalidStateError", "AbortError"];
// What a send of an edit that isn't stored is noted with: no stored edit has
// this id, so its sends are noted with none.
const UNSTORED = "unstored";

// The entries of `map` for these days (a list, or the keys of a map).
const pickDays = (map, days) => Object.fromEntries((Array.isArray(days) ? days : Object.keys(days || {}))
  .filter(day => Object.hasOwn(map, day)).map(day => [day, map[day]]));
const omitDay = (map, day) => Object.fromEntries(Object.entries(map).filter(([key]) => key !== day));

// Each waiting edit of a day has an id (pendingSavesStore keeps a day's
// edits: usually one, more when windows of one browser each waited on their
// own view of the day).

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
// window saved isn't sent again. Without Web Locks (or when the browser
// refuses them) a day just uploads.
export function createEntrySaveQueue({ upload, notify, online = () => navigator.onLine, locks = () => globalThis.navigator?.locks }) {
  let mergedHandler = null;
  let owner = null;
  let enabled = false;
  let entries = {};
  // day → id of the stored edit this window's waiting day is.
  let mine = new Map();
  // day → the copy this window's waiting day is built on, for each day whose
  // edit couldn't be stored as this window shows it (null: this page's copy).
  // What is stored of the day, this window's edit as last stored among it,
  // is saved first.
  const unstored = new Map();
  // day → this page's copy of the day while a save of another window's edit
  // of it is under way: the page's copy is that edit's until it is answered.
  const lent = new Map();
  // The days (account/day) whose unstored edit is being sent. An edit this
  // window stores meanwhile is built on it, on this page's copy: that send's
  // notes (the send itself, a conflict's answer) are stored with it, or its
  // save would not know the send was saved when the answer is lost.
  const sendingUnstored = new Set();
  let bootEdits = null;
  let failed = false;
  const timers = new Map();
  const pauses = new Set();
  const attempts = new Map();
  const resends = new Map();
  const flights = new Map();
  // The browser refused this page its locks: days upload without them, as
  // where there are none.
  let locksRefused = false;

  // unstored: the days whose edit only this window holds. The caller keeps
  // them out of anything other windows read as the server's days (the
  // shared cache); each is reported before anything shows it.
  function status() {
    notify({ owner, pending: entries, uploading: [...flights.values()].some(f => f.owner === owner), storageRisk: unstored.size > 0, unstored: [...unstored.keys()], failed });
  }

  function suspend() {
    enabled = false;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  function forget(day) {
    entries = omitDay(entries, day);
    mine.delete(day);
    unstored.delete(day);
  }

  function open(nextOwner) {
    suspend();
    if (nextOwner !== owner) {
      owner = nextOwner;
      pauses.clear();
      entries = readPendingSaves(owner);
      const stored = readPendingEdits(owner);
      mine = new Map(Object.keys(entries).map(day => [day, pairsOf(stored, day).at(-1)?.id]));
      failed = false;
      unstored.clear();
      lent.clear();
      attempts.clear();
      resends.clear();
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

  // Change one day's waiting edits as stored now. Whether they are stored
  // as changed (so they are when nothing changes).
  function updatePairs(day, change) {
    const stored = readPendingEdits(owner);
    const list = pairsOf(stored, day);
    if (change(list) === false) return true;
    setPairs(stored, day, list);
    return writePendingEdits(owner, stored);
  }

  // The stored edit `pair` as it is sent: under an id of its own, stored
  // before it goes out. One read without one ("journaled") is given one
  // here, or another window storing an edit after it would give it one
  // while it is sent, and this window, knowing it as "journaled", wouldn't
  // find it once saved: it would stay, to be sent again. (When even its id
  // can't be stored, it is sent as it is.)
  function named(day, pair) {
    if (pair.id !== NO_ID) return pair;
    const id = pairId();
    updatePairs(day, list => {
      const edit = list.find(each => each.id === NO_ID && sameValue(each.payload, pair.payload));
      if (!edit) return false;
      edit.id = id;
    });
    return pairsOf(readPendingEdits(owner), day).some(each => each.id === id) ? { ...pair, id } : pair;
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
    resends.delete(day);
    failed = attempts.size > 0;
  }

  // The debounce may already have expired while its predecessor was in
  // flight: send the day again at once. More than twice since its last edit
  // or answer, it backs off instead, so nothing that leaves a day waiting
  // can make it spin.
  function resend(day) {
    if (!enabled || pauses.size || !online()) return;
    const count = (resends.get(day) || 0) + 1;
    resends.set(day, count);
    if (count > 2) backOff(day);
    else schedule(day, 0);
  }

  function send(day) {
    const sendingOwner = owner;
    const key = owner + "/" + day;
    if (!enabled || pauses.size || !online() || !entries[day] || flights.has(key)) return;
    const manager = locksRefused ? null : locks();
    let started = false;
    const run = () => {
      started = true;
      return owner === sendingOwner && enabled && !pauses.size ? uploadDay(day) : undefined;
    };
    const promise = Promise.resolve()
      .then(() => manager?.request ? manager.request(`ovt-entry-upload-${sendingOwner}/${day}`, run) : run())
      .catch(error => {
        // Refused before the upload ran: for this page for good (site data
        // blocked for the origin, which blocks storage too, so no other
        // window shares its journal), unless it may pass. A run that started
        // is never sent again outside the lock.
        if (started || !manager?.request || PASSING_REFUSALS.includes(error?.name)) throw error;
        locksRefused = true;
        return run();
      })
      .then(() => true, () => false)
      .then(ran => {
        flights.delete(key);
        if (owner !== sendingOwner) return;
        if (!ran) {
          if (entries[day]) backOff(day);
        } else if (entries[day] && !timers.has(day)) resend(day);
        status();
      });
    flights.set(key, { owner, promise });
    status();
  }

  // A save notes its sends with the copy of the stored edit it sends (by id).
  const attempt = (day, payload, sendingOwner, id) => {
    noteSendingEdit(sendingOwner, day, id);
    return Promise.resolve().then(() => upload(day, payload, sendingOwner)).catch(() => ({ error: "Save failed" }))
      .finally(() => noteSendingEdit(sendingOwner, day, null));
  };

  // Whether `edit`, one of the day's stored edits (`list`), is this window's
  // waiting day as it shows it: the edit with this window's id, or, when no
  // stored edit has it (its id couldn't be stored, or was given when the
  // edit had none), the edit with the same content.
  const isMine = (day, edit, view, list) => sameValue(edit.payload, view) &&
    (edit.id === mine.get(day) || !list.some(each => each.id === mine.get(day)));

  // Runs under the day's lock.
  async function uploadDay(day) {
    const view = entries[day];
    if (!view) return;
    const sendingOwner = owner;
    // This page's copy of the day, for what it shows: saving another window's
    // edit doesn't change it.
    const shownCopy = serverDayRecords(owner, [day])[day] ?? null;
    const keepShownCopy = () => {
      lent.delete(day);
      if (shownCopy) restoreServerDays(owner, { [day]: shownCopy }, { replace: true });
      else forgetServerDays(owner, [day]);
    };
    // This window's day isn't stored as it shows it: every edit stored of
    // the day is saved first (this window's as last stored among them, if
    // any), then this window's day from memory.
    const notStored = unstored.has(day);
    // The edits saved here: one that a failed write left stored isn't sent
    // again.
    const saved = [];
    const read = () => pairsOf(readPendingEdits(owner), day)
      .filter(edit => !saved.some(each => each.id === edit.id && sameValue(each.payload, edit.payload)));
    let waiting = read();
    if (!notStored && !waiting.some(edit => isMine(day, edit, view, waiting))) {
      // Another window saved this window's edit of the day, or carried it in
      // its own. Its next edit is built on the day the server takes it in from.
      forget(day);
      rememberServerDays(owner, { [day]: view });
      settled(day);
      return;
    }
    for (;;) {
      // A newer edit this window stored meanwhile is built on this one: it
      // isn't sent before it.
      const next = notStored ? waiting.find(edit => edit.id !== mine.get(day)) : waiting[0];
      if (!next) break;
      const own = !notStored && isMine(day, next, view, waiting);
      const pair = named(day, next);
      if (own) mine.set(day, pair.id);
      if (!own) lent.set(day, shownCopy);
      if (pair.copy) restoreServerDays(owner, { [day]: pair.copy }, { replace: true });
      else forgetServerDays(owner, [day]);
      // Each change to the copy (a send noted, an answer settled) is stored
      // with this edit before anything goes out.
      const result = await attempt(day, pair.payload, sendingOwner, pair.id);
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
      saved.push(pair);
      updatePairs(day, list => {
        const index = list.findIndex(each => each.id === pair.id);
        if (index < 0) return false;
        if (sameValue(list[index].payload, pair.payload)) list.splice(index, 1);
        else list[index].copy = sent;
      });
      keepShownCopy();
      waiting = read();
    }
    // This window's edit wasn't among them as this run began with it (it
    // changed meanwhile, or another window took it), or this window stored
    // a newer edit built on its unstored one: the next run sends what's left.
    if (!notStored || !unstored.has(day)) return;
    const base = unstored.get(day);
    if (base) {
      // Built on its edit as last stored, saved by now: from here on that is
      // the copy it is built on.
      restoreServerDays(owner, { [day]: base }, { replace: true });
      unstored.set(day, null);
    }
    sendingUnstored.add(sendingOwner + "/" + day);
    const result = await attempt(day, view, sendingOwner, UNSTORED);
    sendingUnstored.delete(sendingOwner + "/" + day);
    if (owner !== sendingOwner) return;
    if (result?.ok) savedOwn(day, view, result, null);
    else if (entries[day] === view) backOff(day);
  }

  // The server saved this window's edit `view` (stored as `pair`, or null:
  // not stored).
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
    let stored = true;
    if (pair) {
      stored = updatePairs(day, list => {
        const index = list.findIndex(each => each.id === pair.id);
        if (index < 0) return false;
        const edit = list[index];
        if (sameValue(edit.payload, view)) list.splice(index, 1);
        else if (current !== view && isMine(day, edit, current, list)) {
          carried = carry();
          edit.payload = carried;
          edit.copy = serverDayRecords(owner, [day])[day];
        } else edit.copy = sent;
      });
    } else if (current !== view) {
      // Nothing stored is this edit; a newer one is carried, and so is the
      // one this window stored meanwhile, if it did (built on this one).
      carried = carry();
      if (!unstored.has(day)) {
        stored = updatePairs(day, list => {
          const edit = list.find(each => each.id === mine.get(day) && sameValue(each.payload, current));
          if (!edit) return false;
          edit.payload = carried;
          edit.copy = serverDayRecords(owner, [day])[day];
        });
      }
    }
    const carriedUnstored = carried && !stored;
    if (carriedUnstored) {
      // The carried edit couldn't be stored: the one it was carried from is
      // saved first, and it is built on that.
      unstored.set(day, { payload: carried, version: undefined });
      mine.delete(day);
    }
    settled(day);
    if (current !== view && !carried) {
      // This window's newer edit waits as an edit of its own, after one
      // another window staged: its save shows the server's day.
      return;
    }
    if (carried) entries = { ...entries, [day]: carried };
    else forget(day);
    // Reported before the merged day is shown.
    if (carriedUnstored) status();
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
    const stored = readPendingEdits(owner);
    const ids = new Map();
    for (const [day, edit] of Object.entries(days)) {
      const view = entries[day];
      const list = pairsOf(stored, day);
      const newest = list[list.length - 1];
      if (!unstored.has(day) && newest && view && isMine(day, newest, view, list)) {
        // This window's waiting edit, built on the same copy.
        newest.payload = edit;
        ids.set(day, newest.id);
      } else {
        // This window's waiting edit waits before another window's, or was
        // saved: it reaches the server first, so this edit is built on the
        // day as this window shows it. One that couldn't be stored is built
        // on what it was. (This page's copy may be in use by a save of the
        // day under way: it stays as it is. While that save sends another
        // window's edit, the page's copy is that edit's: the day this window
        // shows is built on the copy the page lent.)
        const base = unstored.has(day) ? unstored.get(day) : view && { payload: view, version: undefined };
        const id = pairId();
        const pageCopy = lent.has(day) ? lent.get(day) : serverDayRecords(owner, [day])[day] ?? null;
        list.push({ id, payload: edit, copy: base ?? pageCopy });
        ids.set(day, id);
      }
      setPairs(stored, day, list);
    }
    const written = writePendingEdits(owner, stored);
    if (!written && requireDurable) return false;
    for (const [day, id] of ids) {
      if (written) {
        // Built on this window's unstored edit as it is sent: the send's
        // notes are stored with this edit from now on.
        if (sendingUnstored.has(owner + "/" + day) && unstored.get(day) === null) noteSendingEdit(owner, day, id);
        mine.set(day, id);
        unstored.delete(day);
      } else if (!unstored.has(day)) {
        // What is stored of the day (this window's edit as it showed it, if
        // it was stored) is saved first; this edit is built on it.
        unstored.set(day, entries[day] ? { payload: entries[day], version: undefined } : null);
        mine.delete(day);
      }
    }
    entries = { ...entries, ...days };
    if (bootEdits) Object.assign(bootEdits, days);
    for (const day of Object.keys(days)) {
      resends.delete(day);
      schedule(day, DEBOUNCE_MS);
    }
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
