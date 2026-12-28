// netlify/functions/login-domain.js
// Moves logins from the app's first address domain to the one set in
// src/loginDomain.js, which says why. Every hour it looks for logins that
// haven't moved; while the domain is still the first one it does nothing.
//
// Only the address changes. The password, open sessions and everything the
// athlete has stay as they are. A login whose new address is taken is left
// where it is and counted, and signing in still finds it there.
//
// Netlify scheduled functions are not publicly routable in production — only
// the scheduler invokes this — so no auth gate is needed here.
//
// Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { FIRST_DOMAIN, loginAddress, loginDomain } from "../../src/loginDomain.js";

const PAGE = 200;
// Netlify ends a scheduled function after 30 seconds. What's left waits an hour.
const TIME_BUDGET_MS = 20_000;

export default async () => {
  const configured = process.env.VITE_AUTH_EMAIL_DOMAIN;
  if (loginDomain(configured) === FIRST_DOMAIN) return Response.json({ moved: 0, left: 0 });
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
  if (!SUPABASE_URL || !service) return Response.json({ error: "Server not configured" }, { status: 500 });

  const started = Date.now();
  const users = SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/admin/users";
  const headers = { apikey: service, authorization: "Bearer " + service, "content-type": "application/json" };

  // Listed in full before any is moved, so the pages don't shift under it.
  const waiting = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${users}?page=${page}&per_page=${PAGE}`, { headers });
    if (!response.ok) {
      console.error(`Login domain: the accounts couldn't be listed (${response.status}).`);
      return Response.json({ error: "Could not list accounts" }, { status: 502 });
    }
    const listed = (await response.json())?.users || [];
    waiting.push(...listed.filter(({ email }) => String(email || "").toLowerCase().endsWith("@" + FIRST_DOMAIN)));
    if (listed.length < PAGE) break;
  }

  let moved = 0;
  for (const { id, email } of waiting) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    const username = email.slice(0, email.lastIndexOf("@"));
    const response = await fetch(`${users}/${encodeURIComponent(id)}`, {
      method: "PUT", headers,
      // Confirmed here: nobody could answer a mail asking to confirm it.
      body: JSON.stringify({ email: loginAddress(username, configured), email_confirm: true }),
    }).catch(() => null);
    if (response?.ok) moved += 1;
  }
  const left = waiting.length - moved;
  console.log(`Login domain: ${moved} moved, ${left} left.`);
  return Response.json({ moved, left });
};

export const config = { schedule: "50 * * * *" };
