// @vitest-environment jsdom
// Two devices of one account editing the same few days against one server,
// in random orders: offline spells, answers lost after the save went through,
// the app closed and opened again, launch reads and returns to the app
// racing the uploads, weak-signal spells where eight or more sends of a day
// fail in a row (some of them new edits), and bursts where one device saves
// a day 16 to 20 times while the other's lost send of it waits. Each device
// runs its own copies of the real modules (entrySync, the save queue,
// saveEntry, the journal and the cache) the way App.jsx drives them; the
// server answers ovt_save_entry and reads entry_save_receipts exactly as
// migration_v42 does. Three kinds of run:
// - versioned: two devices (phone and web), each with its own storage.
// - windows: two windows of one browser, one account key, one storage (the
//   journal, the copies and the cache) and the browser's locks, which a
//   window lets go of when it closes.
// - fallback: no migration_v42 (no function, no receipts table); saves are
//   whole-day upserts.
// When both are back online and done:
// (1) every food either device logged and neither took off is on the server
//     and on both devices, (2) nothing taken off comes back, (3) calories and
//     protein are what the foods add up to plus what was typed in, and water
//     is every glass either device logged, (4) both devices show the
//     server's day, and (5) every lift set either device logged and neither
//     took off is on the server once, as logged but for the reps, which are
//     ones either device typed into it, and no set taken off comes back
//     (open slots of a grid don't count).
//
// The intended rules where both devices changed the same thing:
// - Lift sets have no ids. Here each one is logged in the first open slot
//   of the lift's grid shown (as the logging screens show the prescribed
//   sets; a lift with none gets a grid of three half the time) or else at
//   the end, stamped as the app stamps a set ticked done (completedAt), and
//   is either removable (taken off when it is the last one shown) or
//   adjustable (its reps typed again where it stands, on either device),
//   never both. Lists merge set by set, each found by its place and
//   content: a stale edit keeps every set of the device's last saved list
//   it did not remove; shared-day merges keep both sides' appended sets,
//   and both sets when each device logged one in the same open slot. A
//   stale edit is one made from an older view of the day than the device's
//   own last save (a cache write lost when the app closed, or another
//   window's, shown again while the launch read was out) or from none (a
//   day edited without having it). Reps both devices typed into one set:
//   either may stand.
// - A food one device took off while the other changed its servings stays
//   (an edit made on another device wins over a removal). Foods here are
//   either removable or adjustable, never both, so removals are exact.
// - The same amount added on both devices (a glass of water each) counts twice.
// - Without ovt_save_entry (fallback) a save replaces the whole day: the
//   last device to save wins, so only (4), totals that match the foods shown,
//   water no more than was logged, and no food nobody logged hold.
// And of the network: a request sent before the app closed has reached the
// server or never will by the time the reopened app's requests are answered.
//
// What ran when this was written: the default budget below (versioned 120,
// windows 80 and fallback 50 runs of 160 steps, about 13 s), the named seeds,
// and seeds 1 to 1000 of 500 steps in each kind of run, all passing (run in
// parts with the knobs below, 60 seeds at a time, so each part stays under
// the test timeout).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultDay } from "../constants";
import { hydrateEntryDays } from "../entryBackup";
import { sameValue } from "../entrySync";
import { addFoodToDay, itemTotals, makeFoodItem, removeFoodFromDay, setFoodServings } from "../foodLog";

const NOW = new Date("2026-12-01T12:00:00");
const DATES = ["2026-12-01", "2026-11-30", "2026-11-29"];
const ACCOUNT = "alice";
const failed = () => ({ data: null, error: { message: "Failed to fetch" } });
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = payload => hydrateEntryDays({ day: payload ?? defaultDay() }).day;
// An open slot of a lift's grid, as the logging screens show the prescribed sets.
const OPEN_SET = { done: false, weight: "", reps: "" };
const isOpenSet = set => isRecord(set) && Object.values(set).every(value => value === "" || value === false || value == null);

function prng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = list => list[Math.floor(next() * list.length)];
  return next;
}

