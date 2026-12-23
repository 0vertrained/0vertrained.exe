import { expect, test } from "@playwright/test";

// The iPhone Duo as the iPhone app meets it: the page's size and safe-area
// insets for each way of holding the phone, in points. A browser has no insets
// of its own, so the tokens duo.css reads them into are set here.
const HELD = {
  folded: { width: 466, height: 678, right: 84, bottom: 34 },
  side: { width: 678, height: 466, right: 84, bottom: 21 },
  opened: { width: 951, height: 669, right: 84, bottom: 21 },
  upright: { width: 669, height: 951, top: 82, bottom: 21 },
};
const insets = ({ top = 0, right = 0, bottom = 0, left = 0 }) =>
  `:root { --safe-t: ${top}px !important; --safe-r: ${right}px !important; --safe-b: ${bottom}px !important; --safe-l: ${left}px !important; }`;

// A Friday with a session on it, unless a test needs another day.
async function openApp(page, position, day = "2026-12-25") {
  await page.clock.install({ time: new Date(`${day}T17:20:00Z`) });
  await page.addInitScript((css) => {
    // The app's plugins, silent: the ones a page may call before asking.
    const quiet = new Proxy({}, { get: (_, name) => (name === "then" ? undefined : async () => ({})) });
    window.Capacitor = { isNativePlatform: () => true, Plugins: { OTDevice: quiet, OTRestAlert: quiet, SystemBars: quiet } };
    const put = () => {
      const style = document.createElement("style");
      style.id = "insets";
      style.textContent = css;
      document.documentElement.appendChild(style);
    };
    if (document.documentElement) put();
    else new MutationObserver((_, seen) => { if (document.documentElement) { seen.disconnect(); put(); } }).observe(document, { childList: true });
  }, insets(HELD[position]));
  await page.setViewportSize({ width: HELD[position].width, height: HELD[position].height });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-duo", position);
}

async function hold(page, position) {
  await page.setViewportSize({ width: HELD[position].width, height: HELD[position].height });
  await page.evaluate((css) => { document.getElementById("insets").textContent = css; }, insets(HELD[position]));
  await expect(page.locator("html")).toHaveAttribute("data-duo", position);
}

