# Personal motion recorder

The **App Personal** and **WatchApp Personal** Xcode schemes are development builds for the developer's own iPhone and Apple Watch. They aren't distributed, so the public [privacy policy](../public/legal/privacy-policy.html) describes only the public app, which never stores raw wrist motion. This note records what the personal build adds: a recorder that keeps the wrist motion of each lifting workout, and a bench on the Mac that replays the recordings through the rep detectors. For the steps, see [the first week](personal-motion-recorder-first-week.md).

## What it records

On the Watch, for each lifting workout, planned or Free lifting, from the moment the workout opens to the moment it ends:

- Motion samples at 50 Hz: Core Motion's timestamp, gravity, user acceleration and rotation rate.
- Core Motion's activity updates (stationary, walking, running and so on), for the whole workout. The public app only asks for these while Free lifting is listening for a set. Both use the existing Motion & Fitness permission.
- The taps you already make, each stamped on the samples' clock. There are no new buttons to press:
  - workout start and end, and each exercise you open
  - rep counter: Start, the moment counting began, Finish with the detected count, and the count you confirmed
  - Log set with its values (reps, weight, RIR) and the set's identifier, rest start, and undo
  - Free lifting: each set the Watch offered with its detected reps, each set you confirmed with the movement and final values, and each offer you discarded
- For each rep counter Start, that lift's saved calibration, so the bench can build the same detector.
- The Watch's battery level at the start and the end, its model and watchOS version, and the workout's title and date.

It does not record heart rate, location or sound, and nothing outside a lifting workout. A recording holds no account identifier.

## Where recordings are kept

- **Watch:** `Library/Application Support/MotionRecordings` in the Watch app's own container, one `.otmr` file per workout, and a new file if the app restarts in the middle of one. The folder is excluded from backups. It holds at most 256 MB. Past that the oldest recordings are removed first, and a single recording that reaches the cap stops there.
- **iPhone:** when a workout ends, the Watch hands its recording to the iPhone app over the same Watch link the set log uses. The iPhone keeps it in the same folder of its own container, excluded from backups, up to 1 GB. The Watch deletes its copy only after the iPhone answers that it stored a file of the same size. An iPhone running the public build ignores the file and never answers, so the Watch keeps its copy.
- **Mac:** you copy them off the iPhone with Xcode. Keep them in `motion-recordings/` at the top of this repository, which git ignores along with every `.otmr` file and every downloaded `.xcappdata` container. The bench warns when it is pointed at a folder inside the repository that git does not ignore.

Recordings never leave your devices. No code sends them to a server.

## Size

A sample is 44 bytes: the timestamp as a 64-bit float and nine 32-bit floats. At 50 Hz that is 7.9 MB an hour, and the labels add a few kilobytes. A 75-minute workout is about 10 MB, so the Watch's 256 MB holds about 32 hours, some 25 workouts, before the oldest go. The iPhone's 1 GB holds about 100.

## File format

A recording is the eight bytes `OTMR 01 0A 00 00` followed by records, and it only ever grows. Each record is, in little-endian order: one byte for the kind, the payload's length as a `UInt32`, the payload, and a CRC-32 of all three.

- Kind 1 is one JSON object: the header, a tap, an activity update. Each has `type`, `t` (seconds since the Watch booted, the samples' clock), `wall` (Unix time) and `s` (the newest sample's own timestamp when it was written).
- Kind 2 is a batch of samples, a second at a time.

A reader stops at the first record that is cut short or fails its checksum, so a crash can cost the last record and nothing before it. If a write fails part-way, the Watch stops writing that recording, so nothing lands behind the half record. A reader skips kinds it doesn't know. The format lives in `ios/App/Shared/MotionRecording.swift`, which the Watch, the iPhone and the bench all compile. Binary was chosen over JSON or CSV for size and for exact timestamps; the labels stay JSON so a new one needs no format change.

The floats are narrower than Core Motion's doubles. The Watch counts every value that did not fit exactly and writes the count at the end of the recording, so the bench can say whether a replay saw the same numbers the Watch did.

## One motion manager

Core Motion asks for one `CMMotionManager` per app. In the public build the rep counter and the Free lifting listener each have their own. In the personal build the recorder owns the only one. It runs at 50 Hz for as long as a lifting workout is open or a reader is listening, and it gives the rep counter and the Free lifting listener every other sample, the 25 Hz they are tuned for. Nothing is handed over between readers, so there is never a second manager running and never a moment in a workout with none. The detectors are not changed.

The recorder also writes down which samples each reader was given, so the bench can replay a set on exactly those.

## Deleting recordings

- **Watch and iPhone together:** on the Watch's first screen open **Motion recorder**, then **Delete recordings**. That deletes every finished recording on the Watch, cancels any still on their way, and tells the iPhone app to delete the ones it holds from before that moment. The recording of a workout still in progress is kept until that workout ends. The iPhone acts on the request the next time the two can talk, so open the iPhone app once to be sure.
- **iPhone only:** there is no button on the iPhone. Use the Watch as above, or delete the iPhone app.
- **Mac:** delete `motion-recordings/`.
- Deleting the app from a device deletes that device's recordings.
- **Delete my account** in the app does not delete recordings, on either device. If a lifting workout is open on the Watch when the account is erased, the erase ends it, and its recording is closed and handed to the iPhone like any other. A recording holds the sets you logged and each lift's saved calibration, so delete the recordings yourself, as above.

Delete the recordings before you put the public build back on a device. The public build contains none of this code, so it neither reads those files nor removes them.

## What keeps it out of the public app

All of the recorder is inside `#if MOTION_RECORDER && DEBUG`. `MOTION_RECORDER` is set in two places only: the `PersonalDebug` configuration of the App target and of the WatchApp target. A file that is entirely recorder code refuses to compile if the condition is ever set without `DEBUG`. `src/__tests__/motionRecorderBuildModes.test.js` fails if the condition appears in any other configuration, in any xcconfig, scheme, workflow or build script, or if any Swift line names the recorder outside the condition. Archiving either personal scheme builds the public Release configuration.
