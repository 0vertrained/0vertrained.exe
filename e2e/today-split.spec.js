import { expect, test } from "@playwright/test";

test("an athlete can skip, restore and move the PM run on a small iPhone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.setFixedTime(new Date("2026-11-27T18:00:00Z"));
  await page.goto("/");
  await page.getByRole("button", { name: "Train", exact: true }).first().click();
  await page.getByRole("button", { name: /^Program\b/ }).click();
  await page.getByLabel("Plan collection").selectOption("research");
  await page.getByRole("radio", { name: /^Road & Trail Hybrid/ }).click();
  await page.getByRole("button", { name: "Load Road & Trail Hybrid" }).click();
  await page.getByRole("button", { name: "Switch program" }).click();
  await page.getByRole("button", { name: "Today", exact: true }).first().click();

  const list = page.getByRole("list", { name: "Today’s sessions" });
  const am = list.getByRole("listitem", { name: "AM · Upper bodybuilding" });
  const pm = list.getByRole("listitem", { name: "PM · Easy shakeout run" });
  await expect(am.getByRole("button", { name: "Start AM lift" })).toBeVisible();
  await pm.getByRole("button", { name: "Skip PM run" }).click();
  await page.getByRole("button", { name: "Skip this session" }).click();
  await expect(list.getByText("Skipped", { exact: true })).toBeVisible();
  await list.getByRole("button", { name: "Undo Easy shakeout run" }).click();

  await pm.getByRole("button", { name: "Move PM run" }).click();
  const sheet = page.getByRole("dialog", { name: "PM · Easy shakeout run" });
  await sheet.getByRole("combobox").selectOption("2026-11-28");
  await sheet.getByRole("button", { name: "Move this session" }).click();
  await expect(list.getByText("Moved to Sat, Nov 28")).toBeVisible();
  await expect(am.getByRole("button", { name: "Start AM lift" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