// Each tab loads the first time it is opened, so wait for its own heading
// before reading the page.
async function turnTo(page, tab, heading) {
  await page.getByRole("button", { name: tab, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
}

const next = (page) => page.locator(".flow-screen .d-act, .ovt-app-shell:not(:has(.flow-screen)) > .d-strip .d-act");
const fits = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

// Every control is at least 44 px to touch, clear of the fold, and on screen.
async function reachable(page, { fold = null } = {}) {
  const wrong = await page.evaluate((middle) => [...document.querySelectorAll("button, a[href], input, [role=slider]")].flatMap((control) => {
    const box = control.getBoundingClientRect();
    if (!box.width || !box.height || control.closest("[aria-hidden=true], .skip") || getComputedStyle(control).pointerEvents === "none") return [];
    const name = control.getAttribute("aria-label") || control.textContent.trim().slice(0, 40);
    const issues = [];
    if (Math.min(box.width, box.height) < 43) issues.push(`${name}: ${Math.round(box.width)} by ${Math.round(box.height)}`);
    if (middle && box.left < middle + 20 && box.right > middle - 20) issues.push(`${name}: on the fold`);
    if (box.left < 0 || box.right > window.innerWidth) issues.push(`${name}: off the screen`);
    return issues;
  }), fold);
  expect(wrong).toEqual([]);
}

test("the strip leaves iOS its corner and keeps the next step in one place", async ({ page }) => {
  await openApp(page, "folded");
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("button")).toHaveText(["Today", "Train", "Fuel", "Progress"]);
  const at = {};
  for (const [tab, heading] of [["Today", "Friday"], ["Train", "This week"], ["Fuel", "Protein"], ["Progress", "This week"]]) {
    await turnTo(page, tab, heading);
    await expect(next(page)).toBeVisible();
    at[tab] = await next(page).boundingBox();
    await fits(page);
    await reachable(page);
  }
  // The camera, the clock and the battery take the first 174 points of it.
  const first = await page.getByRole("button", { name: "Today", exact: true }).boundingBox();
  expect(first.y).toBeGreaterThanOrEqual(174);
  expect(first.x).toBeGreaterThanOrEqual(466 - 85);
  for (const box of Object.values(at)) expect(box).toEqual(at.Today);
});

test("on a rest day the next step is food, from any tab", async ({ page }) => {
  await openApp(page, "folded", "2026-12-23");
  for (const [tab, heading] of [["Today", "Wednesday"], ["Train", "This week"], ["Progress", "This week"]]) {
    await turnTo(page, tab, heading);
    await expect(next(page)).toHaveText("Eat next");
  }
  await next(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Protein" })).toBeVisible();
});

test("each tab opens to two pages that stay clear of the fold", async ({ page }) => {
  await openApp(page, "opened");
  const headings = { Today: ["Overnight", "Today"], Train: ["This week", "Next week"], Fuel: ["Eaten", "Left to eat"], Progress: ["Trends", null] };
  for (const [tab, names] of Object.entries(headings)) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const pages = page.locator(".d-spread > .d-page");
    await expect(pages).toHaveCount(2);
    await expect(pages.first().locator(".d-head > :first-child")).toHaveText(names[0]);
    if (names[1]) await expect(pages.last().locator(".d-head > :first-child")).toHaveText(names[1]);
    // The left page ends half way across the phone, where it folds.
    const left = await pages.first().boundingBox();
    expect(Math.abs(left.x + left.width - 951 / 2)).toBeLessThanOrEqual(1);
    await fits(page);
    await reachable(page, { fold: 951 / 2 });
  }
});

test("a set survives being logged folded, rested on open and stood on a bench", async ({ page }) => {
  await openApp(page, "folded");
  await page.getByRole("button", { name: "Start session" }).click();
  const weight = page.getByRole("group", { name: "Weight in pounds" }).getByRole("spinbutton");
  await expect(weight).toBeAttached();
  const planned = Number(await weight.inputValue());

  // Drag the number up two steps, as a thumb would.
  const box = await page.locator(".d-num-v").first().boundingBox();
  await page.mouse.move(box.x + 80, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect(weight).toHaveValue(String(planned + 10));
  await hold(page, "opened");
  await expect(weight).toHaveValue(String(planned + 10));
  await reachable(page, { fold: 951 / 2 });
  await next(page).click();

  // The clock runs on through each of these, and never starts again.
  const seconds = async () => { const [minutes, rest] = (await page.getByRole("timer").innerText()).split(":").map(Number); return minutes * 60 + rest; };
  let left = await seconds();
  const runsOn = async () => { const now = await seconds(); expect(now).toBeLessThanOrEqual(left); expect(now).toBeGreaterThan(left - 10); left = now; };
  await page.clock.runFor(30_000);
  expect(await seconds()).toBeLessThanOrEqual(left - 30);
  left = await seconds();
  await hold(page, "folded");
  await runsOn();
  await reachable(page);
  await page.getByRole("group", { name: /How many reps were left/ }).getByRole("button", { name: /^2/ }).click();
  await hold(page, "side");
  await runsOn();
  await fits(page);
  await hold(page, "upright");
  await expect(page.getByRole("button", { name: new RegExp(`set 1, logged ${planned + 10}`) })).toBeVisible();
  await runsOn();
  await fits(page);
});

test("a food is logged folded and shows on the open page, and Undo takes it off", async ({ page }) => {
  await openApp(page, "folded");
  await turnTo(page, "Fuel", "Protein");
  const food = await page.locator(".d-foot h3").innerText();
  const gap = await page.locator(".d-gap-n").innerText();
  await next(page).click();
  await expect(page.locator(".d-gap-n")).not.toHaveText(gap);
  await hold(page, "opened");
  await expect(page.getByRole("region", { name: "Eaten" }).getByRole("button", { name: new RegExp(`^${food}`) })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("region", { name: "Eaten" }).getByRole("button", { name: new RegExp(`^${food}`) })).toHaveCount(0);
});

test("a session is dragged onto another day of the same week", async ({ page }) => {
  await openApp(page, "opened");
  await turnTo(page, "Train", "Next week");
  const week = page.getByRole("region", { name: "Next week" });
  const names = () => week.locator(".d-day-name > b").allInnerTexts();
  const before = await names();
  const grip = await week.locator('[data-day="0"] .d-grip').boundingBox();
  const target = await week.locator('[data-day="2"]').boundingBox();
  await page.mouse.move(grip.x + 20, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 20, target.y + target.height / 2, { steps: 10 });
  await expect(week.locator(".d-lifted")).toContainText("moving to Wednesday");
  await page.mouse.up();
  await expect.poll(names).toEqual([before[2], before[1], before[0], ...before.slice(3)]);
  await expect(page.getByRole("region", { name: "This week" }).locator(".d-day-name > b")).toHaveText(before);
});
