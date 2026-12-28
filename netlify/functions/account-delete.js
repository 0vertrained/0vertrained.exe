import { confirmPassword } from "./_confirm-password.js";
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
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
  if (!url || !anon || !service) return reply(503, { error: "Account deletion is temporarily unavailable." });

  let body;
  try { body = await request.json(); } catch { return reply(400, { error: "Enter your current password." }); }

  try {
    const { user, refusal } = await confirmPassword(request, {
      url, anon, password: body?.password, expectedOwner: body?.expectedOwner, purpose: "delete your account",
    });
    if (refusal) return refusal;

    // Best effort and bounded to a few seconds: deletion continues whatever
    // Oura, WHOOP or Strava answer.
    await revokeProviderGrants(url, service, user.id, { refresh: { strava: getAccessTokenForAccount } });

    const result = await fetch(url.replace(/\/$/, "") + "/auth/v1/admin/users/" + encodeURIComponent(user.id), {
      method: "DELETE", headers: { apikey: service, authorization: "Bearer " + service },
    });
    if (result.ok) return reply(200, { deleted: true });
  } catch { /* Never return credential-bearing provider responses. */ }
  return reply(503, { error: "Could not confirm deletion. Check your connection and try again." });
}
