// Contract tests for the encrypted-token cutover helpers.
// These pin the properties the whole cutover rests on:
//   1. Encrypted rows win — a decryptable connected_accounts row means the
//      legacy table is never even read.
//   2. Legacy fallback SELF-MIGRATES — read plaintext once, encrypt it into
//      connected_accounts, delete the plaintext row.
//   3. Fail-closed without the key — no token resolution, and critically no
//      legacy read, so we never handle plaintext we can't re-store.
//   4. The status summary works WITHOUT the key (presence only, no secrets).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDERS,
  REFRESH_LEASE_MS,
  claimTokenRefresh,
  freeTokenRefresh,
  encryptSecret,
  tokenEncryptionConfigured,
  persistProviderTokens,
  resolveProviderTokens,
  saveRefreshedTokens,
  getProviderConnectionSummary,
  listProviderConnectedUserIds,
} from "../functions/_provider-standard.js";

const URL_BASE = "https://project.supabase.co";
const KEY = "service-role-key";
const USER = "user-1";

function makeEnv(withKey = true) {
  return withKey ? { TOKEN_ENCRYPTION_KEY: "test-encryption-key-material" } : {};
}

// Records every REST call so assertions can check which tables were touched.
function mockRest(handlers) {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    const u = String(url);
    const method = (init?.method || "GET").toUpperCase();
    calls.push({ url: u, method, body: init?.body });
    for (const h of handlers) {
      if (u.includes(h.match) && (!h.method || h.method === method)) {
        return h.respond(u, init);
      }
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }));
  return calls;
}

