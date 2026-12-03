// @vitest-environment jsdom
// The save queue when the browser refuses what it relies on: its locks, or
// writes to storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The server as migration_v42 answers saves: ovt_save_entry and its receipts.
const db = vi.hoisted(() => ({ rows: new Map(), receipts: new Set(), seq: 10, rpcCalls: [], loseAnswer: () => false }));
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

beforeEach(() => {
  localStorage.clear();
  Object.assign(db, { rows: new Map(), receipts: new Set(), seq: 10, rpcCalls: [], loseAnswer: () => false });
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

describe("a window whose own write of a day fails", () => {
  // Real saves (saveEntry and entrySync) against the server above. The
  // windows share storage and the browser's locks.
  const D = entriesWindowCutoff(0);
  const E = entriesWindowCutoff(1);
  const banana = makeFoodItem({ name: "banana", calories: 100, protein: 1 }, { id: "banana", at: "2026-12-01T08:00:00Z" });
  const withBanana = day => ({ ...day, nutrition: addFoodToDay(day.nutrition, banana) });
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
  beforeEach(() => {
    tails = new Map();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.rows.set(D, { payload: defaultDay(), updated_at: "v1" });
  });
  async function openSaver() {
    vi.resetModules();
    const [data, sync, { createEntrySaveQueue: create }] = await Promise.all([import("../data"), import("../entrySync"), import("../entrySaveQueue")]);
    data.setCachedUserId("alice");
    const queue = create({ upload: data.saveEntry, notify: () => {}, online: () => true, locks: () => locks });
    queue.open("alice");
    sync.rememberServerDays("alice", { [D]: defaultDay(), [E]: defaultDay() }, { [D]: "v1", [E]: null });
    return queue;
  }
  const settle = async (...queues) => {
    for (let i = 0; i < 8; i++) {
      await tick(2000);
      await Promise.all(queues.map(queue => queue.whenIdle()));
    }
  };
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
