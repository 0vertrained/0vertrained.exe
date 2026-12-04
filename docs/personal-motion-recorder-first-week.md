# Motion recorder: the first week

A short guide for the one person who uses the [personal motion recorder](personal-motion-recorder.md). It records your wrist during lifting workouts so the rep counter and the Free lifting detector can be measured on your own sets.

## 1. Build both apps

You need the personal build on both devices: the Watch records, and the iPhone receives.

1. Open `ios/App/App.xcodeproj`.
2. Select **App Personal**, choose your iPhone and press **Run**. This is the same build as [Personal WHOOP 4.0 sync](../ios/README.md#personal-whoop-40-sync).
3. Select **WatchApp Personal**, choose your Watch and press **Run**.
4. On the Watch's first screen, scroll to the bottom. A **Motion recorder** row means the recorder is in this build. It appears once the iPhone app has sent the Watch your week. The plain **WatchApp** and **App** schemes build the public app, which has no such row and records nothing.

The first time a lifting workout starts, the Watch may ask for Motion & Fitness access if you have not already allowed it for Free lifting. Allow it. Without it the walking signal is not recorded, and the Watch may give the recorder no samples at all.

## 2. Train as usual

Do a normal training week. Start workouts, log sets and use the rep counter exactly as you always do. Every lifting workout is recorded from start to end, and nothing asks for extra taps.

Three things make the recordings more useful:

- Use the rep counter on every lift that offers it, and correct the count before you confirm it. The confirmed count is what the detector is measured against.
- Log each set when you finish it, before you start the next. When you can't, as in a superset, log the sets straight after one another, less than 20 seconds apart, in the order you did them. The bench gives sets logged that closely their movements in the order you logged them. Sets logged later and more slowly than that are compared with the wrong movements.
- For two arm lifts, such as a dumbbell curl and a lateral raise, do one strict set and one deliberately swung set, both with the rep counter. Note by hand the time of day of each, the lift, which was strict and which was swung, and the reps you really did. The recorder has no label for form, so these notes are the only record of it.

Recording may use more battery than a normal workout. Each recording notes the battery level at the start and the end, and the bench reports the drop.

## 3. Get the recordings to the Mac

1. When a workout ends, the Watch hands its recording to the iPhone by itself. Keep the iPhone nearby and open the iPhone app once. A recording of an hour is about 8 MB and can take a while to cross.
2. On the Watch, **Motion recorder** shows how many recordings are still on the Watch. It goes back to 0 once the iPhone has them. If some stay, tap **Send to iPhone**. During a workout the same screen says whether it is being recorded. **Not recording this workout.** means the recording could not start or a write failed, and the line under it says why.
3. Connect the iPhone to the Mac. In Xcode choose **Window → Devices and Simulators**, select the iPhone, select **0VERTRAINED** under Installed Apps, open the **⋯** menu below the list and choose **Download Container…**.
4. Save it inside `motion-recordings/` at the top of this repository. Git ignores that folder. Don't save recordings anywhere else in the repository.

The container holds everything the iPhone app stores, not only the recordings. To copy the recordings alone, use the command line instead, with your iPhone's name and the app's bundle identifier (the `APP_BUNDLE_ID` build setting):

```sh
xcrun devicectl device copy from --device "<iPhone name>" \
  --domain-type appDataContainer --domain-identifier <APP_BUNDLE_ID> \
  --source "Library/Application Support/MotionRecordings" --destination motion-recordings
```

If the iPhone never receives them, try downloading the Watch app's container the same way, with the Watch selected in Devices and Simulators.

## 4. Run the bench

```sh
npm run bench:motion
```

It reads every recording under `motion-recordings/`, however deep, and prints a report. To read another folder: `npm run bench:motion -- /path/to/folder`. It needs the Xcode command-line tools and nothing else, and it sends nothing anywhere.

The report has three parts:

- **Workouts:** each recording's start, length, missing samples, battery use, and whether the taps and the samples agree on the time. A recording that is one part of a workout the app restarted in, or that has no end label, is marked. Under each workout come its own false proposals, missed sets, sets that could not be attributed and sets that were missed or logged late, and one line for each rep counter set: the time you tapped Start, the lift, the count you confirmed, the count the Watch showed, the replayed count, and whether a tempo summary would have appeared. Times are in the Mac's time zone.
- **Rep counter:** each confirmed set replayed through the rep detector, by lift: how many sets, how many exact, how many within one rep, how often a tempo summary would have appeared, and the spread of the errors.
- **Free-lift detector:** the Free lifting detector run over every whole workout: the sets it would have proposed, how many match a set you logged, how far off the reps were, the proposals that match nothing, the sets it missed and the sets it could not attribute, split by lifts with and without their own rep counter. It also counts what happened on the Watch during Free lifting: sets offered, confirmed and discarded, and sets you logged by hand with no offer.

Compare your strict and swung sets by finding their lines in the first part: look under the workout for the lift at the time you noted. The second part adds every set of a lift together, so it cannot tell the two apart.

The report states the rules that decide which proposal a logged set is compared with, and they are assumptions:

- A set gets the latest proposal whose movement ended in the two minutes before you logged it, or up to two seconds after, and none from before the set before it was logged.
- A set logged less than 20 seconds after the one before belongs to the same run, however long the chain grows. A run's sets get proposals in the order you logged them, so a superset logged afterwards still lines up. Inside a run a spare proposal can stand in for a set the detector missed.
- When a run has fewer proposals than sets and more than one way to pair them, the bench cannot tell which set was missed. It pairs none of them and counts the run as **Not attributed**, in neither the matched nor the missed column.
- A set logged 20 seconds or more after the one before is taken to have been done between the two logs. The report counts the sets logged 20 to 60 seconds after the one before with no proposal in between, because each was either missed or logged late, and the bench cannot tell which.
- A Free lifting set you confirm from an offer counts from the moment the Watch offered it. The report counts the confirmed offers that waited while the replay proposed another set, because one of those may have been confirmed for the later set.
- Each recording is read alone. When the app restarted in the middle of a workout, a set done in one part and logged in the next shows as a false proposal and a missed set.

If you log sets late in a different order from the one you did them in, or more than 20 seconds apart, their numbers in the third part will be wrong.

## 5. Delete the recordings

- On the Watch, open **Motion recorder → Delete recordings**. That clears the Watch and tells the iPhone app to clear its copies, and to keep none from before that moment that reach it later. Open the iPhone app once afterwards so it receives the request. A workout that is open at the time keeps its recording; delete again after it ends.
- On the Mac, delete `motion-recordings/`.
- Before you go back to the public build on either device, delete the recordings first. The public build cannot see or remove them. Deleting the app from a device also removes them.
- **Delete my account** in the app does not remove recordings. Delete them as above.
