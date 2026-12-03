import { finishNativeProvider } from "./_ios-provider.js";
import { claimNativeGrant, confirmResponse, holdNativeGrant, wantsNativeClient } from "./_native-oauth.js";
import { clearOAuthBindingCookie, oauthBindingCookie, oauthBindingMatches, withCookie } from "./_oauth-binding.js";
import { OURA_SCOPES, providerAuthorizeUrl, resolveOuraRedirectUri } from "./_provider-authorize.js";
import { revokeProviderGrants } from "./_provider-revoke.js";
// netlify/functions/oura-auth.js
import { PROVIDERS, claimTokenRefresh, storeProviderOAuthState, consumeProviderOAuthState, freeTokenRefresh, randomState, recordProviderAccount, refreshRefusal, refuseProviderAccountLink, requestTokenRefresh, resolveProviderTokens, persistProviderTokens, saveRefreshedTokens, getProviderConnectionSummary } from "./_provider-standard.js";
import { shapeBedtime, shapeMornings, shapeResilience, shapeStress, shapeTags } from "./_oura-extras.js";

// Oura OAuth flow handler (PHASE 2)
//
// Endpoints:
// • GET /api/oura/auth — initiates OAuth flow, redirects to Oura authorize URL
// • GET /api/oura/callback — handles OAuth callback, exchanges code for tokens.
//   A connection the iPhone app started (?client=native at /auth) isn't
//   linked here: its code waits for /confirm.
// • POST /api/oura/confirm — the app confirms its connection with the
//   athlete's session (_native-oauth.js)
// • GET /api/oura/status — returns safe token/sync status without exposing tokens
// • POST /api/oura/disconnect — revokes access at Oura (best effort), then
//   deletes the caller's Oura tokens and cached data
// • GET /api/oura/extras — daytime stress, resilience and the bedtime window,
//   read live from Oura for the caller (nothing stored)
// • GET /api/oura/tags — the caller's Oura tags and the mornings after them,
//   read live; says when the connection predates the tag permission
//
// Security:
// • User ownership is derived from a verified Supabase Bearer token, never query params.
// • OAuth state is a single-use, expiring row in provider_oauth_state
//   (consumed and deleted on callback), not a self-verifying signed token.
// • The callback links only in the browser that started the flow
//   (_oauth-binding.js).
// • Client secret only in Netlify env vars (never browser).
// • Tokens stored in Supabase via service_role key (server-to-server).

const OURA_TOKEN_URL = "https://api.ouraring.com/oauth/token";
const OURA_API_BASE = "https://api.ouraring.com/v2/usercollection";

const STATE_TTL_MS = 10 * 60 * 1000;
// Treat an access token with <= 5 minutes of life left as due for refresh so
// /status can self-heal before the token actually expires (no reconnect prompt).
const TOKEN_NEAR_EXPIRY_MS = 5 * 60 * 1000;
// The pause before reading personal_info again after a 429 or a 5xx.
const IDENTITY_RETRY_MS = 250;

function mergePayloadData(existingPayload, nextPayload) {
  const existingData = Array.isArray(existingPayload?.data) ? existingPayload.data : [];
  const nextData = Array.isArray(nextPayload?.data) ? nextPayload.data : [];
  if (existingData.length || nextData.length) {
    const merged = [];
    const seen = new Set();
    for (const doc of [...existingData, ...nextData]) {
      const key = doc && typeof doc === "object" ? (doc.id || JSON.stringify(doc)) : String(doc);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(doc);
    }
    return { ...(existingPayload || {}), ...(nextPayload || {}), data: merged };
  }
  return nextPayload || existingPayload || {};
}

function dedupeOuraRowsForUpsert(rows, logLabel) {
  const byConflictKey = new Map();
  let duplicateCount = 0;
  for (const row of rows || []) {
    const key = `${row.user_id}|${row.date}|${row.data_type}`;
    const existing = byConflictKey.get(key);
    if (!existing) {
      byConflictKey.set(key, row);
      continue;
    }
    duplicateCount += 1;
    byConflictKey.set(key, {
      ...existing,
      ...row,
      payload: mergePayloadData(existing.payload, row.payload),
      synced_at: row.synced_at || existing.synced_at,
    });
  }
  const deduped = [...byConflictKey.values()];
  if (duplicateCount > 0) {
    console.warn(`${logLabel} deduped ${duplicateCount} duplicate row(s) before Supabase upsert`);
  }
  return deduped;
}

// Store Oura rows batched by data_type so one malformed payload type cannot
// silently sink every other type in a single all-or-nothing POST. Each batch
// logs status and row count on failure and we continue
// best-effort with the remaining types. Rows are first deduped by the Supabase
// conflict target (user_id,date,data_type), merging same-day sleep docs.
async function storeOuraDataBatches(supabaseUrl, serviceKey, upserts, logLabel) {
  const byType = new Map();
  for (const row of dedupeOuraRowsForUpsert(upserts, logLabel)) {
    if (!byType.has(row.data_type)) byType.set(row.data_type, []);
    byType.get(row.data_type).push(row);
  }
  let stored = 0;
  const failures = [];
  for (const [dataType, rows] of byType) {
    try {
      const r = await fetch(`${supabaseUrl}/rest/v1/oura_data?on_conflict=user_id,date,data_type`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": `Bearer ${serviceKey}`,
          "apikey": serviceKey,
          "Prefer": "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(rows),
      });
      if (!r.ok) {
        console.error(`${logLabel} storage failed data_type=${dataType} status=${r.status} rows=${rows.length}`);
        failures.push({ dataType, status: r.status });
        continue;
      }
      stored += rows.length;
    } catch {
      console.error(`${logLabel} storage error data_type=${dataType} rows=${rows.length}`);
      failures.push({ dataType, error: true });
    }
  }
  return { stored, failures };
}

