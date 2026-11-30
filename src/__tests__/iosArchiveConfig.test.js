import { describe, expect, it } from "vitest";
import { iosArchiveConfig } from "../../scripts/ios-archive-config.mjs";

const config = { webDir: "dist" };
const production = "https://bvknpdayviaxwgcayggj.supabase.co";
const staging = "https://vyjqlneyiyqaqctpfmfe.supabase.co";
const api = "https://store-sandbox--0vertrained.netlify.app";
const env = { VITE_SUPABASE_URL: production, VITE_SUPABASE_ANON_KEY: "sb_publishable_test" };
const archive = (mode, values = {}) => iosArchiveConfig(mode, { ...env, ...values }, config);

describe("iPhone archive destinations", () => {
  it("keeps a billing-off build free even when a shell or env file supplies a paid flag", () => {
    const result = archive("billing-off", { VITE_PRO_BILLING_ENABLED: "true" });
    expect(result.billingEnabled).toBe(false);
    expect(result.capacitor.server).toBeUndefined();
    expect(result.capacitor.plugins.OTSubscriptions).toEqual({ distribution: "billing-off", billingEnabled: false });
    expect(result.capacitor.plugins.OTDevice).toMatchObject({ distribution: "billing-off", billingEnabled: false });
  });

  it("isolates native API, website storage, and Supabase for the sandbox purchase archive", () => {
    const result = archive("store-sandbox", { VITE_SUPABASE_URL: staging });
    expect(result.apiOrigin).toBe(api);
    expect(result.billingEnabled).toBe(true);
    expect(result.capacitor.plugins.OTSubscriptions).toEqual({ distribution: "store-sandbox", billingEnabled: true });
    expect(result.capacitor.server).toEqual({ hostname: "store-sandbox.localhost" });
    expect(result.capacitor.plugins.OTDevice).toEqual({ apiOrigin: api, distribution: "store-sandbox", supabaseHost: new URL(staging).host, billingEnabled: true });
  });

  it("rejects production, ambiguous archive configuration, and misleading sandbox hosts", () => {
    expect(() => archive("store-sandbox")).toThrow(/Supabase project/);
    for (const url of ["https://ios--0vertrained.netlify.app", "https://0vertrained.netlify.app", api + ".example"]) {
      expect(() => archive("store-sandbox", { VITE_IOS_API_ORIGIN: url, VITE_SUPABASE_URL: staging })).toThrow(/API origin/);
    }
    for (const url of [staging + ".example", staging + ":444", staging + "/path", "https://custom.example"]) {
      expect(() => archive("store-sandbox", { VITE_SUPABASE_URL: url })).toThrow();
    }
    expect(() => archive("billing-off", { VITE_IOS_API_ORIGIN: api })).toThrow();
    expect(() => archive("app-store", { VITE_SUPABASE_URL: staging })).toThrow();
    expect(() => archive("store-sandbox", { VITE_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" })).toThrow();
    expect(() => archive("unknown")).toThrow();
  });

  it("rejects a production project's legacy anon key on the sandbox project", () => {
    const claims = Buffer.from(JSON.stringify({ role: "anon", ref: "bvknpdayviaxwgcayggj" })).toString("base64url");
    expect(() => archive("store-sandbox", { VITE_SUPABASE_URL: staging, VITE_SUPABASE_ANON_KEY: "ey." + claims + ".sig" })).toThrow();
  });

  it("requires an explicit paid release and a paid flag to enable production checkout", () => {
    expect(archive("app-store").billingEnabled).toBe(false);
    expect(archive("app-store", { VITE_PRO_BILLING_ENABLED: "true" }).billingEnabled).toBe(true);
    expect(() => archive("app-store", { VITE_IOS_API_ORIGIN: api })).toThrow();
  });
});
