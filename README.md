# 0VERTRAINED

A private training ledger for hybrid athletes. Log or import training, recovery and nutrition, and get one
evidence-based verdict each morning on how hard to train today. It runs as a progressive web app at
[0vertrained.netlify.app](https://0vertrained.netlify.app); a seeded demo with no account is at
[/#/demo](https://0vertrained.netlify.app/#/demo).

The [training guide](public/training-guide.html) covers seven research-based programs, including the eight-week Road & Trail Hybrid race block, and the exercise catalog behind their prescriptions. Run `npm run guide:build` after editing the plan or catalog data.

## What it does

- **One verdict a day.** Readiness is computed from the athlete's own baselines, with each limiter (sleep debt,
  illness, overreaching load, a rough check-in) able to make the call more cautious and never less. The
  reasoning is shown, with each signal's source.
- **Wearables as evidence, not decoration.** Oura and Whoop are read per metric through a fallback ladder,
  baselined within each device (devices carry systematic offsets, so no cross-device averaging), with
  leave-one-out baselines and physiological floors so a quiet athlete's ordinary night doesn't read as a crash.
  Strava supplies training load.
- **Training that follows the verdict.** Program presets for strength, running and two-a-day athletes; a
  set-by-set workout runner with drop sets and rest-pause; RIR-aware e1RM trends with stall detection; a
  per-muscle weekly volume audit; a race-plan generator with paces.
- **Fuel.** Adaptive energy targets from the intake-versus-weight-trend ledger, a USDA food search and a
  meal-plan preview.
- **A coach that cites its evidence.** Server-routed model calls (Ollama Cloud) over an inspectable evidence
  packet, with deterministic safety rules the model cannot override, daily usage caps and telemetry that
  stores no prompts or responses.
- **Scheduled pushes** ("The Courier") that carry headlines, never numbers, timed to each device's local clock.

## How it's built

React 18 and Vite on the client; Supabase (Postgres, auth, row-level security) for data; Netlify Functions for
everything that needs a secret (OAuth with the wearable providers, token encryption, the coach, pushes, error
and event logging). The client never holds a provider token or a service key.

```
src/                  the app: tabs, the recovery engine (src/wearables, src/recovery), programs, fuel, coach
src/__tests__/        unit and mounted tests (vitest)
e2e/                  mobile WebKit browser tests (Playwright)
netlify/functions/    serverless endpoints and scheduled jobs; netlify/tests/ covers them
supabase/             schema.sql and the migrations, in the order the migration_* names suggest
public/               the PWA shell, service worker, icons and legal pages
scripts/              the quality gate, test runner, icon generation, version sync
docs/                 the provider integration standard and the coach deployment runbook
CHANGELOG.md          one entry per release
```

### Security model

- Every table has row-level security; the client talks to Supabase with the anon key and a user session only.
- Functions verify the caller's Supabase JWT server-side and never trust a user id from the request body.
- Provider OAuth tokens are stored encrypted (AES-256-GCM) with the key held by Netlify; plaintext token
  tables were dropped once the cutover completed.
- Account recovery uses a PBKDF2-derived phrase hash with versioned KDF parameters and atomic rate-limit
  buckets by username and address.
- Scheduled functions are not publicly routable; the one external scheduler endpoint checks a shared secret.
- The CSP allows only the app's own origin and the provider APIs it talks to; the quality gate scans the
  production build for secrets before every deploy.

## Running it

Node 22 (`.nvmrc`).

```bash
npm ci
npm run dev            # Vite dev server
npm test               # the whole vitest suite
npx playwright install webkit  # install once before browser tests or the full gate
npm run test:e2e       # starts a local demo server and runs the mobile WebKit suite
npm run quality:gate   # unit, native and browser tests, replay, lint, builds and secret scan
```

The client reads `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` and `VITE_VAPID_PUBLIC_KEY` at build time;
`VITE_DEMO_MODE=true` builds the seeded demo, which needs none of them.
The functions read their configuration from the Netlify environment (Supabase service role, provider client
ids and secrets, VAPID keys, the token encryption key, the Ollama key, `USDA_API_KEY`, `OURA_SYNC_SECRET`);
see the comment at the top of each function for what it needs. Apply `supabase/schema.sql`, then the
migrations, in the Supabase SQL editor.

Apply the newest migrations in this order, after `migration_v39_store_subscriptions.sql` and before deploying
the functions that use them:

1. `migration_v40_store_subscription_takeover.sql`: a newer App Store purchase moves a subscription to the
   account that made it, and each row keeps its App Store environment.
2. `migration_v41_profile_required_writes.sql`: inserting or updating entries needs the athlete's profile.
3. `migration_v42_entry_versions.sql`: every entry update gets a new version, and `ovt_save_entry` saves a day
   only over the version it was built on. Each save writes a receipt for its id to `entry_save_receipts` in the
   same transaction (kept 90 days), so a save whose answer was lost is never written or merged in twice. Until
   it is installed, the app replaces the whole day as before.
4. `migration_v43_native_oauth_confirm.sql`: the server side of confirming a provider connection started in
   the iPhone app, and `connected_accounts.refresh_started_at`, the lease that lets one Oura or WHOOP token
   refresh at a time spend a link's refresh token. Until it is installed, refreshes run without the lease and a
   connection never releases a link another account holds.
5. `migration_v44_account_hardening.sql`, after deploying: programs and save receipts need the athlete's profile
   and a program is at most 2 MB, the browser may change only a profile's settings (the server replaces the
   recovery phrase), and the unused `provider_webhook_events` and `delete_my_account_data()` go.

