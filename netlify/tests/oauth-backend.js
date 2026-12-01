// A stand-in for what the OAuth flow talks to: Supabase auth, the two OAuth
// state tables (with migration_v43's defaults and checks), connected_accounts,
// and the providers' token endpoints. The state tables answer the PostgREST
// filters the functions use (eq, gt, lte, is.null, not.is.null), so a
// claim that matches nothing really finds nothing.
import { vi } from "vitest";

const TOKEN_URLS = {
  "https://api.prod.whoop.com/oauth/oauth2/token": "whoop",
  "https://api.ouraring.com/oauth/token": "oura",
  "https://www.strava.com/oauth/token": "strava",
};
const STATE_TABLES = ["provider_oauth_state", "whoop_oauth_state"];
const IGNORED = new Set(["select", "limit", "order", "on_conflict"]);

function matches(row, params) {
  for (const [column, filter] of params) {
    if (IGNORED.has(column)) continue;
    const value = row[column];
    if (filter === "is.null") { if (value != null) return false; continue; }
    if (filter === "not.is.null") { if (value == null) return false; continue; }
    const [op, ...rest] = filter.split(".");
    const operand = rest.join(".");
    if (op === "eq" && (value == null || String(value) !== operand)) return false;
    if (op === "gt" && !(Date.parse(value) > Date.parse(operand))) return false;
    if (op === "lte" && !(Date.parse(value) <= Date.parse(operand))) return false;
    if (!["eq", "gt", "lte"].includes(op)) throw new Error("Unsupported filter " + filter);
  }
  return true;
}

// migration_v43: only a native row holds a code, and never without its token's hash.
function violatesChecks(row) {
  if (!["web", "native"].includes(row.client)) return true;
  const holds = row.code_ciphertext != null || row.confirm_hash != null;
  return holds && !(row.client === "native" && row.code_ciphertext != null && row.confirm_hash != null);
}

export function oauthBackend({ sessions = {} } = {}) {
  const tables = Object.fromEntries(STATE_TABLES.map(name => [name, new Map()]));
  const linked = [];
  const exchanges = [];

  const fetch = vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers);
    if (url.pathname === "/auth/v1/user") {
      const token = (headers.get("authorization") || "").replace(/^Bearer /, "");
      return Object.hasOwn(sessions, token) ? Response.json({ id: sessions[token] }) : Response.json({}, { status: 401 });
    }
    const provider = TOKEN_URLS[url.origin + url.pathname];
    if (provider) {
      const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body));
      exchanges.push({ provider, code: body.code, redirectUri: body.redirect_uri });
      return Response.json({ access_token: "access-" + body.code, refresh_token: "refresh-" + body.code, expires_in: 3600, athlete: { id: 7 } });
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
      if (method === "POST") {
        linked.push(JSON.parse(init.body));
        return new Response(null, { status: 201 });
      }
      return Response.json([]);
    }
    // Legacy token tables, sync events, provider data reads and writes.
    return Response.json([]);
  });

  const row = state => [...STATE_TABLES].map(name => tables[name].get(state)).find(Boolean) || null;
  return { fetch, tables, linked, exchanges, row };
}
