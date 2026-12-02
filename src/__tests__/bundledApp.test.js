import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "athlete-jwt", user: { id: "athlete-1" } } } }) } },
}));

import { appApiFetch } from "../appApi.js";
import { openProvider } from "../integrations/openProvider.js";
import { finishNativeProvider, startNativeProvider } from "../../netlify/functions/_ios-provider.js";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function installBundle(reply) {
  const request = vi.fn(async () => reply);
  const assign = vi.fn();
  vi.stubGlobal("location", { protocol: "capacitor:", assign });
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true, Plugins: { CapacitorHttp: { request } } });
  return { request, assign };
}

describe("public iPhone delivery", () => {
  it("packages a local-only public configuration while the personal scheme gets its remote shell", () => {
    const read = path => JSON.parse(readFileSync(path));
    expect(read("capacitor.config.json").server?.url).toBeUndefined();
    expect(read("ios/App/App/capacitor.config.json").server?.url).toBeUndefined();
    expect(read("ios/personal-capacitor.config.json").server.url).toBe("https://ios--0vertrained.netlify.app");
  });
  it("aligns the phone and phone extension deployments with the compiled web target and retains the Watch minimum", () => {
    const project = readFileSync("ios/App/App.xcodeproj/project.pbxproj", "utf8");
    const deploymentVersions = platform => [...project.matchAll(new RegExp(platform + "_DEPLOYMENT_TARGET = ([\\d.]+);", "g"))]
      .map(match => match[1]);
    expect(new Set(deploymentVersions("IPHONEOS"))).toEqual(new Set(["16.4"]));
    expect(new Set(deploymentVersions("WATCHOS"))).toEqual(new Set(["10.0"]));
    expect(readFileSync("scripts/build-ios-web.mjs", "utf8")).toContain('target: "safari16.4"');
  });
  it("routes native API requests to the app backend with account headers, JSON, and the original response status", async () => {
    const { request } = installBundle({ status: 409, headers: {}, data: { conflict: true } });
    const response = await appApiFetch("/api/log-event", { method: "POST", headers: { Authorization: "Bearer fixture" }, body: '{"a":1}' });
    expect(request).toHaveBeenCalledWith({ url: "https://0vertrained.netlify.app/api/log-event", method: "POST",
      headers: { authorization: "Bearer fixture", "cache-control": "no-cache, no-store" }, data: { a: 1 }, disableRedirects: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ conflict: true });
    await expect(appApiFetch("//other.example/api/log-event")).rejects.toThrow();
    await expect(appApiFetch("/api/../../elsewhere")).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("keeps browser and branch API calls same-origin", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await appApiFetch("/api/log-event");
    expect(fetch).toHaveBeenCalledWith("/api/log-event", {});
  });
  it("starts, signs in and confirms a provider connection from the local app", async () => {
    const { request, assign } = installBundle();
    const authorize = "https://cloud.ouraring.com/oauth/authorize?state=native-oura-state";
    request.mockImplementation(async ({ url }) => url.endsWith("/api/oura/auth?client=native")
      ? { status: 200, headers: {}, data: { url: authorize } }
      : { status: 200, headers: {}, data: { connected: true } });
    const authorizeProvider = vi.fn().mockResolvedValue({ search: "status=confirm&provider=oura&state=native-oura-state&confirm=" + "C".repeat(43) });
    window.Capacitor.Plugins.OTDevice = { authorizeProvider };
    await openProvider("https://cloud.ouraring.com/oauth/authorize", "oura");
    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      url: "https://0vertrained.netlify.app/api/oura/auth?client=native", method: "GET",
      headers: expect.objectContaining({ authorization: "Bearer athlete-jwt" }),
    }));
    expect(authorizeProvider).toHaveBeenCalledWith({ url: authorize, provider: "oura" });
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      url: "https://0vertrained.netlify.app/api/oura/confirm", method: "POST",
      headers: expect.objectContaining({ authorization: "Bearer athlete-jwt" }),
      data: { state: "native-oura-state", confirm: "C".repeat(43) },
    }));
    expect(assign).toHaveBeenCalledWith("/?oura_connected=true#/settings");
  });
});

describe("system-browser provider returns", () => {
  const host = "https://0vertrained.netlify.app";
  const callback = host + "/api/whoop/callback";
  const state = "abcd1234";
  const authorize = "https://api.prod.whoop.com/oauth/oauth2/auth?state=" + state + "&redirect_uri=" + encodeURIComponent(callback);
  const request = url => new Request(host + "/api/ios-provider?provider=whoop&authorize=" + encodeURIComponent(url));
  it("opens the provider's own sign-in, built on the server, only for an open native state", async () => {
    vi.stubEnv("SUPABASE_URL", "https://db.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
    vi.stubEnv("WHOOP_CLIENT_ID", "whoop-client");
    vi.stubEnv("WHOOP_REDIRECT_URI", callback);
    // The state table holds this one open native WHOOP state.
    const lookup = vi.fn(async url => {
      const query = new URL(url).searchParams;
      const open = query.get("state") === "eq." + state && query.get("client") === "eq.native" && query.get("code_ciphertext") === "is.null";
      return Response.json(open ? [{ state }] : []);
    });
    vi.stubGlobal("fetch", lookup);
    const built = "https://api.prod.whoop.com/oauth/oauth2/auth?client_id=whoop-client&redirect_uri=" + encodeURIComponent(callback) +
      "&response_type=code&scope=read%3Arecovery+read%3Asleep+read%3Acycles+read%3Aworkout+offline&state=" + state;
    const result = await startNativeProvider(request(authorize));
    expect(result.headers.get("location")).toBe(built);
    expect(result.headers.getSetCookie()).toEqual(["ot_auth_whoop=abcd1234; Path=/api/whoop/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax"]);
    expect(lookup.mock.calls[0][0]).toContain("/rest/v1/whoop_oauth_state?");
    // Only the state is read from the address the app passed.
    expect((await startNativeProvider(request(authorize.replace("0vertrained.netlify.app", "elsewhere.com")))).headers.get("location")).toBe(built);
    expect((await startNativeProvider(request(authorize.replace("api.prod.whoop.com", "example.com")))).status).toBe(400);
    expect((await startNativeProvider(request(authorize.replace(state, "efgh5678")))).status).toBe(400);
  });
  it("only returns a result marker to the native session for a matching cookie and state", () => {
    const callbackRequest = cookie => new Request(callback + "?code=private-code&state=" + state, { headers: { cookie } });
    const web = new Response(null, { status: 302, headers: { location: "/?whoop=connected#/settings" } });
    expect(finishNativeProvider(callbackRequest(""), web, "whoop")).toBe(web);
    expect(finishNativeProvider(callbackRequest("ot_auth_whoop=other"), web, "whoop")).toBe(web);
    const result = finishNativeProvider(callbackRequest("ot_auth_whoop=" + state), web, "whoop");
    expect(result.headers.get("location")).toBe("ovt-provider://completed?whoop=connected");
    expect(result.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(finishNativeProvider(callbackRequest("ot_auth_whoop=" + state), new Response(null, { status: 400 }), "whoop")
      .headers.get("location")).toBe("ovt-provider://completed?whoop_error=connection_failed");
  });
});
