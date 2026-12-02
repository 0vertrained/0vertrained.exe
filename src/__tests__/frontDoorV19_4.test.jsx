// src/__tests__/frontDoorV19_4.test.jsx
// @vitest-environment jsdom
// The front door, walked end to end through the real App: a brand-new
// account signs in, finishes setup, and banks its first set. Through v19.3
// this was impossible. Today showed a sample until a workout was logged, and
// the workout loggers live inside the Today tab the sample replaced.
// After setup: tap 1 opens the day's workout, tap 2 starts the session (the
// logger), and tap 3 banks the first set once the weight and reps are in.
//
// Only the edges are faked: Supabase (a signed-in session and an empty
// database), the data layer's network calls (an in-memory store), and fetch.
// Everything between them is the shipped app: App, Tutorial, TodayTab,
// SessionMode, the Day Zero detector, Settings.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  user: { id: "user-new", email: "new@example.com" },
  noInitialSession: false,
  authCb: null, // the app's auth listener, so a test can sign another account in
  store: { entries: {}, program: null, settings: null, failSettingsSaves: 0, failSettingsReads: 0, failProgramReads: 0, missingProfile: false, historyIncomplete: false, failEntrySaves: false, settingsReadDelay: 0 },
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
        onAuthStateChange: (cb) => { h.authCb = cb; setTimeout(() => cb("INITIAL_SESSION", h.noInitialSession ? null : session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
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
    loadRecentEntries: vi.fn(async () => ({ ...store.entries })),
    loadOlderEntries: vi.fn(async () => 0),
    loadAllEntries: vi.fn(async () => ({ ...store.entries })),
    loadAllEntriesChecked: vi.fn(async () => ({ entries: { ...store.entries }, complete: !store.historyIncomplete })),
    // A failed read answers what the real loaders answer (defaults / null) plus the error.
    loadProgramChecked: vi.fn(async () => {
      if (store.failProgramReads > 0) { store.failProgramReads -= 1; return { program: null, error: "network down" }; }
      return { program: store.program, error: null };
    }),
    loadSettingsChecked: vi.fn(async () => {
      if (store.settingsReadDelay) await new Promise((r) => setTimeout(r, store.settingsReadDelay));
      if (store.failSettingsReads > 0) { store.failSettingsReads -= 1; return { settings: { ...actual.DEFAULT_SETTINGS, username: null }, error: "network down", missing: false }; }
      if (store.missingProfile) return { settings: { ...actual.DEFAULT_SETTINGS, username: null }, error: null, missing: true };
      return { settings: { ...actual.DEFAULT_SETTINGS, ...(store.settings || {}), username: store.settings?.username || "athlete" }, error: null, missing: false };
    }),
    saveProgram: vi.fn(async (payload) => { store.program = payload; return { ok: true }; }),
    saveSettings: vi.fn(async (settings) => {
      if (store.failSettingsSaves > 0) { store.failSettingsSaves -= 1; return { error: "network down" }; }
      store.settings = settings;
      return { ok: true };
    }),
    // Server-side merge into the stored profile (data.js patchSettings).
    patchSettings: vi.fn(async (patch) => {
      if (store.failSettingsSaves > 0) { store.failSettingsSaves -= 1; return { error: "network down" }; }
      store.settings = { ...(store.settings || {}), ...patch };
      return { ok: true };
    }),
    saveEntry: vi.fn(async (date, payload) => {
      if (store.failEntrySaves) return { error: "network down" };
      store.entries[date] = payload;
      return { ok: true };
    }),
  };
});

vi.mock("../auth", async (importOriginal) => ({
  ...(await importOriginal()),
  ensureProfileExists: vi.fn(async () => ({ ok: true, existed: true })),
}));

vi.mock("../funnel", () => ({ logFunnelEvent: vi.fn() }));

import App from "../App";
import * as dataLayer from "../data";
import * as authLayer from "../auth";
import { DEFAULT_PROGRAM, defaultDay } from "../constants";
import { APP_FOREGROUND_EVENT } from "../integrations/appForeground";
import { flushCacheWrites } from "../appDataCache";
import { THEMES } from "../theme";
import { createTrainingBackup } from "../trainingBackup";
import { lastSessionSets } from "../setGhosts";

const MONDAY = new Date("2026-10-26T09:00:00"); // a lifting day in the Strength split

