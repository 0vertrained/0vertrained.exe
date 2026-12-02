import { beforeEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_CHECK, OWNED_ELSEWHERE, createSubscription, entitlementCache, forgetProEntitlement, trainingProgramForAccess } from "../billing/subscription";
import { resolveCustomTrainingDay } from "../customTrainingDay";
import { PRO_MONTHLY } from "../billing/products";

const owner = "athlete-a";
const expiry = new Date(Date.now() + 120_000).toISOString();
const inactive = { owner, activeUntil: null };
const paid = { owner, activeUntil: expiry };
const purchase = { status: "purchased", id: "42", transaction: "signed-by-apple" };
function setup({ native = true } = {}) {
  let online = true;
  const lookup = vi.fn(async (_owner, transaction) => transaction ? paid : inactive);
  const store = { products: vi.fn(async () => ({ products: [{ id: PRO_MONTHLY, price: "$8.00" }] })),
    current: vi.fn(async () => ({ transactions: [] })), purchase: vi.fn(async () => purchase),
    finish: vi.fn(), clearConfirmation: vi.fn(), restore: vi.fn(async () => ({ transactions: [] })), manage: vi.fn() };
  const ctl = createSubscription({ owner, online: () => online, store: native ? store : null, lookup });
  return { ctl, store, lookup, offline: () => { online = false; } };
}
const refusal = (status, extra = {}) => Object.assign(new Error("Refused"), { status, ...extra });
beforeEach(() => localStorage.clear());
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
  it("says when Apple credits the purchase to another 0VERTRAINED account and leaves it unfinished", async () => {
    const { ctl, store, lookup } = setup();
    await ctl.loadProducts(); await ctl.refresh();
    lookup.mockResolvedValueOnce(inactive).mockRejectedValueOnce(refusal(403, { ownedByAnotherAccount: true }));
    await ctl.buy(PRO_MONTHLY);
    expect(ctl.snapshot().message).toBe(OWNED_ELSEWHERE);
    expect(store.finish).not.toHaveBeenCalled();
    expect(ctl.snapshot().activeUntil).toBeNull();
  });
  it("explains a restore or a check that finds the subscription now with another account", async () => {
    const { ctl, store, lookup } = setup();
    store.restore.mockResolvedValue({ transactions: [purchase] });
    lookup.mockResolvedValue({ ...inactive, ownedByAnotherAccount: true });
    await ctl.restore();
    expect(ctl.snapshot().message).toBe(OWNED_ELSEWHERE);
    await ctl.refresh();
    expect(ctl.snapshot().message).toBe(OWNED_ELSEWHERE);
    lookup.mockResolvedValue({ ...paid, ownedByAnotherAccount: true });
    await ctl.refresh();
    expect(ctl.snapshot().message).toBe("");
  });
});

