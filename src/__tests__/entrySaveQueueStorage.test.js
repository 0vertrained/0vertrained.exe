// @vitest-environment jsdom
// The save queue when the browser refuses what it relies on: its locks, or
// writes to storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The server as migration_v42 answers saves: ovt_save_entry and its receipts.
const db = vi.hoisted(() => ({ rows: new Map(), receipts: new Set(), seq: 10, rpcCalls: [], loseAnswer: () => false, held: null }));
vi.mock("../supabaseClient", () => {
  const receipted = (date, id) => db.receipts.has(date + "/" + id);
  function query(table) {
    const q = { filters: {} };
    q.select = () => q;
    q.eq = (key, value) => { q.filters[key] = value; return q; };
    q.in = (_key, values) => { q.filters.in = values; return q; };
    q.limit = count => { q.filters.limit = count; return q; };
    q.maybeSingle = async () => {
      const row = db.rows.get(q.filters.entry_date);
      return { data: row ? { payload: row.payload, updated_at: row.updated_at } : null, error: null };
    };
    q.then = (resolve, reject) => {
      const ids = table === "entry_save_receipts" && q.filters.limit !== 0 ? (q.filters.in || []).filter(id => receipted(q.filters.entry_date, id)) : [];
      return Promise.resolve({ data: ids.map(save_id => ({ save_id })), error: null }).then(resolve, reject);
    };
    return q;
  }
  return {
    supabase: {
      from: table => query(table),
      auth: { getUser: async () => ({ data: { user: { id: "alice" } } }) },
      rpc: async (_name, args) => {
        // A slow answer: the save held reaches the server when it is let go.
        if (db.held?.test(args)) {
          const { promise } = db.held;
          db.held = null;
          await promise;
        }
        db.rpcCalls.push(args);
        const date = args.p_entry_date;
        const row = db.rows.get(date);
        const retry = receipted(date, args.p_save);
        const current = !retry && (args.p_expected_updated_at === null ? !row : row?.updated_at === args.p_expected_updated_at);
        if (!current) {
          const asked = [...(args.p_pending || []), args.p_save];
          return { data: { saved: false, conflict: true, payload: row?.payload ?? null, updated_at: row?.updated_at ?? null, saved_ids: asked.filter(id => receipted(date, id)) }, error: null };
        }
        const updated_at = "v" + ++db.seq;
        db.rows.set(date, { payload: args.p_payload, updated_at });
        db.receipts.add(date + "/" + args.p_save);
        // Saved, but the answer never reaches the device.
        if (db.loseAnswer(args)) return { data: null, error: { message: "Failed to fetch" } };
        return { data: { saved: true, updated_at }, error: null };
      },
    },
  };
});

import { defaultDay } from "../constants";
import { entriesWindowCutoff } from "../data";
import { createEntrySaveQueue } from "../entrySaveQueue";
import { addFoodToDay, makeFoodItem } from "../foodLog";
import { readPendingSaves } from "../pendingSavesStore";

const day = "2026-10-26";
const water = { nutrition: { water: "8" } };
const more = { nutrition: { water: "16" } };
const tick = ms => vi.advanceTimersByTimeAsync(ms);
// Hold the next save (that passes `test`) until the returned function lets it go.
const holdNextSave = (test = () => true) => {
  let release;
  db.held = { test, promise: new Promise(resolve => { release = resolve; }) };
  return release;
};

