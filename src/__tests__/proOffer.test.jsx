import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewProOffer, ProOffer, periodLabel } from "../billing/ProOffer";
import { ProContext } from "../billing/useProSubscription";
import { PRO_MONTHLY, PRO_ANNUAL } from "../billing/products";
import { createSubscription } from "../billing/subscription";

afterEach(cleanup);
const offers = [{ id: PRO_MONTHLY, price: "€8,99" }, { id: PRO_ANNUAL, price: "€70,99" }];
const controller = () => ({ loadProducts: vi.fn(), buy: vi.fn(), restore: vi.fn(), manage: vi.fn(), refresh: vi.fn() });
describe("Pro storefront", () => {
  it("offers an optional upgrade only after the athlete chooses to see purchase options", () => {
    const api = controller();
    render(<ProContext.Provider value={{ required: true, allowed: false, ready: true, native: true, products: offers, controller: api }}><PreviewProOffer /></ProContext.Provider>);
    expect(api.loadProducts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Explore adaptive planning/ }));
    fireEvent.click(screen.getByRole("button", { name: "Subscribe · €8,99 / month" }));
    fireEvent.click(screen.getByRole("button", { name: "Subscribe · €70,99 / year" }));
    expect(api.buy.mock.calls).toEqual([[PRO_MONTHLY], [PRO_ANNUAL]]);
    fireEvent.click(screen.getByRole("button", { name: "Restore Purchases" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage Subscription" }));
    expect(api.restore).toHaveBeenCalledOnce(); expect(api.manage).toHaveBeenCalledOnce();
    for (const [name, path] of [["Terms of Service", "/legal/terms-of-service.html"], ["Privacy Policy", "/legal/privacy-policy.html"]]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("href")).toBe(path);
      expect(link.hasAttribute("target")).toBe(false);
    }
  });
  it("keeps missing products and unverified accounts from checkout", () => {
    render(<ProContext.Provider value={{ required: true, native: true, ready: false, products: [offers[0]], controller: controller() }}><ProOffer /></ProContext.Provider>);
    expect(screen.getByRole("button", { name: /€8,99/ }).disabled).toBe(true);
    expect(screen.queryByText(/70,99/)).toBeNull();
  });
  it("labels each price with the billing period the App Store reports", () => {
    const reported = [{ id: PRO_MONTHLY, price: "$24.99", period: { unit: "month", value: 3 } }, { id: PRO_ANNUAL, price: "$4.99", period: { unit: "week", value: 1 } }];
    render(<ProContext.Provider value={{ required: true, allowed: false, ready: true, native: true, products: reported, controller: controller() }}><ProOffer /></ProContext.Provider>);
    expect(screen.getByRole("button", { name: "Subscribe · $24.99 / 3 months" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Subscribe · $4.99 / week" })).toBeTruthy();
  });
  it("keeps the period the iPhone app's product list reports", async () => {
    // The shape StoreSubscriptionPlugin.products() resolves with.
    const store = { products: vi.fn(async () => ({ products: [
      { id: PRO_MONTHLY, price: "$24.99", name: "Pro Monthly", period: { unit: "month", value: 3 } },
      { id: PRO_ANNUAL, price: "$70.99", name: "Pro Annual" },
    ] })) };
    const ctl = createSubscription({ owner: "athlete", online: () => true, store, lookup: vi.fn() });
    await ctl.loadProducts();
    expect(ctl.snapshot().products.map(periodLabel)).toEqual(["3 months", "year"]);
  });
  it("falls back to the product's own period when the App Store doesn't report one", () => {
    expect(periodLabel({ id: PRO_MONTHLY })).toBe("month");
    expect(periodLabel({ id: PRO_ANNUAL, period: { unit: "fortnight", value: 1 } })).toBe("year");
    expect(periodLabel({ id: PRO_ANNUAL, period: { unit: "year", value: 0 } })).toBe("year");
    expect(periodLabel({ id: "unknown" })).toBeNull();
  });
  it("shows no paywall or StoreKit request in the unmonetized beta", () => {
    const api = controller();
    render(<ProContext.Provider value={{ required: false, native: true, products: [], controller: api }}><ProOffer /></ProContext.Provider>);
    expect(screen.queryByRole("region")).toBeNull(); expect(api.loadProducts).not.toHaveBeenCalled();
  });
});

it("locks only new race rehearsals while an existing climb stays resumable after expiry", async () => {
  const { default: RaceTheClimb } = await import("../climb/RaceTheClimb");
  const { SAMPLE_COURSE: course, startClimb } = await import("../climb/engine");
  const pro = { required: true, allowed: false, ready: true, native: false, products: [], controller: controller() };
  const owner = "runner";
  const renderClimb = active => <ProContext.Provider value={pro}><RaceTheClimb owner={owner} active={active}
    todayKey="2026-11-29" onUpdateActive={vi.fn()} onSaveResult={vi.fn()} /></ProContext.Provider>;
  const view = render(renderClimb(null));
  expect(screen.getByRole("region", { name: /Pro subscription/i })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start indoor climb" })).toBeNull();
  const run = startClimb(course, { owner, id: "started-when-pro", now: Date.now(), reference: "solo" });
  view.rerender(renderClimb({ course, run, source: "manual", gradeCap: 6, phase: "climb", paused: true }));
  expect(screen.queryByRole("region", { name: /Pro subscription/i })).toBeNull();
  expect(screen.getByText("At a stop · race clock continues")).toBeTruthy();
});

describe("while the subscription is being checked", () => {
  const checking = { required: true, allowed: false, ready: false, checking: true, native: true, products: [], controller: controller() };

  it("says Race the Climb is checking instead of offering Pro, and offers it once the check fails", async () => {
    const { default: RaceTheClimb } = await import("../climb/RaceTheClimb");
    const climb = pro => <ProContext.Provider value={pro}><RaceTheClimb owner="runner" todayKey="2026-11-29" onUpdateActive={vi.fn()} onSaveResult={vi.fn()} /></ProContext.Provider>;
    const view = render(climb(checking));
    expect(screen.getByRole("status").textContent).toBe("Checking your subscription…");
    expect(screen.queryByRole("region", { name: /Pro subscription/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start indoor climb" })).toBeNull();
    view.rerender(climb({ ...checking, checking: false, message: "Couldn’t verify your subscription. Check your connection." }));
    expect(screen.getByRole("region", { name: /Pro subscription/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry subscription check" })).toBeTruthy();
    // Once the check has ended, the offer stays whatever the message says.
    view.rerender(climb({ ...checking, checking: false, products: [{ id: PRO_MONTHLY, price: "€8,99" }] }));
    expect(screen.getByRole("region", { name: /Pro subscription/i })).toBeTruthy();
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
    view.rerender(climb({ ...checking, allowed: true }));
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
    expect(screen.getByRole("button", { name: "Start indoor climb" })).toBeTruthy();
  });

  it("says the program builder is checking instead of offering Pro", async () => {
    const { ProgramBuilderPanel } = await import("../ProgramBuilderPanel");
    const builder = pro => <ProContext.Provider value={pro}><ProgramBuilderPanel settings={{ programBuilder: { goal: "strength" } }} onApply={vi.fn()} /></ProContext.Provider>;
    const view = render(builder(checking));
    for (let step = 0; step < 2; step++) fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
    expect(screen.getByText("Checking your subscription…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Explore adaptive planning/ })).toBeNull();
    view.rerender(builder({ ...checking, ready: true }));
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
    expect(screen.getByRole("button", { name: /Explore adaptive planning/ })).toBeTruthy();
  });
});
