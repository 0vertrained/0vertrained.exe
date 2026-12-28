// netlify/functions/_push-list.js
// The registered devices, for the scheduled jobs and for the limit on how many
// one account may have.

// Supabase answers a request with at most 1,000 rows, however many there are,
// so a single read left the devices past that out. Pages stay under it.
const PAGE = 500;

/** Every device's registration with these columns, or null if the read failed. */
export async function listDevices(rest, columns) {
  const devices = [];
  for (let after = null; ;) {
    const response = await rest(`push_subscriptions?select=id,${columns}&order=id.asc&limit=${PAGE}${after ? `&id=gt.${after}` : ""}`);
    if (!response.ok) return null;
    const page = await response.json();
    devices.push(...page);
    if (page.length < PAGE) return devices;
    after = page.at(-1).id;
  }
}

/** Phones, tablets and browsers one athlete can be notified on. */
export const MAX_DEVICES = 10;

/**
 * Drops an account's oldest registrations beyond MAX_DEVICES, so no account
 * can fill the list. The app renews a device's registration as it's used, so
 * those are devices it hasn't been opened on lately. Best effort: the next
 * registration tries again.
 */
export async function dropOldDevices(rest, userId) {
  try {
    const owner = `push_subscriptions?user_id=eq.${encodeURIComponent(userId)}`;
    const response = await rest(`${owner}&select=updated_at&order=updated_at.desc&offset=${MAX_DEVICES - 1}&limit=1`);
    const oldestKept = response.ok ? (await response.json())[0]?.updated_at : null;
    if (oldestKept) await rest(`${owner}&updated_at=lt.${encodeURIComponent(oldestKept)}`, { method: "DELETE" });
  } catch { /* Tried again at the next registration. */ }
}
