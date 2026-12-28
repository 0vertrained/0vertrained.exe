# Provider Integration Standard

This repo has a provider-neutral foundation for Oura, Whoop, Strava, and future health/activity sources. Google Health/Fitbit was built on it but never enabled, and was removed in 19.9.0.

## Current runtime behavior

Oura and Whoop still use their legacy runtime tables (`oura_tokens`, `whoop_tokens`, `oura_data`, `whoop_data`) so existing users are not broken by the migration. On successful OAuth, both providers also best-effort mirror encrypted account metadata into `connected_accounts` when `supabase/migration_add_provider_standard.sql` has been applied and `TOKEN_ENCRYPTION_KEY` is configured.

## New standard tables

- `connected_accounts`: encrypted OAuth metadata; service-role only.
- `health_daily_summaries`: normalized daily recovery/health values.
- `activities`: normalized workout/activity summaries.
- `activity_streams`: optional/lazy detailed streams.
- `provider_raw_payloads`: short-retention raw payload quarantine.
- `wearable_sync_events`: widened to include `strava`, `manual`, and `mixed` (the constraints still allow the retired `google_health`).

## Data shared with AI Coach

An invited athlete can allow Coach to send the current question to Ollama Cloud. Separate, initially unchecked choices cover recent logged strength sets, nutrition totals and goals, and saved clinician instructions. Both the app and the authenticated function select fields using `src/coachSharing.js`.

The Coach endpoint ignores wearable summaries, imported activities, previous conversations and client-supplied evidence packets. Provider registry flags and historical database eligibility fields do not authorize sending those records. This applies to Oura, WHOOP, Strava, and Apple Health. See [Coach deployment and testing](coach-deployment.md).

## Environment variables

Required for provider-standard account mirroring:

```txt
TOKEN_ENCRYPTION_KEY=
```

Strava:

```txt
STRAVA_CLIENT_ID=
STRAVA_CLIENT_SECRET=
STRAVA_REDIRECT_URI=
STRAVA_WEBHOOK_VERIFY_TOKEN=
STRAVA_WEBHOOK_SECRET=
STRAVA_SUBSCRIPTION_ID=
```

Do not expose any of the above as `VITE_*` variables.

## Implementation notes

1. Apply `supabase/migration_add_provider_standard.sql` before enabling Strava.
2. Set `TOKEN_ENCRYPTION_KEY` before connecting new provider accounts if you want account mirroring enabled.
3. Backfill existing legacy Oura/Whoop tokens into `connected_accounts` with a one-time service-role script if/when you are ready to retire the legacy tables.
4. Store long-lived app data in normalized tables, not raw provider payloads.
5. Keep Strava-derived records `ai_eligible=false` unless Strava explicitly approves the AI use case.

## V13.1 implementation: Strava

Provider-standard OAuth and sync endpoints:

- `GET /api/strava/auth` (`?client=native` from the iPhone app)
- `GET /api/strava/callback`
- `POST /api/strava/confirm` (the iPhone app; Oura and WHOOP have `/api/oura/confirm` and `/api/whoop/confirm`)
- `GET /api/strava/status`
- `POST /api/strava/sync?days=30`
- `GET /api/strava/counts`
- `GET /api/strava/events`
- `POST /api/strava/disconnect`
- `GET|POST /api/strava/webhook/<STRAVA_WEBHOOK_SECRET>`

### Current behavior

Strava sync stores normalized rows in:

- `activities` for athlete activity summaries.
- `provider_raw_payloads` for short-retention troubleshooting samples.

Strava records are created with `ai_eligible = false` and `ai_exclusion_reason = 'strava_api_terms'` by default.

### Webhook security

Strava doesn't sign its webhook events, so the handler treats each one as a hint:

- A deauthorization purges a user's Strava data only after Strava itself refuses the stored token. If Strava can't answer, the handler returns 503 so Strava retries the delivery.
- An activity delete removes the stored row only after Strava answers 404 for that activity.
- Events for athletes nobody connected are acknowledged and not stored, bodies over 4 KB are refused, and only the fields the handler uses are kept.
- The callback is `/api/strava/webhook/<STRAVA_WEBHOOK_SECRET>` and every other webhook path answers 404. Use a long random value, and register that full URL as the subscription's `callback_url`. Without the secret, every webhook request is refused and logged.
- Events are accepted only from `STRAVA_SUBSCRIPTION_ID`. Strava returns the id when the subscription is created; until it's set, events are refused with 403 and logged. The creation handshake needs only the secret path and `STRAVA_WEBHOOK_VERIFY_TOKEN`.