beforeEach(() => {
  h.noInitialSession = false;
  h.store.entries = {};
  h.store.program = null;
  h.store.settings = null;
  h.store.failSettingsSaves = 0;
  h.store.failSettingsReads = 0;
  h.store.failProgramReads = 0;
  h.store.missingProfile = false;
  h.store.historyIncomplete = false;
  h.store.failEntrySaves = false;
  h.store.settingsReadDelay = 0;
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
  // The page closes: a cache write still waiting lands now, before the next
  // test clears storage, not in the middle of it.
  flushCacheWrites();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const WAIT = { timeout: 5000 };

async function finishSetup({ dataMode = "Manual only" } = {}) {
  fireEvent.click(await screen.findByRole("button", { name: "Build my program" }, WAIT));
  const next = () => fireEvent.click(screen.getByRole("button", { name: /^Next: |^Go to Today$/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Strength" }, WAIT));
  next();
  fireEvent.click(screen.getByRole("radio", { name: dataMode }));
  next();
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Equipment" })).getByRole("radio", { name: "Full gym" }));
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Experience level" })).getByRole("radio", { name: "Intermediate" }));
  next(); // program
  next(); // macros (preset chosen from the goal)
  next(); // privacy → Go to Today
}

// The four tabs are buttons in the Primary navigation. Recovery is not a tab:
// it is the detail screen behind Today's Recovery row.
const primaryTab = (name) => within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name });
const tab = (name) => fireEvent.click(primaryTab(name));
const openRecovery = () => fireEvent.click(screen.getByRole("button", { name: /^Recovery/ }));
// Today is live once the call card offers the day's session; the card names it.
const startButton = () => screen.findByRole("button", { name: /^(Start|Continue) session/ }, WAIT);
const liveToday = async () => { await startButton(); return document.querySelector('[data-ui="today-command-center"]'); };

describe("V19.4 front door — a new account reaches a logger", () => {
  it("signs in → setup → Today is live → a logger in one tap → the first set logged on the second", async () => {
    render(<App />);
    await finishSetup();

    // Setup saved (merged into the stored profile), and the account now counts as set up.
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalled(), WAIT);
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
    expect(h.store.settings).toMatchObject({ onboarded: true, setup: { dataMode: "manual" } });
    const lifts = h.store.program?.Monday?.lifting || [];
    expect(lifts.length).toBeGreaterThan(0); // the fixed date really is a lifting day

    // Today is the live tab, not the sample.
    await liveToday();
    expect(screen.queryByTestId("specimen-stamp")).toBeNull();

    // Tap 1 starts the session from the call card: that's the logger.
    fireEvent.click(await startButton());
    const runner = await screen.findByRole("dialog", { name: /workout session/ }, WAIT);
    // The numbers, then tap 2 logs the set.
    fireEvent.change(within(runner).getByRole("spinbutton", { name: "Weight in pounds" }), { target: { value: "135" } });
    fireEvent.change(within(runner).getByRole("spinbutton", { name: "Reps" }), { target: { value: "5" } });
    fireEvent.click(within(runner).getByRole("button", { name: "Log set" }));

    // The first set reaches the save path (700 ms debounce).
    await waitFor(() => expect(dataLayer.saveEntry).toHaveBeenCalled(), WAIT);
    const [date, payload] = dataLayer.saveEntry.mock.calls.at(-1);
    expect(date).toBe("2026-10-26");
    const logged = Object.values(payload.workout.exercises);
    expect(logged.some((ex) => ex.sets?.some((s) => s.done && s.weight === "135" && s.reps === "5"))).toBe(true);
  }, 20000);

  it("after setup, Fuel and Recovery are live too: a manual setup gets the manual check-in, not a sample", async () => {
    render(<App />);
    await finishSetup();
    await liveToday();

    tab("Fuel");
    await waitFor(() => expect(screen.queryByTestId("specimen-stamp")).toBeNull(), WAIT);

    tab("Today");
    await liveToday();
    openRecovery();
    expect(await screen.findByRole("heading", { name: "What you logged" }, WAIT)).toBeTruthy();
    expect(screen.getByText("Manual", { selector: ".stamp" })).toBeTruthy();
    expect(screen.queryByTestId("specimen-stamp")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check in on Today" }));
    await liveToday();
    expect(screen.getByRole("heading", { name: "How do you feel?" })).toBeTruthy();
  }, 20000);

  it("a wearable setup shows Recovery's sample until it connects, and its one action opens Integrations", async () => {
    render(<App />);
    await finishSetup({ dataMode: "Wearable connected" });
    await liveToday();

    openRecovery();
    expect(await screen.findByTestId("specimen-stamp", {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect a wearable" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Integrations" }, WAIT)).toBeTruthy();
  }, 20000);

  it("a failed setup save keeps the wizard open, and Finish retries", async () => {
    h.store.failSettingsSaves = 1;
    render(<App />);
    await finishSetup();

    expect(await screen.findByText("Setup didn't save. Check your connection and tap Go to Today again.", {}, WAIT)).toBeTruthy();
    const finish = await screen.findByRole("button", { name: "Go to Today" }, WAIT);
    expect(h.store.settings).toBeNull();

    fireEvent.click(finish);
    await liveToday();
    expect(h.store.settings).toMatchObject({ onboarded: true });
  }, 20000);
});

describe("V19.4 wearable OAuth return finishes in the app", () => {
  it("lands on Settings → Integrations with the result, and cleans the address", async () => {
    h.store.settings = { onboarded: true, setup: { goal: "strength", dataMode: "oura", macroPreset: "balanced", completedAt: "2026-10-01T00:00:00.000Z" } };
    window.history.replaceState(null, "", "/settings?oura_error=access_denied");
    render(<App />);

    const notice = await screen.findByTestId("integrations-notice", {}, WAIT);
    expect(notice.textContent).toBe("Oura didn't connect: access wasn't granted. You can try again below.");
    expect(window.location.pathname + window.location.search).toBe("/");
  }, 20000);

  it("leaves an ordinary launch alone", async () => {
    h.store.settings = { onboarded: true, setup: { dataMode: "manual" } };
    render(<App />);
    await waitFor(() => expect(primaryTab("Today")).toBeTruthy(), WAIT);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("heading", { level: 1, name: "Integrations" })).toBeNull();
  }, 20000);
});

// ── V19.4 review fixes ──────────────────────────────────────────────────────
// The independent review of this release found the OAuth return could write
// default settings over a real profile after a failed read, and was skipped
// on cached launches whose saved theme differs from the phone's. These pin the
// fixes, plus the offline launch that used to open setup for an existing account.

// The Oura status endpoint says "connected"; every other call answers {}.
const ouraConnectedFetch = () => vi.stubGlobal("fetch", vi.fn(async (url) => ({
  ok: true, status: 200, headers: new Map(),
  json: async () => (String(url).includes("/api/oura/status") ? { connected: true, isExpired: false } : {}),
  text: async () => "{}",
})));

const PROFILE = {
  onboarded: true,
  theme: "whitepaperLight",
  setup: { goal: "strength", dataMode: "oura", macroPreset: "balanced", completedAt: "2026-10-01T00:00:00.000Z" },
  goals: { calories: 2400, protein: 180, carbs: 250, fats: 70, water: 128 },
};

const seedCache = (settings, program = null) => {
  localStorage.setItem(`ovt-cache-${h.user.id}`, JSON.stringify({
    version: "1", timestamp: Date.now(), entries: {}, program,
    settings: { ...dataLayer.DEFAULT_SETTINGS, ...settings, username: "athlete" }, myUsername: "athlete",
  }));
};

describe("loading a partial day from an earlier backup", () => {
  it.each(["server", "cache"])("opens Today and Fuel for a nutrition-only day from %s without issuing an entry write", async (source) => {
    const date = "2026-10-26";
    const day = { nutrition: { calories: "2100", water: "25" } };
    h.store.settings = { ...PROFILE };
    if (source === "cache") {
      seedCache(PROFILE, DEFAULT_PROGRAM);
      const key = `ovt-cache-${h.user.id}`;
      const cached = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...cached, entries: { [date]: day } }));
    } else {
      h.store.entries = { [date]: day };
    }
    render(<App />);
    await liveToday();
    tab("Fuel");
    expect(await screen.findByRole("img", { name: "Water: 25 of 128 ounces" }, WAIT)).toBeTruthy();
    expect(dataLayer.saveEntry).not.toHaveBeenCalled();
  });
});

describe("the strap follows the signed-in athlete", () => {
  it("binds after initial auth, changes on a direct switch and forgets on sign-out", async () => {
    h.store.settings = { ...PROFILE };
    const setOwner = vi.fn(async () => {});
    const getState = vi.fn();
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true, Plugins: { WhoopBluetooth: {
      getCapabilities: async () => ({ personalSync: false }), setOwner, getState,
    } } });
    render(<App />);
    // Before INITIAL_SESSION the app must not inspect or clear a saved strap.
    expect(setOwner).not.toHaveBeenCalled();
    expect(getState).not.toHaveBeenCalled();
    await waitFor(() => expect(setOwner).toHaveBeenCalledWith({ owner: h.user.id }), WAIT);
    await act(async () => h.authCb("SIGNED_IN", { user: { id: "user-b" } }));
    await act(async () => h.authCb("TOKEN_REFRESHED", { user: { id: "user-b" } }));
    await act(async () => h.authCb("SIGNED_OUT", null));
    expect(setOwner.mock.calls.map(([payload]) => payload.owner)).toEqual([h.user.id, "user-b", null]);
    expect(getState).not.toHaveBeenCalled();
  });
});

