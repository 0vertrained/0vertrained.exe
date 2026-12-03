import { expect, test } from "@playwright/test";

// Exercise the signed-out app and its actual signup-status client using only
// local responses. Never create an account or query a hosted backend.
async function mockAdmissions(page, { locked = false, count = 3, available = true } = {}) {
  const state = { locked, count, available };
  await page.route("**/rest/v1/app_state?*", route => state.available
    ? route.fulfill({ json: { max_users: 25, signup_locked: state.locked } })
    : route.fulfill({ status: 400, json: { message: "Status unavailable" } }));
  await page.route("**/rest/v1/rpc/get_user_count", route => route.fulfill({ json: state.count }));
  return state;
}

async function expectFits(page, width, controls) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  for (const control of controls) {
    const box = await control.boundingBox();
    expect(box, "Control should be rendered in the layout").toBeTruthy();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  }
}

test("on a 320px screen the Friday and Watch examples work with the keyboard", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockAdmissions(page);
  await page.goto("/");
  const day = page.getByRole("group", { name: "Hybrid day example" });
  const watch = page.getByRole("group", { name: "Apple Watch set example" });
  const move = day.getByRole("button", { name: "Move PM run to Saturday" });
  const confirm = watch.getByRole("button", { name: "Confirm set" });
  await expect(move).toBeVisible();
  await expectFits(page, 320, [move, confirm, page.getByRole("link", { name: "Create an account" }).first()]);

  // Option+Tab includes links and buttons in WebKit's default focus cycle.
  await page.keyboard.press("Alt+Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await move.focus();
  await page.keyboard.press("Enter");
  await expect(day.getByText("Saturday PM", { exact: true })).toBeVisible();
  await expect(day.getByText("Friday AM", { exact: true })).toBeVisible();
  await expect(day.getByText("Logged", { exact: true })).toBeVisible();
  await expect(day.getByRole("status")).toContainText("Saturday PM");
  await expect(day.getByRole("button", { name: "Undo move" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(day.getByText("Friday PM", { exact: true })).toBeVisible();

  await page.keyboard.press("Alt+Tab");
  await expect(confirm).toBeFocused();
  await context.setOffline(true);
  await page.keyboard.press("Space");
  await expect(watch.getByText("Saved on Watch", { exact: true })).toBeVisible();
  await expect(watch.getByRole("status")).toContainText(/saved on watch/i);
  await expect(watch.getByRole("button", { name: "Undo set" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(watch.getByText("Set detected", { exact: true })).toBeVisible();
});

test("a wide signed-out landing page links into demo, signup and sign in", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await mockAdmissions(page);
  await page.goto("/");
  const demo = page.getByRole("link", { name: "Try the demo", exact: true }).first();
  const join = page.getByRole("link", { name: "Create an account", exact: true }).first();
  const signIn = page.getByRole("link", { name: "Sign in", exact: true }).first();
  await expect(join).toBeVisible();
  await expectFits(page, 1280, [demo, join, signIn]);
  await demo.click();
  await expect(page).toHaveURL(/#\/demo$/);
  await expect(page.getByRole("heading", { name: "Move the inputs. Watch the call." })).toBeVisible();
  await page.goBack();
  await join.click();
  await expect(page.getByRole("heading", { name: "Choose a username and password." })).toBeVisible();
  await page.goBack();
  await signIn.click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("a failed availability check can recover to a paused beta without offering signup", async ({ page }) => {
  const state = await mockAdmissions(page, { available: false, locked: true });
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Retry availability check" }).first();
  await expect(retry).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  state.available = true;
  await retry.click();
  await expect(page.getByText(/new accounts are paused/i).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Try the demo" }).first()).toBeVisible();
});

test("the hero film plays inline, pauses and can be replayed", async ({ page }) => {
  await mockAdmissions(page);
  await page.goto("/");
  await page.locator('img[src*="hybrid-day"]').scrollIntoViewIfNeeded();
  const film = page.locator("video");
  const pause = page.getByRole("button", { name: "Pause film" });
  await expect(pause).toBeVisible();
  expect(await film.evaluate(video => video.muted && video.playsInline && video.videoWidth > 0)).toBe(true);
  await pause.click();
  await expect(page.getByRole("button", { name: "Play film" })).toBeVisible();
  expect(await film.evaluate(video => video.paused)).toBe(true);
  await film.evaluate(video => { video.currentTime = video.duration - 0.2; });
  await page.getByRole("button", { name: "Play film" }).click();
  await page.getByRole("button", { name: "Replay film" }).click();
  await expect(pause).toBeVisible();
  expect(await film.evaluate(video => video.currentTime < video.duration / 2)).toBe(true);
});

for (const preference of ["reduced motion", "Save-Data"]) {
  test(`${preference} shows the film poster without downloading video`, async ({ page }) => {
    if (preference === "reduced motion") {
      await page.emulateMedia({ reducedMotion: "reduce" });
    } else {
      await page.addInitScript(() => Object.defineProperty(navigator, "connection", {
        configurable: true, value: { saveData: true },
      }));
    }
    const videoRequests = [];
    page.on("request", request => {
      if (/\.(mp4|webm|mov)$/.test(new URL(request.url()).pathname)) videoRequests.push(request.url());
    });
    await mockAdmissions(page);
    await page.goto("/");
    const poster = page.locator('img[src*="hybrid-day"]');
    await poster.scrollIntoViewIfNeeded();
    await expect(poster).toBeVisible();
    await expect.poll(() => poster.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(page.getByRole("link", { name: "Try the demo" }).first()).toBeVisible();
    await expect(page.locator("video[src], video source[src]")).toHaveCount(0);
    expect(videoRequests).toEqual([]);
  });
}
