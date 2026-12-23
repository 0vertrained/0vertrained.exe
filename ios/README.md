# 0VERTRAINED for iPhone and Apple Watch

The iPhone and watchOS apps for 0VERTRAINED.

- `App/` is the iPhone app: the app’s web UI and the native
  pieces a web page can't do: haptics, a rest-over notification when the phone
  is locked, keeping the screen on during a session, the link to the watch,
  planned runs scheduled in the watch's Workout app, recorded runs with their
  splits and effort, cardio fitness and the day's steps, weight and sleep read
  from Apple Health, weight, food and lifts saved to it, progress photos kept
  on the phone, barcode scanning for the food log, and the reminders.
- `RestActivity/` draws the rest timer on the Lock Screen and in the Dynamic
  Island, and the Today widget for the Home and Lock Screen (a widget
  extension the app embeds).
- `WatchApp/` is the Apple Watch app, written in SwiftUI: the day's lifts, one
  set at a time, a tap on the wrist when the rest is over, the workout
  tracked in Health, and the day's runs, which open in the Workout app. Double
  tap logs a set. The Ultra’s Action button can start the next workout and confirm a set or checkpoint.
- `WatchWidgets/` is the Today complication for the watch face (a widget
  extension the watch app embeds).
- `Shared/` is code more than one of them builds: a planned run as a
  WorkoutKit workout, the rest timer's data, and the day cards the widgets
  show.

The personal scheme opens in Xcode without Node. For the public App scheme, complete the one-time build setup below before pressing Run or Archive.

## Run it on your iPhone and watch

1. Install Xcode from the Mac App Store and open it once. When it asks which
   platforms to download, include watchOS (or later: Xcode > Settings >
   Components > watchOS).
2. On GitHub, open the repository, switch to the `ios` branch, then
   Code > Download ZIP, and unzip it.
3. Open `ios/App/App.xcodeproj`. Wait until Xcode finishes fetching the
   Capacitor package (the status bar at the top says when).
4. Add your Apple ID: Xcode > Settings > Accounts > + > Apple ID.
5. In the left sidebar, select the blue App project. Under Targets, select
   App, open Signing & Capabilities, and set Team to your name. Do the same for
   the WatchApp, RestActivity and WatchWidgets targets.
   - The app and its widgets share an app group, `group.` followed by the
     app's bundle identifier. Xcode registers it when it signs. If a target
     shows a red App Groups error, open that target's Signing &
     Capabilities, find App Groups, and tick the group (or press Try Again).
   - If Xcode says the bundle identifier isn't available, select the App
     project (not a target), open Build Settings, search for `APP_BUNDLE_ID`,
     and change it, for example to `com.yourname.overtrained`. The watch's
     identifier follows it.
6. Plug in your iPhone and tap Trust. Turn on Developer Mode on the phone:
   Settings > Privacy & Security > Developer Mode, then restart.
7. At the top of Xcode, choose the App scheme and your iPhone, then press Run.
   The first time, the phone asks you to trust your developer certificate:
   Settings > General > VPN & Device Management.
8. For the watch, turn on Developer Mode on it too (Settings > Privacy &
   Security > Developer Mode). Keep it on its charger next to the Mac, on the
   same Wi-Fi. Choose the WatchApp scheme and your watch, then press Run. The
   first connection can take several minutes.
9. Open 0VERTRAINED on the phone and sign in as usual.

With a free Apple account, the apps stop opening after 7 days: connect the
phone and press Run again. With the paid Apple Developer Program you can use
TestFlight instead, where a build lasts 90 days and installs over the air.

## Personal WHOOP 4.0 sync

1. Open `ios/App/App.xcodeproj` and select **App Personal** in the scheme menu at the top of Xcode.
2. Select your iPhone as the destination and press **Run**. This scheme uses the same app identifier, so it updates the installed app in place.
3. On iPhone, open **Profile → Settings → Integrations → WHOOP Bluetooth** to pair your strap or resume sync. This build includes battery readings, the morning HRV check, and imports of overnight or phone-free readings.

To use the public build on the same phone, select **App** and press **Run**. Its **Bluetooth heart rate** integration receives live readings from a broadcasting monitor. **Product → Archive** uses the public Release configuration in both schemes for TestFlight and App Store distribution. Switching between these modes requires an iPhone rebuild. The watch uses its usual scheme.

## Personal motion recorder