describe("V19.4 review fixes · returns and reads that fail", () => {
  it("a confirmed connection saves quietly: Integrations stays open and the flag is merged into the stored profile", async () => {
    h.store.settings = { ...PROFILE };
    ouraConnectedFetch();
    window.history.replaceState(null, "", "/settings?oura_connected=true");
    render(<App />);

    await screen.findByTestId("integrations-notice", {}, WAIT);
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledWith({ ouraConnected: true }), WAIT);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(screen.getByTestId("integrations-notice")).toBeTruthy(); // the full Save path would have closed Settings
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
    expect(h.store.settings).toMatchObject({ ...PROFILE, ouraConnected: true });
  }, 20000);

  it("with nothing cached, a failed settings read shows the retry panel: no setup, no samples, no writes; Try again loads the account", async () => {
    h.store.settings = { ...PROFILE };
    h.store.failSettingsReads = 1; // the launch read errors; the server still holds the real profile
    ouraConnectedFetch();
    window.history.replaceState(null, "", "/settings?oura_connected=true");
    render(<App />);

    const panel = await screen.findByTestId("account-unavailable", {}, WAIT);
    expect(panel.textContent).toMatch(/Couldn't reach your account/);
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); // setup is a lazy chunk; give it time to appear if it's coming
    expect(screen.queryByRole("button", { name: /Skip the welcome tour/ })).toBeNull();
    expect(screen.queryByTestId("specimen-stamp")).toBeNull();
    expect(screen.queryByTestId("integrations-notice")).toBeNull(); // Settings would show defaults; the return waits
    expect(window.location.search).toBe("?oura_connected=true");
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
    expect(dataLayer.patchSettings).not.toHaveBeenCalled();

    // Profile shows the same panel (with Log out), so Settings can't be reached either.
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    expect(screen.getByTestId("account-unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTestId("integrations-notice", {}, WAIT);
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledWith({ ouraConnected: true }), WAIT);
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
    expect(h.store.settings).toMatchObject({ onboarded: true, goals: PROFILE.goals, setup: PROFILE.setup, ouraConnected: true });
  }, 20000);

  it("an account with no profile row gets the panel, never setup it can't save", async () => {
    h.store.missingProfile = true;
    authLayer.ensureProfileExists.mockImplementationOnce(async () => ({ ok: false, reason: "cap" }));
    render(<App />);

    const panel = await screen.findByTestId("account-unavailable", {}, WAIT);
    expect(panel.textContent).toMatch(/New accounts are paused right now/);
    expect(panel.textContent).not.toMatch(/beta|user limit/i);
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(screen.queryByRole("button", { name: /Skip the welcome tour/ })).toBeNull();
    expect(dataLayer.saveProgram).not.toHaveBeenCalled();
  }, 20000);

  it("nothing from one account carries into the next after logout → login", async () => {
    h.store.settings = { ...PROFILE, username: "alice", goals: { ...PROFILE.goals, calories: 2400 } };
    render(<App />);
    await liveToday();

    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Log out/ }, WAIT));
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull(), WAIT);

    // A second account signs in on the same page; its first read fails and it has no cache.
    h.store.settings = { ...PROFILE, username: "bea", goals: { ...PROFILE.goals, calories: 3000 } };
    h.store.failSettingsReads = 1;
    await act(async () => { h.authCb("SIGNED_IN", { user: { id: "user-b", email: "b@example.com" }, access_token: "t2" }); });
    const panel = await screen.findByTestId("account-unavailable", {}, WAIT);
    expect(panel).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/alice/);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    expect((await screen.findByDisplayValue("3000", {}, WAIT))).toBeTruthy(); // the second account's own targets
    expect(screen.queryByDisplayValue("2400")).toBeNull();
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
  }, 20000);

  it("an unsent day from one account is never saved into the next account after logout → login", async () => {
    h.store.settings = { ...PROFILE };
    h.store.failEntrySaves = true; // the first account's save fails and queues
    render(<App />);
    fireEvent.click(await startButton());
    const runner = await screen.findByRole("dialog", { name: /workout session/ }, WAIT);
    fireEvent.change(within(runner).getByRole("spinbutton", { name: "Weight in pounds" }), { target: { value: "135" } });
    fireEvent.change(within(runner).getByRole("spinbutton", { name: "Reps" }), { target: { value: "5" } });
    fireEvent.click(within(runner).getByRole("button", { name: "Log set" }));
    await screen.findByText("Save pending — will retry", {}, WAIT); // queued for the first account
    fireEvent.click(within(runner).getByRole("button", { name: /Exit/ }));

    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Log out/ }, WAIT));
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull(), WAIT);
    const callsBefore = dataLayer.saveEntry.mock.calls.length;

    h.store.failEntrySaves = false;
    await act(async () => { h.authCb("SIGNED_IN", { user: { id: "user-b", email: "b@example.com" }, access_token: "t2" }); });
    await liveToday();
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); }); // past the 700 ms save debounce and the queue flush
    const leaked = dataLayer.saveEntry.mock.calls.slice(callsBefore)
      .filter(([, payload]) => Object.values(payload?.workout?.exercises || {}).some((ex) => ex.sets?.some((set) => set.weight === "135")));
    expect(leaked).toEqual([]);
  }, 20000);

  it("behind the retry panel, a queued day doesn't flush into the cache with default settings, and Try again doesn't come back on defaults", async () => {
    h.store.settings = { ...PROFILE };
    h.store.failSettingsReads = 2; // the launch read and the first retry both fail
    const queued = { workout: { exercises: { Bench: { sets: [{ done: true, weight: "135", reps: "5" }] } }, cardio: {} } };
    localStorage.setItem(`ovt-pending-saves-v1-${h.user.id}`, JSON.stringify({ "2026-10-25": queued }));
    render(<App />);

    await screen.findByTestId("account-unavailable", {}, WAIT);
    await act(async () => { await new Promise((r) => setTimeout(r, 1000)); }); // past the 700 ms save debounce
    expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeNull();
    expect(dataLayer.saveEntry).not.toHaveBeenCalled(); // the queue waits for the account

    // Coming back online retries the queue (it's this account's own data), but
    // still writes nothing to the cache while the settings are unknown.
    await act(async () => { window.dispatchEvent(new Event("online")); await new Promise((r) => setTimeout(r, 1000)); });
    expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("account-unavailable", {}, WAIT)).toBeTruthy(); // still unreachable: the panel again, not samples
    expect(screen.queryByTestId("specimen-stamp")).toBeNull();
    expect(JSON.parse(localStorage.getItem(`ovt-pending-saves-v1-${h.user.id}`))).toHaveProperty("2026-10-25"); // the queued day is kept
  }, 20000);

  it("while the account is still loading, Profile waits and Settings can't open", async () => {
    h.store.settings = { ...PROFILE };
    h.store.settingsReadDelay = 800;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /^Profile/ }, WAIT));
    expect(screen.getByText("Loading your account…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Settings/ })).toBeNull();
    // Once loaded, Profile is the real one.
    expect(await screen.findByRole("button", { name: /^Settings/ }, WAIT)).toBeTruthy();
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
  }, 20000);

  it("signed out from another tab with Settings open: the next sign-in doesn't reopen Settings on defaults", async () => {
    h.store.settings = { ...PROFILE };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    await screen.findByTestId("settings", {}, WAIT);

    await act(async () => { h.authCb("SIGNED_OUT", null); });
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull(), WAIT);
    await act(async () => { h.authCb("SIGNED_IN", { user: h.user, access_token: "t3" }); });
    await liveToday();
    expect(screen.queryByTestId("settings")).toBeNull();
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
  }, 20000);

  it("shows file import errors beside the picker even when an app update is waiting, and clears them on retry", async () => {
    h.store.settings = { ...PROFILE };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent(window, new Event("ovt:service-worker-update"));
    const panel = screen.getByRole("region", { name: "Import" });
    const picker = within(panel).getByRole("button", { name: /Import from a file/ });
    const input = screen.getByLabelText("Import data from JSON file");
    const choose = (json) => fireEvent.change(input, { target: { files: [new File([json], "test.json", { type: "application/json" })] } });
    choose("{");
    expect((await within(panel).findByRole("alert", {}, WAIT)).textContent).toMatch(/file.*valid JSON/);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    fireEvent.click(picker);
    expect(within(panel).queryByRole("alert")).toBeNull();
    const reader = vi.spyOn(FileReader.prototype, "readAsText").mockImplementationOnce(function () {
      this.dispatchEvent(new ProgressEvent("error"));
    });
    try {
      choose("{}");
      expect((await within(panel).findByRole("alert", {}, WAIT)).textContent).toMatch(/read the backup file/);
    } finally { reader.mockRestore(); }
    choose('{"2026-10-21":{"nutrition":{"water":24}}}');
    expect(await screen.findByRole("dialog", { name: "Review backup" }, WAIT)).toBeTruthy();
    expect(within(panel).queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    choose("{");
    await within(panel).findByRole("alert", {}, WAIT);
    await act(async () => { h.authCb("SIGNED_OUT", null); });
    await act(async () => { h.authCb("SIGNED_IN", { user: { id: "user-b", email: "b@example.com" }, access_token: "t4" }); });
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    expect(within(screen.getByRole("region", { name: "Import" })).queryByRole("alert")).toBeNull();
  }, 20000);

  it("previews a full restore, keeps it retryable after failure, and commits matching data only on confirmation", async () => {
    h.store.settings = { ...PROFILE };
    h.store.entries = { "2026-10-20": { body: { weight: "200" } } };
    render(<App />);
    await liveToday();
    const write = vi.spyOn(dataLayer, "restoreTrainingBackup").mockResolvedValueOnce({ error: "Server busy" }).mockResolvedValueOnce({ ok: true });
    try {
      const program = { ...DEFAULT_PROGRAM, __raceBuild: "trail", Monday: { ...DEFAULT_PROGRAM.Monday, type: "Restored training" } };
      const raw = createTrainingBackup({ entries: { "2026-10-21": { nutrition: { water: 24 } } },
        program, settings: { weightUnit: "kg" }, complete: false });
      fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
      fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
      fireEvent.click(await screen.findByRole("button", { name: /Import from pasted text/ }, WAIT));
      const paste = screen.getByRole("dialog", { name: "Import from pasted text" });
      const input = within(paste).getByRole("textbox", { name: "Backup" });
      const review = within(paste).getByRole("button", { name: "Review backup" });
      expect(review.disabled).toBe(true);
      fireEvent.change(input, { target: { value: "{" } });
      fireEvent.click(review);
      expect((await within(paste).findByRole("alert")).textContent).toMatch(/JSON/);
      expect(input.value).toBe("{");
      fireEvent.change(input, { target: { value: JSON.stringify(raw) } });
      expect(within(paste).queryByRole("alert")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Review backup" }));
      const preview = await screen.findByRole("dialog", { name: "Review backup" }, WAIT);
      expect(preview.textContent).toContain("2026-10-21");
      expect(preview.textContent).toContain("incomplete history");
      expect(write).not.toHaveBeenCalled();
      fireEvent.click(within(preview).getByRole("button", { name: "Restore backup" }));
      expect((await within(preview).findByRole("alert", {}, WAIT)).textContent).toBe("Server busy");
      const cache = () => JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`));
      expect(cache().program.__raceBuild).toBeUndefined();
      fireEvent.click(within(preview).getByRole("button", { name: "Restore backup" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review backup" })).toBeNull(), WAIT);
      expect(cache()).toMatchObject({ entries: { "2026-10-20": { body: { weight: "200" } }, "2026-10-21": { nutrition: { water: 24 } } },
        program: { __raceBuild: "trail" }, settings: { weightUnit: "kg" } });
      expect(write).toHaveBeenCalledTimes(2);
    } finally { write.mockRestore(); }
  }, 20000);

  it("signed out from another tab with the export or import screen open: the next sign-in sees neither", async () => {
    h.store.settings = { ...PROFILE };
    h.store.entries = { "2026-10-20": { body: { weight: "201.5" } } };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Export full backup/ }, WAIT));
    await screen.findByText(/JSON Backup/, {}, WAIT);
    expect(document.body.textContent).toMatch(/201\.5/);

    await act(async () => { h.authCb("SIGNED_OUT", null); });
    h.store.entries = {};
    await act(async () => { h.authCb("SIGNED_IN", { user: { id: "user-b", email: "b@example.com" }, access_token: "t4" }); });
    await liveToday();
    expect(screen.queryByText(/JSON Backup/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/201\.5/);

    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Import from pasted text/ }, WAIT));
    await screen.findByRole("dialog", { name: "Import from pasted text" }, WAIT);
    await act(async () => { h.authCb("SIGNED_OUT", null); });
    await act(async () => { h.authCb("SIGNED_IN", { user: h.user, access_token: "t5" }); });
    await liveToday();
    expect(screen.queryByRole("dialog", { name: "Import from pasted text" })).toBeNull();
  }, 20000);

  it("a failed program read with nothing cached shows the panel, not the default program", async () => {
    h.store.settings = { ...PROFILE };
    h.store.program = { ...DEFAULT_PROGRAM, Monday: { type: "Real Monday", code: "RM", lifting: [{ name: "Front Squat", sets: 3, reps: 5 }], cardio: null } };
    h.store.failProgramReads = 1;
    render(<App />);

    expect(await screen.findByTestId("account-unavailable", {}, WAIT)).toBeTruthy();
    expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const call = await liveToday();
    expect(call.textContent).toMatch(/Real Monday/);
  }, 20000);

  it("an offline launch keeps this device's settings and program: no setup wizard, no default program", async () => {
    const program = { ...DEFAULT_PROGRAM, Monday: { type: "Cached Monday", code: "CM", lifting: [{ name: "Front Squat", sets: 3, reps: 5 }], cardio: null } };
    seedCache({ ...PROFILE, setup: { ...PROFILE.setup, dataMode: "manual" } }, program);
    h.store.failSettingsReads = 1;
    h.store.failProgramReads = 1;
    render(<App />);

    await liveToday();
    await waitFor(() => expect(dataLayer.loadSettingsChecked).toHaveBeenCalled(), WAIT);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(screen.queryByRole("button", { name: /Skip the welcome tour/ })).toBeNull();
    expect(document.querySelector('[data-ui="today-command-center"]').textContent).toMatch(/Cached Monday/);
    const cached = JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`));
    expect(cached.settings.onboarded).toBe(true);
    expect(cached.program.Monday.type).toBe("Cached Monday");
  }, 20000);

  it("a cached launch whose saved theme differs from the phone's still revalidates and handles the return", async () => {
    // The phone is light (matchMedia → no match); the saved theme is dark. The
    // cached launch switches the theme, which used to cancel the revalidation.
    const dark = { ...PROFILE, theme: "whitepaperDark" };
    h.store.settings = dark;
    seedCache(dark);
    authLayer.ensureProfileExists.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { ok: true, existed: true };
    });
    window.history.replaceState(null, "", "/settings?oura_error=access_denied");
    render(<App />);

    expect((await screen.findByTestId("integrations-notice", {}, WAIT)).textContent).toMatch(/^Oura didn't connect/);
    expect(window.location.pathname + window.location.search).toBe("/");
    expect(dataLayer.loadSettingsChecked).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/Refreshing your latest data/)).toBeNull(), WAIT);
  }, 20000);

  it("switches back to the server's theme when the cached paint went the other way", async () => {
    // Phone light, cache dark, server light (changed on another device).
    expect(THEMES.whitepaperLight.mode).not.toBe(THEMES.whitepaperDark.mode);
    const ink = () => document.documentElement.getAttribute("data-theme");
    seedCache({ ...PROFILE, theme: "whitepaperDark" });
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    authLayer.ensureProfileExists.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 300)); // hold the fresh read so the cached paint is observable
      return { ok: true, existed: true };
    });
    render(<App />);

    await waitFor(() => expect(ink()).toBe(THEMES.whitepaperDark.mode), WAIT); // the cached paint
    await waitFor(() => expect(dataLayer.loadSettingsChecked).toHaveBeenCalled(), WAIT);
    await waitFor(() => expect(ink()).toBe(THEMES.whitepaperLight.mode), WAIT); // the server's answer wins
  }, 20000);

  const ink = () => document.documentElement.getAttribute("data-theme");
  const keptTheme = () => JSON.parse(localStorage.getItem("ovt-theme-v1") || "null");
  const darkPhone = () => {
    const original = window.matchMedia;
    window.matchMedia = (query) => ({ matches: /dark/.test(query), media: query, addEventListener() {}, removeEventListener() {} });
    return () => { window.matchMedia = original; };
  };

  it("a cold start paints the theme this device kept for the account before anything loads", async () => {
    // Phone light, account dark: the first paint is already dark.
    h.store.settings = { ...PROFILE, theme: "whitepaperDark" };
    localStorage.setItem("ovt-theme-v1", JSON.stringify({ owner: h.user.id, theme: "whitepaperDark" }));
    render(<App />);
    expect(ink()).toBe("dark");
    await liveToday();
    expect(ink()).toBe("dark");
    expect(keptTheme()).toEqual({ owner: h.user.id, theme: "whitepaperDark" });
  }, 20000);

  it("an account that never chose a theme keeps following a dark phone after it loads", async () => {
    const restore = darkPhone();
    try {
      const { theme: _unset, ...noTheme } = PROFILE;
      h.store.settings = noTheme;
      render(<App />);
      expect(ink()).toBe("dark");
      await liveToday();
      expect(ink()).toBe("dark");
      expect(keptTheme()).toEqual({ owner: h.user.id, theme: "system" });
    } finally {
      restore();
    }
  }, 20000);

  it("Settings merges the theme into the stored profile, and puts it back with a message when the save fails", async () => {
    h.store.settings = { ...PROFILE, coachPreferences: { enabled: true } };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);

    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    expect(ink()).toBe("dark");
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledWith({ theme: "whitepaperDark" }), WAIT);
    expect(dataLayer.saveSettings).not.toHaveBeenCalled();
    expect(h.store.settings).toMatchObject({ theme: "whitepaperDark", coachPreferences: { enabled: true } });
    expect(keptTheme()?.theme).toBe("whitepaperDark");

    h.store.failSettingsSaves = 1;
    fireEvent.click(themes().getByRole("radio", { name: "Light" }));
    expect(await screen.findByText("Theme not saved. Check your connection and try again.", {}, WAIT)).toBeTruthy();
    await waitFor(() => expect(ink()).toBe("dark"), WAIT);
    expect(themes().getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
    expect(keptTheme()?.theme).toBe("whitepaperDark");
    expect(h.store.settings.theme).toBe("whitepaperDark");
  }, 20000);

  it("two theme saves that both fail go back to the theme the server stored, sending one save at a time", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);

    let failDark;
    dataLayer.patchSettings.mockImplementationOnce(() => new Promise((resolve) => { failDark = () => resolve({ error: "network down" }); }));
    dataLayer.patchSettings.mockImplementationOnce(async () => ({ error: "network down" }));
    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledTimes(1), WAIT);
    fireEvent.click(themes().getByRole("radio", { name: "System" }));
    // The second save waits for the first, so the server can't take them out of order.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(dataLayer.patchSettings).toHaveBeenCalledTimes(1);
    expect(keptTheme()?.theme).toBe("system");

    await act(async () => { failDark(); });
    expect(await screen.findByText("Theme not saved. Check your connection and try again.", {}, WAIT)).toBeTruthy();
    expect(dataLayer.patchSettings.mock.calls).toEqual([[{ theme: "whitepaperDark" }], [{ theme: "system" }]]);
    // Not back to Dark, the unsaved choice that was showing before System.
    await waitFor(() => expect(themes().getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true"), WAIT);
    expect(ink()).toBe("light");
    expect(keptTheme()).toEqual({ owner: h.user.id, theme: "whitepaperLight" });
    expect(h.store.settings.theme).toBe("whitepaperLight");
  }, 20000);

  it("a failed theme save after a confirmed one goes back to the confirmed theme", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);

    let confirmDark;
    dataLayer.patchSettings.mockImplementationOnce((patch) => new Promise((resolve) => {
      confirmDark = () => { h.store.settings = { ...h.store.settings, ...patch }; resolve({ ok: true }); };
    }));
    dataLayer.patchSettings.mockImplementationOnce(async () => ({ error: "network down" }));
    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledTimes(1), WAIT);
    fireEvent.click(themes().getByRole("radio", { name: "System" }));
    // Dark is confirmed after System superseded it on screen.
    await act(async () => { confirmDark(); });
    expect(await screen.findByText("Theme not saved. Check your connection and try again.", {}, WAIT)).toBeTruthy();
    await waitFor(() => expect(themes().getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true"), WAIT);
    expect(ink()).toBe("dark");
    expect(keptTheme()).toEqual({ owner: h.user.id, theme: "whitepaperDark" });
    expect(h.store.settings.theme).toBe("whitepaperDark");
  }, 20000);

  it("keeps the confirmed theme in this device's copy of the account, so an offline relaunch paints it", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    const first = render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);

    let confirmDark;
    dataLayer.patchSettings.mockImplementationOnce((patch) => new Promise((resolve) => {
      confirmDark = () => { h.store.settings = { ...h.store.settings, ...patch }; resolve({ ok: true }); };
    }));
    dataLayer.patchSettings.mockImplementationOnce(async () => ({ error: "network down" }));
    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledTimes(1), WAIT);
    fireEvent.click(themes().getByRole("radio", { name: "System" }));
    // Dark is confirmed after System superseded it on screen; System then fails.
    await act(async () => { confirmDark(); });
    expect(await screen.findByText("Theme not saved. Check your connection and try again.", {}, WAIT)).toBeTruthy();
    await waitFor(() => expect(ink()).toBe("dark"), WAIT);
    flushCacheWrites();
    const cached = () => JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`));
    expect(cached().settings.theme).toBe("whitepaperDark");
    expect(cached().settings.onboarded).toBe(true);

    // The next launch can't read the server and runs on this device's copy.
    first.unmount();
    h.store.failSettingsReads = 1;
    render(<App />);
    await liveToday();
    await waitFor(() => expect(dataLayer.loadSettingsChecked).toHaveBeenCalledTimes(2), WAIT);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(ink()).toBe("dark");
    expect(keptTheme()).toEqual({ owner: h.user.id, theme: "whitepaperDark" });
  }, 20000);

  it("a theme save that fails on its own puts this device's copy of the account back too", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);
    const cached = () => { flushCacheWrites(); return JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`)); };

    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(cached().settings.theme).toBe("whitepaperDark"), WAIT);
    h.store.failSettingsSaves = 1;
    fireEvent.click(themes().getByRole("radio", { name: "Light" }));
    expect(await screen.findByText("Theme not saved. Check your connection and try again.", {}, WAIT)).toBeTruthy();
    expect(cached().settings.theme).toBe("whitepaperDark");
  }, 20000);

  it("a failed theme save goes back to the theme a full settings save already stored", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperLight" };
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }, WAIT));
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    await screen.findByTestId("settings", {}, WAIT);

    let failDark;
    dataLayer.patchSettings.mockImplementationOnce(() => new Promise((resolve) => { failDark = () => resolve({ error: "network down" }); }));
    fireEvent.click(themes().getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(dataLayer.patchSettings).toHaveBeenCalledTimes(1), WAIT);
    // Saving the other settings sends the whole object, Dark included.
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(h.store.settings.theme).toBe("whitepaperDark"), WAIT);
    await act(async () => { failDark(); });
    // The server holds Dark now, so the failed patch doesn't put Light back.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(ink()).toBe("dark");
    expect(keptTheme()).toEqual({ owner: h.user.id, theme: "whitepaperDark" });
  }, 20000);

  it("signed out, the app follows the phone and the device forgets the account's theme", async () => {
    h.store.settings = { ...PROFILE, theme: "whitepaperDark" };
    render(<App />);
    await liveToday();
    expect(ink()).toBe("dark");
    await act(async () => { h.authCb("SIGNED_OUT", null); });
    await waitFor(() => expect(ink()).toBe("light"), WAIT);
    expect(keptTheme()).toBeNull();
  }, 20000);

  it("discards a paged backup after the athlete switches directly to another signed-in account", async () => {
    h.store.settings = { ...PROFILE };
    let complete;
    dataLayer.loadAllEntriesChecked.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    render(<App />);
    await liveToday();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Export full backup/ }, WAIT));
    expect(typeof complete).toBe("function");
    await act(async () => { h.authCb("SIGNED_IN", { user: { id: "other-athlete" }, access_token: "session" }); });
    await act(async () => { complete({ entries: { "2026-02-09": { notes: "private-backup" } }, complete: true }); });
    expect(screen.queryByLabelText("JSON Backup text")).toBeNull();
    expect(document.body.textContent).not.toContain("private-backup");
  }, 20000);

  it("an export that couldn't reach the server says so on the export screen", async () => {
    h.store.settings = { ...PROFILE };
    h.store.historyIncomplete = true;
    render(<App />);
    await liveToday();

    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Export full backup/ }, WAIT));
    expect(await screen.findByText("The server couldn't be reached, so this has only what's on this device.", {}, WAIT)).toBeTruthy();
  }, 20000);
});

