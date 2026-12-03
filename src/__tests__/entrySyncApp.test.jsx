// @vitest-environment jsdom
// The real App's entry paths, with the network faked at the data layer (as
// in frontDoorV19_4): a day this device doesn't have is edited as built on
// an empty day, and a return to the app waits for the launch read.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  user: { id: "user-sync", email: "sync@example.com" },
  store: { entries: {}, program: null, settings: null },
  recentRead: null,
}));

vi.mock("../supabaseClient", () => {
  const chain = {};
  for (const m of ["select", "order", "range", "gte", "gt", "lte", "lt", "eq", "neq", "in", "is", "not", "or", "filter", "match", "limit", "update", "upsert", "insert", "delete"]) chain[m] = () => chain;
  chain.single = async () => ({ data: null, error: null });
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.then = (resolve, reject) => Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
  const session = { user: h.user, access_token: "test-token" };
  return {
    supabase: {
      auth: {
        onAuthStateChange: (cb) => { setTimeout(() => cb("INITIAL_SESSION", session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
        getSession: async () => ({ data: { session } }),
        getUser: async () => ({ data: { user: h.user } }),
        signOut: async () => ({ error: null }),
      },
      from: () => chain,
      rpc: async () => ({ data: [], error: null }),
    },
  };
});

vi.mock("../data", async (importOriginal) => {
  const actual = await importOriginal();
  const { store } = h;
  return {
    ...actual,
    loadRecentEntries: vi.fn(async () => (h.recentRead ? h.recentRead : { ...store.entries })),
    loadOlderEntries: vi.fn(async () => 0),
    loadRecentEntryRows: vi.fn(async () => ({ rows: [] })),
    loadProgramChecked: vi.fn(async () => ({ program: store.program, error: null })),
    loadSettingsChecked: vi.fn(async () => ({ settings: { ...actual.DEFAULT_SETTINGS, ...store.settings, username: "athlete" }, error: null, missing: false })),
    saveProgram: vi.fn(async () => ({ ok: true })),
    saveSettings: vi.fn(async () => ({ ok: true })),
    patchSettings: vi.fn(async () => ({ ok: true })),
    saveEntry: vi.fn(async (date, payload) => { store.entries[date] = payload; return { ok: true }; }),
  };
});

vi.mock("../auth", async (importOriginal) => ({
  ...(await importOriginal()),
  ensureProfileExists: vi.fn(async () => ({ ok: true, existed: true })),
}));

vi.mock("../funnel", () => ({ logFunnelEvent: vi.fn() }));

import App from "../App";
import * as dataLayer from "../data";
import { DEFAULT_PROGRAM, defaultDay } from "../constants";
import { APP_FOREGROUND_EVENT } from "../integrations/appForeground";
import { flushCacheWrites, writeCache } from "../appDataCache";
import { serverCopy } from "../entrySync";

const MONDAY = new Date("2026-10-26T09:00:00");
const TODAY = "2026-10-26";
const WAIT = { timeout: 5000 };
const SETTINGS = { onboarded: true, setup: { goal: "strength", dataMode: "manual", completedAt: "2026-10-25T00:00:00Z" } };

beforeEach(() => {
  h.store.entries = {};
  h.store.program = DEFAULT_PROGRAM;
  h.store.settings = SETTINGS;
  h.recentRead = null;
  localStorage.clear();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MONDAY);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({}), text: async () => "{}" })));
  window.matchMedia = window.matchMedia || ((query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  window.scrollTo = vi.fn();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  flushCacheWrites();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const fuel = () => fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Fuel" }));
const liveToday = () => screen.findByRole("button", { name: /^(Start|Continue) session/ }, WAIT);

it("saves a day this device didn't have as built on an empty day, keeping what another device logged there", async () => {
  // Yesterday is on the device; today isn't.
  h.store.entries = { "2026-10-25": defaultDay() };
  let copyAtSave;
  dataLayer.saveEntry.mockImplementationOnce(async (date) => {
    copyAtSave = serverCopy(h.user.id, date);
    return { ok: true };
  });
  render(<App />);
  await liveToday();
  fuel();
  fireEvent.click(await screen.findByRole("button", { name: "Add 8 ounces of water" }, WAIT));
  await waitFor(() => expect(dataLayer.saveEntry).toHaveBeenCalledWith(TODAY, expect.anything(), h.user.id), WAIT);
  expect(copyAtSave).toMatchObject({ payload: null, version: null });
});

it("leaves the days to the launch read while it is out, then reads again on return", async () => {
  writeCache(h.user.id, { entries: { [TODAY]: defaultDay() }, program: DEFAULT_PROGRAM, settings: SETTINGS, myUsername: "athlete" });
  let finishRead;
  h.recentRead = new Promise(resolve => { finishRead = resolve; });
  render(<App />);
  await liveToday();
  await waitFor(() => expect(dataLayer.loadRecentEntries).toHaveBeenCalled(), WAIT);
  await act(async () => { window.dispatchEvent(new Event(APP_FOREGROUND_EVENT)); });
  expect(dataLayer.loadRecentEntryRows).not.toHaveBeenCalled();
  await act(async () => { finishRead({ [TODAY]: defaultDay() }); });
  await act(async () => { window.dispatchEvent(new Event(APP_FOREGROUND_EVENT)); });
  await waitFor(() => expect(dataLayer.loadRecentEntryRows).toHaveBeenCalledWith(h.user.id), WAIT);
});

it("keeps a day out of the cache other windows open from while storage has no room for its edit", async () => {
  h.store.entries = { [TODAY]: defaultDay() };
  // The edit stays unsaved.
  dataLayer.saveEntry.mockImplementation(() => new Promise(() => {}));
  render(<App />);
  await liveToday();
  fuel();
  const water = await screen.findByRole("button", { name: "Add 8 ounces of water" }, WAIT);
  const cached = () => JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`));
  const setItem = Storage.prototype.setItem;
  const journalFull = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
    if (key.startsWith("ovt-pending-saves")) throw new DOMException("full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  fireEvent.click(water);
  expect(await screen.findAllByText("Keep app open", undefined, WAIT)).not.toHaveLength(0);
  flushCacheWrites();
  // Another window opening takes a cached day the journal doesn't have for
  // the server's; the glass is saved nowhere yet.
  expect(cached().settings).toMatchObject({ onboarded: true });
  expect(cached().entries[TODAY]?.nutrition?.water ?? "").not.toBe("8");
  // Once the next glass is journaled, the day is cached again.
  journalFull.mockRestore();
  fireEvent.click(water);
  await waitFor(() => expect(screen.queryAllByText("Keep app open")).toHaveLength(0), WAIT);
  flushCacheWrites();
  expect(cached().entries[TODAY].nutrition.water).toBe("16");
});