// Sync event logging
// Writes a privacy-safe metadata-only row to wearable_sync_events after each
// Oura sync / connect / disconnect / token_refresh. Mirrors whoop-auth.js.
// Never logs raw payloads, tokens, or biometric values — only aggregate counts
// + a short message.
async function logSyncEvent(supabaseUrl, serviceKey, { userId, source, eventType, status, counts = {}, message = "", days = null } = {}) {
  if (!supabaseUrl || !serviceKey || !userId || !source || !eventType || !status) return;
  try {
    await fetch(`${supabaseUrl}/rest/v1/wearable_sync_events`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${serviceKey}`,
        "apikey": serviceKey,
        "Prefer": "return=minimal",
      },
      body: JSON.stringify({
        user_id: userId,
        source,
        event_type: eventType,
        status,
        counts,
        message: String(message).slice(0, 300),
        days: Number.isFinite(days) ? days : null,
      }),
    });
  } catch {
    // Best-effort — never let event logging break a sync.
  }
}

// The HMAC state-signing helpers (base64url/hmacSha256/signState/
// verifyState) were removed here. Oura now uses the DB-backed single-use
// provider_oauth_state pattern (storeProviderOAuthState/consumeProviderOAuthState)
// like every other provider, which is one-time-use and needs no shared secret.

async function resolveUserIdFromBearer(req) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      "Authorization": `Bearer ${token}`,
      "apikey": SUPABASE_ANON_KEY,
    },
  });
  if (!r.ok) return null;
  const user = await r.json();
  return user?.id || null;
}

const SECURITY_HEADERS = {
  "content-type": "application/json",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-xss-protection": "1; mode=block",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: SECURITY_HEADERS });
}

function redirect(location, status = 302) {
  return new Response(null, {
    status,
    headers: {
      location,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
    },
  });
}

async function handleAuth(req) {
  const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!OURA_CLIENT_ID || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Oura not configured" }, 500);
  }

  let userId;
  try { userId = await resolveUserIdFromBearer(req); }
  catch { userId = null; }
  if (!userId) return json({ error: "Not authenticated" }, 401);

  // DB-backed, single-use OAuth state (provider_oauth_state), matching
  // Whoop/Strava/Google. Replaces the HMAC-signed self-verifying token, which
  // used a non-constant-time signature compare and — because it carried its own
  // expiry rather than being consumed — was replayable within its TTL. The row
  // is deleted the moment it's consumed in the callback, so a state can be used
  // at most once.
  const state = randomState(32);
  const native = wantsNativeClient(req);
  const stored = await storeProviderOAuthState(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    provider: PROVIDERS.OURA,
    state,
    userId,
    ttlMs: STATE_TTL_MS,
    native,
  });
  if (!stored) return json({ error: "Could not start Oura connection. Try again." }, 502);

  const authorizeUrl = providerAuthorizeUrl(PROVIDERS.OURA, state, req);
  const wantsJson = (req.headers.get("accept") || "").includes("application/json");
  const response = wantsJson ? json({ url: authorizeUrl.toString() }) : redirect(authorizeUrl.toString());
  // The app confirms a native connection itself, so only the web gets the binding cookie.
  return native ? response : withCookie(response, oauthBindingCookie(PROVIDERS.OURA, state));
}

async function handleStatus(req) {
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }

  let userId;
  try { userId = await resolveUserIdFromBearer(req); }
  catch { userId = null; }
  if (!userId) return json({ error: "Not authenticated" }, 401);

  // Presence-only summary: encrypted connected_accounts first, legacy
  // fallback, no decryption. Works (and reports honestly) even if the
  // encryption key is missing.
  let tokenData;
  try {
    const summary = await getProviderConnectionSummary(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, userId, PROVIDERS.OURA);
    tokenData = summary.connected
      ? { expires_at: summary.expiresAt, refresh_token: summary.hasRefreshToken, token_encryption_configured: summary.tokenEncryptionConfigured, needsReauth: summary.needsReauth }
      : null;
  } catch {
    return json({ error: "Token status unavailable" }, 502);
  }

  let lastSynced = null;
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/oura_data?user_id=eq.${encodeURIComponent(userId)}&select=synced_at&order=synced_at.desc&limit=1`,
      {
        headers: {
          "authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          "apikey": SUPABASE_SERVICE_ROLE_KEY,
        },
      }
    );
    if (r.ok) {
      const rows = await r.json();
      lastSynced = rows?.[0]?.synced_at || null;
    } else {
      console.warn("Oura status sync lookup failed:", r.status);
    }
  } catch {
    lastSynced = null;
  }

  let syncStatus = "never";
  if (lastSynced) {
    const hoursSinceSync = (Date.now() - new Date(lastSynced).getTime()) / 3600000;
    syncStatus = hoursSinceSync < 24 ? "recent" : hoursSinceSync < 72 ? "stale" : "failed";
  }

  // Self-heal an expired / near-expired access token so a normal, expected token
  // lifetime never surfaces as a "reconnect" prompt. A refresh only rotates the
  // stored tokens (handled inside refreshOuraAccessToken) — we never return tokens.
  let expiresAt = tokenData?.expires_at || null;
  let isExpired = expiresAt ? new Date(expiresAt) <= new Date() : false;
  if (tokenData?.needsReauth) {
    isExpired = true;
    syncStatus = "refresh_failed";
  } else if (tokenData) {
    const remainingMs = expiresAt ? new Date(expiresAt).getTime() - Date.now() : -Infinity;
    const needsRefresh = remainingMs <= TOKEN_NEAR_EXPIRY_MS;
    if (needsRefresh && tokenData.refresh_token) {
      // RefreshOuraAccessToken resolves its own refresh token from the
      // encrypted store (with one-shot legacy migration) — no plaintext flows
      // through the status handler.
      const refreshed = await refreshOuraAccessToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, userId);
      if (refreshed.accessToken) {
        // Refresh succeeded and rotated tokens were persisted — report healthy.
        expiresAt = refreshed.expiresAt || expiresAt;
        isExpired = false;
      } else if (refreshed.retryable) {
        isExpired = false;
        syncStatus = "refresh_pending";
      } else {
        // Refresh genuinely failed — the user must reconnect. Do not claim
        // disconnected: the token row still exists.
        isExpired = true;
        syncStatus = "refresh_failed";
      }
    } else if (needsRefresh && !tokenData.refresh_token) {
      // No refresh token on file — only a reconnect can recover this.
      isExpired = true;
      syncStatus = "refresh_failed";
    }
  }

  return json({
    connected: !!tokenData,
    expiresAt,
    isExpired,
    lastSynced,
    syncStatus,
    tokenEncryptionConfigured: tokenData ? tokenData.token_encryption_configured !== false : undefined,
  });
}