describe("the shell around the tabs", () => {
  const title = (name) => screen.queryByRole("heading", { level: 1, name });

  it("a waiting update sits beside other toasts until it is dismissed", async () => {
    h.store.settings = { ...PROFILE };
    render(<App />);
    await liveToday();
    act(() => { window.dispatchEvent(new Event("ovt:service-worker-update")); });
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByTestId("update-notice").textContent).toMatch(/new version/);
    expect(screen.getByText("Offline mode — saves queued")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("update-notice")).toBeNull();
    expect(screen.getByText("Offline mode — saves queued")).toBeTruthy();
  }, 20000);

  it("a launch from /?tab=Recovery opens Recovery and takes the link out of the address", async () => {
    h.store.settings = { ...PROFILE };
    window.history.replaceState(null, "", "/?tab=Recovery");
    render(<App />);
    expect(await screen.findByTestId("specimen-stamp", {}, WAIT)).toBeTruthy();
    expect(title("Recovery")).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe("/");
  }, 20000);

  it("a tapped notification's link opens its screen in the open window", async () => {
    h.store.settings = { ...PROFILE };
    render(<App />);
    await liveToday();
    act(() => { window.dispatchEvent(new CustomEvent("ovt:open-link", { detail: { url: "/?tab=Recovery" } })); });
    expect(await screen.findByTestId("specimen-stamp", {}, WAIT)).toBeTruthy();
    act(() => { window.dispatchEvent(new CustomEvent("ovt:open-link", { detail: { url: "/?tab=Progress" } })); });
    await waitFor(() => expect(title("Progress")).toBeTruthy(), WAIT);
  }, 20000);

  it("tapping the tab that shows goes back to its first screen, at the top", async () => {
    h.store.settings = { ...PROFILE };
    render(<App />);
    await liveToday();
    tab("Train");
    fireEvent.click(await screen.findByRole("button", { name: /^Program/ }, WAIT));
    await screen.findByRole("button", { name: "Edit the week" }, WAIT);
    expect(screen.queryByRole("heading", { name: "This week" })).toBeNull();
    window.scrollTo.mockClear();
    tab("Train");
    expect(await screen.findByRole("heading", { name: "This week" }, WAIT)).toBeTruthy();
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: "smooth" });
  }, 20000);
});

