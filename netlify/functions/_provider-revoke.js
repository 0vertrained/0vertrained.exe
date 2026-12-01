// netlify/functions/_provider-revoke.js
// Withdraws this app's access at the provider when an athlete disconnects a
// provider or deletes their account. Deleting our copy of the tokens alone
// leaves the grant live at Oura, WHOOP or Strava.
//
// Best effort only: the whole attempt ends within a short timeout, nothing
// here throws, and the caller deletes its local data whatever the provider
// answers. An expired token is refreshed only where a refresh can't recreate
// the connection being removed; otherwise that revocation is skipped.
import { PROVIDERS, decryptAccountTokens, serviceHeaders } from "./_provider-standard.js";

export const REVOKE_TIMEOUT_MS = 4_000;

// Strava's deauthorize, Oura's token revocation and WHOOP's v2 user access endpoint.
const requests = {
  [PROVIDERS.STRAVA]: token => ["https://www.strava.com/oauth/deauthorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_token: token }),
  }],
  [PROVIDERS.OURA]: token => ["https://api.ouraring.com/oauth/revoke?" + new URLSearchParams({ access_token: token }), { method: "POST" }],
  [PROVIDERS.WHOOP]: token => ["https://api.prod.whoop.com/developer/v2/user/access", {
    method: "DELETE",
    headers: { authorization: "Bearer " + token },
  }],
};

// Settles with `fallback` once `ms` passes, even if the work never does.
function settleWithin(work, ms, fallback) {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(work).catch(() => fallback), timeout]).finally(() => clearTimeout(timer));
}

/** Asks the provider to revoke this access token. Never throws. */
export function revokeAtProvider(provider, accessToken, { timeoutMs = REVOKE_TIMEOUT_MS } = {}) {
  const build = requests[provider];
  if (!build || !accessToken) return Promise.resolve({ ok: false, reason: "skipped" });
  const [url, init] = build(accessToken);
  const request = fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    .then(response => ({ ok: response.ok, status: response.status }));
  return settleWithin(request, timeoutMs, { ok: false, reason: "unreachable" });
}

const usable = account => !account.expires_at || Date.parse(account.expires_at) > Date.now() + 60_000;

async function revokeAccount(account, refresh, timeoutMs, env) {
  if (!requests[account?.provider]) return { ok: false, reason: "skipped" };
  let accessToken;
  try { accessToken = decryptAccountTokens(account, env)?.accessToken || null; } catch { accessToken = null; }
  if (accessToken && !usable(account)) accessToken = refresh ? await refresh(account) : null;
  if (!accessToken) return { ok: false, reason: "no_usable_token" };
  return revokeAtProvider(account.provider, accessToken, { timeoutMs });
}

/**
 * Revokes the athlete's stored grants: one provider's, or all of them.
 * `refresh[provider](account)` may return a fresh access token for an expired
 * one, and must never recreate a deleted connection.
 * Resolves to one { provider, ok, status | reason } per stored connection.
 */
export function revokeProviderGrants(supabaseUrl, serviceKey, userId, { provider = null, refresh = {}, timeoutMs = REVOKE_TIMEOUT_MS, env = process.env } = {}) {
  if (!supabaseUrl || !serviceKey || !userId) return Promise.resolve([]);
  const attempt = (async () => {
    const query = new URLSearchParams({
      user_id: "eq." + userId,
      select: "user_id,provider,provider_user_id,access_token_ciphertext,refresh_token_ciphertext,scopes_granted,expires_at,status",
    });
    if (provider) query.set("provider", "eq." + provider);
    const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/connected_accounts?${query}`, {
      headers: serviceHeaders(serviceKey), signal: AbortSignal.timeout(timeoutMs),
    });
    const accounts = response.ok ? await response.json() : [];
    if (!Array.isArray(accounts)) return [];
    return Promise.all(accounts.map(account => revokeAccount(account, refresh[account.provider], timeoutMs, env)
      .catch(() => ({ ok: false, reason: "unreachable" }))
      .then(result => ({ provider: account.provider, ...result }))));
  })();
  return settleWithin(attempt, timeoutMs, []);
}
