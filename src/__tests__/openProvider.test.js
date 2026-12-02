// Opening a provider connection. The web navigates to the provider. The
// iPhone app, public or personal build, starts a native connection, signs in
// through OTDevice.authorizeProvider and then confirms the connection with the
// athlete's own session (netlify/functions/_native-oauth.js), landing on the
// same Settings return the web uses (src/oauthReturn.js).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ session: null }));
vi.mock("../supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: auth.session } }) } },
}));

import { START_FAILED, connectsInApp, openProvider } from "../integrations/openProvider.js";

const authorizeUrl = "https://api.prod.whoop.com/oauth/oauth2/auth?state=native01";
const webUrl = "https://api.prod.whoop.com/oauth/oauth2/auth?state=web00001";
const confirmToken = "C".repeat(43);

let location, authorizeProvider, fetch;
beforeEach(() => {
  auth.session = { access_token: "athlete-jwt", user: { id: "athlete-1" } };
  location = { protocol: "https:", href: "https://ios--0vertrained.netlify.app/", assign: vi.fn() };
  vi.stubGlobal("location", location);
  authorizeProvider = vi.fn(async () => ({ search: `status=confirm&provider=whoop&state=native01&confirm=${confirmToken}` }));
  // The personal build: a remote https page inside the native app.
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true, Plugins: { OTDevice: { authorizeProvider } } });
  fetch = vi.fn(async path => path.startsWith("/api/whoop/auth")
    ? Response.json({ url: authorizeUrl })
    : Response.json({ connected: true }));
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => vi.unstubAllGlobals());

const confirmCall = () => fetch.mock.calls.find(([path]) => path === "/api/whoop/confirm");