describe("token cutover helpers", () => {
  beforeEach(() => { vi.unstubAllGlobals(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("tokenEncryptionConfigured reflects the env", () => {
    expect(tokenEncryptionConfigured(makeEnv(true))).toBe(true);
    expect(tokenEncryptionConfigured(makeEnv(false))).toBe(false);
  });

  it("resolve prefers the encrypted row and never touches the legacy table", async () => {
    const env = makeEnv(true);
    const account = {
      user_id: USER, provider: PROVIDERS.OURA,
      access_token_ciphertext: encryptSecret("access-abc", env),
      refresh_token_ciphertext: encryptSecret("refresh-xyz", env),
      expires_at: "2027-01-01T00:00:00.000Z",
      scopes_granted: ["daily"],
    };
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", respond: () => new Response(JSON.stringify([account]), { status: 200 }) },
    ]);

    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.OURA, env });
    expect(res.ok).toBe(true);
    expect(res.source).toBe("encrypted");
    expect(res.accessToken).toBe("access-abc");
    expect(res.refreshToken).toBe("refresh-xyz");
    expect(calls.some(c => c.url.includes("oura_tokens"))).toBe(false);
  });

  it("legacy fallback migrates: encrypts into connected_accounts and deletes the plaintext row", async () => {
    const env = makeEnv(true);
    const legacyRow = { access_token: "legacy-access", refresh_token: "legacy-refresh", expires_at: "2026-08-01T00:00:00.000Z" };
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", method: "GET", respond: () => new Response(JSON.stringify([]), { status: 200 }) },
      { match: "/rest/v1/connected_accounts", method: "POST", respond: () => new Response(null, { status: 201 }) },
      { match: "/rest/v1/oura_tokens", method: "GET", respond: () => new Response(JSON.stringify([legacyRow]), { status: 200 }) },
      { match: "/rest/v1/oura_tokens", method: "DELETE", respond: () => new Response(null, { status: 204 }) },
    ]);

    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.OURA, env });
    expect(res.ok).toBe(true);
    expect(res.source).toBe("legacy_migrated");
    expect(res.accessToken).toBe("legacy-access");

    const upsert = calls.find(c => c.url.includes("connected_accounts") && c.method === "POST");
    expect(upsert).toBeTruthy();
    const record = JSON.parse(upsert.body);
    // The stored record is ciphertext, never the plaintext token.
    expect(record.access_token_ciphertext).toMatch(/^v1\./);
    expect(JSON.stringify(record)).not.toContain("legacy-access");
    expect(calls.some(c => c.url.includes("oura_tokens") && c.method === "DELETE")).toBe(true);
  });

  it("legacy fallback inserts without overwriting, and takes the insert back when a disconnect removed the legacy row meanwhile", async () => {
    const env = makeEnv(true);
    const legacyRow = { access_token: "legacy-access", refresh_token: "legacy-refresh", expires_at: "2026-08-01T00:00:00.000Z" };
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", method: "GET", respond: () => new Response(JSON.stringify([]), { status: 200 }) },
      { match: "/rest/v1/connected_accounts", method: "POST", respond: () => new Response(null, { status: 201 }) },
      { match: "/rest/v1/oura_tokens", method: "GET", respond: () => new Response(JSON.stringify([legacyRow]), { status: 200 }) },
      // The disconnect deleted the legacy row (and the link) after it was read.
      { match: "/rest/v1/oura_tokens", method: "DELETE", respond: () => new Response(JSON.stringify([]), { status: 200 }) },
    ]);

    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.OURA, env });
    expect(res).toEqual({ ok: false, reason: "not_connected" });
    const insert = calls.find(c => c.url.includes("connected_accounts") && c.method === "POST");
    expect(insert.url).not.toContain("on_conflict");
    const undo = calls.find(c => c.url.includes("connected_accounts") && c.method === "DELETE");
    expect(new URL(undo.url).searchParams.get("refresh_token_ciphertext")).toBe("eq." + JSON.parse(insert.body).refresh_token_ciphertext);
  });

  it("legacy fallback onto a link that no longer decrypts writes only while the link holds what was read", async () => {
    const env = makeEnv(true);
    const account = { user_id: USER, provider: PROVIDERS.WHOOP, access_token_ciphertext: "v1.old.key.access", refresh_token_ciphertext: "v1.old.key.refresh", status: "connected" };
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", method: "GET", respond: () => new Response(JSON.stringify([account]), { status: 200 }) },
      // Released or disconnected meanwhile: nothing matches.
      { match: "/rest/v1/connected_accounts", method: "PATCH", respond: () => new Response(JSON.stringify([]), { status: 200 }) },
      { match: "/rest/v1/whoop_tokens", method: "GET", respond: () => new Response(JSON.stringify([{ access_token: "a", refresh_token: "r" }]), { status: 200 }) },
    ]);
    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, env });
    expect(res).toMatchObject({ ok: true, source: "legacy", refreshTokenCiphertext: null });
    const patch = calls.find(c => c.method === "PATCH");
    expect(new URL(patch.url).searchParams.get("refresh_token_ciphertext")).toBe("eq.v1.old.key.refresh");
    expect(calls.some(c => c.url.includes("connected_accounts") && c.method === "POST")).toBe(false);
    expect(calls.some(c => c.url.includes("whoop_tokens") && c.method === "DELETE")).toBe(false);
  });

  it("a refresh's save updates only the link it read, over the refresh token it spent, and never inserts", async () => {
    const env = makeEnv(true);
    let matched = [{ user_id: USER }];
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", method: "PATCH", respond: () => new Response(JSON.stringify(matched), { status: 200 }) },
    ]);
    const save = () => saveRefreshedTokens(URL_BASE, KEY, {
      userId: USER, provider: PROVIDERS.OURA, spent: "v1.spent.as.stored", accessToken: "a2", refreshToken: "r2", env,
    });
    expect(await save()).toEqual({ ok: true });
    const patch = new URL(calls.find(c => c.method === "PATCH").url).searchParams;
    expect(patch.get("user_id")).toBe("eq." + USER);
    expect(patch.get("refresh_token_ciphertext")).toBe("eq.v1.spent.as.stored");
    // The link was disconnected, released or reconnected meanwhile.
    matched = [];
    expect(await save()).toEqual({ ok: false, reason: "superseded" });
    expect(calls.some(c => c.method === "POST")).toBe(false);
    // Without a lease the save leaves refresh_started_at alone, so it works
    // before migration_v43 adds the column; with one it frees it.
    expect(JSON.parse(calls[0].body)).not.toHaveProperty("refresh_started_at");
    await saveRefreshedTokens(URL_BASE, KEY, {
      userId: USER, provider: PROVIDERS.OURA, spent: "v1.spent.as.stored", lease: "2026-12-03T10:00:00.000Z", accessToken: "a2", refreshToken: "r2", env,
    });
    expect(JSON.parse(calls.at(-1).body)).toMatchObject({ refresh_started_at: null });
  });

  // One refresh at a time spends a link's refresh token (claimTokenRefresh).
  it("a refresh takes the link's lease only while no other refresh holds it, and frees only its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T10:00:00.000Z"));
    try {
      let answer = () => new Response(JSON.stringify([{ user_id: USER }]), { status: 200 });
      const calls = mockRest([{ match: "/rest/v1/connected_accounts", method: "PATCH", respond: () => answer() }]);
      const claim = () => claimTokenRefresh(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, spent: "v1.spent.as.stored" });

      expect(await claim()).toEqual({ ok: true, lease: "2026-12-03T10:00:00.000Z" });
      const taken = new URL(calls[0].url).searchParams;
      expect(Object.fromEntries(taken)).toEqual({
        user_id: "eq." + USER,
        provider: "eq.whoop",
        refresh_token_ciphertext: "eq.v1.spent.as.stored",
        // None, or one left by a refresh that ended more than REFRESH_LEASE_MS ago.
        or: '(refresh_started_at.is.null,refresh_started_at.lt."2026-12-03T09:58:00.000Z")',
        select: "user_id",
      });
      expect(REFRESH_LEASE_MS).toBe(120_000);
      expect(JSON.parse(calls[0].body)).toEqual({ refresh_started_at: "2026-12-03T10:00:00.000Z" });
      expect(calls[0].method).toBe("PATCH");

      // Another refresh holds the lease, or the link changed.
      answer = () => new Response(JSON.stringify([]), { status: 200 });
      expect(await claim()).toEqual({ ok: false, busy: true });
      // The database didn't answer.
      answer = () => new Response(JSON.stringify({ message: "unavailable" }), { status: 503 });
      expect(await claim()).toEqual({ ok: false });
      answer = () => new Response(JSON.stringify({ code: "PGRST116", message: "refresh_started_at" }), { status: 400 });
      expect(await claim()).toEqual({ ok: false });
      // Before migration_v43 adds the column: the refresh runs unleased.
      answer = () => new Response(JSON.stringify({ code: "PGRST204", message: "Could not find the 'refresh_started_at' column of 'connected_accounts' in the schema cache" }), { status: 400 });
      expect(await claim()).toEqual({ ok: true, lease: null });
      answer = () => new Response(JSON.stringify({ code: "42703", message: "column connected_accounts.refresh_started_at does not exist" }), { status: 400 });
      expect(await claim()).toEqual({ ok: true, lease: null });

      calls.length = 0;
      await freeTokenRefresh(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, lease: "2026-12-03T10:00:00.000Z" });
      expect(Object.fromEntries(new URL(calls[0].url).searchParams)).toEqual({
        user_id: "eq." + USER, provider: "eq.whoop", refresh_started_at: "eq.2026-12-03T10:00:00.000Z",
      });
      expect(JSON.parse(calls[0].body)).toEqual({ refresh_started_at: null });
      // An unleased refresh has nothing to free.
      await freeTokenRefresh(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, lease: null });
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses to resolve without the encryption key — and does not read the legacy table", async () => {
    const calls = mockRest([]);
    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, env: makeEnv(false) });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("encryption_not_configured");
    expect(calls.length).toBe(0);
  });

  it("returns not_connected when neither row exists", async () => {
    mockRest([]);
    const res = await resolveProviderTokens(URL_BASE, KEY, { userId: USER, provider: PROVIDERS.WHOOP, env: makeEnv(true) });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not_connected");
  });

  it("persistProviderTokens writes ciphertext and clears the legacy row", async () => {
    const env = makeEnv(true);
    const calls = mockRest([
      { match: "/rest/v1/connected_accounts", method: "POST", respond: () => new Response(null, { status: 201 }) },
      { match: "/rest/v1/whoop_tokens", method: "DELETE", respond: () => new Response(null, { status: 204 }) },
    ]);
    const res = await persistProviderTokens(URL_BASE, KEY, {
      userId: USER, provider: PROVIDERS.WHOOP,
      accessToken: "tok-a", refreshToken: "tok-r", expiresAt: "2026-08-01T00:00:00.000Z", scopes: ["read:recovery"], env,
    });
    expect(res.ok).toBe(true);
    expect(calls.some(c => c.url.includes("whoop_tokens") && c.method === "DELETE")).toBe(true);
  });

  it("persistProviderTokens fails closed without the key — nothing is written anywhere", async () => {
    const calls = mockRest([]);
    const res = await persistProviderTokens(URL_BASE, KEY, {
      userId: USER, provider: PROVIDERS.WHOOP, accessToken: "tok", refreshToken: "tok", env: makeEnv(false),
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("encryption_not_configured");
    expect(calls.length).toBe(0);
  });

  it("connection summary reports presence without decrypting, even with no key", async () => {
    mockRest([
      { match: "/rest/v1/connected_accounts", respond: () => new Response(JSON.stringify([]), { status: 200 }) },
      { match: "/rest/v1/whoop_tokens", respond: () => new Response(JSON.stringify([{ refresh_token: "r", expires_at: "2026-08-01T00:00:00.000Z" }]), { status: 200 }) },
    ]);
    const summary = await getProviderConnectionSummary(URL_BASE, KEY, USER, PROVIDERS.WHOOP, makeEnv(false));
    expect(summary.connected).toBe(true);
    expect(summary.source).toBe("legacy");
    expect(summary.hasRefreshToken).toBe(true);
    expect(summary.tokenEncryptionConfigured).toBe(false);
  });

  it("enumeration unions encrypted and legacy rows, deduped and capped", async () => {
    mockRest([
      { match: "/rest/v1/connected_accounts", respond: () => new Response(JSON.stringify([{ user_id: "a" }, { user_id: "b" }]), { status: 200 }) },
      { match: "/rest/v1/oura_tokens", respond: () => new Response(JSON.stringify([{ user_id: "b" }, { user_id: "c" }]), { status: 200 }) },
    ]);
    const ids = await listProviderConnectedUserIds(URL_BASE, KEY, PROVIDERS.OURA, 25);
    expect(ids).toEqual(["a", "b", "c"]);
  });

  it("enumeration tolerates a dropped legacy table (post-v31)", async () => {
    mockRest([
      { match: "/rest/v1/connected_accounts", respond: () => new Response(JSON.stringify([{ user_id: "a" }]), { status: 200 }) },
      { match: "/rest/v1/oura_tokens", respond: () => new Response(JSON.stringify({ message: "relation does not exist" }), { status: 404 }) },
    ]);
    const ids = await listProviderConnectedUserIds(URL_BASE, KEY, PROVIDERS.OURA, 25);
    expect(ids).toEqual(["a"]);
  });
});