describe("History and the current day's Fuel log", () => {
  beforeEach(() => {
    h.store.settings = { onboarded: true, setup: { goal: "strength", dataMode: "manual", completedAt: "2026-10-25T00:00:00Z" } };
    h.store.program = DEFAULT_PROGRAM;
  });

  async function openHistoryDay(query) {
    fireEvent.click((await screen.findByText("History", { exact: true }, WAIT)).closest("button"));
    fireEvent.change(await screen.findByRole("searchbox", {}, WAIT), { target: { value: query } });
    fireEvent.click(await screen.findByRole("button", { name: /Oct.*25/i }, WAIT));
    return screen.findByRole("button", { name: "Edit this day" }, WAIT);
  }

  it("opens and edits the first recorded lift while weekly trends are still a preview", async () => {
    const sunday = defaultDay();
    sunday.workout.exercises.Bench = { sets: [{ weight: 100, reps: 8, done: true }] };
    h.store.entries = { "2026-10-25": sunday };
    render(<App />);
    await liveToday();
    tab("Progress");
    expect(await screen.findByText("Six more days.", {}, WAIT)).toBeTruthy();
    const edit = await openHistoryDay("Bench");
    expect(screen.getByText("Bench")).toBeTruthy();
    fireEvent.click(edit);
    expect(await screen.findByRole("button", { name: "Back to today" }, WAIT)).toBeTruthy();
  });

  it("shows and saves Monday's water after editing Sunday from History", async () => {
    for (let day = 19; day <= 26; day++) {
      const entry = defaultDay();
      entry.nutrition.calories = "2200";
      entry.nutrition.water = String(day);
      h.store.entries[`2026-10-${day}`] = entry;
    }
    render(<App />);
    await liveToday();
    tab("Progress");
    fireEvent.click(await openHistoryDay("2026-10-25"));
    await screen.findByRole("button", { name: "Back to today" }, WAIT);

    tab("Fuel");
    const addWater = await screen.findByRole("button", { name: "Add 8 ounces of water" }, WAIT);
    expect(document.querySelector("header").textContent).toContain("Mon, Oct 26");
    fireEvent.click(addWater);
    await waitFor(() => expect(dataLayer.saveEntry).toHaveBeenCalledWith("2026-10-26", expect.objectContaining({
      nutrition: expect.objectContaining({ water: "34" }),
    }), h.user.id), WAIT);
    expect(h.store.entries["2026-10-25"].nutrition.water).toBe("25");
  });

  it("goes back to Progress in one tap from a day opened in History", async () => {
    const sunday = defaultDay();
    sunday.workout.exercises.Bench = { sets: [{ weight: 100, reps: 8, done: true }] };
    h.store.entries = { "2026-10-25": sunday };
    render(<App />);
    await liveToday();
    tab("Progress");
    await openHistoryDay("Bench");
    const back = () => document.querySelector('[data-nav="back"]')?.textContent || null;
    expect(back()).toBe("History");
    tab("Progress");
    expect(await screen.findByText("Six more days.", {}, WAIT)).toBeTruthy();
    expect(back()).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit this day" })).toBeNull();
  });
});

