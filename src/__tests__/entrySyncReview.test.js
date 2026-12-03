// @vitest-environment jsdom
// Two devices on one day, through the real save queue, saveEntry and
// entrySync against an in-memory server that answers like migration_v42's
// ovt_save_entry. Each case once lost or duplicated another device's work.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: new Map(), receipts: new Set(), seq: 10, rpcMissing: false, loseAnswers: 0, loseConflicts: 0, failSends: 0, holdSends: 0, held: [], beforeRpc: null, afterRpc: null, rowReadDelay: 0, afterRowRead: null, afterReceiptRead: null, afterConflictRowRead: null, receiptReads: [], rpcCalls: [], upserts: [], offline: false }));

// The server as migration_v42 answers: ovt_save_entry and its save receipts.
vi.mock("../supabaseClient", () => {
  // supabase-js answers a request that never got an answer with an error.
  const unreachable = async () => ({ data: null, error: { message: "Failed to fetch" } });
  const receipted = (date, id) => db.receipts.has(date + "/" + id);
  function query(table) {
    const q = { filters: {} };
    q.select = columns => { q.columns = columns; return q; };
    q.eq = (key, value) => { q.filters[key] = value; return q; };
    q.gte = (key, value) => { q.filters.gte = value; return q; };
    q.lt = (key, value) => { q.filters.lt = value; return q; };
    q.in = (key, values) => { q.filters.in = values; return q; };
    q.limit = count => { q.filters.limit = count; return q; };
    q.order = () => q;
    q.range = () => q.then(result => result);
    q.maybeSingle = async () => {
      // Postgres may run a read sent at the same time as this one first.
      if (db.rowReadDelay) await new Promise(resolve => setTimeout(resolve, db.rowReadDelay));
      if (db.offline) return { data: null, error: { message: "Failed to fetch" } };
      const row = db.rows.get(q.filters.entry_date);
      if (db.afterRowRead) { const hook = db.afterRowRead; db.afterRowRead = null; hook(); }
      return { data: row ? { payload: row.payload, updated_at: row.updated_at } : null, error: null };
    };
    q.upsert = async (row) => {
      if (db.offline) return unreachable();
      db.upserts.push(row);
      db.rows.set(row.entry_date, { payload: row.payload, updated_at: "v" + ++db.seq });
      return { error: null };
    };
    q.then = (resolve, reject) => {
      if (db.offline) return Promise.resolve({ data: null, error: { message: "Failed to fetch" } }).then(resolve, reject);
      if (table === "entry_save_receipts") {
        if (db.rpcMissing) return Promise.resolve({ data: null, error: { code: "PGRST205", message: "Could not find the table" } }).then(resolve, reject);
        db.receiptReads.push(q.filters.limit === 0 ? [] : q.filters.in || []);
        const ids = q.filters.limit === 0 ? [] : (q.filters.in || []).filter(id => receipted(q.filters.entry_date, id));
        if (db.afterReceiptRead) { const hook = db.afterReceiptRead; db.afterReceiptRead = null; hook(); }
        return Promise.resolve({ data: ids.map(save_id => ({ save_id })), error: null }).then(resolve, reject);
      }
      return Promise.resolve({
        data: [...db.rows].filter(([date]) => (!q.filters.gte || date >= q.filters.gte) && (!q.filters.lt || date < q.filters.lt))
          .map(([entry_date, row]) => ({ entry_date, payload: row.payload, updated_at: row.updated_at })),
        error: null,
      }).then(resolve, reject);
    };
    return q;
  }
  // ovt_save_entry as migration_v42 runs it.
  function serve(args) {
    const date = args.p_entry_date;
    const row = db.rows.get(date);
    const retry = args.p_save != null && receipted(date, args.p_save);
    const current = !retry && (args.p_expected_updated_at === null ? !row : row?.updated_at === args.p_expected_updated_at);
    if (!current) {
      // Its row read and its receipts read are two statements.
      if (db.afterConflictRowRead) { const hook = db.afterConflictRowRead; db.afterConflictRowRead = null; hook(); }
      const asked = [...(args.p_pending || []).slice(0, 64), ...(args.p_save == null ? [] : [args.p_save])];
      return { data: { saved: false, conflict: true, payload: row?.payload ?? null, updated_at: row?.updated_at ?? null, saved_ids: [...new Set(asked.filter(id => receipted(date, id)))] }, error: null };
    }
    const updated_at = "v" + ++db.seq;
    db.rows.set(date, { payload: args.p_payload, updated_at });
    if (args.p_save != null) db.receipts.add(date + "/" + args.p_save);
    return { data: { saved: true, updated_at }, error: null };
  }
  return {
    supabase: {
      from: table => query(table),
      auth: { getUser: async () => ({ data: { user: { id: "alice" } } }) },
      rpc: async (name, args) => {
        if (db.offline) return unreachable();
        // The send never reaches the server.
        if (db.failSends > 0) { db.failSends -= 1; return unreachable(); }
        if (db.beforeRpc) { const hook = db.beforeRpc; db.beforeRpc = null; hook(); }
        db.rpcCalls.push(args);
        if (db.rpcMissing) return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
        // The send reaches the server and waits there (behind the row's lock,
        // say) until the test lets it run; the device never hears back.
        if (db.holdSends > 0) {
          db.holdSends -= 1;
          db.held.push(() => serve(args));
          return unreachable();
        }
        const answer = serve(args);
        if (db.afterRpc) { const hook = db.afterRpc; db.afterRpc = null; hook(); }
        if (answer.data.conflict && db.loseConflicts > 0) { db.loseConflicts -= 1; return unreachable(); }
        // Saved, but the answer never reaches the device.
        if (answer.data.saved && db.loseAnswers > 0) { db.loseAnswers -= 1; return unreachable(); }
        return answer;
      },
    },
  };
});

import { defaultDay } from "../constants";
import { entriesWindowCutoff, loadRecentEntries, loadRecentEntryRows, saveEntry, setCachedUserId } from "../data";
import { hydrateEntryDays } from "../entryBackup";
import { createEntrySaveQueue } from "../entrySaveQueue";
import {
  adoptServerRows, forgetOtherAccounts, forgetServerDays, mergeEntryDay, omitDays, rememberEmptyDay, rememberLaunchRead,
  rememberServerDays, serverClock, serverCopy, waitingSends,
} from "../entrySync";
import { addFoodToDay, foodsTotal, makeFoodItem, removeFoodFromDay } from "../foodLog";
import { readPendingBases, readPendingSaves } from "../pendingSavesStore";