async function handleDisconnect(req) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }

  let userId;
  try { userId = await resolveUserIdFromBearer(req); }
  catch { userId = null; }
  if (!userId) return json({ error: "Not authenticated" }, 401);

  // Withdraw this app's access at Oura while the token still exists. Best
  // effort and bounded: the deletion below runs whatever Oura answers.
  await revokeProviderGrants(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, userId, { provider: PROVIDERS.OURA });

  try {
    for (const table of ["oura_data", "oura_tokens"]) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?user_id=eq.${encodeURIComponent(userId)}`, {
        method: "DELETE",
        headers: {
          "authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          "apikey": SUPABASE_SERVICE_ROLE_KEY,
          "Prefer": "return=minimal",
        },
      });
      // 404 = the table no longer exists (migration_v31 dropped the
      // plaintext token tables). Nothing to delete is a success, not a failure.
      if (!r.ok && r.status !== 404) {
        console.error(`Oura disconnect failed for ${table}:`, r.status);
        await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
          userId, source: "oura", eventType: "disconnect", status: "failed",
          message: `Disconnect failed at ${table} (status ${r.status}).`,
        });
        return json({ error: "Disconnect failed" }, 502);
      }
    }
    // The encrypted account is the active token store. Only a missing table is
    // harmless on legacy installations.
    const accountDelete = await fetch(`${SUPABASE_URL}/rest/v1/connected_accounts?user_id=eq.${encodeURIComponent(userId)}&provider=eq.oura`, {
      method: "DELETE",
      headers: {
        "authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Prefer": "return=minimal",
      },
    });
    if (!accountDelete.ok && accountDelete.status !== 404) throw new Error("Account deletion failed");
  } catch {
    await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      userId, source: "oura", eventType: "disconnect", status: "failed",
      message: "Disconnect failed — network error.",
    });
    return json({ error: "Disconnect failed" }, 502);
  }

  await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    userId, source: "oura", eventType: "disconnect", status: "success",
    message: "Oura disconnected. Tokens and data removed.",
  });

  return json({ ok: true });
}

function fmtDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function syncRange(days) {
  const safeDays = Math.min(30, Math.max(1, Number.isFinite(Number(days)) ? Math.round(Number(days)) : 14));
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - safeDays);
  return { days: safeDays, startDate: fmtDate(start), endDate: fmtDate(end) };
}

async function buildOuraUpserts({ userId, accessToken, days = 14 }) {
  const { days: safeDays, startDate, endDate } = syncRange(days);
  const dataTypes = {
    sleep: "sleep",
    readiness: "daily_readiness",
    activity: "daily_activity",
    heartrate: "heartrate",
    spo2: "daily_spo2",
  };
  const upserts = [];
  const fetchFailures = [];
  for (const [dataType, endpoint] of Object.entries(dataTypes)) {
    try {
      const params = endpoint === "heartrate"
        ? new URLSearchParams({
            start_datetime: `${startDate}T00:00:00-00:00`,
            end_datetime: `${endDate}T23:59:59-00:00`,
          })
        : new URLSearchParams({ start_date: startDate, end_date: endDate });
      const r = await fetch(`${OURA_API_BASE}/${endpoint}?${params}`, {
        headers: { "Authorization": `Bearer ${accessToken}` },
      });
      if (!r.ok) {
        console.warn(`Oura user sync skipped ${dataType}:`, r.status);
        fetchFailures.push({ dataType, status: r.status });
        continue;
      }
      const payload = await r.json();
      const docs = Array.isArray(payload?.data) ? payload.data : [];
      if (dataType === "heartrate") {
        if (docs.length > 0) {
          upserts.push({ user_id: userId, date: endDate, data_type: dataType, payload, synced_at: new Date().toISOString() });
        }
        continue;
      }
      for (const doc of docs) {
        const day = doc.day || doc.date;
        if (!day) continue;
        upserts.push({
          user_id: userId,
          date: day,
          data_type: dataType,
          payload: { data: [doc] },
          synced_at: new Date().toISOString(),
        });
      }
    } catch (e) {
      fetchFailures.push({ dataType, error: true });
      console.warn(`Oura user sync error ${dataType}:`, e?.message || e);
    }
  }
  return { upserts, fetchFailures, safeDays, startDate, endDate };
}

// Exchange the stored refresh token for a new access token, persist the rotated
// tokens immediately, and log a token_refresh event. Returns { accessToken,
// expiresAt } on success or { retryable, rejected, grantRejected } on failure
// (refreshRefusal); a refusal also carries `spent`, the link as this refresh
// read it and whether it held the link's refresh lease, for
// refuseProviderAccountLink to match. The refresh token itself is never
// returned. Shared by /status (self-heal), the sync paths
// (getUsableOuraAccessToken, oura-sync.js) and the one-account check.
//
// Resolves its own refresh token from the encrypted store (with one-shot
// legacy migration), holds the link's refresh lease from before it spends the
// refresh token until it has saved or given up (claimTokenRefresh), and
// persists the rotation encrypted-only, over the link it read and only while
// that link still holds the refresh token it spent (saveRefreshedTokens). The
// resolve step fails up front when the encryption key is missing, so we never
// rotate a token at Oura that we'd then be unable to store — that ordering is
// what keeps a misconfigured deploy from silently severing connections.
export async function refreshOuraAccessToken(supabaseUrl, serviceKey, userId) {
  const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
  const OURA_CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
  if (!OURA_CLIENT_ID || !OURA_CLIENT_SECRET) {
    console.error("Oura refresh: credentials not configured");
    return { retryable: true };
  }
  const resolved = await resolveProviderTokens(supabaseUrl, serviceKey, { userId, provider: PROVIDERS.OURA });
  if (!resolved.ok || !resolved.refreshToken) {
    await logSyncEvent(supabaseUrl, serviceKey, {
      userId, source: "oura", eventType: "token_refresh", status: "failed",
      message: resolved.reason === "encryption_not_configured"
        ? "Token refresh blocked: TOKEN_ENCRYPTION_KEY is not configured."
        : "Token refresh failed: no refresh token on file.",
    });
    return { retryable: !resolved.ok };
  }
  // Spend only a refresh token the answer can be saved over: a legacy row
  // that couldn't be moved into connected_accounts has nothing to save onto.
  if (!resolved.refreshTokenCiphertext) {
    await logSyncEvent(supabaseUrl, serviceKey, { userId, source: "oura", eventType: "token_refresh", status: "failed", message: "Token refresh skipped: the stored connection couldn't be updated." });
    return { retryable: true };
  }
  // One refresh at a time spends the link's refresh token: Oura refuses the
  // second of two sent with one token.
  const claim = await claimTokenRefresh(supabaseUrl, serviceKey, { userId, provider: PROVIDERS.OURA, spent: resolved.refreshTokenCiphertext });
  if (!claim.ok) {
    await logSyncEvent(supabaseUrl, serviceKey, {
      userId, source: "oura", eventType: "token_refresh", status: claim.busy ? "info" : "failed",
      message: claim.busy
        ? "Token refresh skipped: another refresh of this connection is under way."
        : "Token refresh skipped: the stored connection couldn't be read.",
    });
    return { retryable: true };
  }
  const spent = { refreshTokenCiphertext: resolved.refreshTokenCiphertext, updatedAt: resolved.updatedAt, leased: Boolean(claim.lease) };
  let saved = null;
  try {
    const answer = await requestTokenRefresh(OURA_TOKEN_URL, {
      grant_type: "refresh_token",
      refresh_token: resolved.refreshToken,
      client_id: OURA_CLIENT_ID,
      client_secret: OURA_CLIENT_SECRET,
    });
    if (!answer.ok) {
      console.error("Oura token refresh failed:", answer.status);
      // Oura refused the refresh token: only a reconnect recovers.
      return { ...refreshRefusal(answer), spent };
    }
    const refreshed = answer.data || {};
    const accessToken = refreshed.access_token;
    const newRefresh = refreshed.refresh_token || resolved.refreshToken;
    if (!accessToken) return { retryable: true };
    const expiresIn = refreshed.expires_in || 3600;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    // Persist immediately before using it so a rotated refresh token is never lost.
    saved = await saveRefreshedTokens(supabaseUrl, serviceKey, {
      userId,
      provider: PROVIDERS.OURA,
      spent: spent.refreshTokenCiphertext,
      lease: claim.lease,
      accessToken,
      refreshToken: newRefresh,
      expiresAt,
      // A refresh keeps what was granted; only a new connection changes it.
      scopes: resolved.scopes?.length ? resolved.scopes : OURA_SCOPES,
    });
    if (!saved.ok) {
      // The rotation already happened at Oura; a failed store means the stored
      // refresh token is now stale. Report failure so the UI surfaces a
      // reconnect rather than pretending health. A link disconnected or
      // replaced meanwhile stays as it is.
      await logSyncEvent(supabaseUrl, serviceKey, {
        userId, source: "oura", eventType: "token_refresh", status: "failed",
        message: saved.reason === "superseded"
          ? "Refreshed, but the connection was disconnected or replaced meanwhile, so the tokens weren't saved."
          : `Refreshed but storage failed (${saved.reason}).`,
      });
      return { retryable: true };
    }
    await logSyncEvent(supabaseUrl, serviceKey, { userId, source: "oura", eventType: "token_refresh", status: "success", message: "Oura access token refreshed." });
    return { accessToken, expiresAt };
  } catch (e) {
    // Includes an Oura that didn't answer within TOKEN_REFRESH_TIMEOUT_MS.
    console.error("Oura token refresh error:", e?.message || "error");
    await logSyncEvent(supabaseUrl, serviceKey, { userId, source: "oura", eventType: "token_refresh", status: "failed", message: e?.message || "Token refresh failed." });
    return { retryable: true };
  } finally {
    // A save frees the lease with the tokens it writes.
    if (!saved?.ok) await freeTokenRefresh(supabaseUrl, serviceKey, { userId, provider: PROVIDERS.OURA, lease: claim.lease });
  }
}

async function getUsableOuraAccessToken(supabaseUrl, serviceKey, userId) {
  const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
  const OURA_CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
  // Encrypted store first, one-shot legacy migration, fail-closed on a
  // missing encryption key.
  const resolved = await resolveProviderTokens(supabaseUrl, serviceKey, { userId, provider: PROVIDERS.OURA });
  if (!resolved.ok) {
    if (resolved.reason === "encryption_not_configured") {
      return { error: "Server token storage not configured (TOKEN_ENCRYPTION_KEY).", status: 503 };
    }
    return { error: "Oura not connected", status: 404 };
  }
  if (!resolved.accessToken || !resolved.refreshToken) return { error: "Oura not connected", status: 404 };
  // The Oura user the link names, or null (recordProviderAccount).
  const providerUserId = resolved.providerUserId || null;

  const expiresAt = resolved.expiresAt ? new Date(resolved.expiresAt).getTime() : 0;
  if (expiresAt > Date.now() + 60000) return { accessToken: resolved.accessToken, providerUserId };
  if (!OURA_CLIENT_ID || !OURA_CLIENT_SECRET) return { error: "Oura not configured", status: 500 };

  const refreshed = await refreshOuraAccessToken(supabaseUrl, serviceKey, userId);
  if (!refreshed.accessToken) return { error: "Token refresh failed", status: 502 };
  return { accessToken: refreshed.accessToken, providerUserId };
}

// A link saved without its Oura user (a web connection whose personal_info
// read failed, or one from before the one-account rule) records it once
// personal_info answers. Never throws.
export async function recordOuraUser(supabaseUrl, serviceKey, userId, accessToken, recorded) {
  if (recorded) return false;
  const { id } = await ouraUserId(accessToken);
  return recordProviderAccount(supabaseUrl, serviceKey, { provider: PROVIDERS.OURA, userId, providerUserId: id });
}

function countRowsByType(rows) {
  const counts = { sleep: 0, readiness: 0, activity: 0, heartrate: 0, spo2: 0 };
  for (const row of rows || []) {
    if (Object.prototype.hasOwnProperty.call(counts, row.data_type)) counts[row.data_type] += 1;
  }
  return counts;
}

async function handleCounts(req) {
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Server not configured" }, 500);
  let userId;
  try { userId = await resolveUserIdFromBearer(req); } catch { userId = null; }
  if (!userId) return json({ error: "Not authenticated" }, 401);
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/oura_data?user_id=eq.${encodeURIComponent(userId)}&select=date,data_type,synced_at`,
    { headers: { "authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, "apikey": SUPABASE_SERVICE_ROLE_KEY } }
  );
  if (!r.ok) return json({ error: "Counts unavailable" }, 502);
  const rows = await r.json();
  const counts = countRowsByType(rows);
  let lastSynced = null;
  let latestDate = null;
  for (const row of rows || []) {
    if (row.synced_at && (!lastSynced || new Date(row.synced_at) > new Date(lastSynced))) lastSynced = row.synced_at;
    if (row.date && (!latestDate || row.date > latestDate)) latestDate = row.date;
  }
  return json({ ...counts, lastSynced, latestDate });
}

async function runOuraSyncForUser(supabaseUrl, serviceKey, userId, requestedDays = 14, logLabel = "Manual Oura sync", eventLabel = "Manual sync") {
  const token = await getUsableOuraAccessToken(supabaseUrl, serviceKey, userId);
  if (token.error) return { error: token.error, status: token.status || 502 };
  const { upserts, fetchFailures, safeDays, startDate, endDate } = await buildOuraUpserts({ userId, accessToken: token.accessToken, days: requestedDays });
  const result = upserts.length > 0
    ? await storeOuraDataBatches(supabaseUrl, serviceKey, upserts, logLabel)
    : { stored: 0, failures: [] };
  await recordOuraUser(supabaseUrl, serviceKey, userId, token.accessToken, token.providerUserId);
  const counts = countRowsByType(upserts);
  const failures = [...fetchFailures, ...result.failures];
  const status = failures.length === 0 ? "success" : result.stored > 0 ? "partial" : "failed";
  await logSyncEvent(supabaseUrl, serviceKey, {
    userId, source: "oura", eventType: "sync", status, counts,
    message: status === "success" ? `${eventLabel}: ${result.stored} record(s) stored over ${safeDays} days.` : `${eventLabel}: ${result.stored} stored, ${failures.length} type(s) failed.`,
    days: safeDays,
  });
  return {
    ok: failures.length === 0,
    failures,
    synced: upserts.length,
    stored: result.stored,
    counts,
    days: safeDays,
    start_date: startDate,
    end_date: endDate,
    failed_types: failures.map(f => f.dataType),
  };
}

async function handleUserSync(req) {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Server not configured" }, 500);

  const authHeader = req.headers.get("authorization") || "";
  const syncSecret = process.env.OURA_SYNC_SECRET;
  const isInternalSync = Boolean(syncSecret && authHeader === `Bearer ${syncSecret}`);

  let userId;
  let requestedDays = new URL(req.url).searchParams.get("days") || 14;

  if (isInternalSync) {
    // Scheduled prefetch calls the same routed endpoint, but only with the
    // internal OURA_SYNC_SECRET. User ownership is the service-role selected
    // token row from wearable-prefetch, never a browser-supplied id.
    let body;
    try { body = await req.json(); }
    catch { return json({ error: "Invalid JSON" }, 400); }
    userId = body?.user_id;
    requestedDays = body?.days || requestedDays;
    if (!userId) return json({ error: "Missing user_id" }, 400);
  } else {
    try { userId = await resolveUserIdFromBearer(req); } catch { userId = null; }
    if (!userId) return json({ error: "Not authenticated" }, 401);
  }

  const result = await runOuraSyncForUser(
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY,
    userId,
    requestedDays,
    isInternalSync ? "Scheduled Oura sync" : "Manual Oura sync",
    isInternalSync ? "Scheduled sync" : "Manual sync"
  );
  if (result.error) return json({ error: result.error }, result.status || 502);
  return json(result);
}

async function handleCallback(req) {
  const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
  const OURA_CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
  const redirectUri = resolveOuraRedirectUri(req);
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!OURA_CLIENT_ID || !OURA_CLIENT_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  if (error) return redirect(`/settings?oura_error=${encodeURIComponent(error)}`);
  if (!code || !state) return json({ error: "Missing code or state" }, 400);
  if (!oauthBindingMatches(req, PROVIDERS.OURA, state)) {
    // A connection the iPhone app started waits for the app to confirm it.
    // A state started in another browser (or by someone else) never links.
    return await holdNativeGrant(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { provider: PROVIDERS.OURA, state, code })
      || redirect(`/settings?oura_error=state_token_mismatch`);
  }

  // Consume the single-use state row. Returns the userId and deletes
  // the row atomically, so a replayed callback (same state twice) fails.
  const userId = await consumeProviderOAuthState(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    provider: PROVIDERS.OURA,
    state,
  });
  if (!userId) return json({ error: "Invalid or expired state" }, 400);

  const result = await connectOura(userId, code, redirectUri);
  return redirect(result.ok ? `/settings?oura_connected=true` : `/settings?oura_error=${result.error}`);
}