it("saves a dotted custom exercise under its literal name and reads it back for the next session", async () => {
  const name = "1.5 Rep Squat";
  h.store.settings = { ...PROFILE, setup: { ...PROFILE.setup, dataMode: "manual" } };
  h.store.program = { ...DEFAULT_PROGRAM, Monday: { type: "Strength", lifting: [{ name, sets: 1, reps: 8 }], cardio: null } };
  render(<App />);
  fireEvent.click(await startButton());
  const runner = within(await screen.findByRole("dialog", { name: /workout session/ }, WAIT));
  const weight = runner.getByRole("spinbutton", { name: "Weight in pounds" });
  fireEvent.change(weight, { target: { value: "100" } });
  expect(weight.value).toBe("100");
  fireEvent.click(runner.getByRole("button", { name: "Log set" }));
  await waitFor(() => expect(h.store.entries["2026-10-26"]?.workout.exercises[name]?.sets[0])
    .toMatchObject({ done: true, reps: "8", weight: "100" }), WAIT);
  expect(Object.keys(h.store.entries["2026-10-26"].workout.exercises)).toEqual([name]);
  expect(lastSessionSets(h.store.entries, name, "2026-10-27").sets[0]).toMatchObject({ weight: "100", reps: "8" });
});

it("recovers a set logged immediately before closing and uploads it over the older server day", async () => {
  const day = "2026-10-26";
  const name = "Bench Press";
  h.store.settings = { ...PROFILE, setup: { ...PROFILE.setup, dataMode: "manual" } };
  h.store.program = { ...DEFAULT_PROGRAM, Monday: { type: "Strength", lifting: [{ name, sets: 2, reps: 8 }], cardio: null } };
  const prior = defaultDay();
  prior.body.weight = "185";
  h.store.entries[day] = prior;
  const client = render(<App />);
  fireEvent.click(await startButton());
  const session = within(await screen.findByRole("dialog", { name: /workout session/ }, WAIT));
  fireEvent.change(session.getByRole("spinbutton", { name: "Weight in pounds" }), { target: { value: "100" } });
  fireEvent.click(session.getByRole("button", { name: "Log set" }));
  expect(document.querySelector("header").textContent).toContain("Saved on device");
  expect(JSON.parse(localStorage.getItem("ovt-pending-saves-v1-" + h.user.id))[day].workout.exercises[name].sets[0])
    .toMatchObject({ done: true, reps: "8", weight: "100" });
  client.unmount();
  expect(dataLayer.saveEntry).not.toHaveBeenCalled();
  render(<App />);
  await waitFor(() => expect(h.store.entries[day].workout.exercises[name]?.sets[0]).toMatchObject({ done: true, reps: "8", weight: "100" }), WAIT);
  expect(h.store.entries[day].body.weight).toBe("185");
  await waitFor(() => expect(document.querySelector("header").textContent).toContain("All changes saved"), WAIT);
});