const OWNER = "alice";
const D = entriesWindowCutoff(0);
const food = (id, calories) => makeFoodItem({ name: id, calories, protein: 10 }, { id, at: "2026-12-01T08:00:00Z" });
const withFood = (day, item) => ({ ...day, nutrition: addFoodToDay(day.nutrition, item) });
const withoutFood = (day, id) => ({ ...day, nutrition: removeFoodFromDay(day.nutrition, id) });
const withWater = (day, ounces) => ({ ...day, nutrition: { ...day.nutrition, water: String(Number(day.nutrition.water || 0) + ounces) } });
const withNotes = (day, notes) => ({ ...day, workout: { ...day.workout, notes } });
const ids = day => day.nutrition.meals.map(item => item.id);
const consistent = day => expect(Number(day.nutrition.calories || 0)).toBe(foodsTotal(day.nutrition.meals).calories);
const serverDay = () => db.rows.get(D)?.payload;
// The sends held at the server go through, in the order they came.
const commitHeld = () => { while (db.held.length) db.held.shift()(); };
const settle = async (queue, ms = 800) => {
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(ms);
    await queue.whenIdle();
  }
};

// One device as App.jsx drives it: the queue, the shown days, and the
// merged days a save hands back.
function device() {
  const shown = { current: {} };
  const setShown = value => { shown.current = typeof value === "function" ? value(shown.current) : value; };
  const queue = createEntrySaveQueue({ upload: saveEntry, notify: () => {}, online: () => !db.offline });
  queue.onMerged((day, sent, merged) => setShown(prev => ({ ...prev, [day]: prev[day] ? mergeEntryDay(sent, prev[day], merged) : merged })));
  return {
    queue, shown,
    // The boot effect up to the cache paint.
    open(cache = {}) {
      const pending = queue.open(OWNER);
      forgetOtherAccounts(OWNER);
      forgetServerDays(OWNER, Object.keys(pending).filter(date => !serverCopy(OWNER, date)));
      setShown(hydrateEntryDays({ ...cache, ...pending }));
      rememberServerDays(OWNER, omitDays(cache, pending));
      return pending;
    },
    // updateEntryAtDate.
    edit(date, change) {
      if (!shown.current[date]) rememberEmptyDay(OWNER, date);
      const next = change(shown.current[date] || defaultDay());
      queue.stage(OWNER, { [date]: next });
      setShown(prev => ({ ...prev, [date]: next }));
    },
    // The launch read finishing (recent: what it read, or nothing when it failed).
    async bootRead(cache = {}, read = loadRecentEntries) {
      const track = {};
      const recent = await read(180, track);
      const bootEdits = queue.finishBootRead();
      setShown(hydrateEntryDays({ ...cache, ...recent, ...bootEdits }));
      rememberLaunchRead(OWNER, { cached: cache, recent, versions: track.versions, edits: bootEdits });
    },
    // Back to the app.
    async refresh() {
      if (queue.awaitsBootRead()) return;
      const since = serverClock();
      const { rows } = await loadRecentEntryRows(OWNER);
      const updates = adoptServerRows(OWNER, shown.current, rows, { pending: queue.pending(), since });
      setShown(prev => ({ ...prev, ...updates }));
    },
  };
}

// A relaunch: this page's memory is gone, storage stays.
const relaunch = () => forgetOtherAccounts(null);