**App Personal** and **WatchApp Personal** also include a wrist motion recorder for the developer's own devices. It records each lifting workout on the Watch so the rep detectors can be replayed on real sets with `npm run bench:motion`. The **App** and **WatchApp** schemes, and every archive, build the public app, which has none of it. See [what it stores and how to delete it](../docs/personal-motion-recorder.md) and [the first week](../docs/personal-motion-recorder-first-week.md).

## On an iPhone Duo

The app is two designs there, not one that stretches (`src/duo`):

- **Folded** it does one thing at a time: the set in front of you and then the
  rest clock, the call and Start, the week on seven lines, the gap and one
  food that closes it, the week's one finding.
- **Open** it is two facing pages: last time beside today, how the score adds
  up beside the day's entries, this week beside next, what you ate beside
  what's left, a trend beside the sets, food or sleep behind it.
- Folding or opening the phone keeps your place: the set and its numbers, the
  rest clock, the foods you ticked, the point on a chart.
- The tabs, Log and one large button sit in the strip beside the camera. The
  button is always the next thing to do.
- Open the phone upright and fold it half way, so it stands on a bench. The
  half that faces you becomes the rest clock, or the set you're about to do.
- You're asked how many reps were left during the rest, not before you log.

The page knows a Duo by its safe areas, which iOS gives only to an app built
with Xcode 27.1 or later. Built with an older Xcode, the app shows the usual
screens there. **App Personal** picks up everything but the half-folded clock
from the `ios` branch without another build. That clock needs a new build,
because only the native app can tell that the phone is half folded. **App**
has its pages inside it, so it needs a new build for all of this.

Safari on the Duo keeps the usual screens, because the strip beside the camera
belongs to iOS there.

## Using the watch

- The iPhone app sends the watch the next 7 days of lifts and runs, and sends
  them again whenever something changes. The watch moves to the new day at
  midnight, so it has the day's lifts even if you haven't opened the iPhone
  app that day, as long as you have in the last week. A set's starting numbers
  come from your log as it stood when the phone last sent the week.
- On the watch, press Start workout, pick an exercise, and press Log set. Each
  set arrives filled the way the phone would fill it and says from what. The
  Digital Crown changes the outlined number; tap the other number to switch.
- The rest starts when you log a set and taps your wrist when it's over. If
  your program has a target for reps left, the watch asks how many were left
  while you rest, and the answer goes on the set you just logged.
- On a supported curl or overhead press, choose **Track reps & tempo**.
  Review the estimated lifting and lowering times before logging the set.
  Clear, complete reps let the Watch compare the opening and closing reps.
  Use **Correct measured tempo** to teach your Watch a timing correction for
  that exercise. Undoing the logged set also removes its learning example.
- Sets logged on the watch reach the phone even when it's out of range, and
  go into your log the next time the iPhone app is open.
- End workout saves the workout to Health and Fitness, and marks the session
  finished on the phone if every set is logged.
- Double tap (thumb and finger, on Series 9, Ultra 2 and later, watchOS 11)
  presses the screen's main button: Log set, Skip during a rest, or Next.
- On Apple Watch Ultra, open Settings → Action Button. Choose Workout, then
  0VERTRAINED. For First Press choose **Next queued workout** to start a queued
  free lift or the next unfinished session on today’s plan. You can also choose
  a planned lift, cardio, or race rehearsal. During a workout, press to confirm
  the set shown in the logger, a recognized free-lift set with a one-tap
  suggestion, or arrival at the next rehearsal checkpoint. Undo a set using the
  same control as a touch log. Finish the workout on screen.
  If First Press still shows **Today's lifting** after an update, open
  0VERTRAINED on the Watch, then reopen **Settings → Action Button → First Press**.
  The Watch app asks watchOS to refresh the available workouts when it launches.
- During an active lift, choose **Reorder exercises** to move the remaining work
  for that day. On watchOS 27, drag the exercise or superset. Earlier versions
  offer move-up controls. Logged and skipped exercises anchor the surrounding
  order. The change reaches the phone through the same offline queue as sets.

## Runs on the watch

- Turn it on in the iPhone app: Settings > Integrations > Apple Watch > Turn
  on. iOS asks twice: to add workouts to the watch, and to read runs from
  Health. Allow both.
- The next 7 days of planned runs then wait in the Workout app on the watch,
  under 0VERTRAINED, each with its warm-up, intervals and cool-down, and a
  pace alert on each step that has a target pace. A plan without paces gets a
  heart-rate zone alert instead. When the plan changes, the runs on the watch
  change with it.
