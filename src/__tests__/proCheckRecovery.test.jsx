// A subscription check that fails, or can't run offline, leaves the Pro offer
// on screen with a way to retry. Loading App Store prices once the offer
// appears used to clear the failure's message, which put the screen back on
// "Checking your subscription…" with no offer, Retry or Restore.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const owner = "athlete-a";
const native = vi.hoisted(() => ({ store: null }));
vi.mock("../supabaseClient", () => ({ supabase: { auth: {
  getSession: async () => ({ data: { session: { user: { id: "athlete-a" }, access_token: "session" } } }),
} } }));
vi.mock("../native", () => ({ nativePlugin: name => (name === "OTSubscriptions" ? native.store : null) }));
vi.mock("../appApi", () => ({ appApiFetch: vi.fn() }));

let appApiFetch, useProSubscription, ProContext;
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("VITE_PRO_BILLING_ENABLED", "true");
  localStorage.clear();
  const { PRO_MONTHLY } = await import("../billing/products");
  // The shape StoreSubscriptionPlugin answers with.
  native.store = {
    products: vi.fn(async () => ({ products: [{ id: PRO_MONTHLY, price: "$8.99", period: { unit: "month", value: 1 } }] })),
    current: vi.fn(async () => ({ transactions: [] })),
    restore: vi.fn(async () => ({ transactions: [] })),
    finish: vi.fn(), clearConfirmation: vi.fn(), purchase: vi.fn(), manage: vi.fn(),
  };
  ({ appApiFetch } = await import("../appApi"));
  appApiFetch.mockReset();
  ({ useProSubscription, ProContext } = await import("../billing/useProSubscription"));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

const failingLookup = () => Promise.resolve(Response.json({ error: "Couldn’t verify your subscription. Check your connection." }, { status: 503 }));

// The app's own wiring: the hook's answer is what every Pro surface reads.
function withPro(children, { canVerify = true } = {}) {
  function Shell() {
    const pro = useProSubscription(owner, canVerify, false);
    return <ProContext.Provider value={pro}>{children}</ProContext.Provider>;
  }
  return <Shell />;
}

describe("after a failed subscription check on the iPhone app", () => {
  it("keeps Race the Climb's Pro offer and Retry once App Store prices load", async () => {
    appApiFetch.mockImplementation(failingLookup);
    const { default: RaceTheClimb } = await import("../climb/RaceTheClimb");
    render(withPro(<RaceTheClimb owner={owner} todayKey="2026-11-29" onUpdateActive={vi.fn()} onSaveResult={vi.fn()} />));
    expect(screen.getByText("Checking your subscription…")).toBeTruthy();
    await screen.findByRole("button", { name: "Subscribe · $8.99 / month" });
    expect(native.store.products).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry subscription check" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restore Purchases" })).toBeTruthy();
    expect(screen.getByText("Couldn’t verify your subscription. Check your connection.")).toBeTruthy();
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
  });

  it("keeps the program builder's Pro options and Retry once App Store prices load", async () => {
    appApiFetch.mockImplementation(failingLookup);
    const { ProgramBuilderPanel } = await import("../ProgramBuilderPanel");
    render(withPro(<ProgramBuilderPanel settings={{ programBuilder: { goal: "strength" } }} onApply={vi.fn()} />));
    for (let step = 0; step < 2; step++) fireEvent.click(screen.getByRole("button", { name: /^Next:/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Explore adaptive planning/ }));
    await screen.findByRole("button", { name: "Subscribe · $8.99 / month" });
    expect(screen.getByRole("button", { name: "Retry subscription check" })).toBeTruthy();
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
  });

  it("checks again from Retry", async () => {
    appApiFetch.mockImplementation(failingLookup);
    const { default: RaceTheClimb } = await import("../climb/RaceTheClimb");
    render(withPro(<RaceTheClimb owner={owner} todayKey="2026-11-29" onUpdateActive={vi.fn()} onSaveResult={vi.fn()} />));
    await screen.findByRole("button", { name: "Subscribe · $8.99 / month" });
    appApiFetch.mockImplementation(() => Promise.resolve(Response.json({ owner, activeUntil: new Date(Date.now() + 3_600_000).toISOString() })));
    fireEvent.click(screen.getByRole("button", { name: "Retry subscription check" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start indoor climb" })).toBeTruthy());
  });
});

describe("offline on the iPhone app", () => {
  it("says to connect instead of checking forever", async () => {
    const { default: RaceTheClimb } = await import("../climb/RaceTheClimb");
    render(withPro(<RaceTheClimb owner={owner} todayKey="2026-11-29" onUpdateActive={vi.fn()} onSaveResult={vi.fn()} />, { canVerify: false }));
    await screen.findByText("Connect to the internet to check your subscription.");
    expect(screen.queryByText("Checking your subscription…")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry subscription check" })).toBeTruthy();
    expect(appApiFetch.mock.calls.filter(([path]) => path === "/api/pro-subscription")).toEqual([]);
  });
});