// ── The server ──────────────────────────────────────────────────────────────
// entries rows for one athlete; both devices sign in as that athlete.
function createServer(mode) {
  const rows = new Map();
  // entry_save_receipts: `${date}/${save id}` for each save ovt_save_entry wrote.
  const receipts = new Set();
  let seq = 0;
  const account = owner => String(owner).split("@")[0];
  const receipted = (date, id) => receipts.has(date + "/" + id);
  // touch_entry_version: every write gets a new version.
  const write = (date, payload) => {
    const updated_at = "t" + String(++seq).padStart(6, "0");
    rows.set(date, { payload: clone(payload), updated_at });
    return updated_at;
  };
  return {
    mode, rows, receipts,
    list: ({ gte, lt, entry_date }) => [...rows].filter(([date]) => (!gte || date >= gte) && (!lt || date < lt) && (!entry_date || date === entry_date))
      .sort(([a], [b]) => a.localeCompare(b)).map(([entry_date, row]) => ({ entry_date, payload: clone(row.payload), updated_at: row.updated_at })),
    one: date => {
      const row = rows.get(date);
      return row ? { payload: clone(row.payload), updated_at: row.updated_at } : null;
    },
    // Before migration_v42 there's no receipts table either.
    readReceipts: ({ entry_date, in: ids = [], limit }) => mode === "fallback"
      ? { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.entry_save_receipts' in the schema cache" } }
      : { data: limit === 0 ? [] : ids.filter(id => receipted(entry_date, id)).map(save_id => ({ save_id })), error: null },
    upsert: ({ user_id, entry_date, payload }) => {
      if (account(user_id) !== ACCOUNT) return { error: { message: "RLS" } };
      write(entry_date, payload);
      return { error: null };
    },
    // public.ovt_save_entry, migration_v42.
    rpc: (args, uid) => {
      if (mode === "fallback") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.ovt_save_entry" } };
      if (account(uid) !== account(args.p_owner)) return { data: null, error: { code: "42501", message: "Sign in to the same account before saving." } };
      if (!args.p_entry_date || !isRecord(args.p_payload)) return { data: null, error: { code: "22023", message: "Invalid entry." } };
      const date = args.p_entry_date;
      const row = rows.get(date);
      let saved = null;
      // A retry of a saved send is never written twice.
      if (args.p_save != null && receipted(date, args.p_save)) saved = null;
      else if (args.p_expected_updated_at === null) { if (!row) saved = write(date, args.p_payload); }
      else if (row && row.updated_at === args.p_expected_updated_at) saved = write(date, args.p_payload);
      if (saved) {
        if (args.p_save != null) receipts.add(date + "/" + args.p_save);
        return { data: { saved: true, updated_at: saved }, error: null };
      }
      const asked = [...(args.p_pending || []).slice(0, 64), ...(args.p_save == null ? [] : [args.p_save])];
      return { data: { saved: false, conflict: true, payload: clone(row?.payload ?? null), updated_at: row?.updated_at ?? null, saved_ids: [...new Set(asked.filter(id => receipted(date, id)))] }, error: null };
    },
  };
}

// ── The browser's locks (Web Locks: navigator.locks.request) ───────────────
// Each name is held by one request at a time, in order of asking. A window
// that closes lets go of what it holds and stops waiting.
function createLocks() {
  const held = new Map(); // name → waiter
  const queues = new Map(); // name → [waiter]
  const pump = name => {
    if (held.has(name) || !queues.get(name)?.length) return;
    const waiter = queues.get(name).shift();
    held.set(name, waiter);
    Promise.resolve().then(() => waiter.callback({ name })).then(waiter.resolve, waiter.reject).finally(() => {
      if (held.get(name) !== waiter) return;
      held.delete(name);
      pump(name);
    });
  };
  return {
    // What one window's navigator.locks is.
    window: owner => ({
      request: (name, callback) => new Promise((resolve, reject) => {
        if (!queues.has(name)) queues.set(name, []);
        queues.get(name).push({ owner, callback, resolve, reject });
        pump(name);
      }),
    }),
    close(owner) {
      for (const [name, list] of queues) queues.set(name, list.filter(waiter => waiter.owner !== owner));
      for (const [name, waiter] of [...held]) {
        if (waiter.owner !== owner) continue;
        held.delete(name);
        pump(name);
      }
    },
  };
}

// ── One simulated run ───────────────────────────────────────────────────────
async function simulate(seed, { mode = "versioned", steps = 160 } = {}) {
  vi.setSystemTime(NOW);
  const rand = prng(seed);
  const setRand = prng(seed ^ 0x5e75);
  const server = createServer(mode);
  const net = [];
  const log = [];
  // SIM_SEED=n runs one seed and prints what happened.
  const tracing = Boolean(process.env.SIM_SEED);
  const brief = day => !day ? "-" : `ex{${Object.entries(day.workout?.exercises || {}).map(([name, ex]) => `${name}:[${(ex.sets || []).map(set => isOpenSet(set) ? "o" : Number(String(set?.completedAt).slice(14, 16)) * 60 + Number(String(set?.completedAt).slice(17, 19)))}]`)}} m[${(day.nutrition?.meals || []).map(item => item.id + (item.qty === 2 ? "x2" : ""))}] w${day.nutrition?.water || 0} c${day.nutrition?.calories || 0}`;
  const trace = text => { if (tracing) log.push("    " + text); };
  // What the athlete did, for the checks at the end.
  const foods = new Map(); // id → { date, removable }
  const removed = new Set();
  const water = Object.fromEntries(DATES.map(date => [date, 0]));
  const typed = Object.fromEntries(DATES.map(date => [date, 0]));
  // Each set logged, by its completedAt (unique): `${date}/${exercise}` → Map
  // of completedAt → the set; and the sets taken off. Sets are either
  // removable or adjustable, never both, as foods are: completedAt →
  // { adjustable, reps: every reps typed into it }.
  const loggedSets = new Map();
  const takenOff = new Set();
  const setKinds = new Map();
  let setCount = 0;
  // The list each device last wrote for its own exercise, to count edits
  // made from an older view of it.
  const ownSets = new Map();
  // How often the situations worth checking came up.
  const stats = {
    conflicts: 0, merged: 0, lostSaves: 0, overtaken: 0, relaunchedWithEdits: 0, adopted: 0, unshownEdits: 0,
    buried: 0, failedRetries: 0, sharedJournal: 0, staleSets: 0,
  };
  // Saves whose answer was lost, until that device saves the day again:
  // "overtaken" when the other device saves the day first, "buried" when it
  // does so 16 times or more.
  const lostWrites = []; // { device, date, saves }
  // Sends of a day failing in a row, per device ("failedRetries": 8 or more
  // while a lost send of that day waits).
  const failing = new Map();
  let foodCount = 0;
  // Two windows of one browser: one account key, one storage, the browser's
  // locks (released when a window closes).
  const windows = mode === "windows";
  const locks = windows ? createLocks() : null;

  function makeClient(dev, gen) {
    const request = (kind, run, meta, args) => {
      if (!dev.online || dev.gen !== gen) return Promise.resolve(kind === "upsert" ? { error: { message: "Failed to fetch" } } : failed());
      return new Promise(resolve => net.push({ dev, gen, kind, run, resolve, meta, args }));
    };
    const query = table => {
      const q = { filters: {} };
      q.select = columns => { q.columns = columns; return q; };
      q.eq = (key, value) => { if (key === "entry_date") q.filters.entry_date = value; return q; };
      q.gte = (key, value) => { q.filters.gte = value; return q; };
      q.lt = (key, value) => { q.filters.lt = value; return q; };
      q.in = (key, values) => { q.filters.in = values; return q; };
      q.limit = count => { q.filters.limit = count; return q; };
      q.order = () => q;
      q.range = () => request("read", () => ({ data: server.list(q.filters), error: null }));
      q.maybeSingle = () => request("read", () => ({ data: server.one(q.filters.entry_date), error: null }));
      q.upsert = row => request("upsert", () => server.upsert(row), { date: row.entry_date });
      q.then = (resolve, reject) => request("read", () => table === "entry_save_receipts"
        ? server.readReceipts(q.filters)
        : { data: server.list(q.filters), error: null }).then(resolve, reject);
      return q;
    };
    return {
      from: table => query(table),
      auth: { getUser: async () => ({ data: { user: { id: dev.owner } } }) },
      rpc: (name, args) => request("rpc", () => server.rpc(args, dev.owner), { date: args.p_entry_date }, args),
    };
  }

  // A device as App.jsx runs it: the boot effect, the edit paths, the merged
  // days a save hands back, and the refresh on coming back.
  function createDevice(name) {
    const dev = { name, owner: `${ACCOUNT}@${windows ? "browser" : name}`, gen: 0, online: true, phase: "closed", shown: {}, loaded: false, unavailable: false, bootRun: 0, bootReading: false, m: null, queue: null };
    const setShown = value => { dev.shown = typeof value === "function" ? value(dev.shown) : value; };
    const cacheSoon = () => dev.m.cache.writeCacheSoon(dev.owner, { entries: dev.shown, program: {}, settings: { onboarded: true }, myUsername: null });
    const ready = () => dev.loaded && !dev.unavailable; // localAccountReady
    const live = () => ready() && dev.phase === "live"; // integrationAccountReady
    const startQueue = () => { if (live()) dev.queue.start(dev.owner); else dev.queue.suspend(); };

    dev.launch = async () => {
      dev.gen += 1;
      const gen = dev.gen;
      vi.resetModules();
      vi.doMock("../supabaseClient", () => ({ supabase: makeClient(dev, gen) }));
      const [data, sync, queueModule, cache, backup, store] = await Promise.all([
        import("../data"), import("../entrySync"), import("../entrySaveQueue"), import("../appDataCache"), import("../entryBackup"), import("../pendingSavesStore"),
      ]);
      dev.m = { data, sync, cache, backup, store };
      data.setCachedUserId(dev.owner);
      Object.assign(dev, { shown: {}, loaded: false, unavailable: false, bootReading: false });
      // Separate devices: no navigator.locks (as in jsdom), each upload just runs.
      const windowLocks = locks?.window(dev.name + gen);
      // Days storage had no room for are held out of the cache, as App.jsx does.
      dev.queue = queueModule.createEntrySaveQueue({ upload: data.saveEntry, notify: state => cache.holdCachedDays(state.owner, state.unstored), online: () => dev.online, locks: () => windowLocks });
      const journal = JSON.parse(localStorage.getItem(`ovt-pending-saves-v1-${dev.owner}`) || "{}");
      if (Object.keys(journal).length) stats.relaunchedWithEdits += 1;
      if (windows && devices.some(other => other !== dev && other.phase !== "closed" && Object.keys(journal).length)) stats.sharedJournal += 1;
      dev.queue.onMerged((day, sent, merged) => {
        stats.merged += 1;
        setShown(previous => ({ ...previous, [day]: previous[day] ? sync.mergeEntryDay(sent, previous[day], merged) : merged }));
        trace(`${dev.name} merged ${day.slice(8)} sent ${brief(sent)} got ${brief(merged)} shows ${brief(dev.shown[day])}`);
        cacheSoon();
      });
      // A cached account opens at once, before its session is confirmed.
      if (cache.readCache(dev.owner)?.settings) {
        dev.phase = "painted";
        dev.boot();
      } else dev.phase = "waiting";
    };

    // The app is closed: no more requests answered, maybe no pagehide.
    dev.kill = () => {
      const { cache } = dev.m;
      if (rand() < 0.5) cache.flushCacheWrites(dev.owner);
      else {
        const stored = localStorage.getItem(`ovt-cache-${dev.owner}`);
        if (stored) cache.writeCache(dev.owner, JSON.parse(stored));
        else cache.clearCache(dev.owner);
      }
      dev.queue.suspend();
      // What it had sent reached the server or never will; no answer comes.
      for (const request of net.filter(each => each.dev === dev && each.gen === dev.gen)) {
        net.splice(net.indexOf(request), 1);
        if (request.kind !== "read" && rand() < 0.5) noteWrite(dev, request.meta.date, request.run(), true);
      }
      // The browser lets go of a closed window's locks.
      locks?.close(dev.name + dev.gen);
      dev.gen += 1;
      dev.phase = "closed";
    };

    // App.jsx's boot effect.
    dev.boot = () => {
      const { sync, cache, backup, data } = dev.m;
      const cachedData = cache.readCache(dev.owner);
      const storedPending = dev.queue.open(dev.owner);
      sync.forgetOtherAccounts(dev.owner);
      sync.forgetServerDays(dev.owner, Object.keys(storedPending).filter(date => !sync.serverCopy(dev.owner, date)));
      dev.unavailable = false;
      if (cachedData?.settings) {
        setShown(backup.hydrateEntryDays({ ...(cachedData.entries || {}), ...storedPending }));
        sync.rememberServerDays(dev.owner, sync.omitDays(cachedData.entries, storedPending));
        dev.loaded = true;
      } else dev.loaded = false;
      startQueue();
      if (dev.phase !== "live") return;
      const run = ++dev.bootRun;
      const gen = dev.gen;
      const recentRead = {};
      dev.bootReading = true;
      data.loadRecentEntries(180, recentRead).then(recent => {
        if (gen !== dev.gen || run !== dev.bootRun) return;
        dev.bootReading = false;
        // The profile reads failed with it: without a cache, the retry panel.
        if (!recentRead.complete && !cachedData?.settings) { dev.loaded = true; dev.unavailable = true; startQueue(); return; }
        const bootEdits = dev.queue.finishBootRead();
        const mergedEntries = { ...(cachedData?.entries || {}), ...recent, ...bootEdits };
        setShown(backup.hydrateEntryDays(mergedEntries));
        trace(`${dev.name} boot read ${DATES.map(date => date.slice(8) + " " + brief(dev.shown[date]) + (bootEdits[date] ? "*" : "")).join(" | ")}`);
        sync.rememberLaunchRead(dev.owner, { cached: cachedData?.entries || {}, recent, versions: recentRead.versions, edits: bootEdits });
        if (recentRead.complete) sync.coverServerDays(dev.owner, data.entriesWindowCutoff(180));
        cache.writeCache(dev.owner, { entries: mergedEntries, program: {}, settings: { onboarded: true }, myUsername: null });
        dev.loaded = true;
        startQueue();
      });
    };

    // The session is confirmed (online): the boot effect runs again with a read.
    dev.confirm = () => {
      if (!dev.online || (dev.phase !== "painted" && dev.phase !== "waiting" && !dev.unavailable)) return;
      dev.phase = "live";
      dev.boot();
    };

    // updateEntryAtDate / commitWorkoutDay / stageWatchDays.
    dev.edit = (date, change) => {
      if (!ready()) return false;
      if (!dev.shown[date]) {
        dev.m.sync.rememberEmptyDay(dev.owner, date);
        stats.unshownEdits += 1;
      }
      const updated = change(dev.shown[date] || defaultDay());
      if (!updated) return false;
      dev.queue.stage(dev.owner, { [date]: updated });
      setShown(previous => ({ ...previous, [date]: updated }));
      trace(`${dev.name} edits ${date.slice(8)} ${brief(updated)}`);
      cacheSoon();
      return true;
    };

    // The online / foreground listeners.
    dev.foreground = () => {
      dev.queue.retry();
      if (!live() || !dev.online || dev.queue.isPaused() || dev.queue.awaitsBootRead()) return;
      const { data, sync } = dev.m;
      const gen = dev.gen;
      const since = sync.serverClock();
      data.loadRecentEntryRows(dev.owner).then(({ rows }) => {
        if (gen !== dev.gen || !rows || dev.queue.isPaused() || dev.queue.awaitsBootRead()) return;
        const updates = sync.adoptServerRows(dev.owner, dev.shown, rows, { pending: dev.queue.pending(), since });
        for (const [date, day] of Object.entries(updates)) trace(`${dev.name} adopts ${date.slice(8)} ${brief(day)}`);
        if (!Object.keys(updates).length) return;
        stats.adopted += 1;
        setShown(previous => ({ ...previous, ...updates }));
        cacheSoon();
      });
    };

    dev.idle = () => dev.phase === "live" && ready() && !dev.bootReading && !Object.keys(dev.queue.pending()).length;
    return dev;
  }

  const devices = [createDevice("A"), createDevice("B")];
  const drain = () => vi.advanceTimersByTimeAsync(0);

  async function answer(request, fate) {
    const { dev, gen, kind, run, resolve, meta } = request;
    const write = kind === "rpc" || kind === "upsert";
    if (tracing) {
      const date = meta?.date;
      const before = date && server.rows.get(date);
      trace(`${dev.name}${gen !== dev.gen ? " (closed)" : ""} ${kind} ${fate}${date ? " " + date.slice(8) : ""}${request.args ? ` id ${String(request.args.p_save).slice(-4)} expects ${request.args.p_expected_updated_at} waits [${(request.args.p_pending || []).map(id => id.slice(-4))}] sends ${brief(request.args.p_payload)}` : ""}${before ? ` server ${before.updated_at} ${brief(before.payload)}` : ""}`);
    }
    if (gen !== dev.gen) return; // settled when the app closed
    if (write) noteFailing(dev, meta.date, !dev.online || fate === "fail");
    if (!dev.online || fate === "fail") resolve(kind === "upsert" ? { error: { message: "Failed to fetch" } } : failed());
    else if (fate === "lose" && write) { noteWrite(dev, meta.date, run(), true); resolve(kind === "upsert" ? { error: { message: "Failed to fetch" } } : failed()); }
    else {
      const result = run();
      if (write) noteWrite(dev, meta.date, result, false);
      resolve(result);
    }
    await drain();
  }

  // Sends of a day failing in a row while a lost send of it waits.
  function noteFailing(dev, date, failedSend) {
    const key = dev.name + "/" + date;
    const count = failedSend ? (failing.get(key) || 0) + 1 : 0;
    failing.set(key, count);
    if (count === 8 && lostWrites.some(lost => lost.device === dev.name && lost.date === date)) stats.failedRetries += 1;
  }

  // Track lost answers and how often the other device saved over one first.
  function noteWrite(dev, date, result, lost) {
    if (result?.data?.conflict) stats.conflicts += 1;
    const saved = result?.data?.saved || (result && !result.data && !result.error);
    if (!saved) return;
    if (lost) stats.lostSaves += 1;
    for (let i = lostWrites.length - 1; i >= 0; i--) {
      const waiting = lostWrites[i];
      if (waiting.date !== date) continue;
      if (waiting.device === dev.name) { lostWrites.splice(i, 1); continue; }
      waiting.saves += 1;
      if (waiting.saves === 1) stats.overtaken += 1;
      if (waiting.saves === 16) stats.buried += 1;
    }
    if (lost) lostWrites.push({ device: dev.name, date, saves: 0 });
  }

  // ── The athlete's edits ──
  const edits = {
    addFood(dev, date) {
      const id = `${dev.name}${++foodCount}`;
      const removable = rand() < 0.5;
      const item = makeFoodItem({ name: id, calories: rand.int(5, 80) * 10, protein: rand.int(0, 30) * 2 }, { id, at: NOW.toISOString() });
      if (dev.edit(date, day => ({ ...day, nutrition: addFoodToDay(day.nutrition, item) }))) foods.set(id, { date, removable });
    },
    removeFood(dev, date) {
      const item = (dev.shown[date]?.nutrition.meals || []).filter(food => foods.get(food.id)?.removable);
      if (!item.length) return;
      const { id } = rand.pick(item);
      if (dev.edit(date, day => ({ ...day, nutrition: removeFoodFromDay(day.nutrition, id) }))) removed.add(id);
    },
    servings(dev, date) {
      const item = (dev.shown[date]?.nutrition.meals || []).filter(food => foods.has(food.id) && !foods.get(food.id).removable);
      if (!item.length) return;
      const { id, qty } = rand.pick(item);
      dev.edit(date, day => ({ ...day, nutrition: setFoodServings(day.nutrition, id, qty === 1 ? 2 : 1) }));
    },
    water(dev, date) {
      if (dev.edit(date, day => ({ ...day, nutrition: { ...day.nutrition, water: String(Number(day.nutrition.water || 0) + 8) } }))) water[date] += 8;
    },
    typed(dev, date) {
      if (mode === "fallback") return;
      if (dev.edit(date, day => ({ ...day, nutrition: { ...day.nutrition, calories: String(Number(day.nutrition.calories || 0) + 100) } }))) typed[date] += 100;
    },
    // A set logged in the first open slot of the lift's grid (a new grid of
    // three for a lift with none, half the time), or at the end; or the last
    // set taken off, if removable, or the reps typed again into an
    // adjustable set where it stands.
    sets(dev, date) {
      const exercise = rand() < 0.5 ? `Bench ${dev.name}` : "Row";
      const add = rand() < 0.7;
      // Which sets are adjustable, the edits made to them and the grids come
      // from a stream of their own: the main one is drawn as it was before
      // sets had them, so the seeds named below still play out as they did
      // when they were found.
      const adjust = !add && setRand() < 0.4;
      const key = `${date}/${exercise}`;
      let added = null;
      let taken = null;
      let adjusted = null;
      const changed = dev.edit(date, day => {
        const sets = day.workout.exercises[exercise]?.sets || [];
        const lastAt = sets.findLastIndex(set => !isOpenSet(set));
        if (!add && lastAt < 0) return null;
        const last = sets[lastAt];
        const places = sets.flatMap((set, i) => setKinds.get(set?.completedAt)?.adjustable ? [i] : []);
        const removable = !setKinds.get(last?.completedAt)?.adjustable;
        let list;
        if (add) {
          // Ticked done: the app stamps the set's completedAt.
          added = { done: true, weight: String(rand.int(20, 60) * 5), reps: String(rand.int(3, 12)), completedAt: new Date(NOW.getTime() + ++setCount * 1000).toISOString() };
          setKinds.set(added.completedAt, { adjustable: setRand() < 0.3, reps: new Set([added.reps]) });
          const grid = !sets.length && setRand() < 0.5 ? [OPEN_SET, OPEN_SET, OPEN_SET] : sets;
          const slot = grid.findIndex(isOpenSet);
          list = slot < 0 ? [...grid, added] : grid.map((set, i) => i === slot ? added : set);
        } else if (removable && (!adjust || !places.length)) {
          taken = last;
          list = sets.filter((_, i) => i !== lastAt);
        } else {
          const place = setRand.pick(places);
          let reps = setRand.int(3, 12);
          if (String(reps) === sets[place].reps) reps = reps === 12 ? 3 : reps + 1;
          adjusted = { ...sets[place], reps: String(reps) };
          list = sets.map((set, i) => i === place ? adjusted : set);
        }
        // The device shows an older list than it last wrote (a cache write
        // lost when the app closed, shown again while the launch read was
        // out) or none (a day edited without having it).
        if (ownSets.has(key) && !sameValue(sets, ownSets.get(key))) stats.staleSets += 1;
        if (exercise !== "Row") ownSets.set(key, list);
        return { ...day, workout: { ...day.workout, exercises: { ...day.workout.exercises, [exercise]: { ...day.workout.exercises[exercise], sets: list } } } };
      });
      if (!changed) return;
      if (!loggedSets.has(key)) loggedSets.set(key, new Map());
      if (added) loggedSets.get(key).set(added.completedAt, added);
      if (taken) takenOff.add(taken.completedAt);
      if (adjusted) setKinds.get(adjusted.completedAt).reps.add(adjusted.reps);
    },
  };
  const editKinds = Object.entries({ addFood: 30, removeFood: 12, servings: 10, water: 14, typed: 8, sets: 26 });

  function pickWeighted(table) {
    const total = table.reduce((sum, [, weight]) => sum + weight, 0);
    let roll = rand() * total;
    for (const [name, weight] of table) { roll -= weight; if (roll < 0) return name; }
    return table[table.length - 1][0];
  }

  for (const dev of devices) await dev.launch();

  const ops = Object.entries({ edit: 34, answer: 28, time: 10, online: 5, foreground: 7, confirm: 6, restart: 3, evict: 1, flushCache: 6, weak: 2, wait: 2, burst: 1 });
  for (let step = 0; step < steps; step++) {
    const op = pickWeighted(ops);
    const dev = rand.pick(devices);
    log.push(`${op}:${dev.name}`);
    if (process.env.SIM_DAY) {
      for (const each of devices) {
        const copy = each.m?.sync.serverCopy(each.owner, process.env.SIM_DAY);
        const show = c => !c ? "none" : `${c.version} ${brief(c.payload)}${c.sent ? " sent " + brief(c.sent) : ""} att[${(c.attempts || []).map(a => a.id.slice(-4) + "@" + a.expected + ":" + brief(a.saving)).join(";")}]`;
        const waiting = each.m ? each.m.store.pendingEdits(each.m.store.readPendingEdits(each.owner), process.env.SIM_DAY) : [];
        trace(`  [${each.name} view ${brief(each.queue?.pending()[process.env.SIM_DAY])} copy ${show(copy)} | stored ${waiting.map(edit => `{${String(edit.id).slice(-4)} ${brief(edit.payload)} on ${show(edit.copy)}}`).join(" ")}]`);
      }
    }
    if (op === "edit") {
      if (dev.phase === "closed") continue;
      const kind = pickWeighted(editKinds);
      edits[kind](dev, rand.pick(DATES));
      log[log.length - 1] += ":" + kind;
    } else if (op === "answer") {
      if (!net.length) continue;
      const request = net.splice(Math.floor(rand() * net.length), 1)[0];
      const roll = rand();
      await answer(request, roll < 0.75 ? "deliver" : roll < 0.88 ? "lose" : "fail");
    } else if (op === "time") {
      await vi.advanceTimersByTimeAsync(rand.int(1, 40) * 100);
    } else if (op === "online") {
      dev.online = !dev.online;
      if (dev.online && dev.phase !== "closed") {
        dev.confirm();
        dev.foreground();
      }
      await drain();
    } else if (op === "foreground") {
      if (dev.phase !== "closed") { dev.confirm(); dev.foreground(); }
      await drain();
    } else if (op === "confirm") {
      if (dev.phase !== "closed") dev.confirm();
      await drain();
    } else if (op === "restart") {
      if (dev.phase !== "closed") dev.kill();
      await dev.launch();
      await drain();
    } else if (op === "evict") {
      dev.m.cache.trimCachedHistory(dev.owner, 0);
    } else if (op === "flushCache") {
      dev.m.cache.flushCacheWrites(dev.owner);
    } else if (op === "weak") {
      // A weak signal: for a while every request fails before it reaches the
      // server, through eight or more retries (some of them new edits) of a
      // day with this device's lost send waiting, when there is one.
      if (dev.phase === "closed") continue;
      const date = lostWrites.find(lost => lost.device === dev.name)?.date ?? rand.pick(DATES);
      log[log.length - 1] += ":" + date.slice(8);
      for (let i = rand.int(8, 12); i > 0; i--) {
        if (rand() < 0.3) edits[rand.pick(["water", "addFood", "removeFood", "sets", "typed"])](dev, date);
        await vi.advanceTimersByTimeAsync(61_000);
        for (let request; (request = net.find(each => each.dev === dev && each.gen === dev.gen));) {
          net.splice(net.indexOf(request), 1);
          await answer(request, "fail");
        }
      }
    } else if (op === "wait") {
      // Long enough for retries to back off.
      await vi.advanceTimersByTimeAsync(rand.int(20, 70) * 1000);
    } else if (op === "burst") {
      // On a good connection, one day edited and saved 16 times or more:
      // a day with the other device's lost send waiting, when there is one.
      if (dev.phase === "closed") continue;
      const date = lostWrites.find(lost => lost.device !== dev.name)?.date ?? rand.pick(DATES);
      log[log.length - 1] += ":" + date.slice(8);
      for (let i = rand.int(16, 20); i > 0; i--) {
        edits[rand.pick(["water", "addFood", "sets", "typed"])](dev, date);
        await vi.advanceTimersByTimeAsync(800);
        for (let request; (request = net.find(each => each.dev === dev && each.gen === dev.gen));) {
          net.splice(net.indexOf(request), 1);
          await answer(request, "deliver");
        }
      }
    }
  }

  // ── Both back online until everything is saved ──
  for (const dev of devices) {
    dev.online = true;
    if (dev.phase === "closed") await dev.launch();
  }
  for (let round = 0; round < 200; round++) {
    for (const dev of devices) {
      if (dev.phase !== "live" || dev.unavailable) dev.confirm();
      dev.queue.retry();
    }
    while (net.length) await answer(net.shift(), "deliver");
    await vi.advanceTimersByTimeAsync(5000);
    if (!net.length && devices.every(dev => dev.idle())) break;
  }
  for (const dev of devices) {
    await dev.queue.whenIdle();
    dev.foreground();
    while (net.length) await answer(net.shift(), "deliver");
    await drain();
  }

  return { server, devices, foods, removed, water, typed, loggedSets, takenOff, setKinds, stats, log, mode };
}

// ── The checks ──────────────────────────────────────────────────────────────
function check(run) {
  const { server, devices, foods, removed, water, typed, loggedSets, takenOff, setKinds, mode } = run;
  const problems = [];
  const fail = message => problems.push(message);
  for (const dev of devices) {
    if (!dev.idle()) fail(`${dev.name} still has unsent days ${Object.keys(dev.queue.pending())}`);
  }
  for (const date of DATES) {
    const row = server.rows.get(date);
    const day = row ? filled(row.payload) : null;
    // (4) Both devices show the server's day.
    for (const dev of devices) {
      const shown = dev.shown[date];
      if (!day) { if (shown) fail(`${date}: ${dev.name} shows a day the server doesn't have`); continue; }
      if (!sameValue(shown, day)) fail(`${date}: ${dev.name} shows a different day than the server`);
    }
    if (!day) {
      for (const [id, food] of foods) if (food.date === date && !removed.has(id)) fail(`${date}: ${id} missing, no row`);
      continue;
    }
    const meals = day.nutrition.meals;
    const ids = meals.map(item => item.id);
    if (new Set(ids).size !== ids.length) fail(`${date}: a food is listed twice ${ids}`);
    for (const id of ids) if (!foods.has(id)) fail(`${date}: ${id} was never logged`);
    if (mode !== "fallback") {
      // (1) Every food logged and not taken off is there; (2) nothing taken off comes back.
      for (const [id, food] of foods) {
        if (food.date !== date) continue;
        if (removed.has(id) && ids.includes(id)) fail(`${date}: ${id} came back after it was taken off`);
        if (!removed.has(id) && !ids.includes(id)) fail(`${date}: ${id} was lost`);
      }
    }
    // (3) Totals add up from the foods (and what was typed in).
    const shares = meals.reduce((sum, item) => sum + itemTotals(item).calories, 0);
    const protein = meals.reduce((sum, item) => sum + itemTotals(item).protein, 0);
    const calories = Number(day.nutrition.calories || 0);
    const drank = Number(day.nutrition.water || 0);
    if (Number(day.nutrition.protein || 0) !== protein) fail(`${date}: protein ${day.nutrition.protein} but foods add to ${protein}`);
    if (mode === "fallback") {
      if (calories !== shares) fail(`${date}: calories ${calories} but foods add to ${shares}`);
      if (drank % 8 || drank > water[date]) fail(`${date}: water ${drank}, logged ${water[date]}`);
    } else {
      if (calories !== shares + typed[date]) fail(`${date}: calories ${calories} but foods ${shares} + typed ${typed[date]}`);
      if (drank !== water[date]) fail(`${date}: water ${drank} but ${water[date]} was logged`);
    }
    // (5) Sets: every set logged and not taken off is there once, as logged
    // (with reps typed into it, if adjustable), and none taken off comes back.
    // Open slots of a grid don't count.
    for (const [key, logged] of mode !== "fallback" ? loggedSets : []) {
      const [keyDate, exercise] = key.split("/");
      if (keyDate !== date) continue;
      const sets = (day.workout.exercises[exercise]?.sets || []).filter(set => !isOpenSet(set));
      const stamps = sets.map(set => set?.completedAt);
      const shown = JSON.stringify(sets.map(set => `${set?.weight}x${set?.reps}@${String(set?.completedAt).slice(14, 19)}`));
      for (const set of sets) {
        const kind = setKinds.get(set?.completedAt);
        const asLogged = logged.get(set?.completedAt);
        if (!asLogged) fail(`${key}: a set nobody logged ${JSON.stringify(set)} in ${shown}`);
        else if (!sameValue({ ...set, reps: undefined }, { ...asLogged, reps: undefined }) || !kind.reps.has(set.reps)) {
          fail(`${key}: set ${set.completedAt} changed to ${JSON.stringify(set)} in ${shown}`);
        }
        if (takenOff.has(set?.completedAt)) fail(`${key}: set ${set?.completedAt} came back after it was taken off, in ${shown}`);
      }
      if (new Set(stamps).size !== stamps.length) fail(`${key}: a set is listed twice in ${shown}`);
      for (const stamp of logged.keys()) {
        if (!takenOff.has(stamp) && !stamps.includes(stamp)) fail(`${key}: set ${stamp} was lost from ${shown}`);
      }
    }
  }
  return problems;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock("../supabaseClient");
  vi.resetModules();
});

