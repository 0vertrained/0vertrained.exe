import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { supabase } from "../supabaseClient";
import { nativePlugin } from "../native";
import { appApiFetch } from "../appApi";
import { APP_FOREGROUND_EVENT } from "../integrations/appForeground";
import { BILLING_ENABLED, OWNED_ELSEWHERE, createSubscription } from "./subscription";

export const ProContext = createContext({ required: false, allowed: true });
export const usePro = () => useContext(ProContext);
async function lookup(owner, transaction) {
  const { data } = await supabase.auth.getSession();
  if (!owner || data?.session?.user?.id !== owner) throw new Error("Sign in again to manage this subscription.");
  const options = { method: transaction ? "POST" : "GET", headers: {
    authorization: "Bearer " + data.session.access_token, "content-type": "application/json",
  } };
  if (transaction) options.body = JSON.stringify({ transaction });
  const response = await appApiFetch("/api/pro-subscription", options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const elsewhere = body.ownedByAnotherAccount === true;
    const failure = new Error(elsewhere ? OWNED_ELSEWHERE : body.error || "Couldn’t verify your subscription. Check your connection.");
    failure.status = response.status;
    failure.ownedByAnotherAccount = elsewhere;
    throw failure;
  }
  return body;
}

export function useProSubscription(owner, canVerify, demo) {
  const required = BILLING_ENABLED && !demo;
  const store = required ? nativePlugin("OTSubscriptions") : null;
  const controller = useMemo(() => createSubscription({ owner, online: () => canVerify, store, lookup }), [owner, canVerify, store]);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  useEffect(() => {
    if (!required || !owner) return;
    controller.activate();
    const refresh = () => { void controller.refresh(); };
    let closed = false;
    const handle = store?.addListener?.("changed", () => { if (!closed) refresh(); });
    refresh();
    window.addEventListener(APP_FOREGROUND_EVENT, refresh);
    return () => {
      controller.close();
      closed = true;
      window.removeEventListener(APP_FOREGROUND_EVENT, refresh);
      Promise.resolve(handle).then(item => item?.remove?.()).catch(() => {});
    };
  }, [required, controller, owner, store, canVerify]);
  const until = Date.parse(state.activeUntil);
  useEffect(() => {
    if (!Number.isFinite(until) || until <= Date.now()) return;
    // Browser timers have a ~24-day ceiling. Annual subscription expiry still
    // rechecks even when the app stays open.
    const timer = setTimeout(() => { controller.invalidate(); void controller.refresh(); },
      Math.min(2_000_000_000, until - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [until, controller, state.activeUntil, state]);
  // allowed can rest on the device's last verified entitlement before the
  // server answers. ready says whether it has: with billing required,
  // !allowed && ready means locked. checking says an answer is on its way: a
  // check is under way, or the first one hasn't finished. So !allowed &&
  // !ready && checking means not known yet, and !allowed && !ready &&
  // !checking means the check failed or couldn't run (message says why).
  const checking = state.checking || !state.checked;
  return { ...state, ready: state.ready, checking, required, allowed: !required || state.active, native: Boolean(store), controller };
}
