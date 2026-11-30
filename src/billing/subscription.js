import { PRO_PRODUCTS } from "./products";

export const BILLING_ENABLED = import.meta.env.VITE_PRO_BILLING_ENABLED === "true";

// Archived workout targets stay in the daily entry. Only future adaptations
// depend on access; a saved plan remains editable and usable at its base doses.
export function trainingProgramForAccess(program, allowed) {
  if (!program || allowed) return program;
  let result = program;
  for (const [name, day] of Object.entries(program)) {
    if (!day?.adaptivePlan) continue;
    if (result === program) result = { ...program };
    result[name] = { ...day, adaptivePlan: null };
  }
  return result;
}

export function createSubscription({ owner, online, store, lookup, now = Date.now }) {
  let alive = true;
  let queue = Promise.resolve();
  const listeners = new Set();
  const state = { owner, products: [], activeUntil: null, ready: false, busy: false, message: "" };
  let snapshot = { ...state, active: false };
  function update(values) {
    if (!alive) return;
    Object.assign(state, values);
    snapshot = { ...state, active: Date.parse(state.activeUntil) > now() };
    for (const listener of listeners) listener();
  }
  function serialize(action) {
    const promise = queue.then(async () => {
      if (!alive || !owner) return;
      update({ busy: true, message: "" });
      try { await action(); }
      catch (error) { update({ message: error.message || "Subscription unavailable. Try again." }); }
      finally { update({ busy: false }); }
    });
    queue = promise.catch(() => {});
    return promise;
  }
  function apply(value) {
    if (value?.owner !== owner) throw new Error("Sign back in to check this subscription.");
    update({ ready: true, activeUntil: value.activeUntil || null });
  }
  async function claim(tx) {
    const value = await lookup(owner, tx.transaction);
    if (!alive) return;
    apply(value);
    await store.finish({ owner, id: tx.id, activeUntil: Date.parse(value.activeUntil) || 0 });
  }
  async function check(restoring = false) {
    let transactions = [];
    if (store) {
      try {
        const local = await store[restoring ? "restore" : "current"]({ owner });
        transactions = local?.transactions || [];
      } catch (error) {
        if (restoring) throw error;
        // An App Store outage does not invalidate an online server entitlement.
      }
    }
    if (!alive) return;
    const live = transactions.filter(tx => PRO_PRODUCTS.includes(tx.productId) && tx.confirmed && tx.active && tx.expires > now());
    const until = Math.max(0, ...live.map(tx => tx.expires));
    const offline = () => update({ ready: false, activeUntil: until ? new Date(until).toISOString() : null });
    if (!online() || (typeof navigator !== "undefined" && navigator.onLine === false)) { offline(); return; }
    let current;
    try { current = await lookup(owner); } catch (error) {
      if (error.status === 401 || error.status === 403) update({ ready: false, activeUntil: null });
      else offline();
      throw error;
    }
    if (!alive) return;
    apply(current);
    // A completed purchase may have lost its network reply. Finish only after
    // the backend accepts it. Restores also reconcile a previously finished sale.
    for (const tx of transactions) {
      if (tx.unfinished || restoring || (tx.active && (!tx.confirmed || !current.activeUntil))) {
        await claim(tx);
      } else if (tx.active && tx.expires < Date.parse(current.activeUntil)) {
        await store.finish({ owner, id: tx.id, activeUntil: Date.parse(current.activeUntil) });
      }
      if (!alive) return;
    }
    if (store && !Date.parse(state.activeUntil)) await store.clearConfirmation({ owner });
    if (restoring) update({ message: Date.parse(state.activeUntil) > now() ? "Your Pro access was restored." : "No active subscription was found for this athlete." });
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => snapshot,
    activate() { alive = true; },
    close() { alive = false; },
    refresh: () => serialize(() => check()),
    loadProducts: () => serialize(async () => {
      if (store) update({ products: (await store.products()).products.filter(p => PRO_PRODUCTS.includes(p.id) && p.price) });
    }),
    buy: productId => serialize(async () => {
      if (!store || !online() || !state.ready || !state.products.some(p => p.id === productId)) throw new Error("Reconnect to the App Store to purchase.");
      // Verify the current athlete and backend before opening Apple's payment sheet.
      apply(await lookup(owner));
      if (!alive || Date.parse(state.activeUntil) > now()) return;
      const purchase = await store.purchase({ owner, productId });
      if (!alive) return;
      if (purchase.status === "pending") { update({ message: "Waiting for purchase approval from Apple." }); return; }
      if (purchase.status === "cancelled") return;
      if (purchase.status !== "purchased") throw new Error("Purchase unavailable. Try Restore Purchases.");
      try { await claim(purchase); }
      catch { throw new Error("Apple returned your purchase. Use Restore Purchases to finish verification when connected."); }
      update({ message: "Your purchase was verified." });
    }),
    restore: () => serialize(() => check(true)),
    manage: () => serialize(() => store.manage()),
    invalidate() { update({}); },
  };
}