- The watch app lists today's run too: Start in Workout opens it there.
- On watchOS 27, choose **Track with live zones** to record in 0VERTRAINED.
  Set a default heart rate target on the wrist, or set a target for the approach
  to an individual checkpoint in the iPhone course editor. **Tap above target**
  gives one wrist cue after 20 continuous seconds above the prescribed zone.
- Open **Heart rate zone replay** under the imported workout in Today or
  History, or open the attempt in Rehearsal history. Drag through elapsed
  time to inspect measured effort, gaps and the approach to each checkpoint.
- When you open the iPhone app after a run, it fills in that day's miles,
  time and pace from Health, unless you've already logged a run for that day.
  Undo in the message takes it back out. Each run is filled in only once.
- Its mile splits (pace and heart rate, pauses left out) and its effort come
  with it, and show under the run on Today and in History. The effort is your
  rating in the Workout or Fitness app, else Apple's estimate (iOS 18 and
  later), and it sets that run's training load. The first time, iOS asks to
  read cardio fitness and effort too. When an update reads something new
  from Health, such as ride or swim distances, iOS asks once more, for just
  the new data.
- Progress > Running shows the watch's cardio fitness (VO2 max) over the
  last year.
- Turning it off takes the runs off the watch.

## The rest timer on the Lock Screen

- While the session runner rests, the rest shows as a timer on the Lock
  Screen and in the Dynamic Island, with what's next. A new rest moves it on;
  pausing the rest, closing the runner or finishing takes it away.
- If the rest runs out with the phone locked, it turns to "Rest over".
- To switch it off: iPhone Settings > 0VERTRAINED > Live Activities.

## Apple Health, barcodes and widgets

- Settings > Integrations > Apple Health fills in each day's steps and
  weight, and sleep, resting heart rate and HRV when Oura and Whoop aren't
  connected. Only empty fields are filled; numbers you type stay. Turning it
  on asks iOS to read them.
- Save to Apple Health, under it, saves the weight you type, each day's food
  totals (calories, protein, carbs and fat), and lifts you finish in the
  session runner on the phone as strength workouts, with the effort you give
  them on the Box Score. Lifts tracked on the watch are already in Health;
  they get the rating (iOS 18 and later). Saving a day again replaces what
  was saved for it. Turning it on asks iOS to save these.
- Progress > Body > Progress photos keeps photos on the phone only, in the
  app's own folder, never uploaded. Add a photo opens the iPhone's photo
  picker or camera.
- Fuel > Log food > Scan a barcode reads a packaged food's barcode with the
  camera and looks it up in Open Food Facts, then the USDA database. The
  first scan asks for the camera.
- Long-press the Home Screen or Lock Screen, tap +, and pick 0VERTRAINED for
  the Today widget. On the watch, edit a watch face and pick 0VERTRAINED's
  Today complication. Both move on at midnight; the iPhone one updates when
  the app opens, the watch one when the phone sends the week.

## Reminders

