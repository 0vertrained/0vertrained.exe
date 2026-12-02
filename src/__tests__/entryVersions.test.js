// Saves name the server version their day was built on (migration_v42's
// ovt_save_entry). Another device's save in between is merged, not replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: new Map(), rpcCalls: [], upserts: [], reads: 0, seq: 0, rpcMissing: false, failRead: false, beforeRpc: null, session: "alice" }));

vi.mock("../supabaseClient", () => {
  function query(table) {
    const q = { filters: {} };
    q.select = () => q;
    q.eq = (key, value) => { q.filters[key] = value; return q; };
    q.gte = (key, value) => { q.filters.gte = value; return q; };
    q.in = () => q;
    q.limit = () => q;
    q.order = () => q;
    q.range = async () => q.then(result => result);
    q.maybeSingle = async () => {
      db.reads += 1;
      if (db.failRead) return { data: null, error: { message: "offline" } };
      const row = db.rows.get(q.filters.entry_date);
      return { data: row ? { payload: row.payload, updated_at: row.updated_at } : null, error: null };
    };
    q.upsert = async (row) => {
      db.upserts.push(row);
      db.rows.set(row.entry_date, { payload: row.payload, updated_at: "v" + ++db.seq });
      return { error: null };
    };
    // No send of these days was saved (entry_save_receipts holds none).
    q.then = (resolve, reject) => Promise.resolve(table === "entry_save_receipts" ? { data: [], error: null } : {
      data: [...db.rows].filter(([date]) => !q.filters.gte || date >= q.filters.gte).map(([entry_date, row]) => ({ entry_date, ...row })),
      error: null,
    }).then(resolve, reject);
    return q;
  }
  return {
    supabase: {
      from: table => query(table),
      auth: { getUser: async () => ({ data: { user: { id: "alice" } } }) },
      rpc: async (name, args) => {
        db.rpcCalls.push({ name, ...args });
        if (db.rpcMissing) return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
        if (args.p_owner !== db.session) return { data: null, error: { code: "42501", message: "Sign in to the same account before saving." } };
        db.beforeRpc?.();
        const row = db.rows.get(args.p_entry_date);
        const current = args.p_expected_updated_at === null ? !row : row?.updated_at === args.p_expected_updated_at;
        if (!current) return { data: { saved: false, conflict: true, payload: row?.payload ?? null, updated_at: row?.updated_at ?? null }, error: null };
        const updated_at = "v" + ++db.seq;
        db.rows.set(args.p_entry_date, { payload: args.p_payload, updated_at });
        return { data: { saved: true, updated_at }, error: null };
      },
    },
  };
});

import { defaultDay } from "../constants";
import { loadEntryForLog, loadRecentEntries, loadRecentEntryRows, saveEntry, setCachedUserId, entriesWindowCutoff } from "../data";
import { coverServerDays, forgetOtherAccounts, rememberServerDays, serverCopy } from "../entrySync";

// Yesterday and today: inside every read window whenever the test runs.
const DATE = entriesWindowCutoff(1);
const TODAY = entriesWindowCutoff(0);
const day = (change = {}) => {
  const base = defaultDay();
  return { ...base, workout: { ...base.workout, ...change.workout }, nutrition: { ...base.nutrition, ...change.nutrition }, body: { ...base.body, ...change.body } };
};
const breakfast = { id: "m1", name: "Oats", calories: 400 };
const benchSet = { Bench: { sets: [{ done: true, weight: "100", reps: "8" }] } };
const morning = day();
const phone = day({ workout: { exercises: benchSet } });
const web = day({ nutrition: { calories: "400", meals: [breakfast] } });

beforeEach(() => {
  Object.assign(db, { rows: new Map(), rpcCalls: [], upserts: [], reads: 0, seq: 10, rpcMissing: false, failRead: false, beforeRpc: null, session: "alice" });
  setCachedUserId("alice");
  forgetOtherAccounts(null);
});
afterEach(() => vi.restoreAllMocks());