beforeEach(() => {
  Object.assign(db, { rows: new Map(), receipts: new Set(), seq: 10, rpcMissing: false, loseAnswers: 0, loseConflicts: 0, failSends: 0, holdSends: 0, held: [], beforeRpc: null, afterRpc: null, rowReadDelay: 0, afterRowRead: null, afterReceiptRead: null, afterConflictRowRead: null, receiptReads: [], rpcCalls: [], upserts: [], offline: false });
  localStorage.clear();
  setCachedUserId(OWNER);
  forgetOtherAccounts(null);
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("an upload that merges before the launch read finishes (F1)", () => {
  it("shows the merged day, so the next edit keeps the other device's food", async () => {
    const oats = food("oats", 300);
    const eggs = food("eggs", 200);
    const cached = withFood(defaultDay(), oats);
    db.rows.set(D, { payload: withFood(cached, eggs), updated_at: "v2" });
    const cache = { [D]: cached };
    // Offline start: a set logged on the cached day.
    db.offline = true;
    const phone = device();
    phone.open(cache);
    phone.queue.start(OWNER);
    phone.edit(D, day => withNotes(day, "set 1"));
    // Back online, the boot effect runs again; the upload finishes first.
    db.offline = false;
    phone.open(cache);
    phone.queue.start(OWNER);
    await settle(phone.queue);
    expect(ids(serverDay())).toEqual(["oats", "eggs"]);
    await phone.bootRead(cache);
    expect(ids(phone.shown.current[D])).toEqual(["oats", "eggs"]);
    await phone.refresh();
    phone.edit(D, day => withNotes(day, "set 2"));
    await settle(phone.queue);
    expect(serverDay().workout.notes).toBe("set 2");
    expect(ids(serverDay())).toEqual(["oats", "eggs"]);
    consistent(serverDay());
  });
});

describe("a save whose answer was lost (F3)", () => {
  const breakfast = food("oats", 300);
  const lunch = food("rice", 600);

  it("recognises its own merged day on the retry instead of adding its change again", async () => {
    const base = defaultDay();
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.rows.set(D, { payload: withWater(withFood(base, breakfast), 8), updated_at: "v2" });
    const local = withWater(withFood(base, lunch), 16);
    db.loseAnswers = 1;
    expect(await saveEntry(D, local, OWNER)).toEqual({ error: "Failed to fetch" });
    expect(serverDay().nutrition).toMatchObject({ calories: "900", water: "24" });
    const writes = db.rpcCalls.length;
    const retried = await saveEntry(D, local, OWNER);
    expect(retried.ok).toBe(true);
    expect(retried.payload.nutrition).toMatchObject({ calories: "900", water: "24" });
    expect(db.rpcCalls.length - writes).toBe(1);
    expect(serverDay().nutrition).toMatchObject({ calories: "900", water: "24" });
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
  });

  it("carries an edit made after the lost save onto the saved day", async () => {
    const base = defaultDay();
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    const first = withWater(base, 8);
    db.loseAnswers = 1;
    expect((await saveEntry(D, first, OWNER)).error).toBeTruthy();
    const second = withWater(first, 8);
    expect(await saveEntry(D, second, OWNER)).toEqual({ ok: true });
    expect(serverDay().nutrition.water).toBe("16");
  });

  it("still recognises it after the app closes before the answer", async () => {
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
    const phone = device();
    phone.open();
    await phone.bootRead();
    phone.queue.start(OWNER);
    db.rows.set(D, { payload: withWater(withFood(defaultDay(), breakfast), 8), updated_at: "v2" });
    phone.edit(D, day => withWater(withFood(day, lunch), 16));
    db.loseAnswers = 1;
    await vi.advanceTimersByTimeAsync(800);
    await phone.queue.whenIdle();
    phone.queue.suspend();
    expect(serverDay().nutrition).toMatchObject({ calories: "900", water: "24" });
    relaunch();
    const relaunched = device();
    relaunched.open();
    relaunched.queue.start(OWNER);
    await settle(relaunched.queue);
    expect(readPendingSaves(OWNER)).toEqual({});
    expect(readPendingBases(OWNER)).toEqual({});
    expect(serverDay().nutrition).toMatchObject({ calories: "900", water: "24" });
    expect(ids(serverDay()).sort()).toEqual(["oats", "rice"]);
  });

  it("counts a food once when both devices took it off or changed it", () => {
    const snack = food("apple", 100);
    const base = withFood(withFood(defaultDay(), breakfast), lunch);
    // Both took lunch off; each added something else.
    const merged = mergeEntryDay(base, withFood(withoutFood(base, "rice"), snack), withFood(withoutFood(base, "rice"), food("tea", 50)));
    expect(ids(merged)).toEqual(["oats", "apple", "tea"]);
    expect(merged.nutrition.calories).toBe("450");
    // The web doubled breakfast while the phone took it off: the change keeps it.
    const doubled = { ...base, nutrition: { ...base.nutrition, meals: base.nutrition.meals.map(item => item.id === "oats" ? { ...item, qty: 2 } : item), calories: "1200" } };
    const kept = mergeEntryDay(base, withoutFood(base, "oats"), doubled);
    expect(kept.nutrition.meals.find(item => item.id === "oats").qty).toBe(2);
    expect(kept.nutrition.calories).toBe("1200");
    // Calories typed in by hand still add up from both devices.
    const typed = (day, calories) => ({ ...day, nutrition: { ...day.nutrition, calories: String(Number(day.nutrition.calories) + calories) } });
    expect(mergeEntryDay(base, typed(withFood(base, snack), 150), typed(base, 50)).nutrition.calories).toBe("1200");
  });
});

describe("a day edited without having it (F4)", () => {
  const breakfast = food("oats", 300);

  it("keeps the other device's day when the phone logs to a day it never loaded", async () => {
    db.rows.set(D, { payload: withFood(defaultDay(), breakfast), updated_at: "v1" });
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => withNotes(day, "set 1"));
    await settle(phone.queue);
    expect(ids(serverDay())).toEqual(["oats"]);
    expect(serverDay().workout.notes).toBe("set 1");
    expect(phone.shown.current[D].nutrition.meals.map(item => item.id)).toEqual(["oats"]);
  });

  it("keeps that through a relaunch before the upload", async () => {
    db.offline = true;
    const phone = device();
    phone.open({});
    phone.edit(D, day => withNotes(day, "set 1"));
    expect(readPendingBases(OWNER)).toEqual({ [D]: { payload: null, version: null, pair: expect.any(String) } });
    db.offline = false;
    db.rows.set(D, { payload: withFood(defaultDay(), breakfast), updated_at: "v1" });
    relaunch();
    const relaunched = device();
    relaunched.open({});
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: null, version: null });
    relaunched.queue.start(OWNER);
    await settle(relaunched.queue);
    expect(ids(serverDay())).toEqual(["oats"]);
    expect(serverDay().workout.notes).toBe("set 1");
  });

  it("keeps the copy of a loaded day through a relaunch too", async () => {
    db.rows.set(D, { payload: withFood(defaultDay(), breakfast), updated_at: "v1" });
    const phone = device();
    phone.open();
    await phone.bootRead();
    db.offline = true;
    phone.queue.start(OWNER);
    phone.edit(D, day => withWater(day, 8));
    db.offline = false;
    db.rows.set(D, { payload: withWater(withFood(serverDay(), food("eggs", 200)), 8), updated_at: "v2" });
    relaunch();
    const relaunched = device();
    relaunched.open({ [D]: phone.shown.current[D] });
    relaunched.queue.start(OWNER);
    await settle(relaunched.queue);
    expect(ids(serverDay())).toEqual(["oats", "eggs"]);
    expect(serverDay().nutrition.water).toBe("16");
    consistent(serverDay());
  });

  it("still creates a day that has no row", async () => {
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => withFood(day, breakfast));
    await settle(phone.queue);
    expect(db.rpcCalls[0].p_expected_updated_at).toBeNull();
    expect(ids(serverDay())).toEqual(["oats"]);
    expect(readPendingSaves(OWNER)).toEqual({});
  });
});