it("logs locally on a cached offline cold start and waits for renewed identity before syncing", async () => {
  const project = "https://offline-test.supabase.co";
  vi.stubEnv("VITE_SUPABASE_URL", project);
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    h.noInitialSession = true;
    h.store.settings = { ...PROFILE };
    h.store.program = DEFAULT_PROGRAM;
    seedCache(PROFILE, DEFAULT_PROGRAM);
    localStorage.setItem("sb-offline-test-auth-token", JSON.stringify({
      user: { id: h.user.id }, expires_at: 1000, access_token: "expired",
    }));
    render(<App />);
    fireEvent.click(await startButton());
    const runner = within(await screen.findByRole("dialog", { name: /workout session/ }, WAIT));
    fireEvent.click(runner.getByRole("button", { name: /Exit/ }));
    tab("Fuel");
    fireEvent.click(await screen.findByRole("button", { name: "Add 8 ounces of water" }, WAIT));
    const pending = JSON.parse(localStorage.getItem("ovt-pending-saves-v1-" + h.user.id));
    const day = pending["2026-10-26"];
    expect(Number(day.nutrition.water)).toBe(8);
    const session = Object.values(day.workout.sessionState)[0];
    expect(session.cursor.owner).toBe(h.user.id);
    expect(session.cursor.date).toBe("2026-10-26");
    expect(dataLayer.saveEntry).not.toHaveBeenCalled();
    expect(dataLayer.loadRecentEntries).not.toHaveBeenCalled();
    network.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(dataLayer.saveEntry).toHaveBeenCalledWith("2026-10-26", expect.any(Object), h.user.id), WAIT);
  } finally {
    network.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("restores the logs of a backup whose program can't be read and keeps the current program", async () => {
  h.store.settings = { ...PROFILE };
  h.store.program = { ...DEFAULT_PROGRAM, Monday: { ...DEFAULT_PROGRAM.Monday, type: "Current plan" } };
  render(<App />);
  await liveToday();
  const write = vi.spyOn(dataLayer, "restoreTrainingBackup").mockResolvedValue({ ok: true });
  try {
    const raw = createTrainingBackup({ entries: { "2026-10-21": { nutrition: { water: 24 } } },
      program: { ...DEFAULT_PROGRAM, Friday: { lifting: "bad" } }, settings: { weightUnit: "kg" }, complete: true });
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Your data/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Import from pasted text/ }, WAIT));
    const paste = screen.getByRole("dialog", { name: "Import from pasted text" });
    fireEvent.change(within(paste).getByRole("textbox", { name: "Backup" }), { target: { value: JSON.stringify(raw) } });
    fireEvent.click(within(paste).getByRole("button", { name: "Review backup" }));
    const preview = await screen.findByRole("dialog", { name: "Review backup" }, WAIT);
    expect(preview.textContent).toContain("Restore the training preferences in this file.");
    expect(within(preview).getByText(/can’t be read, so your current program stays/).getAttribute("role")).toBe("status");
    fireEvent.click(within(preview).getByRole("button", { name: "Restore backup" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review backup" })).toBeNull(), WAIT);
    expect(write.mock.calls[0][0].program).toBeNull();
    const cache = JSON.parse(localStorage.getItem(`ovt-cache-${h.user.id}`));
    expect(cache.program.Monday.type).toBe("Current plan");
    expect(cache.entries["2026-10-21"]).toMatchObject({ nutrition: { water: 24 } });
    expect(cache.settings.weightUnit).toBe("kg");
  } finally { write.mockRestore(); }
}, 20000);

describe("another device's changes", () => {
  beforeEach(() => {
    h.store.settings = { onboarded: true, setup: { goal: "strength", dataMode: "manual", completedAt: "2026-10-25T00:00:00Z" } };
    h.store.program = DEFAULT_PROGRAM;
  });

  it("coming back to the app shows a recent day changed on another device", async () => {
    const monday = defaultDay();
    monday.nutrition.water = "8";
    h.store.entries = { "2026-10-26": monday };
    render(<App />);
    await liveToday();
    tab("Fuel");
    expect(await screen.findByRole("img", { name: "Water: 8 of 128 ounces" }, WAIT)).toBeTruthy();
    const web = defaultDay();
    web.nutrition.water = "24";
    const read = vi.spyOn(dataLayer, "loadRecentEntryRows").mockResolvedValue({ rows: [{ entry_date: "2026-10-26", payload: web, updated_at: "v2" }] });
    try {
      await act(async () => { window.dispatchEvent(new Event(APP_FOREGROUND_EVENT)); });
      expect(await screen.findByRole("img", { name: "Water: 24 of 128 ounces" }, WAIT)).toBeTruthy();
      expect(read).toHaveBeenCalledWith(h.user.id);
      expect(dataLayer.saveEntry).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });

  it("a save that met another device's change shows both, and the next edit builds on them", async () => {
    h.store.entries = { "2026-10-26": defaultDay() };
    render(<App />);
    await liveToday();
    tab("Fuel");
    dataLayer.saveEntry.mockImplementationOnce(async (date, payload) => ({ ok: true, payload: { ...payload, nutrition: { ...payload.nutrition, water: "32" } } }));
    fireEvent.click(await screen.findByRole("button", { name: "Add 8 ounces of water" }, WAIT));
    expect(await screen.findByRole("img", { name: "Water: 32 of 128 ounces" }, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add 8 ounces of water" }));
    await waitFor(() => expect(dataLayer.saveEntry).toHaveBeenLastCalledWith("2026-10-26", expect.objectContaining({
      nutrition: expect.objectContaining({ water: "40" }),
    }), h.user.id), WAIT);
  });
});

describe("signing out", () => {
  const coachKey = () => "ovt_coach_history_" + h.user.id;

  it("logging out removes the coach chat and cached history but keeps an unsent day", async () => {
    h.store.settings = { ...PROFILE };
    h.store.failEntrySaves = true;
    localStorage.setItem(coachKey(), '[{"role":"user","content":"private"}]');
    localStorage.setItem(`ovt-pending-saves-v1-${h.user.id}`, JSON.stringify({ "2026-10-25": { notes: "unsent" } }));
    render(<App />);
    await liveToday();
    expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Profile/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Log out/ }, WAIT));
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull(), WAIT);
    expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeNull();
    expect(localStorage.getItem(coachKey())).toBeNull();
    expect(JSON.parse(localStorage.getItem(`ovt-pending-saves-v1-${h.user.id}`))).toHaveProperty("2026-10-25");
  }, 20000);

  it("a sign-out after an offline cold start clears that account's cached history", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://offline-test.supabase.co");
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      h.noInitialSession = true;
      h.store.settings = { ...PROFILE };
      seedCache(PROFILE, DEFAULT_PROGRAM);
      localStorage.setItem("sb-offline-test-auth-token", JSON.stringify({ user: { id: h.user.id }, expires_at: 1000, access_token: "expired" }));
      localStorage.setItem(coachKey(), "[]");
      render(<App />);
      await liveToday();
      await act(async () => h.authCb("SIGNED_OUT", null));
      expect(localStorage.getItem(`ovt-cache-${h.user.id}`)).toBeNull();
      // A sign-out the athlete didn't ask for keeps the conversation.
      expect(localStorage.getItem(coachKey())).toBe("[]");
    } finally {
      network.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