beforeEach(() => {
  localStorage.clear();
  Object.assign(db, { rows: new Map(), receipts: new Set(), seq: 10, rpcCalls: [], loseAnswer: () => false, held: null });
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the browser's locks", () => {
  function harness(manager, { blockStorage = false, upload = vi.fn(async () => ({ ok: true })) } = {}) {
    if (blockStorage) {
      // Site data blocked for the origin: every storage call throws too.
      const denied = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
      for (const method of ["getItem", "setItem", "removeItem"]) vi.spyOn(Storage.prototype, method).mockImplementation(denied);
    }
    const notify = vi.fn();
    const queue = createEntrySaveQueue({ upload, notify, online: () => true, locks: () => manager });
    queue.open("alice");
    queue.start("alice");
    return { queue, upload, notify, last: () => notify.mock.calls.at(-1)[0] };
  }
  const refused = () => new DOMException("Access to the Locks API is denied in this context.", "SecurityError");
  // An upload whose answer the queue can't read: the run itself throws.
  const breaking = () => {
    const upload = vi.fn(async () => upload.readable ? { ok: true } : { get ok() { throw new Error("unreadable answer"); } });
    return upload;
  };

  it("uploads without them once the browser refuses them (site data blocked)", async () => {
    // Chromium and Firefox answer with a rejected promise, not a throw.
    const manager = { request: vi.fn(() => Promise.reject(refused())) };
    const { queue, upload, notify, last } = harness(manager, { blockStorage: true });
    expect(queue.stage("alice", { [day]: water })).toBe(false);
    await tick(700);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    const notified = notify.mock.calls.length;
    await tick(60_000);
    expect(notify.mock.calls.length).toBe(notified);
    expect(last().failed).toBe(false);
    // The refusal holds for the page: later days don't ask again.
    queue.stage("alice", { [day]: more });
    await tick(700);
    expect(manager.request).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenLastCalledWith(day, more, "alice");
    expect(queue.pending()).toEqual({});
  });

  it("uploads without them when the request throws at once", async () => {
    const manager = { request: vi.fn(() => { throw refused(); }) };
    const { queue, upload } = harness(manager);
    expect(queue.stage("alice", { [day]: water })).toBe(true);
    await tick(700);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("backs off, without sending unlocked, when a refusal may pass (a document not fully active)", async () => {
    const manager = { request: vi.fn().mockRejectedValueOnce(new DOMException("Not fully active.", "InvalidStateError")).mockImplementation(async (_name, callback) => callback()) };
    const { queue, upload, last } = harness(manager);
    queue.stage("alice", { [day]: water });
    await tick(700);
    expect(upload).not.toHaveBeenCalled();
    expect(last().failed).toBe(true);
    await tick(999);
    expect(manager.request).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledExactlyOnceWith(day, water, "alice");
    expect(queue.pending()).toEqual({});
    expect(last().failed).toBe(false);
  });

  it("backs off and says so when the upload fails inside the lock, and never sends it again unlocked", async () => {
    const manager = { request: vi.fn(async (_name, callback) => callback()) };
    const { queue, upload, notify, last } = harness(manager, { upload: breaking() });
    queue.stage("alice", { [day]: water });
    await tick(700);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(last().failed).toBe(true);
    expect(last().pending).toEqual({ [day]: water });
    // One second before the next try, then two: no spin.
    const notified = notify.mock.calls.length;
    await tick(999);
    expect(manager.request).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.length).toBe(notified);
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(2);
    await tick(1999);
    expect(manager.request).toHaveBeenCalledTimes(2);
    upload.readable = true;
    await tick(1);
    expect(manager.request).toHaveBeenCalledTimes(3);
    // Each send ran inside the lock.
    expect(upload).toHaveBeenCalledTimes(3);
    expect(queue.pending()).toEqual({});
    expect(last().failed).toBe(false);
  });

  it("backs off without them too when the upload fails", async () => {
    const { queue, upload, last } = harness(undefined, { upload: breaking() });
    queue.stage("alice", { [day]: water });
    await tick(700);
    await tick(100);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(last().failed).toBe(true);
    upload.readable = true;
    await tick(900);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(queue.pending()).toEqual({});
  });

  it("never sends a day again at once over and over, whatever leaves it waiting", async () => {
    // A lock manager that answers without ever running the upload.
    const manager = { request: vi.fn(async () => {}) };
    const { queue, upload, last } = harness(manager);
    queue.stage("alice", { [day]: water });
    await tick(700);
    await tick(100);
    expect(manager.request.mock.calls.length).toBeLessThanOrEqual(3);
    expect(last().failed).toBe(true);
    await tick(60_000);
    expect(manager.request.mock.calls.length).toBeLessThan(20);
    expect(upload).not.toHaveBeenCalled();
    expect(queue.pending()).toEqual({ [day]: water });
  });
});

// Each window has its own copy of the modules, as each tab does; they share
// storage.
async function openWindow(upload, options = {}) {
  vi.resetModules();
  const { createEntrySaveQueue: create } = await import("../entrySaveQueue");
  const queue = create({ upload, notify: () => {}, online: () => true, locks: () => undefined, ...options });
  queue.open("alice");
  return queue;
}
const store = () => import("../pendingSavesStore");
function failWrites(test) {
  const setItem = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
    if (test(key, value)) throw new DOMException("full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
}
const flush = async (...queues) => {
  for (const queue of queues) {
    queue.start("alice");
    await tick(700);
    await queue.whenIdle();
  }
};

describe("edits whose copies can't be stored", () => {
  const banana = { nutrition: { meals: [{ id: "banana" }] } };
  const apple = { nutrition: { meals: [{ id: "apple" }] } };
  const failBases = () => failWrites(key => key.startsWith("ovt-pending-bases"));

  it.each([["the window that staged last"], ["the window that staged first"]])("keeps both windows' edits of a day, %s uploading first", async first => {
    const upload = vi.fn(async () => ({ ok: true }));
    const w1 = await openWindow(upload);
    const w2 = await openWindow(upload);
    failBases();
    // W2 logs a banana; W1, not showing it, logs an apple on its own view.
    expect(w2.stage("alice", { [day]: banana }, { requireDurable: true })).toBe(true);
    expect(w1.stage("alice", { [day]: apple }, { requireDurable: true })).toBe(true);
    const s = await store();
    expect(s.pendingEdits(s.readPendingEdits("alice"), day).map(edit => edit.payload)).toEqual([banana, apple]);
    expect(Object.values(s.readQueuedEdits("alice")).flat().map(edit => edit.id)).not.toContain("journaled");
    await (first === "the window that staged last" ? flush(w1, w2) : flush(w2, w1));
    expect(upload.mock.calls.map(call => call[1])).toEqual([banana, apple]);
    expect(s.readPendingSaves("alice")).toEqual({});
    expect(w1.pending()).toEqual({});
    expect(w2.pending()).toEqual({});
  });

  it("keeps both after a later write of another day loses the copies", async () => {
    const upload = vi.fn(async () => ({ ok: true }));
    const w1 = await openWindow(upload);
    const w2 = await openWindow(upload);
    const once = failBases();
    expect(w2.stage("alice", { [day]: banana })).toBe(true);
    once.mockRestore();
    expect(w1.stage("alice", { [day]: apple })).toBe(true);
    failBases();
    expect(w2.stage("alice", { "2026-10-27": water })).toBe(true);
    const s = await store();
    expect(s.pendingEdits(s.readPendingEdits("alice"), day).map(edit => edit.payload)).toEqual([banana, apple]);
    await flush(w1, w2);
    expect(upload.mock.calls.filter(call => call[0] === day).map(call => call[1])).toEqual([banana, apple]);
    expect(s.readPendingSaves("alice")).toEqual({});
  });

  it("keeps both on a day journaled before edits had ids", async () => {
    // As the version before ids wrote it: the journal and a copy with no id.
    const oats = { nutrition: { meals: [{ id: "banana" }, { id: "oats" }] } };
    localStorage.setItem("ovt-pending-saves-v1-alice", JSON.stringify({ [day]: banana }));
    localStorage.setItem("ovt-pending-bases-v1-alice", JSON.stringify({ [day]: { payload: null, version: null } }));
    const upload = vi.fn(async () => ({ ok: true }));
    const w1 = await openWindow(upload);
    const w2 = await openWindow(upload);
    // Both show the banana; W2 adds oats to it, then W1 an apple to its own view.
    expect(w2.stage("alice", { [day]: oats })).toBe(true);
    expect(w1.stage("alice", { [day]: apple }, { requireDurable: true })).toBe(true);
    const s = await store();
    expect(s.readQueuedEdits("alice")[day].map(edit => edit.id)).not.toContain("journaled");
    failBases();
    expect(w2.stage("alice", { "2026-10-27": water })).toBe(true);
    expect(s.pendingEdits(s.readPendingEdits("alice"), day).map(edit => edit.payload)).toEqual([oats, apple]);
    await flush(w2, w1);
    expect(upload.mock.calls.filter(call => call[0] === day).map(call => call[1])).toEqual([oats, apple]);
    expect(s.readPendingSaves("alice")).toEqual({});
    expect(w1.pending()).toEqual({});
  });

  it("keeps each edit's id, and the other days' copies, when one day's copy is too big", async () => {
    const s = await store();
    const big = { meals: [{ name: "x".repeat(12_000) }] };
    const attempts = Array.from({ length: 64 }, (_, i) => ({ id: "a" + i, expected: "v1", saving: big, local: { ...big, n: i } }));
    const small = { payload: null, version: null, pair: "p2" };
    expect(s.writePendingBases("alice", { [day]: small, "2026-10-20": { payload: big, version: "v1", attempts, pair: "pE" } })).toBe(false);
    expect(s.readPendingBases("alice")).toEqual({ [day]: small, "2026-10-20": { pair: "pE" } });
    // No copy is kept for the big day: it is saved as this device's day.
    expect(s.pendingCopy(s.readPendingBases("alice")["2026-10-20"])).toBeNull();
  });

  it("keeps each edit's id when storage has no room for the copies", async () => {
    const s = await store();
    const copy = { payload: { meals: [{ name: "x".repeat(2_000) }] }, version: "v1", pair: "p1" };
    failWrites((key, value) => key.startsWith("ovt-pending-bases") && value.length > 100);
    expect(s.writePendingBases("alice", { [day]: copy })).toBe(false);
    expect(s.readPendingBases("alice")).toEqual({ [day]: { pair: "p1" } });
  });

  it("takes an edit stored both ways for one, but never two different edits", async () => {
    const s = await store();
    const read = (queued, pair, payload = banana) => s.pendingEdits({ journal: { [day]: payload }, bases: pair ? { [day]: { pair } } : {}, queued: { [day]: queued } }, day);
    // Moving between the journal and the earlier edits.
    expect(read([{ id: "a", payload: banana, copy: null }], "a").map(edit => edit.id)).toEqual(["a"]);
    // The same, its id lost with the copies.
    expect(read([{ id: "a", payload: banana, copy: null }], null).map(edit => edit.id)).toEqual(["a"]);
    // Two edits without ids, or with only one, are two edits.
    expect(read([{ id: "journaled", payload: banana, copy: null }], null, apple).map(edit => edit.payload)).toEqual([banana, apple]);
    expect(read([{ id: "a", payload: banana, copy: null }], null, apple).map(edit => edit.payload)).toEqual([banana, apple]);
    // Two windows' edits with the same content are two edits.
    expect(read([{ id: "a", payload: banana, copy: null }], "b").map(edit => edit.id)).toEqual(["a", "b"]);
  });
});

// Real saves (saveEntry and entrySync) against the server above, in windows
// that share storage and the browser's locks.
const D = entriesWindowCutoff(0);
const E = entriesWindowCutoff(1);
const food = id => makeFoodItem({ name: id, calories: 100, protein: 1 }, { id, at: "2026-12-01T08:00:00Z" });
const withFood = (day, id) => ({ ...day, nutrition: addFoodToDay(day.nutrition, food(id)) });
const withBanana = day => withFood(day, "banana");
const withWater = (day, ounces) => ({ ...day, nutrition: { ...day.nutrition, water: String(Number(day.nutrition.water || 0) + ounces) } });
const server = () => db.rows.get(D)?.payload;
const foods = () => server().nutrition.meals.map(item => item.id);
let tails;
const locks = {
  request(name, callback) {
    const run = (tails.get(name) || Promise.resolve()).then(() => callback({ name }));
    tails.set(name, run.catch(() => {}));
    return run;
  },
};
// A window as the launch read left it: by default it shows D and E as the
// server had them.
async function openSaver(remember = sync => sync.rememberServerDays("alice", { [D]: defaultDay(), [E]: defaultDay() }, { [D]: "v1", [E]: null }), options = {}) {
  vi.resetModules();
  const [data, sync, { createEntrySaveQueue: create }] = await Promise.all([import("../data"), import("../entrySync"), import("../entrySaveQueue")]);
  data.setCachedUserId("alice");
  const queue = create({ upload: data.saveEntry, notify: () => {}, online: () => true, locks: () => locks, ...options });
  queue.open("alice");
  remember(sync);
  return queue;
}
const settle = async (...queues) => {
  for (let i = 0; i < 8; i++) {
    await tick(2000);
    await Promise.all(queues.map(queue => queue.whenIdle()));
  }
};

describe("a window whose own write of a day fails", () => {
  beforeEach(() => {
    tails = new Map();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
  });
  // Only the next write of the earlier edits fails (it is the larger one).
  const failQueuedOnce = () => {
    let failures = 0;
    return failWrites(key => key.startsWith("ovt-pending-queued") && failures++ === 0);
  };
  // W2 logs a banana on D and stops before sending it; W1, which has nothing
  // waiting for D, then logs a glass of water on D.
  async function bananaWaits() {
    const w1 = await openSaver();
    const w2 = await openSaver();
    w1.start("alice");
    expect(w2.stage("alice", { [D]: withBanana(defaultDay()) })).toBe(true);
    return { w1, w2 };
  }

  it("saves the other window's waiting edit first, and its own after", async () => {
    const { w1, w2 } = await bananaWaits();
    failQueuedOnce();
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(false);
    await settle(w1);
    expect(foods()).toEqual(["banana"]);
    expect(server().nutrition.water).toBe("8");
    expect(readPendingSaves("alice")).toEqual({});
    // The other window finds its edit saved.
    const sends = db.rpcCalls.length;
    w2.start("alice");
    await settle(w1, w2);
    expect(db.rpcCalls.length).toBe(sends);
    expect(w2.pending()).toEqual({});
  });

  it("keeps both when its own send's answer is lost and it closes before trying again", async () => {
    const { w1 } = await bananaWaits();
    failQueuedOnce();
    let lost = 0;
    db.loseAnswer = args => args.p_payload.nutrition.water === "8" && lost++ === 0;
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(false);
    await tick(800);
    await w1.whenIdle();
    w1.suspend();
    const next = await openSaver();
    next.start("alice");
    await settle(next);
    expect(foods()).toEqual(["banana"]);
    expect(server().nutrition.water).toBe("8");
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("doesn't take another window's edit of a day for its own after a write of another day failed", async () => {
    const w1 = await openSaver();
    const w2 = await openSaver();
    w1.start("alice");
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(true);
    const once = failWrites(() => true);
    expect(w1.stage("alice", { [E]: withWater(defaultDay(), 8) })).toBe(false);
    once.mockRestore();
    expect(w2.stage("alice", { [D]: withBanana(defaultDay()) })).toBe(true);
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 16) })).toBe(true);
    await settle(w1);
    expect(foods()).toEqual(["banana"]);
    expect(server().nutrition.water).toBe("16");
    w2.start("alice");
    await settle(w1, w2);
    expect(server().nutrition.water).toBe("16");
    expect(w2.pending()).toEqual({});
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("saves an edit whose write failed once, when the next edit of the day is stored", async () => {
    const w1 = await openSaver();
    w1.start("alice");
    const once = failWrites(() => true);
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(false);
    once.mockRestore();
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 16) })).toBe(true);
    await settle(w1);
    expect(server().nutrition.water).toBe("16");
    expect(w1.pending()).toEqual({});
  });

  describe("and that stores its next edit while another window's edit of the day is sent", () => {
    const apple = withFood(defaultDay(), "apple");
    const orange = withFood(defaultDay(), "orange");
    // W1 opened when D had no row; the phone then logged an apple, and W2,
    // showing it, a banana that waits. W1, not showing either, logs an
    // orange when storage has no room for it.
    async function orangeUnstored() {
      const w1 = await openSaver(sync => sync.rememberEmptyDay("alice", D));
      db.rows.set(D, { payload: apple, updated_at: "v1" });
      const w2 = await openSaver(sync => sync.rememberServerDays("alice", { [D]: apple }, { [D]: "v1" }));
      expect(w2.stage("alice", { [D]: withFood(apple, "banana") })).toBe(true);
      const full = failWrites(key => key.startsWith("ovt-pending-"));
      expect(w1.stage("alice", { [D]: orange })).toBe(false);
      full.mockRestore();
      return w1;
    }
    const allKept = () => {
      expect(foods().sort()).toEqual(["apple", "banana", "orange"]);
      expect(server().nutrition.water).toBe("8");
      expect(readPendingSaves("alice")).toEqual({});
    };

    it("builds it on the day it shows, not on the other window's", async () => {
      const w1 = await orangeUnstored();
      // W1's run sends W2's banana first, and its answer is slow.
      const release = holdNextSave();
      w1.start("alice");
      await tick(800);
      expect(db.rpcCalls).toEqual([]);
      // Storage has room again: W1 logs a glass of water.
      expect(w1.stage("alice", { [D]: withWater(orange, 8) })).toBe(true);
      release();
      await settle(w1);
      allKept();
    });

    it("builds it on the day it shows after the send of its unstored edit lost its answer", async () => {
      const w1 = await orangeUnstored();
      // W2's banana is saved first; W1's orange is saved, but its answer is lost.
      db.loseAnswer = args => args.p_payload.nutrition.meals.some(item => item.id === "orange");
      w1.start("alice");
      await tick(800);
      await w1.whenIdle();
      db.loseAnswer = () => false;
      expect(foods().sort()).toEqual(["apple", "banana", "orange"]);
      // W2 logs a yogurt on the day it shows; W1 sends it first again.
      const w2 = await openSaver(sync => sync.rememberServerDays("alice", { [D]: db.rows.get(D).payload }, { [D]: db.rows.get(D).updated_at }));
      w2.suspend();
      expect(w2.stage("alice", { [D]: withFood(db.rows.get(D).payload, "yogurt") })).toBe(true);
      const release = holdNextSave();
      await tick(2000);
      expect(w1.stage("alice", { [D]: withWater(orange, 8) })).toBe(true);
      release();
      await settle(w1);
      expect(foods().sort()).toEqual(["apple", "banana", "orange", "yogurt"]);
      expect(server().nutrition.water).toBe("8");
      expect(readPendingSaves("alice")).toEqual({});
    });

    it("builds it on the saved day when it is stored after the run", async () => {
      const w1 = await orangeUnstored();
      const release = holdNextSave();
      w1.start("alice");
      await tick(800);
      release();
      await settle(w1);
      expect(w1.pending()).toEqual({});
      expect(w1.stage("alice", { [D]: withWater(server(), 8) })).toBe(true);
      await settle(w1);
      allKept();
    });
  });

  it("keeps the sends of its unstored edit with the edit it stores while that is sent", async () => {
    const w1 = await openSaver();
    w1.suspend();
    // A glass of water is stored; storage has no room for the second.
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(true);
    const full = failWrites(key => key.startsWith("ovt-pending-"));
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 16) })).toBe(false);
    full.mockRestore();
    // The first is saved; the second's send is slow.
    const release = holdNextSave(args => args.p_payload.nutrition.water === "16");
    w1.start("alice");
    await tick(800);
    expect(server().nutrition.water).toBe("8");
    // Meanwhile the phone logs an apple, and W1 a third glass, stored.
    db.rows.set(D, { payload: withFood(server(), "apple"), updated_at: "v" + ++db.seq });
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 24) })).toBe(true);
    // The second glass is sent again over the apple and saved, but that
    // answer is lost.
    db.loseAnswer = args => args.p_payload.nutrition.meals.length > 0 && args.p_payload.nutrition.water === "16";
    release();
    await tick(0);
    await w1.whenIdle();
    db.loseAnswer = () => false;
    expect(server().nutrition.water).toBe("16");
    await settle(w1);
    expect(foods()).toEqual(["apple"]);
    expect(server().nutrition.water).toBe("24");
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("reports the days whose edit storage couldn't take until each is stored or saved", async () => {
    const states = [];
    const w1 = await openSaver(undefined, { notify: state => states.push(state) });
    const unstored = () => states.at(-1).unstored;
    expect(unstored()).toEqual([]);
    const full = failWrites(() => true);
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8), [E]: withWater(defaultDay(), 8) })).toBe(false);
    full.mockRestore();
    expect(unstored()).toEqual([D, E]);
    expect(states.at(-1).storageRisk).toBe(true);
    // Stored with its next edit.
    expect(w1.stage("alice", { [E]: withWater(defaultDay(), 16) })).toBe(true);
    expect(unstored()).toEqual([D]);
    // Saved from memory.
    w1.start("alice");
    await settle(w1);
    expect(unstored()).toEqual([]);
    expect(server().nutrition.water).toBe("8");
  });

  it("reports an edit carried onto a merged save that storage can't take before the merged day is shown", async () => {
    const states = [];
    const w1 = await openSaver(undefined, { notify: state => states.push(state) });
    let unstoredWhenShown = null;
    w1.onMerged(() => { unstoredWhenShown = states.at(-1).unstored; });
    w1.start("alice");
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(true);
    const release = holdNextSave();
    await tick(700);
    // The phone logs an apple; this window adds a glass while its first is sent.
    db.rows.set(D, { payload: withFood(defaultDay(), "apple"), updated_at: "v" + ++db.seq });
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 16) })).toBe(true);
    // The send merges the apple in; storage has no room for the edit carried
    // onto it (the journal with the apple is the larger one).
    const full = failWrites((key, value) => key.startsWith("ovt-pending-saves") && value.includes("apple"));
    release();
    await tick(0);
    await w1.whenIdle();
    full.mockRestore();
    expect(unstoredWhenShown).toEqual([D]);
    await settle(w1);
    expect(foods()).toEqual(["apple"]);
    expect(server().nutrition.water).toBe("16");
    expect(states.at(-1).unstored).toEqual([]);
  });

  it("saves an edit whose write failed over the stored one it was made on, once", async () => {
    const w1 = await openSaver();
    w1.start("alice");
    w1.suspend();
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 8) })).toBe(true);
    const once = failWrites(() => true);
    expect(w1.stage("alice", { [D]: withWater(defaultDay(), 16) })).toBe(false);
    once.mockRestore();
    w1.start("alice");
    await settle(w1);
    expect(server().nutrition.water).toBe("16");
    expect(readPendingSaves("alice")).toEqual({});
  });
});