// Each found by entrySyncSimulation (the seed in brackets, at the time).
describe("cases the two-device simulation found", () => {
  const oats = food("oats", 300);
  const rice = food("rice", 600);

  it("leaves a day to the launch read while it's out [1157]", async () => {
    const cached = withFood(defaultDay(), oats);
    db.rows.set(D, { payload: cached, updated_at: "v1" });
    const cache = { [D]: cached };
    const phone = device();
    phone.open(cache);
    phone.queue.start(OWNER);
    phone.edit(D, day => withWater(day, 8));
    await settle(phone.queue);
    // The web adds eggs while the launch read is still out.
    db.rows.set(D, { payload: withFood(serverDay(), food("eggs", 200)), updated_at: "v20" });
    expect(phone.queue.awaitsBootRead()).toBe(true);
    await phone.refresh();
    expect(ids(phone.shown.current[D])).toEqual(["oats"]);
    await phone.bootRead(cache);
    expect(phone.queue.awaitsBootRead()).toBe(false);
    await phone.refresh();
    phone.edit(D, day => withWater(day, 8));
    await settle(phone.queue);
    expect(ids(serverDay())).toEqual(["oats", "eggs"]);
    expect(serverDay().nutrition.water).toBe("16");
  });

  it("builds an edit on a day no longer shown on an empty day [138]", async () => {
    db.rows.set(D, { payload: withWater(defaultDay(), 16), updated_at: "v3" });
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    // Shown at the first paint, gone after a repaint from a trimmed cache.
    rememberServerDays(OWNER, { [D]: withWater(defaultDay(), 16) });
    phone.edit(D, day => withFood(day, oats));
    await settle(phone.queue);
    expect(serverDay().nutrition.water).toBe("16");
    expect(ids(serverDay())).toEqual(["oats"]);
  });

  it("still saves a day taken back to its copy after a send whose answer was lost [121]", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.loseAnswers = 1;
    expect((await saveEntry(D, withFood(base, oats), OWNER)).error).toBeTruthy();
    expect(await saveEntry(D, base, OWNER)).toEqual({ ok: true });
    expect(ids(serverDay())).toEqual([]);
    consistent(serverDay());
  });

  it("keeps the send that was saved through retries whose answers were lost [124]", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.loseAnswers = 1;
    const first = withWater(base, 8);
    await saveEntry(D, first, OWNER);
    const second = withWater(first, 8);
    db.loseConflicts = 4;
    for (let i = 0; i < 4; i++) expect((await saveEntry(D, second, OWNER)).error).toBeTruthy();
    expect((await saveEntry(D, second, OWNER)).ok).toBe(true);
    expect(serverDay().nutrition.water).toBe("16");
  });

  it("doesn't take the same change from another device for its own lost send [6]", async () => {
    rememberEmptyDay(OWNER, D);
    const glass = withWater(defaultDay(), 8);
    db.offline = true;
    expect((await saveEntry(D, glass, OWNER)).error).toBeTruthy();
    db.offline = false;
    // The web logged a glass too, before this device's send went out again.
    db.rows.set(D, { payload: withWater(defaultDay(), 8), updated_at: "v5" });
    expect((await saveEntry(D, glass, OWNER)).ok).toBe(true);
    expect(serverDay().nutrition.water).toBe("16");
  });

  it("keeps a food taken off after a lost send off, though another device saved over that send [73]", async () => {
    const base = withFood(defaultDay(), oats);
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.loseAnswers = 1;
    expect((await saveEntry(D, withFood(base, rice), OWNER)).error).toBeTruthy();
    // The web read the phone's rice and added a glass.
    const saved = db.rows.get(D);
    db.rows.set(D, { payload: withWater(saved.payload, 8), updated_at: "v30" });
    // The phone takes the rice off again.
    const result = await saveEntry(D, base, OWNER);
    expect(result.ok).toBe(true);
    expect(ids(serverDay())).toEqual(["oats"]);
    expect(serverDay().nutrition.water).toBe("8");
    consistent(serverDay());
  });
});