async function handleConfirm(req) {
  if (!process.env.OURA_CLIENT_ID || !process.env.OURA_CLIENT_SECRET || !process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }
  const grant = await claimNativeGrant(req, PROVIDERS.OURA);
  // The confirm request comes to the same deployment as the callback, so this
  // is the redirect_uri the authorize step used.
  return grant.response || confirmResponse(await connectOura(grant.userId, grant.code, resolveOuraRedirectUri(req), { native: true }));
}

// The Oura user a token belongs to: personal_info's id, under the `personal`
// scope the app asks for. Resolves { id } when Oura names the user,
// { id: null, denied: true } when Oura answers 403, and { id: null } when
// Oura can't answer. Oura's API gives a 403 two meanings: the token lacks the
// scope (the athlete turned Personal info off) or the athlete's Oura
// Membership isn't active, which its spec calls the usual one for
// personal_info. A 401 is a token Oura doesn't accept (malformed, expired or
// revoked), so the connection failed, whatever was granted. A 429, a 5xx or a
// network failure is tried once more first.
export async function ouraUserId(accessToken) {
  for (let attempt = 1; ; attempt += 1) {
    let r;
    try {
      r = await fetch(`${OURA_API_BASE}/personal_info`, { headers: { "Authorization": `Bearer ${accessToken}` } });
    } catch {
      r = null;
    }
    if (r?.ok) {
      const id = (await r.json().catch(() => null))?.id;
      return { id: typeof id === "string" && id ? id : null };
    }
    if (r?.status === 403) return { id: null, denied: true };
    const transient = !r || r.status === 429 || r.status >= 500;
    if (!transient || attempt === 2) return { id: null };
    await new Promise(resolve => setTimeout(resolve, IDENTITY_RETRY_MS));
  }
}