async function runSeeds(seeds, { mode, steps }) {
  const failures = [];
  const totals = {};
  for (const seed of seeds) {
    // Nothing from the last run's devices may still fire.
    vi.clearAllTimers();
    localStorage.clear();
    const run = await simulate(seed, { mode, steps });
    const problems = check(run);
    if (process.env.SIM_SEED) console.log([...run.log, ...problems].join("\n"));
    if (problems.length) failures.push({ seed, problems: problems.slice(0, 4), tail: run.log.slice(-12).join(" ") });
    for (const [name, count] of Object.entries(run.stats)) totals[name] = (totals[name] || 0) + (count > 0 ? 1 : 0);
  }
  if (process.env.SIM_STATS) console.log(mode, seeds.length, "runs, runs with each:", JSON.stringify(totals));  return { failures, totals };
}

// SIM_SEED=n runs (and prints) one seed; SIM_FROM, SIM_COUNT, SIM_STEPS and
// SIM_MODE (versioned, windows or fallback) explore further; SIM_STATS=1
// prints how many runs reached each situation.
const env = process.env;
const seedsFrom = (from, count) => env.SIM_SEED ? [Number(env.SIM_SEED)] : Array.from({ length: Number(env.SIM_COUNT || count) }, (_, i) => Number(env.SIM_FROM || from) + i);
const STEPS = Number(env.SIM_STEPS || 160);
const RUNS = { versioned: seedsFrom(1, 120), windows: seedsFrom(1, 80), fallback: seedsFrom(1, 50) };

