// Reads only the identity already persisted by this project's Supabase client.
// It can unlock this device's cached workouts offline. It never authorizes
// cloud writes, integrations or data from another project on the origin.
export function offlineSessionOwner(projectUrl = import.meta.env.VITE_SUPABASE_URL) {
  if (navigator.onLine || !projectUrl) return null;
  try {
    const project = new URL(projectUrl).hostname.split(".")[0];
    const session = JSON.parse(localStorage.getItem("sb-" + project + "-auth-token"));
    const id = session?.user?.id;
    if (typeof id !== "string" || !id || typeof session.access_token !== "string" || !session.access_token) return null;
    return Number.isFinite(session.expires_at) && session.expires_at > 0 ? id : null;
  } catch {
    return null;
  }
}