// The last step of every connection, from the web callback or the app's
// confirm: exchanges the code and saves the tokens for userId, unless that
// Oura user is linked to another account here (refuseProviderAccountLink),
// then syncs. Resolves { ok: true } or { error } with a code
// src/oauthReturn.js reads.
async function connectOura(userId, code, redirectUri, { native = false } = {}) {
  const OURA_CLIENT_ID = process.env.OURA_CLIENT_ID;
  const OURA_CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  let tokenData;
  try {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: OURA_CLIENT_ID,
      client_secret: OURA_CLIENT_SECRET,
      redirect_uri: redirectUri,
    });

    const r = await fetch(OURA_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body,
    });
    if (!r.ok) {
      console.error("Oura token exchange failed:", r.status);
      return { error: `token_exchange_failed_${r.status}` };
    }
    tokenData = await r.json();
  } catch (e) {
    console.error("Token exchange error:", e);
    return { error: "network_error" };
  }

  const accessToken = tokenData.access_token;
  const refreshToken = tokenData.refresh_token;
  const expiresIn = tokenData.expires_in || 3600;
  if (!accessToken || !refreshToken) return { error: "invalid_token_response" };

  const identity = await ouraUserId(accessToken);
  const ouraId = identity.id;
  // The app links only an Oura user it can name. When Oura refuses the read
  // with 403, Personal info was off or the Oura Membership isn't active, so
  // say both instead of a bare connection_failed. A 401 stays a failed
  // connection: refuseProviderAccountLink refuses an unnamed one.
  if (native && identity.denied) return { error: "oura_personal_scope_missing" };
  // An Oura user linked to an account whose tokens Oura no longer accepts is
  // released to this connection.
  const refused = await refuseProviderAccountLink(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    provider: PROVIDERS.OURA, providerUserId: ouraId, userId, native,
    refreshHolder: holder => refreshOuraAccessToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, holder),
  });
  if (refused) return { error: refused };

  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  // Encrypted-only persistence. This is the moment plaintext-at-rest
  // ends for Oura: connected_accounts (AES-256-GCM) is the sole store, and a
  // successful persist deletes any surviving legacy oura_tokens row. Fails
  // closed with an actionable error when TOKEN_ENCRYPTION_KEY is missing —
  // never falls back to writing plaintext.
  const persisted = await persistProviderTokens(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    userId,
    provider: PROVIDERS.OURA,
    providerUserId: ouraId,
    link: true,
    accessToken,
    refreshToken,
    expiresAt,
    scopes: OURA_SCOPES,
  });
  if (!persisted.ok) {
    console.error("Failed to store Oura tokens:", persisted.reason);
    return { error: persisted.reason === "encryption_not_configured" ? "token_storage_unconfigured" : "storage_failed" };
  }

  // Best-effort immediate sync for the last 14 days so the dashboard is not empty
  // right after OAuth. Oura summaries can lag, so a range is more reliable than yesterday-only.
  try {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - 14);
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const startDate = fmt(start);
    const endDate = fmt(end);
    const dataTypes = {
      sleep: "sleep",
      readiness: "daily_readiness",
      activity: "daily_activity",
      heartrate: "heartrate",
      spo2: "daily_spo2",
    };
    const upserts = [];
    for (const [dataType, endpoint] of Object.entries(dataTypes)) {
      const params = endpoint === "heartrate"
        ? new URLSearchParams({
            start_datetime: `${startDate}T00:00:00-00:00`,
            end_datetime: `${endDate}T23:59:59-00:00`,
          })
        : new URLSearchParams({ start_date: startDate, end_date: endDate });
      const r = await fetch(`${OURA_API_BASE}/${endpoint}?${params}`, {
        headers: { "Authorization": `Bearer ${accessToken}` },
      });
      if (!r.ok) {
        console.warn(`Immediate Oura sync skipped ${dataType}:`, r.status);
        continue;
      }
      const payload = await r.json();
      const docs = Array.isArray(payload?.data) ? payload.data : [];
      if (dataType === "heartrate") {
        upserts.push({ user_id: userId, date: endDate, data_type: dataType, payload, synced_at: new Date().toISOString() });
        continue;
      }
      for (const doc of docs) {
        const day = doc.day || doc.date;
        if (!day) continue;
        upserts.push({
          user_id: userId,
          date: day,
          data_type: dataType,
          payload: { data: [doc] },
          synced_at: new Date().toISOString(),
        });
      }
    }
    if (upserts.length > 0) {
      // Batch by data_type: a 500 from one type (e.g. a schema mismatch on
      // heartrate) must not lose sleep/readiness/activity too. storeOuraDataBatches
      // logs sanitized status + data_type + row count + response body per failure.
      const { failures } = await storeOuraDataBatches(
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        upserts,
        "Immediate Oura data sync"
      );
      if (failures.length > 0) {
        console.warn(`Immediate Oura data sync: ${failures.length} data_type batch(es) failed to store`);
      }
      // Log the connect + immediate sync event
      await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        userId, source: "oura", eventType: "connect",
        status: failures.length === 0 ? "success" : "partial",
        message: failures.length === 0
          ? "Oura connected and initial 14-day sync completed."
          : `Oura connected, but ${failures.length} data_type batch(es) failed to store.`,
        days: 14,
      });
    } else {
      await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        userId, source: "oura", eventType: "connect", status: "partial",
        message: "Oura connected, but initial sync returned no data — try syncing manually.",
        days: 14,
      });
    }
  } catch (e) {
    console.warn("Immediate Oura sync failed:", e);
    await logSyncEvent(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      userId, source: "oura", eventType: "connect", status: "partial",
      message: "Oura connected, but initial sync failed — try syncing manually.",
    });
  }

  return { ok: true };
}

