import { describe, expect, test } from "vitest";
import {
  PROVIDERS,
  getAiPolicyForProvider,
  isAiEligibleProvider,
  shouldExcludeProviderFromCoach,
  providerCapabilities,
} from "../integrations/providerRegistry";
import {
  encryptSecret,
  decryptSecret,
  buildConnectedAccountRecord,
  getAiPolicyForProvider as getServerAiPolicyForProvider,
} from "../../netlify/functions/_provider-standard.js";

describe("provider integration standard", () => {
  test("marks Strava as activity-only and excluded from AI Coach by default", () => {
    expect(providerCapabilities[PROVIDERS.STRAVA].role).toBe("activity");
    expect(isAiEligibleProvider(PROVIDERS.STRAVA)).toBe(false);
    expect(shouldExcludeProviderFromCoach(PROVIDERS.STRAVA)).toBe(true);
    expect(getAiPolicyForProvider(PROVIDERS.STRAVA)).toMatchObject({
      aiEligible: false,
      aiExclusionReason: "strava_api_terms",
    });
  });

  test("keeps Oura as an AI-eligible recovery source when opted in", () => {
    expect(providerCapabilities[PROVIDERS.OURA].role).toBe("recovery");
    expect(getAiPolicyForProvider(PROVIDERS.OURA, { userOptedIn: true })).toMatchObject({
      aiEligible: true,
      aiExclusionReason: null,
    });
    expect(getAiPolicyForProvider(PROVIDERS.OURA, { userOptedIn: false })).toMatchObject({
      aiEligible: false,
      aiExclusionReason: "user_opt_out",
    });
  });

  test("encrypts provider tokens for connected_accounts mirror rows", () => {
    const env = { TOKEN_ENCRYPTION_KEY: "unit-test-token-encryption-key" };
    const encrypted = encryptSecret("refresh-token", env);
    expect(encrypted).toMatch(/^v1\./);
    expect(encrypted).not.toContain("refresh-token");
    expect(decryptSecret(encrypted, env)).toBe("refresh-token");

    // A truncated authentication tag is refused rather than checked on fewer bytes.
    const [version, iv, tag, body] = encrypted.split(".");
    const shortTag = Buffer.from(tag, "base64url").subarray(0, 4).toString("base64url");
    expect(() => decryptSecret([version, iv, shortTag, body].join("."), env)).toThrow();

    const row = buildConnectedAccountRecord({
      userId: "user-1",
      provider: PROVIDERS.WHOOP,
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: "2999-01-01T00:00:00.000Z",
      scopes: ["read:recovery", "offline"],
      env,
    });

    expect(row).toMatchObject({
      user_id: "user-1",
      provider: PROVIDERS.WHOOP,
      scopes_granted: ["read:recovery", "offline"],
      ai_eligible: true,
      ai_exclusion_reason: null,
    });
    expect(row.access_token_ciphertext).not.toContain("access-token");
    expect(row.refresh_token_ciphertext).not.toContain("refresh-token");
    // A token refresh names no provider account, so its upsert keeps the one
    // the connection recorded; a connection records it.
    expect(row).not.toHaveProperty("provider_user_id");
    expect(buildConnectedAccountRecord({ userId: "user-1", provider: PROVIDERS.WHOOP, providerUserId: 12345, env }))
      .toMatchObject({ provider_user_id: "12345" });
    // A connection the provider named no account for records that it named
    // none, rather than keeping the account an earlier connection named.
    expect(buildConnectedAccountRecord({ userId: "user-1", provider: PROVIDERS.WHOOP, link: true, env }))
      .toHaveProperty("provider_user_id", null);
    expect(buildConnectedAccountRecord({ userId: "user-1", provider: PROVIDERS.WHOOP, providerUserId: 12345, link: true, env }))
      .toHaveProperty("provider_user_id", "12345");
  });

  test("server and client policy agree on Strava AI exclusion", () => {
    expect(getServerAiPolicyForProvider(PROVIDERS.STRAVA)).toMatchObject(
      getAiPolicyForProvider(PROVIDERS.STRAVA)
    );
  });
});