describe("edits stored without an id of their own", () => {
  // A day journaled by the version before ids (the journal alone), or one
  // whose id was lost with the copies, reads as "journaled".
  const glass = withWater(defaultDay(), 8);
  beforeEach(() => {
    tails = new Map();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
  });

  it("finds its edit once it is saved, though another window stored an edit after it meanwhile", async () => {
    localStorage.setItem("ovt-pending-saves-v1-alice", JSON.stringify({ [D]: glass }));
    const w1 = await openSaver();
    const w2 = await openSaver();
    // W1 adds a banana to the waiting glass; W2 finds it carried in W1's edit.
    expect(w1.stage("alice", { [D]: withBanana(glass) })).toBe(true);
    w2.start("alice");
    await tick(0);
    await w2.whenIdle();
    expect(w2.pending()).toEqual({});
    // W1's save is slow; meanwhile W2 logs an apple on the day it shows.
    const release = holdNextSave();
    w1.start("alice");
    await tick(0);
    expect(w2.stage("alice", { [D]: withFood(glass, "apple") })).toBe(true);
    release();
    await tick(0);
    await w1.whenIdle();
    expect(foods()).toEqual(["banana"]);
    // The phone logs an orange before W2's apple goes out.
    db.rows.set(D, { payload: withFood(server(), "orange"), updated_at: "v" + ++db.seq });
    await settle(w1, w2);
    expect(foods().sort()).toEqual(["apple", "banana", "orange"]);
    expect(server().nutrition.water).toBe("8");
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("saves an earlier edit the version before stored as \"journaled\" once", async () => {
    // Another device logged an apple after both edits were made on v1: a
    // glass of water, then another window's banana.
    db.rows.set(D, { payload: withFood(defaultDay(), "apple"), updated_at: "v2" });
    const copy = { payload: defaultDay(), version: "v1" };
    localStorage.setItem("ovt-pending-saves-v1-alice", JSON.stringify({ [D]: withBanana(defaultDay()) }));
    localStorage.setItem("ovt-pending-bases-v1-alice", JSON.stringify({ [D]: { ...copy, pair: "pY" } }));
    localStorage.setItem("ovt-pending-queued-v1-alice", JSON.stringify({ [D]: [{ id: "journaled", payload: glass, copy }] }));
    const w1 = await openSaver(() => {});
    w1.start("alice");
    await settle(w1);
    expect(foods().sort()).toEqual(["apple", "banana"]);
    expect(server().nutrition.water).toBe("8");
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("stores an earlier edit given an id of its own once, though the journal can't be written", async () => {
    const s = await store();
    const banana = withBanana(defaultDay());
    localStorage.setItem("ovt-pending-saves-v1-alice", JSON.stringify({ [D]: glass }));
    localStorage.setItem("ovt-pending-bases-v1-alice", JSON.stringify({ [D]: { payload: null, version: null, pair: "p2" } }));
    localStorage.setItem("ovt-pending-queued-v1-alice", JSON.stringify({ [D]: [{ id: "journaled", payload: banana, copy: null }] }));
    const stored = s.readPendingEdits("alice");
    const edits = s.pendingEdits(stored, D);
    edits[0].id = s.newEditId();
    s.setPendingEdits(stored, D, edits);
    failWrites(key => key.startsWith("ovt-pending-saves"));
    expect(s.writePendingEdits("alice", stored)).toBe(false);
    expect(s.pendingEdits(s.readPendingEdits("alice"), D).map(edit => edit.payload)).toEqual([banana, glass]);
  });
});

describe("an edit left among the earlier edits by a write that stopped halfway", () => {
  const glass = withWater(defaultDay(), 8);
  // W2 logs a banana, then W1 a glass of water on the day it shows. W2 adds
  // an orange to its banana; storage has no room for the journal, so W1's
  // glass is stored both ways (among the earlier edits and journaled). W1
  // then adds an apple to its glass, and storage has no room to drop the
  // glass from the earlier edits.
  async function glassStoredTwice() {
    const w1 = await openSaver();
    const w2 = await openSaver();
    expect(w2.stage("alice", { [D]: withBanana(defaultDay()) })).toBe(true);
    expect(w1.stage("alice", { [D]: glass })).toBe(true);
    const journalFull = failWrites(key => key.startsWith("ovt-pending-saves"));
    expect(w2.stage("alice", { [D]: withFood(withBanana(defaultDay()), "orange") })).toBe(false);
    journalFull.mockRestore();
    let queuedWrites = 0;
    const lastStepFails = failWrites(key => key.startsWith("ovt-pending-queued") && ++queuedWrites === 2);
    expect(w1.stage("alice", { [D]: withFood(glass, "apple") })).toBe(true);
    expect(queuedWrites).toBe(2);
    lastStepFails.mockRestore();
    return { w1, w2 };
  }

  beforeEach(() => {
    tails = new Map();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
  });

  it("is read as the window's edit as it was stored last", async () => {
    await glassStoredTwice();
    const s = await store();
    const edits = s.pendingEdits(s.readPendingEdits("alice"), D);
    expect(edits.map(edit => edit.payload)).toEqual([withBanana(defaultDay()), withFood(glass, "apple")]);
  });

  it("is saved once, with what the window added to it since", async () => {
    const { w1, w2 } = await glassStoredTwice();
    // W1 adds a pear before anything goes out.
    expect(w1.stage("alice", { [D]: withFood(withFood(glass, "apple"), "pear") })).toBe(true);
    w1.start("alice");
    w2.start("alice");
    await settle(w1, w2);
    expect(foods().sort()).toEqual(["apple", "banana", "orange", "pear"]);
    expect(server().nutrition.water).toBe("8");
    expect(readPendingSaves("alice")).toEqual({});
  });
});

describe("an edit the journal can't take, and the cache windows share", () => {
  const settings = { onboarded: true };
  // A window as App.jsx opens it: the cached days, then the journal's over
  // them. A cached day the journal doesn't have is taken for the server's.
  // The queue's unstored days are held out of the cache, as App.jsx does.
  async function bootWindow({ online = () => true } = {}) {
    vi.resetModules();
    const [data, sync, cache, { createEntrySaveQueue: create }] = await Promise.all([
      import("../data"), import("../entrySync"), import("../appDataCache"), import("../entrySaveQueue"),
    ]);
    data.setCachedUserId("alice");
    const win = { sync, cache, shown: {} };
    win.queue = create({ upload: data.saveEntry, notify: state => cache.holdCachedDays(state.owner, state.unstored), online, locks: () => locks });
    win.queue.onMerged((day, sent, merged) => {
      win.shown = { ...win.shown, [day]: win.shown[day] ? sync.mergeEntryDay(sent, win.shown[day], merged) : merged };
    });
    const cached = cache.readCache("alice");
    const storedPending = win.queue.open("alice");
    sync.forgetServerDays("alice", Object.keys(storedPending).filter(date => !sync.serverCopy("alice", date)));
    win.shown = { ...cached?.entries, ...storedPending };
    if (cached) sync.rememberServerDays("alice", sync.omitDays(cached.entries, storedPending));
    // updateEntryAtDate: the edit is staged, then the cache written.
    win.edit = (date, change) => {
      if (!win.shown[date]) sync.rememberEmptyDay("alice", date);
      const updated = change(win.shown[date] || defaultDay());
      const stored = win.queue.stage("alice", { [date]: updated });
      win.shown = { ...win.shown, [date]: updated };
      cache.writeCache("alice", { entries: win.shown, program: {}, settings, myUsername: null });
      return stored;
    };
    return win;
  }
  const journalFull = () => failWrites(key => key.startsWith("ovt-pending-saves"));

  beforeEach(() => {
    tails = new Map();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("counts a glass logged in each window once, when the first one's couldn't be stored", async () => {
    // W2, offline, logs a glass on D, which it doesn't have; storage has no
    // room for the journal, so the glass lives in W2 alone.
    let w2Online = false;
    const w2 = await bootWindow({ online: () => w2Online });
    const full = journalFull();
    expect(w2.edit(D, day => withWater(day, 8))).toBe(false);
    full.mockRestore();
    // W1 opens and logs a glass on the day it shows.
    const w1 = await bootWindow();
    w1.edit(D, day => withWater(day, 8));
    w1.queue.start("alice");
    await settle(w1.queue);
    // W2 is back online and sends its glass.
    w2Online = true;
    w2.queue.start("alice");
    await settle(w1.queue, w2.queue);
    expect(server().nutrition.water).toBe("16");
    expect(w2.shown[D].nutrition.water).toBe("16");
    expect(readPendingSaves("alice")).toEqual({});
  });

  it("keeps a food taken off once it is saved, when it was logged in a window that couldn't store it", async () => {
    // Both windows open on D with an apple; W2, offline, logs a kiwi that
    // storage has no room for.
    const apple = withFood(defaultDay(), "apple");
    db.rows.set(D, { payload: apple, updated_at: "v1" });
    localStorage.setItem("ovt-cache-alice", JSON.stringify({ version: "1", timestamp: 1, entries: { [D]: apple }, program: {}, settings, myUsername: null }));
    let w2Online = false;
    const w2 = await bootWindow({ online: () => w2Online });
    const full = journalFull();
    expect(w2.edit(D, day => withFood(day, "kiwi"))).toBe(false);
    full.mockRestore();
    // W1 opens: the kiwi is saved nowhere yet, so it isn't W1's to show.
    // (Storage made room for the journal from the cache first, so W1 may
    // not have D at all until it reads it.)
    const w1 = await bootWindow();
    expect(w1.shown[D]?.nutrition.meals.map(item => item.id) ?? []).not.toContain("kiwi");
    w1.queue.start("alice");
    // W2 saves the kiwi; W1 reads the day again and takes the kiwi off.
    w2Online = true;
    w2.queue.start("alice");
    await settle(w1.queue, w2.queue);
    expect(foods()).toEqual(["apple", "kiwi"]);
    const rows = [{ entry_date: D, ...db.rows.get(D) }];
    w1.shown = { ...w1.shown, ...w1.sync.adoptServerRows("alice", w1.shown, rows, { pending: w1.queue.pending() }) };
    w1.edit(D, day => ({ ...day, nutrition: { ...day.nutrition, meals: day.nutrition.meals.filter(item => item.id !== "kiwi") } }));
    await settle(w1.queue, w2.queue);
    expect(foods()).toEqual(["apple"]);
    expect(readPendingSaves("alice")).toEqual({});
  });
});
