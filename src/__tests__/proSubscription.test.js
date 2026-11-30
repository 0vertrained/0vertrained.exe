import { describe, expect, it, vi } from "vitest";
import { createSubscription, trainingProgramForAccess } from "../billing/subscription";
import { resolveCustomTrainingDay } from "../customTrainingDay";
import { PRO_MONTHLY } from "../billing/products";

const owner = "athlete-a";
const expiry = new Date(Date.now() + 120_000).toISOString();
const inactive = { owner, activeUntil: null };
const paid = { owner, activeUntil: expiry };
const purchase = { status: "purchased", id: "42", transaction: "signed-by-apple" };
function setup() {
  let online = true;
  const lookup = vi.fn(async (_owner, transaction) => transaction ? paid : inactive);
  const store = { products: vi.fn(async () => ({ products: [{ id: PRO_MONTHLY, price: "$8.00" }] })),
    current: vi.fn(async () => ({ transactions: [] })), purchase: vi.fn(async () => purchase),
    finish: vi.fn(), clearConfirmation: vi.fn(), restore: vi.fn(async () => ({ transactions: [] })), manage: vi.fn() };
  const ctl = createSubscription({ owner, online: () => online, store, lookup });
  return { ctl, store, lookup, offline: () => { online = false; } };
}
describe("Pro purchase and restore", () => {
  it("requires a verified account and a localized available product before presenting checkout", async () => {
    const { ctl, store, lookup } = setup();
    await ctl.buy(PRO_MONTHLY);
    expect(store.purchase).not.toHaveBeenCalled();
    await ctl.loadProducts(); await ctl.refresh();
    lookup.mockResolvedValueOnce({ owner: "someone-else" });
    await ctl.buy(PRO_MONTHLY);
    expect(store.purchase).not.toHaveBeenCalled();
    await ctl.buy(PRO_MONTHLY);
    expect(store.purchase).toHaveBeenCalledWith({ owner, productId: PRO_MONTHLY });
    expect(lookup).toHaveBeenCalledWith(owner, purchase.transaction);
    expect(store.finish).toHaveBeenCalledWith({ owner, id: purchase.id, activeUntil: Date.parse(expiry) });
    expect(ctl.snapshot().activeUntil).toBe(expiry);
  });
  it.each(["pending", "cancelled"])("does not unlock or finish a %s transaction", async status => {
    const { ctl, store } = setup();
    await ctl.loadProducts(); await ctl.refresh();
    store.purchase.mockResolvedValue({ status });
    await ctl.buy(PRO_MONTHLY);
    expect(ctl.snapshot().activeUntil).toBeNull();
    expect(store.finish).not.toHaveBeenCalled();
  });
  it("keeps a transaction unfinished on confirmation failure and retries even if already active", async () => {
    const { ctl, store, lookup } = setup();
    await ctl.loadProducts(); await ctl.refresh();
    lookup.mockResolvedValueOnce(inactive).mockRejectedValueOnce(Error("Connection lost"));
    await ctl.buy(PRO_MONTHLY);
    expect(store.finish).not.toHaveBeenCalled();
    store.current.mockResolvedValue({ transactions: [{ ...purchase, unfinished: true }] });
    lookup.mockResolvedValue(paid);
    await ctl.refresh();
    expect(store.finish).toHaveBeenCalledWith({ owner, id: "42", activeUntil: Date.parse(expiry) });
    expect(ctl.snapshot().activeUntil).toBe(expiry);
  });
  it("restores, opens Apple management, and removes refunded access on refresh", async () => {
    const { ctl, store } = setup();
    store.restore.mockResolvedValue({ transactions: [purchase] });
    await ctl.restore(); expect(ctl.snapshot().activeUntil).toBe(expiry);
    expect(store.restore).toHaveBeenCalledWith({ owner });
    await ctl.manage(); expect(store.manage).toHaveBeenCalledOnce();
    await ctl.refresh(); expect(ctl.snapshot().activeUntil).toBeNull();
  });
  it("recognizes only device-verified and server-confirmed active access while offline", async () => {
    const { ctl, store, lookup, offline } = setup(); offline();
    const proof = { productId: PRO_MONTHLY, expires: Date.parse(expiry), active: true, confirmed: true };
    store.current.mockResolvedValue({ transactions: [proof] });
    await ctl.refresh(); expect(ctl.snapshot().activeUntil).toBe(expiry);
    for (const change of [{ confirmed: false }, { expires: 1 }, { active: false }]) {
      store.current.mockResolvedValue({ transactions: [{ ...proof, ...change }] });
      await ctl.refresh(); expect(ctl.snapshot().activeUntil).toBeNull();
    }
    expect(lookup).not.toHaveBeenCalled();
  });
  it("does not finish another athlete's pending checkout after logout", async () => {
    const { ctl, store } = setup();
    await ctl.loadProducts(); await ctl.refresh();
    store.purchase.mockImplementation(async () => { ctl.close(); return purchase; });
    await ctl.buy(PRO_MONTHLY); expect(store.finish).not.toHaveBeenCalled();
  });
  it("downgrade retains the planned day and previous logged prescriptions", () => {
    const program = { Friday: { type: "Lift", adaptivePlan: { version: 1 }, lifting: [{ name: "Bench Press" }] } };
    expect(trainingProgramForAccess(program, true)).toBe(program);
    const free = trainingProgramForAccess(program, false);
    expect(free.Friday.lifting).toEqual(program.Friday.lifting);
    expect(program.Friday.adaptivePlan.version).toBe(1);
    const date = "2026-11-27", saved = { ...program.Friday, adaptation: { dateKey: date } };
    const data = { [date]: { workout: { customPlanSnapshot: { dateKey: date, day: saved } } } };
    expect(resolveCustomTrainingDay({ day: free.Friday, data, dateKey: date, currentDateKey: date })).toBe(saved);
  });
});
