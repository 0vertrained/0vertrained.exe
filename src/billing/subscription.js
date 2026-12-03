import { PRO_PRODUCTS } from "./products";

export const BILLING_ENABLED = import.meta.env.VITE_PRO_BILLING_ENABLED === "true";
export const OWNED_ELSEWHERE = "This App Store subscription belongs to another 0VERTRAINED account.";

// The last entitlement the server verified for each athlete on this device.
// It stands in until the server answers and while offline, so a subscriber
// keeps Pro through a slow start or an outage. The server's next answer
// replaces it, and it lapses on its own at the recorded expiry.
const entitlementKey = owner => "ovt-pro-entitlement:" + encodeURIComponent(owner);
export const entitlementCache = {
  read(owner) {
    try {
      const saved = JSON.parse(localStorage.getItem(entitlementKey(owner)) || "null");
      return typeof saved?.activeUntil === "string" && Number.isFinite(Date.parse(saved.activeUntil)) ? saved.activeUntil : null;
    } catch { return null; }
  },
  write(owner, activeUntil) {
    try {
      if (activeUntil) localStorage.setItem(entitlementKey(owner), JSON.stringify({ activeUntil }));
      else localStorage.removeItem(entitlementKey(owner));
    } catch { /* Storage can be unavailable; the server stays the source of truth. */ }
  },
};

/** Removes an athlete's saved entitlement from this device, for example after account deletion. */
export function forgetProEntitlement(owner) {
  if (owner) entitlementCache.write(owner, null);
}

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

export const OFFLINE_CHECK = "Connect to the internet to check your subscription.";

// ready: the server has answered for this athlete in this session. Until then
// (and offline) activeUntil comes from the device: the cached server answer or
// a verified, previously confirmed App Store transaction.
// checking: a subscription check (refresh or restore) is under way.
// checked: one has finished in this session, whatever it found.
export function createSubscription({ owner, online, store, lookup, now = Date.now, cache = entitlementCache }) {
  let alive = true;
  let queue = Promise.resolve();
  const listeners = new Set();
  const state = {
    owner, products: [], activeUntil: owner ? cache.read(owner) : null,
    ready: false, busy: false, checking: false, checked: false, message: "",
  };
  let snapshot = { ...state, active: Date.parse(state.activeUntil) > now() };
  function update(values) {
    if (!alive) return;
    Object.assign(state, values);
    snapshot = { ...state, active: Date.parse(state.activeUntil) > now() };
    for (const listener of listeners) listener();
  }
  // A check replaces the last answer, so it starts with a clean message, and
  // so does a purchase. Loading prices or opening Apple's subscription
  // settings keeps the last answer (a failed check, for one) on screen.
  function serialize(action, { checks = false, clears = checks } = {}) {
    const promise = queue.then(async () => {
      if (!alive || !owner) return;
      update({ busy: true, ...(checks && { checking: true }), ...(clears && { message: "" }) });
      try { await action(); }
      catch (error) { update({ message: error.message || "Subscription unavailable. Try again." }); }
      finally { update({ busy: false, ...(checks && { checking: false, checked: true }) }); }
    });
    queue = promise.catch(() => {});
    return promise;
  }
  // Records the server's answer. True when Apple credits a purchase this
  // athlete presented or held to another 0VERTRAINED account.
  function apply(value) {
    if (value?.owner !== owner) throw new Error("Sign back in to check this subscription.");
    update({ ready: true, activeUntil: value.activeUntil || null });
    cache.write(owner, value.activeUntil || null);
    return value.ownedByAnotherAccount === true;
  }
  async function claim(tx) {
    const value = await lookup(owner, tx.transaction);
    if (!alive) return false;
    const elsewhere = apply(value);
    await store.finish({ owner, id: tx.id, activeUntil: Date.parse(value.activeUntil) || 0 });
    return elsewhere;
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
    const until = Math.max(0, Date.parse(cache.read(owner)) || 0, ...live.map(tx => tx.expires));
    const offline = () => update({ ready: false, activeUntil: until ? new Date(until).toISOString() : null });
    if (!online() || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      offline();
      // A subscriber keeps Pro on the device's saved entitlement without a word.
      // Anyone else, or a restore, learns why nothing was checked.
      if (restoring || !(until > now())) update({ message: OFFLINE_CHECK });
      return;
    }
    let current;
    try { current = await lookup(owner); } catch (error) {
      if (error.status === 401 || error.status === 403) update({ ready: false, activeUntil: null });
      else offline();
      // The server refused this athlete outright; the saved entitlement no longer holds.
      if (error.status === 403) cache.write(owner, null);
      throw error;
    }
    if (!alive) return;
    let elsewhere = apply(current);
    // A completed purchase may have lost its network reply. Finish only after
    // the backend accepts it. Restores also reconcile a previously finished sale.
    for (const tx of transactions) {
      if (tx.unfinished || restoring || (tx.active && (!tx.confirmed || !current.activeUntil))) {
        if (await claim(tx)) elsewhere = true;
      } else if (tx.active && tx.expires < Date.parse(current.activeUntil)) {
        await store.finish({ owner, id: tx.id, activeUntil: Date.parse(current.activeUntil) });
      }
      if (!alive) return;
    }
    if (store && !Date.parse(state.activeUntil)) await store.clearConfirmation({ owner });
    const active = Date.parse(state.activeUntil) > now();
    if (restoring) update({ message: active ? "Your Pro access was restored." : elsewhere ? OWNED_ELSEWHERE : "No active subscription was found for this athlete." });
    else if (elsewhere && !active) update({ message: OWNED_ELSEWHERE });
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => snapshot,
    activate() { alive = true; },
    close() { alive = false; },
    refresh: () => serialize(() => check(), { checks: true }),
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
      let elsewhere;
      try { elsewhere = await claim(purchase); }
      catch (error) {
        if (error?.ownedByAnotherAccount) throw new Error(OWNED_ELSEWHERE, { cause: error });
        throw new Error("Apple returned your purchase. Use Restore Purchases to finish verification when connected.", { cause: error });
      }
      update({ message: elsewhere && !(Date.parse(state.activeUntil) > now()) ? OWNED_ELSEWHERE : "Your purchase was verified." });
    }, { clears: true }),
    restore: () => serialize(() => check(true), { checks: true }),
    manage: () => serialize(() => store.manage()),
    invalidate() { update({}); },
  };
}