describe("saveEntry with versions", () => {
  it("saves over the version the day was built on and remembers the new one", async () => {
    db.rows.set(DATE, { payload: morning, updated_at: "v1" });
    rememberServerDays("alice", { [DATE]: morning }, { [DATE]: "v1" });
    expect(await saveEntry(DATE, phone, "alice")).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([{ name: "ovt_save_entry", p_owner: "alice", p_entry_date: DATE, p_payload: phone, p_expected_updated_at: "v1", p_save: expect.any(String), p_pending: [] }]);
    expect(db.reads).toBe(0);
    expect(serverCopy("alice", DATE)).toMatchObject({ payload: phone, version: "v11" });
    // The next edit builds on the saved version.
    const second = day({ workout: { exercises: benchSet, notes: "felt easy" } });
    expect(await saveEntry(DATE, second, "alice")).toEqual({ ok: true });
    expect(db.rpcCalls[1].p_expected_updated_at).toBe("v11");
  });

  it("keeps breakfast logged on another device and answers the combined day", async () => {
    rememberServerDays("alice", { [DATE]: morning }, { [DATE]: "v1" });
    db.rows.set(DATE, { payload: web, updated_at: "v2" });
    const result = await saveEntry(DATE, phone, "alice");
    expect(result.ok).toBe(true);
    expect(result.payload.nutrition.meals).toEqual([breakfast]);
    expect(result.payload.workout.exercises).toEqual(benchSet);
    expect(db.rpcCalls.map(call => call.p_expected_updated_at)).toEqual(["v1", "v2"]);
    expect(db.rows.get(DATE).payload).toEqual(result.payload);
    expect(serverCopy("alice", DATE)).toMatchObject({ payload: result.payload, version: "v11" });
  });

  it("leaves a day that keeps changing to the queue's retry, then merges against the newest copy", async () => {
    rememberServerDays("alice", { [DATE]: morning }, { [DATE]: "v1" });
    db.rows.set(DATE, { payload: web, updated_at: "v2" });
    let bumps = 0;
    db.beforeRpc = () => db.rows.set(DATE, { payload: web, updated_at: "busy" + ++bumps });
    expect(await saveEntry(DATE, phone, "alice")).toEqual({ error: "This day changed on another device. Trying again." });
    expect(db.rpcCalls).toHaveLength(2);
    expect(serverCopy("alice", DATE).version).toBe("v1");
    db.beforeRpc = null;
    const retried = await saveEntry(DATE, phone, "alice");
    expect(retried.payload.nutrition.meals).toEqual([breakfast]);
    expect(db.rows.get(DATE).payload.workout.exercises).toEqual(benchSet);
  });

  it("reads the version first when only the cached content is known", async () => {
    rememberServerDays("alice", { [DATE]: morning });
    db.rows.set(DATE, { payload: web, updated_at: "v2" });
    const result = await saveEntry(DATE, phone, "alice");
    expect(db.reads).toBe(1);
    expect(db.rpcCalls.map(call => call.p_expected_updated_at)).toEqual(["v2"]);
    expect(result.payload.nutrition.meals).toEqual([breakfast]);
  });

  it("creates a day the complete boot read didn't find without reading it first", async () => {
    coverServerDays("alice", "2026-06-01");
    expect(await saveEntry(DATE, phone, "alice")).toEqual({ ok: true });
    expect(db.reads).toBe(0);
    expect(db.rpcCalls[0].p_expected_updated_at).toBeNull();
    // Another device created it first: the save merges against the empty day.
    const next = TODAY;
    db.rows.set(next, { payload: web, updated_at: "v3" });
    const result = await saveEntry(next, phone, "alice");
    expect(db.rpcCalls.slice(1).map(call => call.p_expected_updated_at)).toEqual([null, "v3"]);
    expect(result.payload.nutrition.meals).toEqual([breakfast]);
  });

  it("saves this device's day as before when nothing is known of the copy it was built on", async () => {
    db.rows.set(DATE, { payload: web, updated_at: "v2" });
    expect(await saveEntry(DATE, phone, "alice")).toEqual({ ok: true });
    expect(db.rpcCalls[0]).toMatchObject({ p_payload: phone, p_expected_updated_at: "v2" });
  });

  it("retries later when the version can't be read, and refuses a merged day over the size limit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.failRead = true;
    expect((await saveEntry(DATE, phone, "alice")).error).toBe("offline");
    expect(db.rpcCalls).toHaveLength(0);
    db.failRead = false;
    rememberServerDays("alice", { [DATE]: morning }, { [DATE]: "v1" });
    const bulky = day({ nutrition: { notes: "x".repeat(60_000) } });
    db.rows.set(DATE, { payload: bulky, updated_at: "v2" });
    const local = day({ workout: { exercises: benchSet, notes: "y".repeat(60_000) } });
    expect(await saveEntry(DATE, local, "alice")).toEqual({ error: "Entry too large to save. Check for unexpected data." });
    expect(db.rpcCalls).toHaveLength(1);
    expect(await saveEntry(DATE, phone, "bob")).toEqual({ error: "Account changed before saving." });
    // The server refuses a save meant for another account than the session's.
    db.session = "bob";
    expect((await saveEntry(DATE, phone, "alice")).error).toMatch(/same account/);
    expect(db.rows.get(DATE).payload).toEqual(bulky);
  });
});

