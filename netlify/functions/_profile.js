// netlify/functions/_profile.js
// An account is admitted once its profiles row exists: signup creates it
// through the signup-cap trigger (migration_v29). An auth user created any
// other way has no profile, and may sign in but not write app data.

/** Whether this user has a profile. Throws when the database can't say. */
export async function hasProfile(supabaseUrl, serviceKey, userId) {
  const base = String(supabaseUrl || "").replace(/\/$/, "");
  const response = await fetch(base + "/rest/v1/profiles?" + new URLSearchParams({ select: "id", id: "eq." + userId, limit: 1 }), {
    headers: { apikey: serviceKey, authorization: "Bearer " + serviceKey },
  });
  if (!response.ok) throw Error("Could not check athlete profile");
  return (await response.json())[0]?.id === userId;
}
