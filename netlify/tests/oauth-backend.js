// A stand-in for what the OAuth flow talks to: Supabase auth, the two OAuth
// state tables (with migration_v43's defaults and checks), connected_accounts,
// and the providers' token, identity and revocation endpoints. The tables
// answer the PostgREST filters the functions use (eq, neq, gt, lt, lte,
// is.null, not.is.null, and or=(...) of those), so a claim or lookup that
// matches nothing really finds nothing. With `leaseColumn: false`,
// connected_accounts has no refresh_started_at yet (before migration_v43): a
// request that writes or filters on it is refused with PGRST204, as PostgREST
// does.
//
// Each provider code belongs to a provider account: `accounts[code]`, or
// "account-<code>" when the test doesn't say. null means the provider doesn't
// name the account (WHOOP and Oura refuse the identity read with 403, as when
// the scope was left out of the grant). Strava names it in the token response, WHOOP on
// every record (the latest cycle), Oura in personal_info. WHOOP_NO_CYCLES is a
// WHOOP member who has no cycles yet: WHOOP answers with an empty list.
// `identityStatuses[code]` lists statuses the identity read answers first, one
// per read (a 429 or 503 that passes), and `identityReads` logs each read's code.
// WHOOP's recovery, sleep and workout lists name `whoopRecords[code]` on one
// record each, and are empty when the test doesn't say.
// A token refresh (refresh token "refresh-<code>") answers `refreshStatus[code]`,
// 200 when the test doesn't say, with the same tokens, and `refreshes` logs it.
// A refused refresh answers { error: "invalid_grant" }, or `refreshBodies[code]`
// (an object as JSON, a string as text).
// With `singleUseRefresh`, as at Oura and WHOOP, a refresh token works once: a
// refresh spends it and issues "<token>~<n>", and a spent or unknown one is
// refused with 400 invalid_grant. `onRefresh({ provider, token, next })` runs
// once the provider has spent the token and before its answer reaches the
// caller, so a test can hold that answer; a caller that gives up (its abort
// signal fires) gets an AbortError, as from fetch.
// connected_accounts takes an upsert only with resolution=merge-duplicates;
// any other POST is an insert, refused with 409 when the row exists. A PATCH
// or DELETE answers the rows it matched when asked for return=representation.
import { vi } from "vitest";

export const WHOOP_NO_CYCLES = "whoop:no-cycles";

const TOKEN_URLS = {
  "https://api.prod.whoop.com/oauth/oauth2/token": "whoop",
  "https://api.ouraring.com/oauth/token": "oura",
  "https://www.strava.com/oauth/token": "strava",
};
const IDENTITY_URLS = {
  "https://api.prod.whoop.com/developer/v2/cycle": "whoop",
  "https://api.ouraring.com/v2/usercollection/personal_info": "oura",
};
const WHOOP_RECORD_URLS = new Set([
  "https://api.prod.whoop.com/developer/v2/recovery",
  "https://api.prod.whoop.com/developer/v2/activity/sleep",
  "https://api.prod.whoop.com/developer/v2/activity/workout",
]);
const REVOKE_URLS = {
  "https://www.strava.com/oauth/deauthorize": "strava",
  "https://api.ouraring.com/oauth/revoke": "oura",
  "https://api.prod.whoop.com/developer/v2/user/access": "whoop",
};
const STATE_TABLES = ["provider_oauth_state", "whoop_oauth_state"];
const IGNORED = new Set(["select", "limit", "order", "on_conflict"]);