### Connecting and disconnecting

- Starting a connection on the web sets a short-lived, HttpOnly cookie, `__Host-ot_oauth_<provider>`, with a hash of the OAuth state. The callback refuses to link an account without the matching cookie, so a link started by someone else can't connect an athlete's provider account to theirs. Because of the `__Host-` prefix, browsers accept the cookie only from the site's own origin over HTTPS, with `Path=/` and no `Domain`, so no other host can plant one: not a subdomain of 0vertrained.com, and not a forged plain-HTTP answer.
- The site answers on 0vertrained.com and 0vertrained.netlify.app, and each origin has its own cookies. Oura's redirect URI follows the origin that started the connection. Strava and WHOOP call back only to the redirect URI registered with them, on 0vertrained.netlify.app. So a web start marks its production origin in the state's first character, and a callback that arrives without its cookie, for an open web state started on the other origin, is redirected there once, with its query unchanged plus `relayed=1`. Every check then runs again there (`netlify/functions/_oauth-binding.js`). This assumes both origins serve this site: if 0vertrained.com ever stops, remove it from `ORIGIN_HALVES` first.
- The iPhone app, public and personal builds, confirms its own connections instead. See [Connections from the iPhone app](#connections-from-the-iphone-app).
- A provider account links to one 0VERTRAINED account. Each connection records the provider's id for the account in `connected_accounts.provider_user_id` (the Strava athlete id from the token response, the WHOOP member id on the latest cycle, the Oura user id from `personal_info`), and before saving anything it checks that no other account here holds it. If another account does, the connection is refused with the generic `state_token_mismatch`, the other account's link is left as it is, and the new tokens are dropped unsaved. They aren't revoked: Strava's deauthorize and WHOOP's user access endpoint end this app's whole authorization for the provider account, which would also cut the link that's already there. An athlete therefore can't connect one Oura, WHOOP or Strava account to two 0VERTRAINED accounts; reconnecting the same account to the same 0VERTRAINED account works as before. A link the provider no longer honours doesn't hold the account forever. Strava ends it through its deauthorization webhook. For Oura and WHOOP, before refusing, the connection runs the holder's own token refresh. If the provider accepts it, the rotated tokens are saved and the connection is refused as above. Only a refusal that says the holder's grant is gone can release the link: a 400, 401 or 403 whose OAuth error is `invalid_grant` (or `token_inactive`, which Ory Hydra-based servers give for a used refresh token). Anything else refuses the connection with `connection_failed`, so the athlete can try again: `invalid_client` or another error, a refusal without a body that says why, a 429, a 5xx, a network failure, no answer, or another refresh of the holder's link under way. Both providers' refresh tokens are single-use, so `invalid_grant` is also what the second of two refreshes of one link at once gets, while the first holds the link's new tokens. So every refresh holds the link's refresh lease while it spends the token and saves the answer (next point), and a refusal under that lease means no other refresh of the token can still save: the connection deletes the holder's `connected_accounts` row at once, only if it still holds the refresh token that was refused, with the same `updated_at`. When the row is deleted, the holder's Settings shows the provider disconnected, their synced data stays, a sync event says why, and the new connection goes ahead after the holders are looked up again, in case another link names the account too (a connection releases at most two links, and refuses with `connection_failed` after that). A connection always records the id the provider gave, or none when it gave none, so a reconnect the provider doesn't name no longer keeps holding the account an earlier connection named; a token refresh leaves the recorded id alone. A link saved without an id (a WHOOP member with no cycles yet, a web connection whose identity read failed, or a link made before this check) isn't covered until it has one, so syncs fill it in (`recordProviderAccount`): every WHOOP sync, manual, on connecting or hourly, reads the member id from the cycle, recovery, sleep or workout records it fetched, and every Oura sync, manual or scheduled, reads `personal_info` while the link has no id. The id is written only to that athlete's link, only while it still has none, and only when no other account here holds it; if another account does, nothing is written and the function logs it. Strava links already carry the athlete id.
- An Oura or WHOOP token refresh only updates the link it read, and one refresh at a time spends a link's refresh token. Every path that spends a refresh token goes through `refreshWhoopCredentials` or `refreshOuraAccessToken`: the status and sync routes, the hourly `wearable-prefetch`, `oura-sync`, and the holder's refresh above. Before spending it, each takes the link's refresh lease: a PATCH that writes `connected_accounts.refresh_started_at` only while it is null or older than two minutes (`claimTokenRefresh`, `REFRESH_LEASE_MS`, added by `migration_v43_native_oauth_confirm.sql`). A refresh that finds the lease taken spends nothing and reports a pending refresh (`refresh_pending` on status) instead of being refused by the provider and asking for a reconnect. The save that writes the new tokens clears the lease, and a refresh that ends without saving frees it. A lease left by a function that ended mid-refresh lapses after two minutes, longer than any function here runs: Netlify ends a synchronous function after 60 seconds and a scheduled one after 30. A refresh waits for the provider's answer as long as its function runs, since the provider retires the refresh token as it answers and an answer given up on leaves the link dead; it gives up only after 90 seconds (`TOKEN_REFRESH_TIMEOUT_MS`), past both limits, so anywhere else it still ends well before its lease lapses. Until the migration adds the column, refreshes run without the lease and a connection never releases a link. Each saves its answer with a PATCH on the athlete's row for that provider that matches the refresh-token ciphertext it spent, compared as stored, since each encryption has its own IV (`saveRefreshedTokens` in `netlify/functions/_provider-standard.js`). A refresh never inserts a row, so one still running when the athlete disconnects, or when a release deletes the link, saves nothing, answers no token, and the link stays gone; one that lands after a reconnect leaves the new tokens alone. Connecting still upserts. A legacy plaintext token row is moved the same way: onto an existing link only while it holds the refresh token it was read with, and otherwise by an insert that is taken back when a disconnect deleted the legacy row meanwhile. Strava refreshes already only PATCH the row, and Strava links are never released this way.
- What's left: a refresh whose function ends after the provider spent the token (Netlify's limit, or a crash) loses the answer, so that link is dead and only a reconnect recovers it, as before the lease. Its lease holds off other refreshes of the link, and a connection releasing it, for two minutes; after that a connection releases it. A reconnect while a refresh holds the lease keeps the lease until that refresh ends, which frees it, or until it lapses.
- The authorize address is built only on the server (`netlify/functions/_provider-authorize.js`), by `/api/<provider>/auth` and again by `/api/ios-provider`.
- Strava's consent screen is shown on every connection (`approval_prompt=force`).
- Disconnecting, and deleting the account, first asks the provider to revoke this app's access: Strava's deauthorize endpoint, Oura's token revocation endpoint and WHOOP's v2 user access endpoint. Each attempt is best effort, ends within 4 seconds and never blocks the local deletion. An expired Strava token is refreshed first; an expired Oura or WHOOP token is skipped.
- `provider_raw_payloads` rows expire at `retain_until` (14 days). A new Strava sample deletes that athlete's expired rows, and the hourly `wearable-prefetch` job deletes everyone's.

