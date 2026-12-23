# Personal motion recorder

The **App Personal** and **WatchApp Personal** Xcode schemes are development builds for the developer's own iPhone and Apple Watch. They aren't distributed, so the public [privacy policy](../public/legal/privacy-policy.html) describes only the public app, which never stores raw wrist motion. This note records what the personal build adds: a recorder that keeps the wrist motion of each lifting workout, and a bench on the Mac that replays the recordings through the rep detectors. For the steps, see [the first week](personal-motion-recorder-first-week.md).

## What it records

On the Watch, for each lifting workout, planned or Free lifting, from the moment the workout opens to the moment it ends:

- Motion samples at 50 Hz: Core Motion's timestamp, gravity, user acceleration and rotation rate.
- Core Motion's activity updates (stationary, walking, running and so on), for the whole workout. The public app only asks for these while Free lifting is listening for a set. Both use the existing Motion & Fitness permission. While it is off for the app, nothing is recorded.
- The taps you already make, each stamped on the samples' clock. There are no new buttons to press:
  - workout start and end, each exercise you open, and the moment a workout becomes Free lifting
  - rep counter: Start, the moment counting began, Finish with the detected count, the count you confirmed, and a counter that gave up with an error
  - Log set with its values (reps, weight) and the set's identifier, rest start, undo, and any other change to a logged set, such as the reps left you answer during the rest
  - Free lifting: each set the Watch offered with its detected reps, each set you confirmed with the movement and final values, and each offer you discarded
- For each rep counter Start, that lift's saved calibration, so the bench can build the same detector.
- The Watch's battery level at the start and the end, its model and watchOS version, and the workout's title and date.

It does not record heart rate, location or sound, and nothing outside a lifting workout. A recording holds no account identifier.

## Where recordings are kept

- **Watch:** `Library/Application Support/MotionRecordings` in the Watch app's own container, one `.otmr` file per workout, and a new file if the app restarts in the middle of one. The folder is excluded from backups. It holds at most 256 MB. Past that the oldest recordings are removed first, and a single recording that reaches the cap stops there.
- **iPhone:** when a workout ends, the Watch hands its recording to the iPhone app over the same Watch link the set log uses. The iPhone keeps it in the same folder of its own container, excluded from backups, up to 1 GB. The Watch deletes its copy only after the iPhone answers that it stored a file of the same size. An iPhone running the public build ignores the file and never answers, so the Watch keeps its copy. Only the recording that was open when the workout ended is sent by itself. If the app restarted in the middle of the workout, the earlier part stays on the Watch until you tap **Send to iPhone** in **Motion recorder**.
- **Mac:** you copy them off the iPhone with Xcode. Keep them in `motion-recordings/` at the top of this repository, which git ignores along with every `.otmr` file and every downloaded `.xcappdata` container. The bench warns when it is pointed at a folder inside the repository that git does not ignore.

Recordings never leave your devices. No code sends them to a server.

## Size

A sample is 44 bytes: the timestamp as a 64-bit float and nine 32-bit floats. At 50 Hz that is 7.9 MB an hour, and the labels add a few kilobytes. A 75-minute workout is about 10 MB, so the Watch's 256 MB holds about 33 hours, some 27 workouts, before the oldest go. The iPhone's 1 GB holds about 100.

## File format

A recording is the eight bytes `OTMR 01 0A 00 00` followed by records, and it only ever grows. Each record is, in little-endian order: one byte for the kind, the payload's length as a `UInt32`, the payload, and a CRC-32 of all three.

- Kind 1 is one JSON object: the header (`recording_start`), a tap, an activity update, or one of the recorder's own notes: which samples a reader was given (`feed`), an error from Core Motion (`motion_error`) and the end of the recording (`recording_end`). Each has `type`, `t` (seconds since the Watch booted, the samples' clock) and `wall` (Unix time). Once a sample has arrived, each also has `s`, the newest sample's own timestamp when the label was written. The header is written before any sample, so it has none.
- Kind 2 is a batch of samples, a second at a time.

A reader stops at the first record that is cut short or fails its checksum, so a crash can cost the last record and nothing before it. If a write fails part-way, the Watch stops writing that recording, so nothing lands behind the half record. A reader skips kinds it doesn't know. The format lives in `ios/App/Shared/MotionRecording.swift`, which the Watch, the iPhone and the bench all compile. Binary was chosen over JSON or CSV for size and for exact timestamps; the labels stay JSON so a new one needs no format change.

The floats are narrower than Core Motion's doubles. The Watch counts every value that did not fit exactly and writes the count at the end of the recording, so the bench can say whether a replay saw the same numbers the Watch did.