- In the iPhone app, Profile > Notifications has Today's plan (each morning
  at a time you choose, naming the session, its first lifts and its run), the
  evening check-in (7:30 pm, with Oura's bedtime window when Oura has one)
  and the Sunday Edition (Sunday, 5 pm), off until you turn them on. The
  phone schedules them itself; the app writes the coming mornings again
  whenever it opens or the plan changes.
- The Morning Edition and state changes go out only once your data has
  reached the server, so they need push. Push in the app needs the paid Apple
  Developer Program and work on the server; the Home Screen web app gets them
  today.

## Public iPhone build setup

The iPhone and iPad app requires iOS/iPadOS 16.4 or later, matching its bundled Safari 16.4 JavaScript target. The companion watch app requires watchOS 10 or later and a compatible paired iPhone. A Watch is optional for phone logging. [Apple Watch and iPhone compatibility](https://support.apple.com/en-us/118490)

1. From the repository root, use Node 22.12 or newer and run `npm ci`. For a Node installation outside Homebrew's usual directories, set the Xcode build setting `NODE_BINARY` to the absolute path of that Node executable.
2. Create an ignored `.env.ios.local` at the repository root. Copy the production site's **public client** values for `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (Supabase publishable key or the legacy JWT with the anon role). Copy any configured public client settings such as `VITE_AUTH_EMAIL_DOMAIN` and `VITE_USDA_API_KEY` from the same environment. Keep service keys and provider secrets exclusively on the server.
3. The default API origin is `https://0vertrained.netlify.app`. Deploy this revision’s Netlify functions to that origin before submitting. For a branch-backed test archive, set `VITE_IOS_API_ORIGIN=https://ios--0vertrained.netlify.app` at build time. The provider redirect URI registered with each service must point at its deployed `/api/{provider}/callback`. Deploy the iOS provider handoff function on that callback origin as well.
4. Select **App** and your iPhone to Run, or select **Product → Archive** for distribution. Xcode builds the UI directly from this checkout and packages the pages, styles, fonts, media and offline workout screens inside the app. Missing client configuration fails the build. Save the archive submitted to App Review.

**TestFlight archives.** The **App** scheme defaults to `OT_IOS_DISTRIBUTION=billing-off`. It packages free logging even if an existing `.env.ios.local` or shell sets `VITE_PRO_BILLING_ENABLED=true`. Use the regular public Supabase values in `.env.ios.local`; for the deployed iOS API set `VITE_IOS_API_ORIGIN=https://ios--0vertrained.netlify.app`. In Organizer select **Distribute App → TestFlight Internal Only** for the internal build.

For the separate purchase-test archive, set `VITE_SUPABASE_URL=https://vyjqlneyiyqaqctpfmfe.supabase.co` and that project’s public `VITE_SUPABASE_ANON_KEY` in `.env.ios-sandbox.local`. Build with the Xcode setting `OT_IOS_DISTRIBUTION=store-sandbox`. This selects the reviewed staging host (`https://store-sandbox--0vertrained.netlify.app`), enables purchase testing in that archive, and keeps its WebKit session, offline journal, and climb database under a separate local origin. The public and test archives share the iPhone bundle identifier; sync your pending workouts before replacing one installation with the other. Check the archived app’s `capacitor.config.json` under `plugins.OTDevice` for the selected distribution, API origin, billing flag, and Supabase hostname.

The staging host publishes only the subscription functions (`pro-subscription` and `pro-store-notifications`). Coach, Oura, WHOOP and Strava connections, account recovery and account deletion have no backend there, so those parts of the purchase-test archive don't work. Distribute it with **TestFlight Internal Only** to the people testing purchases, and never submit it for external testing or App Review.

To create an archive from Terminal, substitute your paid Developer Team ID and an unused build number in this example. The same command works with `OT_IOS_DISTRIBUTION=store-sandbox` once staging is configured.

```sh
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$PWD/artifacts/0vertrained-billing-off.xcarchive" \
  DEVELOPMENT_TEAM="YOUR_TEAM_ID" CURRENT_PROJECT_VERSION="YOUR_BUILD_NUMBER" \
  OT_IOS_DISTRIBUTION=billing-off archive
```

For a future paid public release, choose `OT_IOS_DISTRIBUTION=app-store` and set `VITE_PRO_BILLING_ENABLED=true` in its build environment after storefront and backend setup. See [Pro subscription setup](../docs/pro-subscriptions.md).

The public UI opens without a connection on its first launch. Creating or signing into an account requires a connection. After sign-in, the existing offline journal keeps workouts on that iPhone until the next sync. New native versions replace the packaged UI. API records continue to sync online.

**Upgrading a beta installation:** the earlier iPhone shell stored its web session and pending saves under the Netlify site's origin. Open that version online and finish any pending sync, or export a backup before switching to the bundled App. Sign back into the same athlete account in the public app. The native photo and WHOOP archives remain on the iPhone. If the old build has unsynced edits, the **App Personal** scheme can still open that origin’s data on the same installation.

**Personal development:** **App Personal → Run** continues to use the `ios` branch deployment and its offline cache. Both schemes archive a public Release with the reviewed UI inside it.

## Privacy manifests

Each target (App, WatchApp, RestActivity and WatchWidgets) ships its own
`PrivacyInfo.xcprivacy`. It lists the required-reason APIs that target calls,
including in the files it compiles from `Shared/`. From the repository root,
`node scripts/check-privacy-manifests.mjs` follows the Xcode build phases and
fails when a target calls one its manifest doesn't declare. The quality gate
runs it. When you add a call to `UserDefaults`, `systemUptime`, a file's dates
or free disk space, add the category and Apple's reason to the manifest of
every target that compiles the file.

## Not in this build

- Push notifications: the Morning Edition and state changes (see Reminders).
- Siri.
