import { revokeProviderGrants } from "./_provider-revoke.js";
import { getAccessTokenForAccount } from "./strava-auth.js";

// Delete the authenticated identity. The foreign keys on auth.users remove the
// athlete's ledger, integrations, OAuth credentials, push subscriptions and profile.
// Provider access is withdrawn first, while the stored tokens still exist.
const reply = (status, body) => Response.json(body, {
  status, headers: { "cache-control": "no-store" },
});

export default async function deleteAccount(request) {
  if (request.method !== "POST") return reply(405, { error: "Use POST." });
  const bearer = request.headers.get("authorization");
  if (!/^Bearer [^\s]+$/i.test(bearer || "")) return reply(401, { error: "Sign in again to delete your account." });
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
  if (!url || !anon || !service) return reply(503, { error: "Account deletion is temporarily unavailable." });

  let body;
  try { body = await request.json(); } catch { return reply(400, { error: "Enter your current password." }); }
  if (typeof body?.password !== "string" || !body.password || body.password.length > 72 || typeof body?.expectedOwner !== "string") {
    return reply(400, { error: "Enter your current password and try again." });
  }

  try {
    const authUrl = url.replace(/\/$/, "") + "/auth/v1";
    const identity = await fetch(authUrl + "/user", { headers: { apikey: anon, authorization: bearer } });
    if (!identity.ok) return identity.status >= 500 ? reply(503, { error: "Try again when the service is available." }) : reply(401, { error: "Sign in again to delete your account." });
    const user = await identity.json();
    if (!user.id || !user.email || user.id !== body.expectedOwner) return reply(409, { error: "The signed-in account changed. Open your profile again." });

    const check = await fetch(authUrl + "/token?grant_type=password", {
      method: "POST", headers: { apikey: anon, "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: body.password }),
    });
    if (check.status === 429) return reply(429, { error: "Too many attempts. Wait a few minutes and try again." });
    if (!check.ok) return check.status >= 500 ? reply(503, { error: "Try again when the service is available." }) : reply(403, { error: "The current password did not match." });
    if ((await check.json()).user?.id !== user.id) return reply(403, { error: "Could not confirm your identity." });

    // Best effort and bounded to a few seconds: deletion continues whatever
    // Oura, WHOOP or Strava answer.
    await revokeProviderGrants(url, service, user.id, { refresh: { strava: getAccessTokenForAccount } });

    const result = await fetch(authUrl + "/admin/users/" + encodeURIComponent(user.id), {
      method: "DELETE", headers: { apikey: service, authorization: "Bearer " + service },
    });
    if (result.ok) return reply(200, { deleted: true });
  } catch { /* Never return credential-bearing provider responses. */ }
  return reply(503, { error: "Could not confirm deletion. Check your connection and try again." });
}
