// netlify/functions/recovery-phrase.js
// Replaces the signed-in athlete's recovery phrase, once they've given their
// current password again. The phrase resets the password, so without that a
// minute with someone's unlocked phone was enough to take the account.
//
// The phrase itself never leaves the device: the browser sends the hash it
// derived (src/recoveryKdf.js) with its salt and version. This function writes
// them with the service role, and migration_v44 takes the right to change them
// away from the browser's own role.
//
// Required env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
import { confirmPassword } from "./_confirm-password.js";

const reply = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

// What src/recoveryKdf.js produces, and nothing else.
function derived(recovery) {
  const { hash, salt, kdf } = recovery && typeof recovery === "object" ? recovery : {};
  return /^[0-9a-f]{64}$/.test(hash || "") && /^[0-9a-f]{32}$/.test(salt || "") && kdf === "pbkdf2-sha256-600k"
    ? { recovery_hash: hash, recovery_salt: salt, recovery_kdf: kdf } : null;
}

export default async function changeRecoveryPhrase(request) {
  if (request.method !== "POST") return reply(405, { error: "Use POST." });
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
  if (!url || !anon || !service) return reply(503, { error: "The recovery phrase can't be changed right now. Try again later." });

  let body;
  try { body = await request.json(); } catch { return reply(400, { error: "Enter your current password." }); }
  const recovery = derived(body?.recovery);
  if (!recovery) return reply(400, { error: "Enter a new recovery phrase and try again." });

  try {
    const { user, session, refusal } = await confirmPassword(request, {
      url, anon, password: body?.password, expectedOwner: body?.expectedOwner, purpose: "change your recovery phrase",
    });
    if (refusal) return refusal;

    const base = url.replace(/\/$/, "");
    const update = await fetch(base + "/rest/v1/profiles?" + new URLSearchParams({ id: "eq." + user.id, select: "id" }), {
      method: "PATCH",
      headers: { apikey: service, authorization: "Bearer " + service, "content-type": "application/json", prefer: "return=representation" },
      body: JSON.stringify(recovery),
    });
    const updated = update.ok && (await update.json())[0]?.id === user.id;

    // Checking the password signed in once more. End that session, not the athlete's own.
    if (session.access_token) {
      await fetch(base + "/auth/v1/logout?scope=local", {
        method: "POST", headers: { apikey: anon, authorization: "Bearer " + session.access_token },
      }).catch(() => null);
    }
    if (updated) return reply(200, { updated: true });
  } catch { /* Never return credential-bearing responses. */ }
  return reply(503, { error: "Couldn’t update your recovery phrase. Check your connection and try again." });
}

export const config = { path: "/api/recovery-phrase" };