// "(a.is.null,b.lt.\"x\")" as [["a", "is.null"], ["b", "lt.x"]].
function orTerms(filter) {
  return (filter.replace(/^\(|\)$/g, "").match(/(?:[^,"]|"[^"]*")+/g) || []).map(term => {
    const [column, ...rest] = term.split(".");
    return [column, rest.join(".").replace(/"/g, "")];
  });
}

function matches(row, params) {
  for (const [column, filter] of params) {
    if (IGNORED.has(column)) continue;
    if (column === "or") {
      if (!orTerms(filter).some(term => matches(row, [term]))) return false;
      continue;
    }
    const value = row[column];
    if (filter === "is.null") { if (value != null) return false; continue; }
    if (filter === "not.is.null") { if (value == null) return false; continue; }
    const [op, ...rest] = filter.split(".");
    const operand = rest.join(".");
    if (op === "eq" && (value == null || String(value) !== operand)) return false;
    if (op === "neq" && (value == null || String(value) === operand)) return false;
    if (op === "gt" && !(Date.parse(value) > Date.parse(operand))) return false;
    if (op === "lt" && !(Date.parse(value) < Date.parse(operand))) return false;
    if (op === "lte" && !(Date.parse(value) <= Date.parse(operand))) return false;
    if (!["eq", "neq", "gt", "lt", "lte"].includes(op)) throw new Error("Unsupported filter " + filter);
  }
  return true;
}

// migration_v43: only a native row holds a code, and never without its token's hash.
function violatesChecks(row) {
  if (!["web", "native"].includes(row.client)) return true;
  const holds = row.code_ciphertext != null || row.confirm_hash != null;
  return holds && !(row.client === "native" && row.code_ciphertext != null && row.confirm_hash != null);
}

// Settles with `work`, or rejects as fetch does when `signal` aborts first.
function unlessAborted(work, signal) {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function oauthBackend({ sessions = {}, accounts = {}, identityStatuses = {}, whoopRecords = {}, refreshStatus = {}, refreshBodies = {}, singleUseRefresh = false, onRefresh = null, leaseColumn = true } = {}) {
  const tables = Object.fromEntries(STATE_TABLES.map(name => [name, new Map()]));
  // connected_accounts, one row per athlete and provider (its unique key).
  const connected = new Map();
  const linked = [];
  const exchanges = [];
  const revocations = [];
  const refreshes = [];
  // singleUseRefresh: the refresh tokens the provider still accepts.
  const validRefreshTokens = new Set();
  let issued = 0;
  const identityReads = [];
  const pendingStatuses = Object.fromEntries(Object.entries(identityStatuses).map(([code, list]) => [code, [...list]]));
  const accountFor = code => Object.hasOwn(accounts, code) ? accounts[code] : "account-" + code;
  const codeOf = headers => (headers.get("authorization") || "").replace(/^Bearer access-/, "");

  const fetch = vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers);
    if (url.pathname === "/auth/v1/user") {
      const token = (headers.get("authorization") || "").replace(/^Bearer /, "");
      return Object.hasOwn(sessions, token) ? Response.json({ id: sessions[token] }) : Response.json({}, { status: 401 });
    }
    const endpoint = url.origin + url.pathname;
    const provider = TOKEN_URLS[endpoint];
    if (provider) {
      const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body));
      if (body.grant_type === "refresh_token") {
        const token = String(body.refresh_token || "");
        const code = token.replace(/^refresh-/, "").split("~")[0];
        refreshes.push({ provider, code });
        const status = refreshStatus[code] ?? 200;
        if (status !== 200) {
          const refusal = Object.hasOwn(refreshBodies, code) ? refreshBodies[code] : { error: "invalid_grant" };
          return typeof refusal === "string" ? new Response(refusal, { status }) : Response.json(refusal, { status });
        }
        if (!singleUseRefresh) return Response.json({ access_token: "access-" + code, refresh_token: "refresh-" + code, expires_in: 3600 });
        if (!validRefreshTokens.delete(token)) return Response.json({ error: "invalid_grant" }, { status: 400 });
        const next = token.split("~")[0] + "~" + (++issued);
        validRefreshTokens.add(next);
        if (onRefresh) await unlessAborted(onRefresh({ provider, token, next }), init.signal);
        return Response.json({ access_token: "access-" + code, refresh_token: next, expires_in: 3600 });
      }
      exchanges.push({ provider, code: body.code, redirectUri: body.redirect_uri });
      validRefreshTokens.add("refresh-" + body.code);
      const athlete = accountFor(body.code);
      return Response.json({
        access_token: "access-" + body.code, refresh_token: "refresh-" + body.code, expires_in: 3600,
        ...(athlete == null ? {} : { athlete: { id: athlete } }),
      });
    }
    if (IDENTITY_URLS[endpoint]) {
      const code = codeOf(headers);
      identityReads.push(code);
      if (pendingStatuses[code]?.length) return Response.json({}, { status: pendingStatuses[code].shift() });
      const account = accountFor(code);
      if (IDENTITY_URLS[endpoint] === "whoop") {
        if (account === WHOOP_NO_CYCLES) return Response.json({ records: [] });
        return account == null ? Response.json({}, { status: 403 }) : Response.json({ records: [{ id: 1, user_id: account }] });
      }
      return account == null ? Response.json({}, { status: 403 }) : Response.json({ id: account });
    }
    if (WHOOP_RECORD_URLS.has(endpoint)) {
      const member = whoopRecords[codeOf(headers)];
      return Response.json({ records: member == null ? [] : [{ id: 2, user_id: member }] });
    }
    if (REVOKE_URLS[endpoint]) {
      revocations.push(REVOKE_URLS[endpoint]);
      return new Response(null, { status: 200 });
    }
    const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
    if (STATE_TABLES.includes(table)) {
      const rows = tables[table];
      const params = [...url.searchParams];
      const representation = (headers.get("prefer") || "").includes("return=representation");
      if (method === "POST") {
        const row = { client: "web", code_ciphertext: null, granted_scope: null, confirm_hash: null, ...JSON.parse(init.body) };
        if (violatesChecks(row) || rows.has(row.state)) return Response.json({ message: "rejected" }, { status: 409 });
        rows.set(row.state, row);
        return new Response(null, { status: 201 });
      }
      const found = [...rows.values()].filter(row => matches(row, params));
      if (method === "GET") return Response.json(found.map(row => ({ ...row })));
      if (method === "PATCH") {
        const patch = JSON.parse(init.body);
        if (found.some(row => violatesChecks({ ...row, ...patch }))) return Response.json({ message: "check" }, { status: 400 });
        for (const row of found) Object.assign(row, patch);
        return representation ? Response.json(found.map(row => ({ ...row }))) : new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        for (const row of found) rows.delete(row.state);
        return representation ? Response.json(found) : new Response(null, { status: 204 });
      }
    }
    if (table === "connected_accounts") {
      const params = [...url.searchParams];
      if (!leaseColumn && (url.search.includes("refresh_started_at") || String(init.body || "").includes("refresh_started_at"))) {
        return Response.json({ code: "PGRST204", message: "Could not find the 'refresh_started_at' column of 'connected_accounts' in the schema cache" }, { status: 400 });
      }
      const prefer = headers.get("prefer") || "";
      const representation = prefer.includes("return=representation");
      if (method === "POST") {
        // An upsert on (user_id, provider): columns the record leaves out keep their value.
        const record = JSON.parse(init.body);
        const key = record.user_id + "|" + record.provider;
        if (!prefer.includes("resolution=merge-duplicates") && connected.has(key)) return Response.json({ code: "23505" }, { status: 409 });
        linked.push(record);
        // A new row starts with no refresh lease (migration_v43's default).
        connected.set(key, { ...(leaseColumn ? { refresh_started_at: null } : {}), ...connected.get(key), ...record });
        return new Response(null, { status: 201 });
      }
      const found = [...connected.entries()].filter(([, row]) => matches(row, params));
      if (method === "GET") return Response.json(found.map(([, row]) => ({ ...row })));
      if (method === "PATCH") {
        for (const [, row] of found) Object.assign(row, JSON.parse(init.body));
        return representation ? Response.json(found.map(([, row]) => ({ ...row }))) : new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        for (const [key] of found) connected.delete(key);
        return representation ? Response.json(found.map(([, row]) => row)) : new Response(null, { status: 204 });
      }
    }
    // Legacy token tables, sync events, provider data reads and writes.
    return Response.json([]);
  });

  const row = state => [...STATE_TABLES].map(name => tables[name].get(state)).find(Boolean) || null;
  const account = (userId, provider) => connected.get(userId + "|" + provider) || null;
  return { fetch, tables, connected, linked, exchanges, revocations, refreshes, validRefreshTokens, identityReads, row, account };
}