// Sets have no ids and merge in their places. A view of the day older than
// the server's (a cache write lost when the app closed) or none at all (a day
// edited without having it) once lost every set it didn't show; a set added
// by this device's own earlier send must not come back twice.
describe("a lift's sets edited from an older view, or from none", () => {
  const set = (weight, reps) => ({ done: true, weight: String(weight), reps: String(reps) });
  const lift = (day, ...sets) => ({ ...day, workout: { ...day.workout, exercises: { ...day.workout.exercises, Bench: { sets } } } });
  const addSet = (day, added) => lift(day, ...(day.workout.exercises.Bench?.sets || []), added);
  const benchOf = day => (day?.workout.exercises.Bench?.sets || []).map(each => `${each.weight}x${each.reps}`);
  // Two sets saved, then the app closed before the cache took the second.
  const relaunchedOnOlderCache = async () => {
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => addSet(day, set(100, 5)));
    await settle(phone.queue);
    phone.edit(D, day => addSet(day, set(105, 5)));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5"]);
    relaunch();
    const reopened = device();
    reopened.open({ [D]: lift(defaultDay(), set(100, 5)) });
    reopened.queue.start(OWNER);
    return reopened;
  };

  it("keeps a set saved after the cached day when a set is added to that day", async () => {
    const phone = await relaunchedOnOlderCache();
    phone.edit(D, day => addSet(day, set(110, 3)));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3"]);
    expect(benchOf(phone.shown.current[D])).toEqual(["100x5", "105x5", "110x3"]);
  });

  it("takes off only the set it showed when the last set of the cached day is taken off", async () => {
    const phone = await relaunchedOnOlderCache();
    phone.edit(D, day => lift(day));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["105x5"]);
    expect(benchOf(phone.shown.current[D])).toEqual(["105x5"]);
  });

  it("keeps the other device's sets when a set is logged to a day this device never loaded", async () => {
    db.rows.set(D, { payload: lift(defaultDay(), set(100, 5), set(105, 5)), updated_at: "v1" });
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => addSet(day, set(110, 3)));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3"]);
  });

  // The logging screens edit a grid of the prescribed sets in place.
  const open = { done: false, weight: "", reps: "" };
  const at = (weight, reps, completedAt) => ({ ...set(weight, reps), completedAt });

  it("keeps the other device's set in a slot the cached day showed open when a set is ticked there", async () => {
    const cached = lift(defaultDay(), at(100, 5, "t1"), open, open);
    db.rows.set(D, { payload: lift(defaultDay(), at(100, 5, "t1"), at(105, 5, "t2"), open), updated_at: "v2" });
    const phone = device();
    phone.open({ [D]: cached });
    rememberServerDays(OWNER, { [D]: cached }, { [D]: "v1" });
    phone.queue.start(OWNER);
    phone.edit(D, day => lift(day, at(100, 5, "t1"), at(110, 3, "t3"), open));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3", "x"]);
    expect(benchOf(phone.shown.current[D])).toEqual(["100x5", "105x5", "110x3", "x"]);
  });

  it("keeps a set once when the server's day has it in another place", async () => {
    const cached = lift(defaultDay(), at(105, 5, "t20"), open, open);
    db.rows.set(D, { payload: lift(defaultDay(), at(275, 12, "t3"), at(105, 4, "t20")), updated_at: "v2" });
    const phone = device();
    phone.open({ [D]: cached });
    rememberServerDays(OWNER, { [D]: cached }, { [D]: "v1" });
    phone.queue.start(OWNER);
    // Its reps typed again, and a set ticked in the next open slot.
    phone.edit(D, day => lift(day, at(105, 9, "t20"), at(110, 8, "t36"), open));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["275x12", "105x9", "110x8"]);
  });

  it("logs a set to a day this device never loaded in the other device's first open slot", async () => {
    db.rows.set(D, { payload: lift(defaultDay(), set(100, 5), set(105, 5), open), updated_at: "v1" });
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => lift(day, set(110, 3), open, open));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3"]);
  });

  it("adds a set once when the send that added it was saved but its answer was lost", async () => {
    const base = lift(defaultDay(), set(100, 5));
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.loseAnswers = 1;
    const second = addSet(base, set(105, 5));
    expect((await saveEntry(D, second, OWNER)).error).toBeTruthy();
    // The web logs a set on top of it; the phone then logs a third.
    db.rows.set(D, { payload: addSet(serverDay(), set(60, 10)), updated_at: "v20" });
    const result = await saveEntry(D, addSet(second, set(110, 3)), OWNER);
    expect(result.ok).toBe(true);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "60x10", "110x3"]);
    expect(benchOf(result.payload)).toEqual(["100x5", "105x5", "60x10", "110x3"]);
  });

  it("adds a set once when its send was saved after a read of the day without it", async () => {
    const base = lift(defaultDay(), set(100, 5));
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base });
    const second = addSet(base, set(105, 5));
    db.holdSends = 1;
    expect((await saveEntry(D, second, OWNER)).error).toBeTruthy();
    db.beforeRpc = commitHeld;
    expect((await saveEntry(D, addSet(second, set(110, 3)), OWNER)).ok).toBe(true);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3"]);
  });

  it("adds a set once after the app closes before the answer, and relaunches on the older cache", async () => {
    const base = lift(defaultDay(), set(100, 5));
    db.rows.set(D, { payload: base, updated_at: "v1" });
    const phone = device();
    phone.open({ [D]: base });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    phone.queue.start(OWNER);
    phone.edit(D, day => addSet(day, set(105, 5)));
    db.loseAnswers = 1;
    await vi.advanceTimersByTimeAsync(800);
    await phone.queue.whenIdle();
    phone.queue.suspend();
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5"]);
    relaunch();
    const reopened = device();
    reopened.open({ [D]: base });
    reopened.queue.start(OWNER);
    reopened.edit(D, day => addSet(day, set(110, 3)));
    await settle(reopened.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "105x5", "110x3"]);
    expect(benchOf(reopened.shown.current[D])).toEqual(["100x5", "105x5", "110x3"]);
    expect(readPendingSaves(OWNER)).toEqual({});
  });

  it("carries a set logged while a merging save was out onto the saved day once", async () => {
    const base = lift(defaultDay(), set(100, 5));
    db.rows.set(D, { payload: addSet(base, set(60, 10)), updated_at: "v2" });
    const phone = device();
    phone.open({ [D]: base });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    phone.queue.start(OWNER);
    phone.edit(D, day => addSet(day, set(105, 5)));
    // A third set is logged while the save meets the web's set.
    db.beforeRpc = () => phone.edit(D, day => addSet(day, set(110, 3)));
    await settle(phone.queue);
    expect(benchOf(serverDay())).toEqual(["100x5", "60x10", "105x5", "110x3"]);
    expect(benchOf(phone.shown.current[D])).toEqual(["100x5", "60x10", "105x5", "110x3"]);
    expect(readPendingSaves(OWNER)).toEqual({});
  });
});

// Only a lift's sets merge item by item: a mix of two other lists can name an
// item twice.
describe("a list that isn't a lift's sets, edited from an older view", () => {
  it("keeps the order the watch sent last when it reorders a session on an older cached day", async () => {
    const ordered = (day, names, at) => ({ ...day, workout: { ...day.workout, exerciseOrder: { main: { names, at } } } });
    const phone = device();
    phone.open({});
    phone.queue.start(OWNER);
    phone.edit(D, day => ordered(day, ["A", "B", "C", "D"], "2026-12-03T10:00:00Z"));
    await settle(phone.queue);
    phone.edit(D, day => ordered(day, ["A", "B", "D", "C"], "2026-12-03T10:05:00Z"));
    await settle(phone.queue);
    // The app closed before the cache took the second order.
    relaunch();
    const reopened = device();
    reopened.open({ [D]: ordered(defaultDay(), ["A", "B", "C", "D"], "2026-12-03T10:00:00Z") });
    reopened.queue.start(OWNER);
    reopened.edit(D, day => ordered(day, ["C", "A", "B", "D"], "2026-12-03T10:10:00Z"));
    await settle(reopened.queue);
    expect(serverDay().workout.exerciseOrder.main).toEqual({ names: ["C", "A", "B", "D"], at: "2026-12-03T10:10:00Z" });
    expect(reopened.shown.current[D].workout.exerciseOrder.main.names).toEqual(["C", "A", "B", "D"]);
  });
});

