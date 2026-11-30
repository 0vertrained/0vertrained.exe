import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { appApiFetch } from "../appApi.js";
import { openProvider } from "../integrations/openProvider.js";
import { finishNativeProvider, startNativeProvider } from "../../netlify/functions/_ios-provider.js";

afterEach(() => vi.unstubAllGlobals());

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
  it("brings an authenticated provider return back to the local app", async () => {
    const { assign } = installBundle();
    window.Capacitor.Plugins.OTDevice = { authorizeProvider: vi.fn().mockResolvedValue({ search: "oura_connected=true" }) };
    await openProvider("https://cloud.ouraring.com/oauth/authorize", "oura");
    expect(assign).toHaveBeenCalledWith("/?oura_connected=true#/settings");
  });
});

describe("system-browser provider returns", () => {
  const host = "https://0vertrained.netlify.app";
  const callback = host + "/api/whoop/callback";
  const state = "abcd1234";
  const authorize = "https://api.prod.whoop.com/oauth/oauth2/auth?state=" + state + "&redirect_uri=" + encodeURIComponent(callback);
  const request = url => new Request(host + "/api/ios-provider?provider=whoop&authorize=" + encodeURIComponent(url));
  it("limits the handoff to the exact provider and first-party callback", () => {
    const result = startNativeProvider(request(authorize));
    expect(result.headers.get("location")).toBe(authorize);
    expect(result.headers.get("set-cookie")).toContain("ot_auth_whoop=abcd1234; Path=/api/whoop/callback");
    expect(startNativeProvider(request(authorize.replace("api.prod.whoop.com", "example.com"))).status).toBe(400);
    expect(startNativeProvider(request(authorize.replace("0vertrained.netlify.app", "elsewhere.com"))).status).toBe(400);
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