describe("Pro access before the server answers", () => {
  const cached = () => entitlementCache.read(owner);
  it("starts from this athlete's last verified entitlement without counting it as a server answer", () => {
    entitlementCache.write(owner, expiry);
    const { ctl } = setup();
    expect(ctl.snapshot()).toMatchObject({ activeUntil: expiry, active: true, ready: false });
    expect(createSubscription({ owner: "athlete-b", online: () => true, lookup: vi.fn() }).snapshot().activeUntil).toBeNull();
  });
  it("records each server answer, including the loss of access", async () => {
    const { ctl, lookup } = setup();
    lookup.mockResolvedValueOnce(paid);
    await ctl.refresh();
    expect(cached()).toBe(expiry);
    expect(ctl.snapshot().ready).toBe(true);
    await ctl.refresh();
    expect(cached()).toBeNull();
    expect(ctl.snapshot()).toMatchObject({ activeUntil: null, ready: true });
  });
  it("keeps a web subscriber's verified access while offline or when the server can't answer", async () => {
    entitlementCache.write(owner, expiry);
    const { ctl, lookup, offline } = setup({ native: false });
    lookup.mockRejectedValueOnce(refusal(503));
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ activeUntil: expiry, active: true, ready: false });
    offline();
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ activeUntil: expiry, active: true, ready: false });
  });
  it("lets a saved entitlement lapse at its expiry", () => {
    entitlementCache.write(owner, new Date(Date.now() - 1_000).toISOString());
    expect(setup().ctl.snapshot()).toMatchObject({ active: false, ready: false });
  });
  it("forgets the saved entitlement when the server refuses the athlete or the account is deleted", async () => {
    entitlementCache.write(owner, expiry);
    const { ctl, lookup } = setup();
    lookup.mockRejectedValueOnce(refusal(403));
    await ctl.refresh();
    expect(cached()).toBeNull();
    expect(ctl.snapshot().activeUntil).toBeNull();
    entitlementCache.write(owner, expiry);
    forgetProEntitlement(owner);
    expect(cached()).toBeNull();
  });
  it("ignores a damaged saved value", () => {
    localStorage.setItem("ovt-pro-entitlement:" + owner, "{not json");
    expect(cached()).toBeNull();
    localStorage.setItem("ovt-pro-entitlement:" + owner, JSON.stringify({ activeUntil: "soon" }));
    expect(setup().ctl.snapshot().activeUntil).toBeNull();
  });
});

describe("while a subscription check runs", () => {
  it("says it is checking only while a refresh or restore is under way", async () => {
    const { ctl, lookup, store } = setup();
    expect(ctl.snapshot()).toMatchObject({ checking: false, checked: false });
    let answer;
    lookup.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    const refresh = ctl.refresh();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(ctl.snapshot()).toMatchObject({ checking: true, checked: false, busy: true });
    answer(inactive);
    await refresh;
    expect(ctl.snapshot()).toMatchObject({ checking: false, checked: true, ready: true });
    let restored;
    store.restore.mockImplementationOnce(() => new Promise(resolve => { restored = resolve; }));
    const restore = ctl.restore();
    await vi.waitFor(() => expect(store.restore).toHaveBeenCalled());
    expect(ctl.snapshot().checking).toBe(true);
    restored({ transactions: [] });
    await restore;
    expect(ctl.snapshot().checking).toBe(false);
    // Loading prices or opening Apple's settings isn't a check.
    const prices = ctl.loadProducts();
    const manage = ctl.manage();
    expect(ctl.snapshot().checking).toBe(false);
    await prices; await manage;
    expect(ctl.snapshot().checking).toBe(false);
  });

  it("keeps a failed check's message through loading prices and opening Apple's settings", async () => {
    const { ctl, lookup } = setup();
    lookup.mockRejectedValueOnce(Object.assign(new Error("Couldn’t verify your subscription. Check your connection."), { status: 502 }));
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ ready: false, checking: false, checked: true, message: "Couldn’t verify your subscription. Check your connection." });
    await ctl.loadProducts();
    await ctl.manage();
    expect(ctl.snapshot()).toMatchObject({ ready: false, checking: false, message: "Couldn’t verify your subscription. Check your connection." });
    expect(ctl.snapshot().products).toHaveLength(1);
    // A new check replaces it.
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ ready: true, message: "" });
  });

  it("says why nothing was checked offline, without checking", async () => {
    const ctl = createSubscription({ owner, online: () => false, lookup: vi.fn() });
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ ready: false, checking: false, checked: true, message: OFFLINE_CHECK });
    expect(OFFLINE_CHECK).toBe("Connect to the internet to check your subscription.");
  });

  it("lets a subscriber keep Pro offline without the note, unless they ask to restore", async () => {
    entitlementCache.write(owner, expiry);
    const { ctl, offline } = setup();
    offline();
    await ctl.refresh();
    expect(ctl.snapshot()).toMatchObject({ active: true, ready: false, checking: false, message: "" });
    await ctl.restore();
    expect(ctl.snapshot()).toMatchObject({ active: true, message: OFFLINE_CHECK });
  });
});

describe("Pro programs", () => {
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