// Oura documents of one kind between two dates, following next_token for a
// few pages. Resolves { docs, status }: status is Oura's for a failed page.
async function fetchOuraDocs(accessToken, endpoint, startDate, endDate, maxPages = 6) {
  const docs = [];
  let nextToken = null;
  for (let page = 0; page < maxPages; page += 1) {
    const params = new URLSearchParams({ start_date: startDate, end_date: endDate });
    if (nextToken) params.set("next_token", nextToken);
    let r;
    try {
      r = await fetch(`${OURA_API_BASE}/${endpoint}?${params}`, { headers: { "Authorization": `Bearer ${accessToken}` } });
    } catch {
      return { docs, status: 502 };
    }
    if (!r.ok) return { docs, status: r.status };
    const payload = await r.json().catch(() => ({}));
    if (Array.isArray(payload?.data)) docs.push(...payload.data);
    nextToken = payload?.next_token || null;
    if (!nextToken) break;
  }
  return { docs, status: 200 };
}

function readDays(req, { fallback, low, high }) {
  const requested = parseInt(new URL(req.url).searchParams.get("days") || "", 10);
  return Number.isFinite(requested) ? Math.min(high, Math.max(low, requested)) : fallback;
}

// The caller and a usable Oura token, or the response to send instead.
async function ouraCaller(req) {
  if (req.method !== "GET") return { response: json({ error: "Method not allowed" }, 405) };
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return { response: json({ error: "Server not configured" }, 500) };
  let userId;
  try { userId = await resolveUserIdFromBearer(req); } catch { userId = null; }
  if (!userId) return { response: json({ error: "Not authenticated" }, 401) };
  const token = await getUsableOuraAccessToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, userId);
  if (token.error) return { response: json({ error: token.error }, token.status || 502) };
  return { accessToken: token.accessToken };
}