// A send can reach the server and wait there (behind the row's lock) while a
// later answer about the day comes back. That answer can't say it was never
// saved: it was sent over the version the answer reports, so it still can be.
// Each of these once merged the change in a second time.
describe("a send still on its way when the next answer comes", () => {
  const eggs = food("eggs", 200);
  const withTyped = (day, kcal) => ({ ...day, nutrition: { ...day.nutrition, calories: String(Number(day.nutrition.calories || 0) + kcal) } });

  it("counts a glass and typed calories once when the send is saved after the retry read the day", async () => {
    const base = withWater(defaultDay(), 16);
    db.rows.set(D, { payload: base, updated_at: "v1" });
    // A cached day: only its content is known, so each save reads the day first.
    rememberServerDays(OWNER, { [D]: base });
    const local = withTyped(withWater(base, 8), 500);
    db.holdSends = 1;
    expect(await saveEntry(D, local, OWNER)).toEqual({ error: "Failed to fetch" });
    const [first] = serverCopy(OWNER, D).attempts;
    // The retry reads the day, then the held send is saved, then the retry sends.
    db.beforeRpc = commitHeld;
    expect((await saveEntry(D, local, OWNER)).ok).toBe(true);
    expect(db.receiptReads.at(-1)).toEqual([first.id]);
    expect(serverDay().nutrition).toMatchObject({ water: "24", calories: "500" });
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
    expect(serverCopy(OWNER, D).attempts).toBeUndefined();
  });

  it("counts a glass once when the send is saved after the retry read its receipts and before it read the day", async () => {
    const base = withWater(defaultDay(), 16);
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base });
    const local = withWater(base, 8);
    db.holdSends = 1;
    expect(await saveEntry(D, local, OWNER)).toEqual({ error: "Failed to fetch" });
    // Two reads sent at once can run in either order. Here the receipts read
    // runs first and finds none; the held send is saved just after it.
    db.rowReadDelay = 5;
    db.afterReceiptRead = commitHeld;
    const retry = saveEntry(D, local, OWNER);
    await vi.advanceTimersByTimeAsync(5);
    expect((await retry).ok).toBe(true);
    expect(db.held).toHaveLength(0);
    expect(serverDay().nutrition.water).toBe("24");
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
  });

  // The receipts read after the row can list a send the row doesn't hold yet:
  // the row was read before it was saved, over that very version.
  it("still shows the glass when the send is saved after the retry read the day and before it read the receipts", async () => {
    const base = withWater(defaultDay(), 16);
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base });
    const local = withWater(base, 8);
    db.holdSends = 1;
    expect(await saveEntry(D, local, OWNER)).toEqual({ error: "Failed to fetch" });
    db.afterRowRead = commitHeld;
    expect(await saveEntry(D, local, OWNER)).toEqual({ ok: true });
    expect(db.receiptReads.at(-1)).toHaveLength(1);
    expect(serverDay().nutrition.water).toBe("24");
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
  });

  it("keeps a food taken off after the send off when the send is saved between the retry's two reads", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base });
    db.holdSends = 1;
    expect((await saveEntry(D, withFood(base, eggs), OWNER)).error).toBeTruthy();
    // The eggs are taken back off before the retry.
    db.afterRowRead = commitHeld;
    expect((await saveEntry(D, base, OWNER)).ok).toBe(true);
    expect(ids(serverDay())).toEqual([]);
    consistent(serverDay());
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
  });

  it("still shows the glass when its send is saved between a conflict's row read and its receipts read", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: withFood(base, eggs), updated_at: "v2" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    const local = withWater(base, 8);
    // The first send meets the web's eggs; the second, over their version,
    // reaches the server and waits there.
    db.afterRpc = () => { db.holdSends = 1; };
    expect((await saveEntry(D, local, OWNER)).error).toBeTruthy();
    expect(db.held).toHaveLength(1);
    // The retry's send meets the eggs again: the server reads the day, then
    // the held send is saved, then the server reads which sends were saved.
    db.afterConflictRowRead = commitHeld;
    const result = await saveEntry(D, local, OWNER);
    expect(result.ok).toBe(true);
    expect(result.payload.nutrition.water).toBe("8");
    expect(ids(result.payload)).toEqual(["eggs"]);
    expect(serverDay().nutrition.water).toBe("8");
    expect(ids(serverDay())).toEqual(["eggs"]);
    consistent(serverDay());
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: serverDay(), version: db.rows.get(D).updated_at });
  });

  it("counts a glass once when its send over a conflict's version is saved after the next conflict", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: withFood(base, eggs), updated_at: "v2" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    const local = withWater(base, 8);
    // The first send meets the web's eggs; the second, over their version,
    // reaches the server and waits there.
    db.afterRpc = () => { db.holdSends = 1; };
    expect((await saveEntry(D, local, OWNER)).error).toBeTruthy();
    expect(db.held).toHaveLength(1);
    expect(serverCopy(OWNER, D).attempts).toMatchObject([{ expected: "v2" }]);
    // The retry's first send, over the copy's version, meets the eggs again;
    // the held send is saved just after that answer.
    db.afterRpc = commitHeld;
    expect((await saveEntry(D, local, OWNER)).ok).toBe(true);
    expect(serverDay().nutrition.water).toBe("8");
    expect(ids(serverDay())).toEqual(["eggs"]);
    consistent(serverDay());
  });

  it("still sends a day taken back to the server's while an earlier send of it may be saved", async () => {
    const base = withWater(defaultDay(), 16);
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base });
    db.holdSends = 1;
    expect((await saveEntry(D, withWater(base, 8), OWNER)).error).toBeTruthy();
    // The glass is taken back off: the server's day is this day again.
    expect(await saveEntry(D, base, OWNER)).toEqual({ ok: true });
    // The held send comes after, over a version that is no longer current.
    commitHeld();
    expect(serverDay().nutrition.water).toBe("16");
  });

  it("names at most 64 earlier sends, the newest, when none of them can be ruled out", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    // 65 sends over v1 that never reach the server: the 65th goes after a
    // read that found the day still at v1 and none of the 64 saved.
    db.failSends = 1000;
    let day = base;
    for (let i = 1; i <= 65; i++) {
      day = withNotes(day, "set " + i);
      expect((await saveEntry(D, day, OWNER)).error).toBeTruthy();
    }
    const sent = waitingSends(serverCopy(OWNER, D));
    expect(sent).toHaveLength(65);
    db.failSends = 0;
    day = withNotes(day, "set 66");
    expect(await saveEntry(D, day, OWNER)).toEqual({ ok: true });
    expect(db.receiptReads.at(-1)).toEqual(sent);
    expect(db.rpcCalls.at(-1).p_pending).toEqual(sent.slice(-64));
    expect(serverDay().workout.notes).toBe("set 66");
  });
});