### Beta workout activation report

From an operator shell with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set, run
`node scripts/beta-workout-report.mjs <rollout-time-ISO> [observation-end-ISO]`.
The report prints aggregate counts for new signups and existing accounts that return to the first-workout screen.
It counts a second workout on a different training date, using the time the athlete logged it for the 24-hour and seven-day windows.
Only accounts old enough for each window enter its denominator. Older entries without a recorded log time do not contribute historical milestones.

The recommendations section counts distinct session previews that athletes opened during the observation window and how many they subsequently completed. It also reports the number of athletes in each group. Opening the same recommendation again counts once. A planned lift must have logged working sets, and a planned run must have a result in the matching slot. Without a program, a matching workout in the following 14 days can complete the suggested baseline. Reporting reads only the two timestamp arrays from the training entries. Offline receipts appear after those entries sync.

The chooser and logger counts use `supabase/migration_add_events.sql`. Apply `supabase/migration_v38_workout_receipts.sql`
to preserve a day's earliest save time across concurrent updates and older app versions.

## Record Bluetooth heart rate on iPhone

Open **Profile → Settings → Integrations → Bluetooth heart rate** and enable heart-rate broadcasting on your monitor. On WHOOP 4.0, turn on **Heart Rate Broadcast** in the WHOOP app’s device settings. Choose **Find monitor**, allow Bluetooth, select your monitor and wait for a live BPM reading. The public iPhone app receives the standard Bluetooth Heart Rate broadcast. [WHOOP’s Bluetooth broadcast guide](https://developer.whoop.com/docs/developing/support/#does-the-api-offer-access-to-continuous-heart-rate-data)

In a lifting or cardio interval session, choose **Record HR** to save a timestamped trace. In **Progress → History**, inspect a logged set to see the change during its first minute of rest and compare an earlier set at a similar load. Gaps in the recording remain visible.

### Personal Xcode build for WHOOP 4.0

For the personal build, select the **App Personal** scheme and your iPhone in Xcode and press **Run**. **App** uses standard heart rate. Archiving either scheme uses the public Release configuration. [iPhone build instructions](ios/README.md#personal-whoop-40-sync)

In **Profile → Settings → Integrations → WHOOP Bluetooth**, take the charged strap off your wrist and tap the top until the LEDs pulse blue. Choose **Find strap**, select yours and wait for a reading. This build shows battery and last reading and reconnects to the saved strap for the signed-in athlete. **Disconnect strap** pauses reconnection and **Forget strap** removes the saved pairing.

For overnight and phone-free recordings, wear the strap, then open the personal app with the strap nearby. On the first sync, or at least five minutes after the last successful import, keep the app open while it transfers stored readings. It saves each block before acknowledging receipt so the next connection can resume an interrupted import. **Sync strap history** starts an import manually. **View stored readings** shows measured pulse, coverage and HRV when enough clean beat intervals were recorded. Sleep duration and stages come from another source. In **Recovery → Morning HRV check**, a seated reading measures pulse and RMSSD over two minutes after a settling minute. After seven earlier mornings within 28 days, the app shows your personal median for comparison.

If you already use NOOP to collect overnight readings, its optional Apple Health export provides another route. With HealthKit enabled in NOOP and Apple Health turned on in 0VERTRAINED Integrations, 0VERTRAINED can fill missing sleep duration, resting HR and HRV for today and the previous two days when neither wearable cloud integration takes priority. [NOOP iOS HealthKit notes](https://github.com/ryanbr/noop/blob/main/docs/IOS.md)

Run `npm run test:whoop-bluetooth` to replay the native Bluetooth fixtures. On macOS this also exercises the per-athlete SQLite archive, interrupted imports and duplicate blocks. A physical strap is needed to verify pairing and transfer on a given firmware. [NOOP hardware notes](https://github.com/ryanbr/noop#strap-support)

## Replay the training algorithms

Run the replay from a Git checkout with a current Node 22 release. It compares the working tree with the
pre-change `ios` commit `1e3bac237e2ed9b7239578ac3157af1ca6eb3b04`. Both versions run locally on the same
dated entries. If a shallow checkout lacks the baseline, fetch it once with
`git fetch origin 1e3bac237e2ed9b7239578ac3157af1ca6eb3b04`.

```bash
npm run replay:algorithms
npm run replay:algorithms -- --input ~/Downloads/athlete_data_2026-10-18.json
npm run --silent replay:algorithms -- --input ~/Downloads/athlete_data_2026-10-18.json --through 2026-10-11 --json > replay.json
```

The first command uses one fictional athlete over 42 days. The fixture includes 15 comparable lifting sets,
four captured recovery decisions, four weekly reviews and a day with two workouts and overlapping device
records. It exercises specific changes. Evaluating training benefit would require outcomes from athletes
who actually trained under each prescription.

For your own history, open **Profile → Your data → Export full backup (JSON)** and substitute that file's path.
The replay reads the backup locally. The default cutoff is the last dated entry or import. `--through` sets an
inclusive cutoff, including follow-ups after the last logged day. Run in the athlete’s time zone (for example,
`TZ=America/Denver npm run replay:algorithms`) for timestamped sets near midnight. `--json` includes day-by-day and
per-exercise comparisons. The normal backup contains daily entries. For a local dataset with separate device
records, the runner also accepts an object with `entries` and a `wearables` object containing date-keyed
`stravaByDate`, `whoopData` and `ouraData` maps.

| Comparison | How to read it |
| --- | --- |
| Strength | The old engine, current engine and repeating the last session each propose a load for the same set slot. Mean absolute error measures distance in pounds from the load the athlete chose. Rep attainment uses only attempts at the exact suggested load. Effort needs both a recorded target and logged reps in reserve. The comparison covers completed, loaded straight sets. Older backups can lack a saved plan, so the replay then infers the prescription shape from a prior session. |
| Recovery | Both resolvers start with the saved Today call and the same captured morning inputs. This isolates how each version combines the call and the wearable verdict. Older decisions without a usable snapshot have no paired result. |
| Training load | Each pair shows end-of-day load and minutes reconstructed from the sessions available in that input. Session identifiers and start times help distinguish a duplicate import from a second workout. Sparse backups can leave session identity or duration uncertain. |
| Fuel | Each pair shows whether the available intake and weight history supports an expenditure estimate as of that date. The current engine needs enough confirmed whole-day food logs. Partial days and legacy logs awaiting confirmation can therefore yield fewer estimates. |
| Weekly coaching | The following seven calendar days form the outcome window. **Pending** means it has yet to close. **Unknown** means follow-through or enough relevant measurements are missing, or the recommendation cannot be scored. Only assessable outcomes enter the favorable rate. |

A backup preserves the current values of past entries. When an older measurement or import lacks its original
recording timestamp, the replay can place it on its logged date but cannot reconstruct when the app first saw
it or recover its value before a later edit.

## Status

In active development toward a beta, by one person. Copyright © Rami. The source is published to be read;
it is not offered under an open-source license.