describe("reads that record versions", () => {
  it("reports each recent row's version and whether the read completed", async () => {
    db.rows.set(DATE, { payload: morning, updated_at: "v1" });
    const track = {};
    const map = await loadRecentEntries(180, track);
    expect(map).toEqual({ [DATE]: morning });
    expect(track).toEqual({ versions: { [DATE]: "v1" }, complete: true });
  });

  it("remembers the older day a backdated log is built on, unless history already showed one", async () => {
    db.rows.set("2025-01-01", { payload: web, updated_at: "v7" });
    expect(await loadEntryForLog("alice", "2025-01-01")).toEqual(web);
    expect(serverCopy("alice", "2025-01-01")).toMatchObject({ payload: web, version: "v7" });
    expect(await loadEntryForLog("alice", "2025-01-02")).toBeNull();
    expect(serverCopy("alice", "2025-01-02")).toMatchObject({ payload: null, version: null });
    rememberServerDays("alice", { "2025-01-03": morning }, { "2025-01-03": "v1" });
    db.rows.set("2025-01-03", { payload: web, updated_at: "v9" });
    await loadEntryForLog("alice", "2025-01-03");
    expect(serverCopy("alice", "2025-01-03").version).toBe("v1");
  });

  it("re-reads the last two weeks only for the signed-in account", async () => {
    db.rows.set(entriesWindowCutoff(20), { payload: morning, updated_at: "v1" });
    db.rows.set(DATE, { payload: web, updated_at: "v2" });
    const { rows } = await loadRecentEntryRows("alice");
    expect(rows.map(row => row.entry_date)).toEqual([DATE]);
    expect(await loadRecentEntryRows("bob")).toEqual({ error: "Account changed before reading." });
  });
});

// Last: once the server says the function is missing, the module stays on
// the earlier whole-day upsert for the rest of the session.
describe("before migration_v42 is installed", () => {
  it("falls back to replacing the day, then stops asking for the function", async () => {
    db.rpcMissing = true;
    rememberServerDays("alice", { [DATE]: morning }, { [DATE]: "v1" });
    expect(await saveEntry(DATE, phone, "alice")).toEqual({ ok: true });
    expect(db.upserts).toEqual([{ user_id: "alice", entry_date: DATE, payload: phone }]);
    expect(await saveEntry(DATE, web, "alice")).toEqual({ ok: true });
    expect(db.rpcCalls).toHaveLength(1);
    expect(db.upserts).toHaveLength(2);
  });
});