// The final review's cases: a send whose answer was lost must be recognised
// however long it takes to hear back, whichever window of the browser sends
// the day next, and however many saves other devices make meanwhile.
describe("a lost send through failed retries, other windows and other devices", () => {
  const banana = food("banana", 100);
  const eggs = food("eggs", 200);
  // Another device's save, through the same function.
  let webSaves = 0;
  const webSave = async change => {
    const { supabase } = await import("../supabaseClient");
    const row = db.rows.get(D);
    const { data } = await supabase.rpc("ovt_save_entry", {
      p_owner: OWNER, p_entry_date: D, p_payload: change(row.payload), p_expected_updated_at: row.updated_at, p_save: "web-" + ++webSaves, p_pending: [],
    });
    expect(data.saved).toBe(true);
  };
  // A phone with the day loaded at version v1.
  const loaded = base => {
    db.rows.set(D, { payload: base, updated_at: "v1" });
    const phone = device();
    phone.open({ [D]: base });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    phone.queue.start(OWNER);
    return phone;
  };
  // Every send fails before it reaches the server until `count` have.
  const failNextSends = async (phone, count) => {
    db.failSends = count;
    for (let i = 0; i < 40 && db.failSends > 0; i++) {
      await vi.advanceTimersByTimeAsync(61_000);
      await phone.queue.whenIdle();
    }
    expect(db.failSends).toBe(0);
  };

  // The send goes out and is saved; its answer is lost.
  const lostSend = async phone => {
    db.loseAnswers = 1;
    await vi.advanceTimersByTimeAsync(800);
    await phone.queue.whenIdle();
    expect(db.loseAnswers).toBe(0);
  };

  it("recognises the saved send after ten retries that never reached the server (F1)", async () => {
    const phone = loaded(defaultDay());
    phone.edit(D, day => withWater(day, 8));
    await lostSend(phone);
    expect(serverDay().nutrition.water).toBe("8");
    await webSave(day => withFood(day, eggs));
    await failNextSends(phone, 10);
    await settle(phone.queue, 61_000);
    expect(serverDay().nutrition.water).toBe("8");
    expect(ids(serverDay())).toEqual(["eggs"]);
    consistent(serverDay());
    expect(readPendingSaves(OWNER)).toEqual({});
  });

  it("keeps a food taken off through ten later edits whose sends failed (F1)", async () => {
    const phone = loaded(defaultDay());
    phone.edit(D, day => withWater(withFood(day, banana), 8));
    await lostSend(phone);
    expect(ids(serverDay())).toEqual(["banana"]);
    await webSave(day => withWater(day, 8));
    db.failSends = 1000;
    phone.edit(D, day => withoutFood(day, "banana"));
    for (let i = 1; i <= 10; i++) {
      await vi.advanceTimersByTimeAsync(800);
      await phone.queue.whenIdle();
      phone.edit(D, day => withNotes(day, "set " + i));
    }
    db.failSends = 0;
    phone.queue.retry();
    await settle(phone.queue, 61_000);
    expect(ids(serverDay())).toEqual([]);
    expect(serverDay().nutrition.water).toBe("16");
    expect(serverDay().workout.notes).toBe("set 10");
    consistent(serverDay());
  });

  it("recognises it after more than 16 saves from another device (F3)", async () => {
    const phone = loaded(defaultDay());
    phone.edit(D, day => withWater(withFood(day, banana), 8));
    await lostSend(phone);
    phone.queue.suspend();
    // The web takes the banana off, then saves the day 20 more times.
    await webSave(day => withoutFood(day, "banana"));
    for (let i = 0; i < 20; i++) await webSave(day => withNotes(day, "web " + i));
    relaunch();
    const relaunched = device();
    relaunched.open({});
    relaunched.queue.start(OWNER);
    await settle(relaunched.queue);
    expect(ids(serverDay())).toEqual([]);
    expect(serverDay().nutrition.water).toBe("8");
    expect(serverDay().workout.notes).toBe("web 19");
    consistent(serverDay());
    expect(readPendingSaves(OWNER)).toEqual({});
  });

  it("reads which of 64 unanswered sends were saved before sending anything new (F1)", async () => {
    const base = defaultDay();
    db.rows.set(D, { payload: base, updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: base }, { [D]: "v1" });
    db.loseAnswers = 1;
    let day = withWater(base, 8);
    expect((await saveEntry(D, day, OWNER)).error).toBeTruthy();
    db.failSends = 1000;
    for (let i = 1; i < 64; i++) {
      day = withNotes(day, "set " + i);
      expect((await saveEntry(D, day, OWNER)).error).toBeTruthy();
    }
    expect(db.receiptReads).toEqual([]);
    db.failSends = 0;
    day = withNotes(day, "set 64");
    expect(await saveEntry(D, day, OWNER)).toEqual({ ok: true });
    // All 64 asked about in one read, then one send that waits on none.
    expect(db.receiptReads).toHaveLength(1);
    expect(db.receiptReads[0]).toHaveLength(64);
    expect(db.rpcCalls.at(-1).p_pending).toEqual([]);
    expect(serverDay().nutrition.water).toBe("8");
    expect(serverDay().workout.notes).toBe("set 64");
  });

  describe("two windows of one browser (F2)", () => {
    // Each window has its own copy of the modules; they share storage and
    // the browser's locks.
    const openWindow = async () => {
      vi.resetModules();
      const [data, sync, queueModule] = await Promise.all([import("../data"), import("../entrySync"), import("../entrySaveQueue")]);
      data.setCachedUserId(OWNER);
      const queue = queueModule.createEntrySaveQueue({ upload: data.saveEntry, notify: () => {}, online: () => !db.offline });
      return { sync, queue };
    };
    beforeEach(() => {
      const tails = new Map();
      Object.defineProperty(navigator, "locks", { configurable: true, value: { request(name, callback) {
        const run = (tails.get(name) || Promise.resolve()).then(() => callback({ name }));
        tails.set(name, run.catch(() => {}));
        return run;
      } } });
    });
    afterEach(() => { delete navigator.locks; });
    const waterDay = water => ({ ...defaultDay(), nutrition: { ...defaultDay().nutrition, water } });
    const both = async windows => {
      for (let i = 0; i < 6; i++) {
        await vi.advanceTimersByTimeAsync(2000);
        await Promise.all(windows.map(({ queue }) => queue.whenIdle()));
      }
    };

    it("counts a glass journaled in one window once when both windows send it", async () => {
      db.rows.set(D, { payload: waterDay("16"), updated_at: "v1" });
      const first = await openWindow();
      first.queue.open(OWNER);
      first.sync.rememberServerDays(OWNER, { [D]: waterDay("16") }, { [D]: "v1" });
      first.queue.start(OWNER);
      db.offline = true;
      first.queue.stage(OWNER, { [D]: waterDay("24") });
      await vi.advanceTimersByTimeAsync(1000);
      // The second window opens offline with the glass waiting in the journal.
      const second = await openWindow();
      expect(second.queue.open(OWNER)[D].nutrition.water).toBe("24");
      second.queue.start(OWNER);
      db.offline = false;
      // The first window sends it, the web adds eggs, then the second window
      // comes back to the front.
      first.queue.retry();
      await both([first]);
      await webSave(day => withFood(day, eggs));
      second.queue.retry();
      await both([first, second]);
      expect(serverDay().nutrition.water).toBe("24");
      expect(ids(serverDay())).toEqual(["eggs"]);
      expect(readPendingSaves(OWNER)).toEqual({});
      expect(second.queue.pending()).toEqual({});
    });

    it("counts a glass once when the closed window's send is saved after this window read the day", async () => {
      db.rows.set(D, { payload: waterDay("16"), updated_at: "v1" });
      // The first window shows the day from its cache (no version) and logs
      // a glass. Its send reaches the server and waits there; the window
      // closes, letting go of the lock.
      const first = await openWindow();
      first.queue.open(OWNER);
      first.sync.rememberServerDays(OWNER, { [D]: waterDay("16") });
      first.queue.start(OWNER);
      db.holdSends = 1;
      first.queue.stage(OWNER, { [D]: waterDay("24") });
      await vi.advanceTimersByTimeAsync(800);
      await first.queue.whenIdle();
      expect(db.held).toHaveLength(1);
      first.queue.suspend();
      // The second window takes the glass up from the journal and reads the
      // day; the held send is saved before the second window's send.
      db.beforeRpc = commitHeld;
      const second = await openWindow();
      expect(second.queue.open(OWNER)[D].nutrition.water).toBe("24");
      second.queue.start(OWNER);
      await both([second]);
      expect(serverDay().nutrition.water).toBe("24");
      expect(readPendingSaves(OWNER)).toEqual({});
    });

    it("keeps another window's waiting edit of a day this window edits too, though each was built on another copy", async () => {
      db.rows.set(D, { payload: withFood(defaultDay(), eggs), updated_at: "v1" });
      const first = await openWindow();
      first.queue.open(OWNER);
      first.sync.rememberServerDays(OWNER, { [D]: withFood(defaultDay(), eggs) }, { [D]: "v1" });
      // The second window never had the day: offline, it logs a glass on an
      // empty one and is closed before sending it.
      db.offline = true;
      const second = await openWindow();
      second.queue.open(OWNER);
      second.sync.rememberEmptyDay(OWNER, D);
      second.queue.stage(OWNER, { [D]: waterDay("8") });
      second.queue.suspend();
      db.offline = false;
      // The first window adds a banana to the day it showed.
      first.queue.start(OWNER);
      first.queue.stage(OWNER, { [D]: withFood(withFood(defaultDay(), eggs), banana) });
      await both([first]);
      expect(ids(serverDay()).sort()).toEqual(["banana", "eggs"]);
      expect(serverDay().nutrition.water).toBe("8");
      consistent(serverDay());
      expect(readPendingSaves(OWNER)).toEqual({});
    });

    it("doesn't send another window's day again after that window saved it", async () => {
      const E = entriesWindowCutoff(1);
      db.rows.set(D, { payload: waterDay("16"), updated_at: "v1" });
      db.rows.set(E, { payload: defaultDay(), updated_at: "v2" });
      const windows = [await openWindow(), await openWindow()];
      for (const { queue, sync } of windows) {
        queue.open(OWNER);
        sync.rememberServerDays(OWNER, { [D]: waterDay("16"), [E]: defaultDay() }, { [D]: "v1", [E]: "v2" });
        queue.start(OWNER);
      }
      const [first, second] = windows;
      first.queue.stage(OWNER, { [D]: waterDay("24") });
      await vi.advanceTimersByTimeAsync(300);
      second.queue.stage(OWNER, { [E]: withNotes(defaultDay(), "x") });
      expect(Object.keys(second.queue.pending())).toEqual([E]);
      await both(windows);
      second.queue.retry();
      await both(windows);
      expect(serverDay().nutrition.water).toBe("24");
      expect(db.rows.get(E).payload.workout.notes).toBe("x");
    });
  });
});

