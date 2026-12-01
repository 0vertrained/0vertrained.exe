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

- Starting a connection on the web sets a short-lived, HttpOnly cookie with a hash of the OAuth state, scoped to `/api/<provider>/callback`. The callback refuses to link an account without the matching cookie, so a link started by someone else can't connect an athlete's provider account to theirs.
- The iPhone app, public and personal builds, confirms its own connections instead. See [Connections from the iPhone app](#connections-from-the-iphone-app).
- Strava's consent screen is shown on every connection (`approval_prompt=force`).
- Disconnecting, and deleting the account, first asks the provider to revoke this app's access: Strava's deauthorize endpoint, Oura's token revocation endpoint and WHOOP's v2 user access endpoint. Each attempt is best effort, ends within 4 seconds and never blocks the local deletion. An expired Strava token is refreshed first; an expired Oura or WHOOP token is skipped.
- `provider_raw_payloads` rows expire at `retain_until` (14 days). A new Strava sample deletes that athlete's expired rows, and the hourly `wearable-prefetch` job deletes everyone's.

### Connections from the iPhone app

The app signs in to Oura, WHOOP and Strava inside a system authentication session (`ios/App/App/DevicePlugin.swift`). That session has neither the app's cookies nor the athlete's session, so it can't carry the web binding cookie, and `/api/ios-provider`, its first request, can't check who the athlete is. A connection the app starts finishes with the athlete's own session instead (`netlify/functions/_native-oauth.js`):

1. The app starts with `GET /api/<provider>/auth?client=native`. The state row is marked `client = 'native'`, and no binding cookie is set.
2. The session opens `/api/ios-provider`, which redirects to the provider only for an unexpired native state of that provider that hasn't reached its callback. It never sets the binding cookie.
3. The callback doesn't link a native state. It encrypts the authorization code with `TOKEN_ENCRYPTION_KEY` (AES-256-GCM, like the stored tokens) and keeps it on the state row for 10 minutes, with the SHA-256 hash of a one-time confirmation token. It redirects to `ovt-provider://completed?status=confirm&provider=<provider>&state=<state>&confirm=<token>`, which ends the session. The code never appears in a URL.
4. The app posts `{ "state", "confirm" }` to `POST /api/<provider>/confirm` with the athlete's Supabase token. The row is deleted as it is read, so a code is confirmed at most once. When the token's account didn't start the connection, the code is discarded, nothing links, and the answer is 403 `state_token_mismatch`. Otherwise the code goes through the same token exchange and save as a web callback.

Someone who starts a connection in the app and sends its link to another athlete can't finish it. The confirmation token only reaches the browser that finished the provider's sign-in, and that athlete's own session is refused.

The confirm endpoint answers `{ "connected": true }`, or `{ "error": "<code>" }` with the callbacks' codes and `state_expired` (no matching code: wrong token, already used or expired), `not_authenticated` and `connection_failed`. The app opens the same Settings return as the web, so `src/oauthReturn.js` puts each code into words.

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

The second migration adds `provider_oauth_state` and `provider_webhook_events`, then defensively widens provider constraints if needed. `supabase/migration_v35_drop_google_health.sql` deletes any rows the retired Google Health integration left behind.
