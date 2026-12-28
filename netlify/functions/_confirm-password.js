// netlify/functions/_confirm-password.js
// For actions a phone left unlocked shouldn't allow by itself: deleting the
// account and replacing the recovery phrase. The caller has to be signed in as
// the athlete the screen was opened for, and give the current password again.

const reply = (status, error) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * The signed-in athlete, with the password just confirmed: { user, session }.
 * `session` is the sign-in the check itself created. Otherwise { refusal }, a
 * Response to return as it is. `purpose` completes "Sign in again to …".
 * Throws when Supabase can't be reached.
 */
export async function confirmPassword(request, { url, anon, password, expectedOwner, purpose }) {
  const refuse = (status, error) => ({ refusal: reply(status, error) });
  const bearer = request.headers.get("authorization");
  if (!/^Bearer [^\s]+$/i.test(bearer || "")) return refuse(401, `Sign in again to ${purpose}.`);
  if (typeof password !== "string" || !password || password.length > 72 || typeof expectedOwner !== "string") {
    return refuse(400, "Enter your current password and try again.");
  }

  const authUrl = url.replace(/\/$/, "") + "/auth/v1";
  const identity = await fetch(authUrl + "/user", { headers: { apikey: anon, authorization: bearer } });
  if (!identity.ok) return identity.status >= 500 ? refuse(503, "Try again when the service is available.") : refuse(401, `Sign in again to ${purpose}.`);
  const user = await identity.json();
  if (!user.id || !user.email || user.id !== expectedOwner) return refuse(409, "The signed-in account changed. Open your profile again.");

  const check = await fetch(authUrl + "/token?grant_type=password", {
    method: "POST", headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password }),
  });
  if (check.status === 429) return refuse(429, "Too many attempts. Wait a few minutes and try again.");
  if (!check.ok) return check.status >= 500 ? refuse(503, "Try again when the service is available.") : refuse(403, "The current password did not match.");
  const session = await check.json();
  if (session.user?.id !== user.id) return refuse(403, "Could not confirm your identity.");
  return { user, session };
}