// Route: GET /api/oura/extras?days=14
// Daytime stress, resilience and the bedtime window, shaped for display.
async function handleExtras(req) {
  const caller = await ouraCaller(req);
  if (caller.response) return caller.response;
  const days = readDays(req, { fallback: 14, low: 1, high: 30 });
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - days);
  const [stress, resilience, sleepTime] = await Promise.all([
    fetchOuraDocs(caller.accessToken, "daily_stress", fmtDate(start), fmtDate(end)),
    fetchOuraDocs(caller.accessToken, "daily_resilience", fmtDate(start), fmtDate(end)),
    fetchOuraDocs(caller.accessToken, "sleep_time", fmtDate(start), fmtDate(end)),
  ]);
  const unavailable = [["stress", stress], ["resilience", resilience], ["bedtime", sleepTime]]
    .filter(([, result]) => result.status !== 200)
    .map(([name]) => name);
  return json({
    stress: shapeStress(stress.docs),
    resilience: shapeResilience(resilience.docs),
    bedtime: shapeBedtime(sleepTime.docs),
    unavailable,
  });
}

// Route: GET /api/oura/tags?days=90
// The caller's tags by day and each morning's readiness, HRV and resting
// heart rate, so the app can compare the nights after a tag with the rest.
async function handleTags(req) {
  const caller = await ouraCaller(req);
  if (caller.response) return caller.response;
  const days = readDays(req, { fallback: 90, low: 14, high: 120 });
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - days);
  const tags = await fetchOuraDocs(caller.accessToken, "enhanced_tag", fmtDate(start), fmtDate(end));
  // Connections made before the tag permission get 401 or 403 here.
  if (tags.status === 401 || tags.status === 403) return json({ needsReconnect: true, tags: [], mornings: [] });
  if (tags.status !== 200) return json({ error: "Tags unavailable" }, 502);
  const [readiness, sleep] = await Promise.all([
    fetchOuraDocs(caller.accessToken, "daily_readiness", fmtDate(start), fmtDate(end)),
    fetchOuraDocs(caller.accessToken, "sleep", fmtDate(start), fmtDate(end)),
  ]);
  return json({ needsReconnect: false, days, tags: shapeTags(tags.docs), mornings: shapeMornings(readiness.docs, sleep.docs) });
}