describe("two devices against one server", () => {
  it.each([["versioned"], ["windows"], ["fallback"]])("keeps every device's changes (%s)", async mode => {
    if (env.SIM_MODE && env.SIM_MODE !== mode) return;
    const { failures, totals } = await runSeeds(RUNS[mode], { mode, steps: STEPS });
    expect(failures).toEqual([]);
    if (env.SIM_SEED || env.SIM_COUNT) return;
    // The runs reach the situations the checks are about (runs with at least
    // one; most runs have each, over half of them a lost send the other
    // device saved over, and some one buried under 16 or more of its saves or
    // eight or more failed sends of that day).
    const runs = RUNS[mode].length;
    expect(totals.relaunchedWithEdits).toBeGreaterThan(runs / 2);
    expect(totals.adopted).toBeGreaterThan(runs / 2);
    expect(totals.unshownEdits).toBeGreaterThan(runs / 2);
    expect(totals.lostSaves).toBeGreaterThan(runs / 2);
    if (mode !== "fallback") {
      expect(totals.conflicts).toBeGreaterThan(runs / 2);
      expect(totals.merged).toBeGreaterThan(runs / 2);
      expect(totals.overtaken).toBeGreaterThan(runs / 4);
      expect(totals.buried).toBeGreaterThan(runs / 40);
      expect(totals.failedRetries).toBeGreaterThan(runs / 40);
    }
    if (mode === "windows") {
      expect(totals.sharedJournal).toBeGreaterThan(runs / 4);
      // A lift edited from an older view than the window's own last save.
      expect(totals.staleSets).toBeGreaterThan(runs / 40);
    }
  }, 120_000);

  // Seeds that once failed, with what they found (each also has a plain
  // case in entrySyncReview.test.js). Later changes to the modules or to
  // this file can steer a seed elsewhere; the cases there stay put.
  it.each([
    [8, 160, "a launch read that failed showed a cached day again over a copy adopted meanwhile, and the next edit reverted it"],
    [138, 160, "an edit on a day dropped by a repaint from a trimmed cache was saved over a stale copy, taking the water off"],
    [121, 160, "a day edited back to its copy after a lost send skipped the save, leaving the sent food on the server"],
    [124, 160, "retries whose answers were lost pushed the send that was saved out of the kept attempts: water counted twice"],
    [73, 160, "the other device saved over a lost send; the food taken off after it came back"],
    [6, 160, "the other device's identical glass of water was taken for this device's lost send, losing a glass"],
    [1045, 260, "never-saved sends pushed the saved one out of the kept attempts: water counted twice"],
    [1157, 260, "a refresh during the launch read adopted a day the read then showed from its stale snapshot"],
    [5514, 400, "later sends pushed a lost send that was saved out of the eight kept: calories typed in counted twice"],
    [21074, 500, "later sends pushed a lost send that was saved out of the eight kept: a food taken off came back, water counted twice"],
    [21413, 500, "a set list edited from a cached day older than the device's own last write took off the sets that day did not show"],
    [7, 160, "both devices logged sets of one lift: the second to save had never shown the first's set and saved its list over it"],
    [102, 160, "both devices logged a set in the same open slot of a lift's grid, and the merge kept only one"],
    [76, 500, "in two windows, a set one window had taken into an open slot and the other kept in its place was listed twice", "windows"],
  ])("still keeps every change in seed %i (%i steps): %s", async (seed, steps, _found, mode = "versioned") => {
    if (env.SIM_SEED || (env.SIM_MODE && env.SIM_MODE !== mode)) return;
    const { failures } = await runSeeds([seed], { mode, steps });
    expect(failures).toEqual([]);
  });
});
