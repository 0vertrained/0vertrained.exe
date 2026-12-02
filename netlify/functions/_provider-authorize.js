// netlify/functions/_provider-authorize.js
// Each provider's authorize address, built only here on the server.
//
// /api/<provider>/auth builds it for the state it just stored, and
// /api/ios-provider builds it again for an open native state instead of
// forwarding the address the app passed. So nothing between the start and the
// provider can change what the athlete is asked to approve: the client, the
// callback, the scopes, or Strava's consent screen.
import { PROVIDERS } from "./_provider-standard.js";

export const AUTHORIZE_ENDPOINTS = Object.freeze({
  [PROVIDERS.OURA]: "https://cloud.ouraring.com/oauth/authorize",
  [PROVIDERS.STRAVA]: "https://www.strava.com/oauth/authorize",
  [PROVIDERS.WHOOP]: "https://api.prod.whoop.com/oauth/oauth2/auth",
});

// Whoop user-data scopes. `offline` is required to receive a refresh token so
// manual sync can run after the access token expires.
export const WHOOP_SCOPES = "read:recovery read:sleep read:cycles read:workout offline";

// What the app asks Oura for. `tag` came later: connections made before it
// read everything else, and /api/oura/tags asks them to reconnect. `personal`
// also names the Oura account, which is how a connection is checked against
// the accounts already linked here.
export const OURA_SCOPES = ["personal", "daily", "heartrate", "spo2", "tag"];

export const STRAVA_SCOPES = "read,activity:read,activity:read_all,profile:read_all";

/** The redirect_uri Oura is sent: the configured one when it names this deployment. */
export function resolveOuraRedirectUri(req, env = process.env) {
  const derived = new URL("/api/oura/callback", req.url).toString();
  const configured = (env.OURA_REDIRECT_URI || "").trim();
  if (!configured) return derived;

  // A stale Netlify env var is the most common cause of Oura's opaque
  // `400 invalid_request` during the authorize step: Oura requires the
  // redirect_uri to exactly match both the current app origin and the URI
  // whitelisted in the Oura developer app. Prefer the live request origin when
  // the configured host does not match this deployment, so production/custom
  // domains don't accidentally send users to an old preview URL.
  try {
    const configuredUrl = new URL(configured);
    const derivedUrl = new URL(derived);
    if (configuredUrl.origin !== derivedUrl.origin) return derived;
    if (configuredUrl.pathname !== derivedUrl.pathname) return derived;
    return configured;
  } catch {
    return derived;
  }
}

/**
 * The provider's authorize address for this state, or null when the provider
 * isn't configured. `req` is the request being answered (Oura's redirect_uri
 * follows the deployment that answers it).
 */
export function providerAuthorizeUrl(provider, state, req, env = process.env) {
  const params = {
    [PROVIDERS.WHOOP]: () => env.WHOOP_CLIENT_ID && env.WHOOP_REDIRECT_URI && [
      ["client_id", env.WHOOP_CLIENT_ID],
      ["redirect_uri", env.WHOOP_REDIRECT_URI],
      ["response_type", "code"],
      ["scope", WHOOP_SCOPES],
      ["state", state],
    ],
    [PROVIDERS.OURA]: () => env.OURA_CLIENT_ID && [
      ["client_id", env.OURA_CLIENT_ID],
      ["redirect_uri", resolveOuraRedirectUri(req, env)],
      ["response_type", "code"],
      ["state", state],
      ["scope", OURA_SCOPES.join(" ")],
    ],
    [PROVIDERS.STRAVA]: () => env.STRAVA_CLIENT_ID && env.STRAVA_REDIRECT_URI && [
      ["client_id", env.STRAVA_CLIENT_ID],
      ["redirect_uri", env.STRAVA_REDIRECT_URI],
      ["response_type", "code"],
      ["scope", STRAVA_SCOPES],
      // Always show Strava's consent screen, even to an athlete who approved before.
      ["approval_prompt", "force"],
      ["state", state],
    ],
  }[provider]?.();
  if (!params || !state) return null;
  const url = new URL(AUTHORIZE_ENDPOINTS[provider]);
  for (const [name, value] of params) url.searchParams.set(name, value);
  return url;
}