// Route: GET /api/oura/events
// Returns the most recent wearable_sync_events rows for the caller (Oura only
// for this endpoint). Owner-derived via Bearer token. Mirrors /api/whoop/events.
async function handleEvents(req) {
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "Server not configured" }, 500);
  }

  let userId;
  try { userId = await resolveUserIdFromBearer(req); }
  catch { userId = null; }
  if (!userId) return json({ error: "Not authenticated" }, 401);

  let limit = 20;
  try {
    const requested = parseInt(new URL(req.url).searchParams.get("limit") || "", 10);
    if (Number.isFinite(requested)) limit = Math.min(50, Math.max(1, requested));
  } catch { limit = 20; }

  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/wearable_sync_events?user_id=eq.${encodeURIComponent(userId)}&source=eq.oura&order=created_at.desc&limit=${limit}&select=id,source,event_type,status,counts,message,days,created_at`,
      {
        headers: {
          "authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          "apikey": SUPABASE_SERVICE_ROLE_KEY,
        },
      }
    );
    if (!r.ok) {
      console.error("Oura events lookup failed:", r.status);
      return json({ error: "Events unavailable" }, 502);
    }
    const rows = await r.json();
    return json({ events: Array.isArray(rows) ? rows : [] });
  } catch {
    return json({ error: "Events unavailable" }, 502);
  }
}

// Netlify serves this function at /api/oura/auth and /api/oura/callback
export const config = { path: "/api/oura/*" };

export default async (req) => {
  const url = new URL(req.url);
  if (url.pathname.endsWith("/api/oura/auth")) {
    return await handleAuth(req);
  } else if (url.pathname.endsWith("/api/oura/callback")) {
    return finishNativeProvider(req, withCookie(await handleCallback(req), clearOAuthBindingCookie(PROVIDERS.OURA)), "oura");
  } else if (url.pathname.endsWith("/api/oura/confirm")) {
    return await handleConfirm(req);
  } else if (url.pathname.endsWith("/api/oura/status")) {
    return await handleStatus(req);
  } else if (url.pathname.endsWith("/api/oura/counts")) {
    return await handleCounts(req);
  } else if (url.pathname.endsWith("/api/oura/sync")) {
    return await handleUserSync(req);
  } else if (url.pathname.endsWith("/api/oura/events")) {
    return await handleEvents(req);
  } else if (url.pathname.endsWith("/api/oura/disconnect")) {
    return await handleDisconnect(req);
  } else if (url.pathname.endsWith("/api/oura/extras")) {
    return await handleExtras(req);
  } else if (url.pathname.endsWith("/api/oura/tags")) {
    return await handleTags(req);
  } else {
    return json({ error: "Not found" }, 404);
  }
};