// Last: once the server says ovt_save_entry is missing, data.js stays on the
// whole-day upsert for the rest of the session.
describe("saves before migration_v42 is installed (F2)", () => {
  it("replaces the day when the version read finds no receipts table", async () => {
    db.rpcMissing = true;
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
    rememberServerDays(OWNER, { [D]: defaultDay() });
    expect(await saveEntry(D, withWater(defaultDay(), 8), OWNER)).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([]);
    expect(db.upserts).toHaveLength(1);
    expect(serverCopy(OWNER, D)).toMatchObject({ payload: withWater(defaultDay(), 8), version: undefined });
  });

  it("re-reads against the day this device saved, not the one it loaded", async () => {
    db.rpcMissing = true;
    const oats = food("oats", 300);
    const loaded = withFood(defaultDay(), oats);
    db.rows.set(D, { payload: loaded, updated_at: "v1" });
    const phone = device();
    phone.open();
    await phone.bootRead();
    phone.queue.start(OWNER);
    phone.edit(D, day => withWater(withFood(day, food("eggs", 200)), 8));
    await settle(phone.queue);
    expect(db.upserts).toHaveLength(1);
    // The web reads the phone's day, takes the eggs back off and adds a glass.
    db.rows.set(D, { payload: withWater(withoutFood(serverDay(), "eggs"), 8), updated_at: "v9" });
    await phone.refresh();
    const day = phone.shown.current[D];
    expect(ids(day)).toEqual(["oats"]);
    expect(day.nutrition.water).toBe("16");
    consistent(day);
  });
});
