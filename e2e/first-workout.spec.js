import { Buffer } from "node:buffer";
import { expect, test } from "@playwright/test";

// Run the real auth client and workout save queue against an isolated same-origin
// fixture. Each test owns its account and dated entries, even across reloads.
async function localAccount(page, settings = {}) {
  const username = "testathlete";
  const user = { id: "00000000-0000-4000-8000-000000002006", aud: "authenticated",
    role: "authenticated", email: username + "@athlete.app", app_metadata: {}, user_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [encode({ alg: "HS256", typ: "JWT" }), encode({ sub: user.id, exp: expires }), "fixture"].join(".");
  const session = { user, access_token: token, refresh_token: "local-test-token",
    token_type: "bearer", expires_at: expires, expires_in: 3600 };
  const entries = new Map();
  // Each day's version and save receipts, as migration_v42 keeps them.
  const versions = new Map();
  const receipts = new Map();
  let lastVersion = 0;
  const nextVersion = () => new Date(lastVersion = Math.max(Date.now(), lastVersion + 1)).toISOString();
  const row = date => ({ entry_date: date, payload: entries.get(date), updated_at: versions.get(date) });
  const funnelEvents = [];
  const connection = { acceptsEntryWrites: true };
  const profile = { id: user.id, username, settings };
  await page.route("**/auth/v1/signup", route => route.fulfill({ json: session }));
  await page.route("**/auth/v1/token?*", route => route.fulfill({ json: session }));
  await page.route("**/auth/v1/user", route => route.fulfill({ json: user }));
  await page.route("**/api/**", route => {
    const request = route.request();
    if (new URL(request.url()).pathname === "/api/log-event") {
      expect(request.headers().authorization).toBe("Bearer " + token);
      funnelEvents.push(request.postDataJSON());
      return route.fulfill({ json: { recorded: true } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route("**/rest/v1/**", route => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.slice("/rest/v1/".length);
    switch (table) {
      case "app_state": return route.fulfill({ json: { max_users: 25, signup_locked: false } });
      case "rpc/get_user_count": return route.fulfill({ json: 3 });
      case "profiles":
        if (request.method() === "POST") return route.fulfill({ status: 201, body: "" });
        return route.fulfill({ json: url.searchParams.get("select") === "id" ? [{ id: user.id }] : profile });
      case "program": return route.fulfill({ status: 406, json: { code: "PGRST116", message: "No saved program" } });
      case "entries": {
        if (request.method() === "POST") {
          if (!connection.acceptsEntryWrites) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          const entry = request.postDataJSON();
          expect(entry.user_id).toBe(user.id);
          entries.set(entry.entry_date, entry.payload);
          versions.set(entry.entry_date, nextVersion());
          return route.fulfill({ status: 201, body: "" });
        }
        const dateFilter = url.searchParams.get("entry_date");
        if (dateFilter?.startsWith("lt.")) return route.fulfill({ json: [] });
        // A save reads its own day first (eq.); other reads list every day.
        const dates = dateFilter?.startsWith("eq.") ? [dateFilter.slice(3)].filter(date => entries.has(date)) : [...entries.keys()];
        return route.fulfill({ json: dates.map(row) });
      }
      case "entry_save_receipts": {
        if (url.searchParams.get("limit") === "0") return route.fulfill({ json: [] });
        const day = url.searchParams.get("entry_date")?.replace(/^eq\./, "");
        const wanted = url.searchParams.get("save_id")?.match(/^in\.\((.*)\)$/)?.[1].split(",").map(id => id.replace(/^"|"$/g, ""));
        const ids = [...(receipts.get(day) ?? [])].filter(id => !wanted || wanted.includes(id));
        return route.fulfill({ json: ids.map(save_id => ({ save_id })) });
      }
      case "rpc/ovt_save_entry": {
        // Writes only over the version the device built on (or a new day when
        // none is given), once per save id, like migration_v42's function.
        if (!connection.acceptsEntryWrites) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        const save = request.postDataJSON();
        expect(save.p_owner).toBe(user.id);
        const date = save.p_entry_date;
        const saved = receipts.get(date) ?? new Set();
        const current = versions.get(date) ?? null;
        const unsaved = save.p_save == null || !saved.has(save.p_save);
        const onVersion = save.p_expected_updated_at == null
          ? !entries.has(date)
          : current !== null && Date.parse(current) === Date.parse(save.p_expected_updated_at);
        if (unsaved && onVersion) {
          const updated_at = nextVersion();
          entries.set(date, save.p_payload);
          versions.set(date, updated_at);
          if (save.p_save != null) receipts.set(date, saved.add(save.p_save));
          return route.fulfill({ json: { saved: true, updated_at } });
        }
        const asked = [...(save.p_pending ?? []).slice(0, 64), ...(save.p_save == null ? [] : [save.p_save])];
        return route.fulfill({ json: { saved: false, conflict: true, payload: entries.get(date) ?? null,
          updated_at: current, saved_ids: asked.filter(id => saved.has(id)) } });
      }
      default: return route.fulfill({ json: [] });
    }
  });
  return { username, entries, connection, funnelEvents };
}

const password = "fixture-only1";
const chooser = page => page.getByRole("heading", { name: "Log your first workout", exact: true });
// The logger takes focus as it opens. Typing waits for that: on a busy machine
// the first field's text could otherwise go to the dialog and be lost.
const loggerReady = page => expect(page.locator(".flow-screen")).toBeFocused();

test("a new athlete logs two workout dates across visits without completing setup", async ({ page }) => {
  const { username, entries, funnelEvents } = await localAccount(page);
  await page.goto("/#signup");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("checkbox", { name: "I saved it somewhere safe" }).check();
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await expect(chooser(page)).toBeVisible();
  await page.getByRole("button", { name: /^Run or cardio\b/ }).click();
  await loggerReady(page);
  await page.getByRole("combobox", { name: "When", exact: true }).selectOption("yesterday");
  await page.getByLabel("Duration (minutes)", { exact: true }).fill("24");
  await page.getByRole("button", { name: "Save cardio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workout saved" })).toBeVisible();
  await expect.poll(() => [...entries.values()].at(0)?.workout?.cardio?.time).toBe("24:00");
  const firstDate = [...entries.keys()][0];
  const firstReceipt = entries.get(firstDate).workoutLoggedAt;
  expect(Date.parse(firstReceipt)).toBeGreaterThan(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Build my program", exact: true })).toBeVisible();
  await expect(chooser(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Log a workout", exact: true }).click();
  await page.getByRole("dialog", { name: "Log a workout" }).getByRole("button", { name: /^Run or cardio\b/ }).click();
  await loggerReady(page);
  await page.getByRole("combobox", { name: "Activity", exact: true }).selectOption("bike");
  await page.getByLabel("Duration (minutes)", { exact: true }).fill("32");
  await page.getByRole("button", { name: "Save cardio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workout saved" })).toBeVisible();
  await expect.poll(() => entries.size).toBe(2);
  const secondDate = [...entries.keys()].find(date => date !== firstDate);
  expect(secondDate).toBeDefined();
  const second = entries.get(secondDate);
  expect(second.workout.cardio).toMatchObject({ modality: "bike", time: "32:00" });
  expect(Date.parse(second.workoutLoggedAt)).toBeGreaterThan(Date.parse(firstReceipt));
  const secondReceipt = second.workoutLoggedAt;
  // A separate activity on the same training day remains visible, while the
  // day's original activation receipt stays exactly the same.
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Log a workout", exact: true }).click();
  await page.getByRole("dialog", { name: "Log a workout" }).getByRole("button", { name: /^Run or cardio\b/ }).click();
  await loggerReady(page);
  await page.getByLabel("Duration (minutes)", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Save cardio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workout saved" })).toBeVisible();
  await expect.poll(() => Object.values(entries.get(secondDate)?.workout?.cardioSessions || {})
    .some(block => block.time === "12:00")).toBe(true);
  expect(entries.size).toBe(2);
  expect(entries.get(secondDate).workoutLoggedAt).toBe(secondReceipt);
  expect(entries.get(firstDate).workoutLoggedAt).toBe(firstReceipt);
  const steps = funnelEvents.filter(event => event.name.startsWith("first_workout_"));
  expect(steps.map(event => event.name).sort()).toEqual(["first_workout_choice_shown", "first_workout_logger_started"]);
  for (const event of steps) {
    expect(Object.keys(event).sort()).toEqual(["at", "name"]);
    expect(Date.parse(event.at)).toBeGreaterThan(0);
  }
});

test("a returning athlete can log a first set from the baseline checklist while offline", async ({ page, context }) => {
  const { username, entries, connection } = await localAccount(page, { onboarded: true, setup: { goal: "strength", dataMode: "manual" } });
  await page.goto("/#signin");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(chooser(page)).toBeVisible();
  const checklist = page.getByRole("region", { name: "Baseline week" });
  await checklist.getByRole("button", { name: "Log", exact: true }).click();
  const logger = page.getByRole("dialog", { name: "Log a workout" });
  await logger.getByRole("button", { name: /^Lift\b/ }).click();
  await loggerReady(page);
  await page.getByLabel("Exercise", { exact: true }).fill("Back squat");
  await page.getByLabel("Reps", { exact: true }).fill("5");
  await page.getByLabel("Weight (lb)", { exact: true }).fill("95");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Save set", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Workout saved" })).toBeVisible();
  expect(entries.size).toBe(0);
  // The web shell is reachable again, but the backend is still unavailable
  // when the tab reopens. Only the durable journal can supply this workout.
  connection.acceptsEntryWrites = false;
  await context.setOffline(false);
  await page.reload();
  await expect(checklist).toBeVisible();
  await expect(chooser(page)).toHaveCount(0);
  expect(entries.size).toBe(0);
  connection.acceptsEntryWrites = true;
  await context.setOffline(true);
  await context.setOffline(false);
  const firstLift = () => Object.values([...entries.values()].at(0)?.workout?.exercises ?? {})[0];
  await expect.poll(() => firstLift()?.sets).toMatchObject([{ done: true, reps: "5", weight: "95" }]);
  expect(entries.size).toBe(1);
});

test("an athlete previews a real running target and completes it on a later visit", async ({ page }) => {
  const { username, entries } = await localAccount(page);
  const current = new Date();
  const earlier = new Date(current);
  earlier.setDate(earlier.getDate() - 1);
  await page.clock.setFixedTime(earlier);
  await page.goto("/#signin");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(chooser(page)).toBeVisible();
  await page.getByRole("button", { name: /^Run or cardio\b/ }).click();
  await loggerReady(page);
  await page.getByLabel("Duration (minutes)").fill("18");
  await page.getByRole("button", { name: "Save cardio" }).click();
  const receipt = page.getByRole("dialog", { name: "Log a workout" });
  await receipt.getByRole("button", { name: "Preview my next session" }).click();
  const preview = receipt.getByRole("region", { name: "Next session preview" });
  await expect(preview).toContainText("18 min");
  await expect(preview).toContainText("baseline");
  const origins = () => [...entries.values()].find(entry => entry.nextSessionPreviews)?.nextSessionPreviews;
  await expect.poll(() => origins()?.opened.length).toBe(1);
  expect(origins().completed).toEqual([null]);
  await page.clock.setFixedTime(current);
  await page.reload();
  await page.getByRole("button", { name: "Log a workout", exact: true }).click();
  await page.getByRole("dialog", { name: "Log a workout" }).getByRole("button", { name: /^Run or cardio\b/ }).click();
  await loggerReady(page);
  await page.getByLabel("Duration (minutes)").fill("18");
  await page.getByRole("button", { name: "Save cardio" }).click();
  await expect.poll(() => Date.parse(origins()?.completed[0])).toBeGreaterThan(Date.parse(origins().opened[0]));
  expect(origins().opened).toHaveLength(1);
});
