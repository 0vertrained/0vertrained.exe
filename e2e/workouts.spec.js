import { expect, test } from "@playwright/test";

test("an athlete can open the workout behind a weekly strength result", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Progress", exact: true }).first().click();
  await page.getByRole("button", { name: /^Strength.*Heaviest in the last 7 days/ }).click();
  const weekly = page.getByRole("region", { name: "Heaviest in the last 7 days" });
  const result = weekly.getByRole("button").first();
  await expect(result).toContainText(/(?:lb|kg) × \d+/);
  const date = await result.locator(".t-s").first().innerText();
  await result.click();
  await expect(page.getByRole("heading", { name: date, exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-section="day-detail"]')).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "Strength", exact: true }).click();
  await expect(weekly).toBeVisible();
});

test("a gym workout can be found on a small screen and its full prescription opened", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.getByRole("button", { name: "Train", exact: true }).first().click();
  await page.getByRole("button", { name: /^Free lifting library/ }).click();
  await page.getByRole("button", { name: /First full-body lift/i }).click();
  const prescription = page.getByRole("list", { name: "First full-body lift exercises" });
  await expect(prescription.getByText("Goblet Squat")).toBeVisible();
  await expect(prescription.getByText("2 sets · 8 reps", { exact: true }).first()).toBeVisible();
  await page.getByRole("radio", { name: "Movements", exact: true }).click();
  await page.getByLabel("Search movements").fill("Farmer");
  await expect(page.getByText("Farmer Carry", { exact: true })).toBeVisible();
});