describe("in the iPhone app", () => {
  it("starts a native connection, signs in and confirms it with the athlete's session", async () => {
    await openProvider(webUrl, "whoop");
    expect(fetch.mock.calls[0][0]).toBe("/api/whoop/auth?client=native");
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ accept: "application/json", authorization: "Bearer athlete-jwt" });
    expect(authorizeProvider).toHaveBeenCalledWith({ url: authorizeUrl, provider: "whoop" });
    const [, init] = confirmCall();
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer athlete-jwt", "content-type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ state: "native01", confirm: confirmToken });
    expect(location.assign).toHaveBeenCalledWith("/?whoop=connected#/settings");
    expect(location.href).toBe("https://ios--0vertrained.netlify.app/");
  });

  it("reports a refused confirmation through the usual return", async () => {
    fetch.mockImplementation(async path => path.startsWith("/api/whoop/auth")
      ? Response.json({ url: authorizeUrl })
      : Response.json({ error: "state_token_mismatch" }, { status: 403 }));
    await openProvider(webUrl, "whoop");
    expect(location.assign).toHaveBeenCalledWith("/?whoop_error=state_token_mismatch#/settings");
  });

  it.each([
    ["the confirm request fails", () => { throw new TypeError("offline"); }],
    ["the server answers with something other than a result code", () => Response.json({ error: "Bad Request" }, { status: 502 })],
    ["the server answers without a body", () => new Response(null, { status: 500 })],
  ])("says the connection didn't finish when %s", async (_case, answer) => {
    fetch.mockImplementation(async path => path.startsWith("/api/whoop/auth") ? Response.json({ url: authorizeUrl }) : answer());
    await openProvider(webUrl, "whoop");
    expect(location.assign).toHaveBeenCalledWith("/?whoop_error=connection_failed#/settings");
  });

  it("doesn't confirm a return meant for another provider", async () => {
    authorizeProvider.mockResolvedValue({ search: `status=confirm&provider=oura&state=native01&confirm=${confirmToken}` });
    await openProvider(webUrl, "whoop");
    expect(confirmCall()).toBeUndefined();
    expect(location.assign).toHaveBeenCalledWith("/?whoop_error=connection_failed#/settings");
  });

  it("passes a result the callback already gave straight through", async () => {
    authorizeProvider.mockResolvedValue({ search: "whoop_error=access_denied" });
    await openProvider(webUrl, "whoop");
    expect(confirmCall()).toBeUndefined();
    expect(location.assign).toHaveBeenCalledWith("/?whoop_error=access_denied#/settings");
  });

  it("stops before the sign-in when the native start fails, and when the session closes", async () => {
    fetch.mockResolvedValueOnce(Response.json({ error: "Could not start" }, { status: 502 }));
    await expect(openProvider(webUrl, "whoop")).rejects.toThrow();
    expect(authorizeProvider).not.toHaveBeenCalled();
    authorizeProvider.mockRejectedValueOnce(new Error("Provider authorization closed."));
    await expect(openProvider(webUrl, "whoop")).rejects.toThrow("closed");
    expect(confirmCall()).toBeUndefined();
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("needs a signed-in athlete", async () => {
    auth.session = null;
    await expect(openProvider(webUrl, "whoop")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["the server can't start it", () => { fetch.mockResolvedValueOnce(Response.json({ error: "Could not start" }, { status: 502 })); }],
    ["the start request fails", () => { fetch.mockRejectedValueOnce(new TypeError("offline")); }],
    ["the start answers without an address", () => { fetch.mockResolvedValueOnce(Response.json({})); }],
    ["nobody is signed in", () => { auth.session = null; }],
  ])("says the connection didn't start when %s", async (_case, arrange) => {
    arrange();
    await expect(openProvider(webUrl, "whoop")).rejects.toMatchObject({ code: START_FAILED });
    expect(START_FAILED).toBe("start_failed");
    expect(authorizeProvider).not.toHaveBeenCalled();
  });

  it("doesn't call a closed sign-in a failed start", async () => {
    authorizeProvider.mockRejectedValueOnce(new Error("Provider authorization closed."));
    const error = await openProvider(webUrl, "whoop").catch(failure => failure);
    expect(error.message).toBe("Provider authorization closed.");
    expect(error.code).toBeUndefined();
    authorizeProvider.mockRejectedValueOnce(Object.assign(new Error("Provider authorization closed."), { code: "closed" }));
    expect((await openProvider(webUrl, "whoop").catch(failure => failure)).code).toBe("closed");
  });

  // DevicePlugin.authorizeProvider rejects before the sign-in opens with a
  // code; older app builds reject the same way with only the message.
  it.each([
    [{ code: "start_failed", message: "The provider authorization address is invalid." }],
    [{ code: "start_failed", message: "Could not start authorization." }],
    [{ code: "start_failed", message: "Could not open the provider authorization session." }],
    [{ code: "busy", message: "Return to the app before starting another connection." }],
    [{ code: "session_failed", message: "The provider authorization session failed." }],
    [{ message: "The provider authorization address is invalid." }],
    [{ message: "Could not start authorization." }],
    [{ message: "Could not open the provider authorization session." }],
    [{ message: "Return to the app before starting another connection." }],
  ])("calls a sign-in the app couldn't open a failed start: %o", async (failure) => {
    authorizeProvider.mockRejectedValueOnce(Object.assign(new Error(failure.message), failure));
    const error = await openProvider(webUrl, "whoop").catch(caught => caught);
    expect(error).toMatchObject({ code: START_FAILED, message: failure.message });
    expect(confirmCall()).toBeUndefined();
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("uses Oura's own return marker", async () => {
    fetch.mockImplementation(async path => path.startsWith("/api/oura/auth")
      ? Response.json({ url: "https://cloud.ouraring.com/oauth/authorize?state=native-oura-state" })
      : Response.json({ connected: true }));
    authorizeProvider.mockResolvedValue({ search: `status=confirm&provider=oura&state=native-oura-state&confirm=${confirmToken}` });
    await openProvider("https://cloud.ouraring.com/oauth/authorize", "oura");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/oura/auth?client=native", "/api/oura/confirm"]);
    expect(location.assign).toHaveBeenCalledWith("/?oura_connected=true#/settings");
  });
});

describe("on the web", () => {
  it("goes to the provider in the same tab", async () => {
    vi.stubGlobal("Capacitor", undefined);
    await openProvider(webUrl, "whoop");
    expect(location.href).toBe(webUrl);
    expect(fetch).not.toHaveBeenCalled();
    expect(authorizeProvider).not.toHaveBeenCalled();
  });
});

describe("connectsInApp", () => {
  it("lets callers skip the web start in the iPhone app", () => {
    expect(connectsInApp("whoop")).toBe(true);
    expect(connectsInApp("oura")).toBe(true);
    expect(connectsInApp("strava")).toBe(true);
    expect(connectsInApp("garmin")).toBe(false);
  });

  it("is false in a browser without the native plugin", () => {
    vi.stubGlobal("Capacitor", undefined);
    expect(connectsInApp("whoop")).toBe(false);
  });

  it("is false in the demo, which never connects", () => {
    vi.stubEnv("VITE_DEMO_MODE", "true");
    try {
      expect(connectsInApp("whoop")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