## One motion manager

Core Motion asks for one `CMMotionManager` per app. In the public build the rep counter and the Free lifting listener each have their own. In the personal build the recorder owns the only one. It runs at 50 Hz for as long as a lifting workout is open or a reader is listening, and it gives the rep counter and the Free lifting listener every other sample, the 25 Hz they are tuned for. Nothing is handed over between readers, so there is never a second manager running. If Core Motion reports an error, the recorder notes it, tells the readers, and asks for samples again five seconds later, so that stretch of the workout has none. The detectors are not changed.

The recorder also writes down which samples each reader was given, so the bench can replay a set on exactly those.

## What the Watch shows

The **Motion recorder** row on the Watch's first screen opens a screen that says whether the open workout is being recorded, how many recordings are on the Watch and how many are on their way. If a recording could not start, or a write failed part-way, that screen says **Not recording this workout.** and why. The workout itself carries on; what was written before the failure is kept and sent, unless no sample had been written, in which case nothing is kept.

## Deleting recordings

- **Watch and iPhone together:** on the Watch's first screen open **Motion recorder**, then **Delete recordings**. That deletes every finished recording on the Watch, cancels any still on their way, and tells the iPhone app to delete the ones it holds from before that moment. The iPhone app remembers the request, so a recording from before it that only reaches the iPhone afterwards is not kept. The recording of a workout still in progress is not deleted on either device: it goes to the iPhone when that workout ends, like any other, and a second **Delete recordings** then removes it. The iPhone acts on the request the next time the two can talk, so open the iPhone app once. If the Watch app's link to the iPhone is not up at the tap, which can happen in the app's first moments after it starts, the Watch deletes its own recordings and sends no request, and it does not try again later: tap **Delete recordings** once more. The Watch cannot show what the iPhone holds. The only sure check is to look in the iPhone app's container, the way [the first week](personal-motion-recorder-first-week.md) copies recordings off it. The request goes by the start times in the recordings' names, so if the Watch's clock is set back afterwards, the iPhone refuses new recordings named before the request and they stay on the Watch.
- **iPhone only:** there is no button on the iPhone. Use the Watch as above, or delete the iPhone app.
- **Mac:** delete `motion-recordings/`.
- Deleting the app from a device deletes that device's recordings.
- **Delete my account** in the app does not delete recordings, on either device. If a lifting workout is open on the Watch when the account is erased, the erase ends it, and its recording is closed and handed to the iPhone like any other. A recording holds the sets you logged and each lift's saved calibration, so delete the recordings yourself, as above.

Delete the recordings before you put the public build back on a device. The public build contains none of this code, so it neither reads those files nor removes them.

## What keeps it out of the public app

All of the recorder is inside `#if MOTION_RECORDER && DEBUG`. In the Xcode project `MOTION_RECORDER` is set in two places only: the `PersonalDebug` configuration of the App target and of the WatchApp target. Two scripts, `scripts/motion-bench.sh` and `scripts/test-watch-workouts.sh`, also pass it to `swiftc` on the Mac, to build the bench and the test fixtures. Neither builds an app. A file that is entirely recorder code refuses to compile if the condition is ever set without `DEBUG`. Archiving either personal scheme builds the public Release configuration.

`src/__tests__/motionRecorderBuildModes.test.js` fails if:

- the condition appears in any other configuration, a Release configuration sets any Swift condition at all, or a configuration sets one that is not written out in full in the test
- any other file it reads sets a Swift condition or names the `PersonalDebug` configuration. The exceptions are the two scripts' `swiftc` lines, one comment in `scripts/test-watch-workouts.sh`, the one line of `scripts/bundle-ios-web.sh` that reads the configuration, and tests that read the project file. It reads the text files of the working copy wherever they sit: a workflow, a script, a Makefile, a settings file, and folders git ignores, such as `Pods`. It leaves out Markdown pages, any other Xcode project file, installed and built output, test reports, recordings, `.env` files, the `.claude` folder, what Xcode keeps for one user, and pictures, sound, film, fonts, PDFs, archives, logs and Finder's `.DS_Store`
- any scheme, shared or not, archives or profiles anything but Release
- any Swift line names the recorder outside the condition. A condition written inside a comment or a string does not count as one

It reads files. It cannot see a setting typed into an `xcodebuild` command by hand, one kept in Xcode outside this folder, or a name put together from parts. A command that builds a personal scheme by its name can get the recorder without spelling the condition or the configuration, and the test does not flag it. Archiving that scheme still builds Release.