### Connections from the iPhone app

The app signs in to Oura, WHOOP and Strava inside a system authentication session (`ios/App/App/DevicePlugin.swift`). That session has neither the app's cookies nor the athlete's session, so it can't carry the web binding cookie, and `/api/ios-provider`, its first request, can't check who the athlete is. A connection the app starts finishes with the athlete's own session instead (`netlify/functions/_native-oauth.js`):

1. The app starts with `GET /api/<provider>/auth?client=native`. The state row is marked `client = 'native'`, and no binding cookie is set.
2. The session opens `/api/ios-provider?provider=<provider>&authorize=<address>`. Only the state is read from the address the app passes: for an unexpired native state of that provider that hasn't reached its callback, it redirects to the authorize address the server builds for that state, so a changed client, callback, scope or `approval_prompt` never reaches the provider from here. It never sets the binding cookie.
3. The callback doesn't link a native state. It encrypts the authorization code with `TOKEN_ENCRYPTION_KEY` (AES-256-GCM, like the stored tokens) and keeps it on the state row for 10 minutes, with the SHA-256 hash of a one-time confirmation token. It redirects to `ovt-provider://completed?status=confirm&provider=<provider>&state=<state>&confirm=<token>`, which ends the session. The code never appears in a URL.
4. The app posts `{ "state", "confirm" }` to `POST /api/<provider>/confirm` with the athlete's Supabase token. The row is deleted as it is read, so a code is confirmed at most once. When the token's account didn't start the connection, the code is discarded, nothing links, and the answer is 403 `state_token_mismatch`. Otherwise the code goes through the same token exchange and save as a web callback, with one more condition: the provider must name the account (see the one-account rule in [Connecting and disconnecting](#connecting-and-disconnecting)), or the answer is `connection_failed`. Oura names it in `personal_info`, which needs the `personal` scope (Personal info on Oura's consent screen). Oura answers that read with 403 both when Personal info was turned off and when the athlete's Oura Membership isn't active (Oura's API reference gives a 403 both meanings, and calls the membership the usual one for `personal_info`), so a 403 answers `oura_personal_scope_missing`, which the app shows as either cause: check the membership in the Oura app, then connect again with Personal info on. A 401 means Oura didn't accept the token it had just issued, which no setting fixes, so the answer is `connection_failed`. A 429, a 5xx or a network failure is read once more before the connection is refused.

What this defends against, and what it doesn't:

- **A link alone fails.** Someone who starts a connection in the app and sends its link to another athlete, with nothing installed on that athlete's iPhone, can't finish it. The confirmation token only comes back to the device that finished the provider's sign-in, and that athlete's own session is refused.
- **A malicious app on the athlete's own iPhone is not stopped by the token.** The token travels over the `ovt-provider` custom URL scheme. Any other app on the same device can register that scheme, and iOS doesn't tie a custom-scheme callback to the app that started the authentication session, so such an app can receive the state and the token and pass them to whoever started the connection. That person's session then passes the confirm.
- **The remaining defence is the one-account rule.** If the athlete already linked that provider account to their own 0VERTRAINED account, the confirm is refused with 403 `state_token_mismatch`, and nothing changes for the athlete. A provider account not yet linked anywhere still links to whoever started the connection. That residual risk is recorded by a test named `KNOWN RESIDUAL RISK` in `netlify/tests/native-oauth.test.js`.
- `/api/ios-provider` rebuilding the address is defence in depth only: someone can send an athlete straight to the provider's authorize page with a state they started, and the callback can't tell.

The complete fix, and the recommended next step, is to end the authentication session on an https callback at an Associated Domain (`ASWebAuthenticationSession.Callback.https`, iOS 17.4 and later), which only this app can receive. It needs the domain's `apple-app-site-association` file and the Associated Domains entitlement set up in the Apple Developer portal, and testing on a device; until then the app keeps the `ovt-provider` scheme.

The confirm endpoint answers `{ "connected": true }`, or `{ "error": "<code>" }` with the callbacks' codes and `state_expired` (no matching code: wrong token, already used or expired), `not_authenticated`, `connection_failed` and, for Oura, `oura_personal_scope_missing`. The app opens the same Settings return as the web, so `src/oauthReturn.js` puts each code into words.

### Required env vars

```txt
TOKEN_ENCRYPTION_KEY=
STRAVA_CLIENT_ID=
STRAVA_CLIENT_SECRET=
STRAVA_REDIRECT_URI=https://YOUR_DOMAIN/api/strava/callback
STRAVA_WEBHOOK_VERIFY_TOKEN=
STRAVA_WEBHOOK_SECRET=
STRAVA_SUBSCRIPTION_ID=
```

### Database migrations

Apply these migrations in order:

1. `supabase/migration_add_provider_standard.sql`
2. `supabase/migration_add_strava_google_health.sql`
3. `supabase/migration_v36_oura_oauth_state.sql` for existing installations. This allows Oura to create callback state rows alongside Strava.
4. `supabase/migration_v43_native_oauth_confirm.sql`, before deploying the functions that confirm iPhone connections. It adds `client`, `code_ciphertext`, `granted_scope` and `confirm_hash` to `provider_oauth_state` and `whoop_oauth_state`, which stay service-role only. Until it's applied, web connections work as before and the iPhone app can't start one.

The second migration adds `provider_oauth_state`, then defensively widens provider constraints if needed. It also adds `provider_webhook_events`, which nothing uses any more and `supabase/migration_v44_account_hardening.sql` drops. `supabase/migration_v35_drop_google_health.sql` deletes any rows the retired Google Health integration left behind.
