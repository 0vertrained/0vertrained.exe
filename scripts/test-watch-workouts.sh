#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
private=ios/App/Shared/PrivateWorkoutStorage.swift
zones=ios/App/Shared/WorkoutZoneReplay.swift
if [ "$(uname -s)" = Darwin ]; then
    swiftc "$private" ios/Tests/NativePrivacyStorageTests.swift -o "$out/private-storage"
    "$out/private-storage"
fi
swiftc "$private" ios/App/Shared/FreeLiftQueue.swift ios/App/WatchApp/FreeLiftCatalog.swift "$zones" ios/App/Shared/RehearsalCourse.swift ios/App/WatchApp/Plan.swift ios/App/WatchApp/FreeLiftMotion.swift ios/App/WatchApp/FreeLiftSession.swift ios/App/WatchApp/LiftJournal.swift ios/App/App/WatchInbox.swift ios/Tests/WatchJournalTests.swift -o "$out/journal"
"$out/journal"
swiftc ios/App/Shared/FreeLiftQueue.swift ios/Tests/FreeLiftQueueTests.swift -o "$out/free-queue"
"$out/free-queue"
swiftc "$private" ios/App/WatchApp/FreeLiftMotion.swift ios/Tests/FreeLiftMotionTests.swift -o "$out/free-motion"
"$out/free-motion"
swiftc ios/App/WatchApp/MotionAccess.swift ios/Tests/MotionAccessTests.swift -o "$out/motion-access"
"$out/motion-access"
catalog=ios/App/WatchApp/RepExerciseCatalog.swift
swiftc "$catalog" ios/App/WatchApp/FreeLiftCatalog.swift ios/Tests/FreeLiftCatalogTests.swift -o "$out/free-catalog"
"$out/free-catalog" ios/App/WatchApp/FreeLiftCatalog.json
profile=ios/App/WatchApp/RepCalibration.swift
tempo=ios/App/WatchApp/RepTempo.swift
store=ios/App/WatchApp/RepCalibrationStore.swift
vertical=ios/App/WatchApp/VerticalRepTracker.swift
swiftc "$catalog" "$tempo" "$profile" "$vertical" ios/App/WatchApp/RepMotionDetector.swift ios/Tests/RepMotionTests.swift -o "$out/reps"
"$out/reps"
swiftc "$catalog" ios/Tests/RepExerciseCatalogTests.swift -o "$out/catalog"
"$out/catalog"
swiftc "$vertical" ios/Tests/VerticalRepTests.swift -o "$out/vertical"
"$out/vertical"
swiftc "$private" "$catalog" "$tempo" "$profile" "$store" ios/Tests/RepCalibrationStoreTests.swift -o "$out/calibration-store"
"$out/calibration-store"
if [ "$(uname -s)" = Darwin ]; then
    # The personal build's motion recordings (docs/personal-motion-recorder.md).
    # No app is built here: the two conditions are the ones PersonalDebug sets.
    recording=ios/App/Shared/MotionRecording.swift
    swiftc -D DEBUG -D MOTION_RECORDER "$recording" ios/Tests/MotionRecordingTests.swift -o "$out/motion-recording"
    "$out/motion-recording"
    # A build that sets the recorder's condition without DEBUG must not compile.
    if swiftc -typecheck -D MOTION_RECORDER "$recording" 2>/dev/null; then
        echo "MOTION_RECORDER compiled without DEBUG" >&2
        exit 1
    fi
    # The Watch's recorder and the iPhone's inbox themselves. A Mac build
    # cannot import Core Motion's Watch classes, WatchKit or the Watch link,
    # so those three imports come out and the fixture's stand-ins go in.
    for source in ios/App/WatchApp/MotionRecorder.swift ios/App/App/MotionRecordingInbox.swift; do
        sed -E '/^import (CoreMotion|WatchConnectivity|WatchKit)$/d' "$source" > "$out/$(basename "$source")"
    done
    swiftc -D DEBUG -D MOTION_RECORDER "$recording" "$private" ios/App/Shared/FreeLiftQueue.swift ios/App/WatchApp/FreeLiftCatalog.swift "$zones" ios/App/Shared/RehearsalCourse.swift ios/App/Shared/RunWorkout.swift ios/App/WatchApp/Plan.swift ios/App/WatchApp/FreeLiftMotion.swift ios/App/WatchApp/FreeLiftSession.swift ios/App/WatchApp/LiftJournal.swift "$catalog" "$tempo" "$profile" ios/App/WatchApp/MotionAccess.swift "$out/MotionRecorder.swift" "$out/MotionRecordingInbox.swift" ios/Tests/MotionRecorderTests.swift -o "$out/motion-recorder"
    "$out/motion-recorder"
    # The bench that replays recordings through the detectors, and its entry point.
    swiftc -D DEBUG -D MOTION_RECORDER "$recording" "$private" "$catalog" "$tempo" "$profile" "$vertical" ios/App/WatchApp/RepMotionDetector.swift ios/App/WatchApp/FreeLiftMotion.swift ios/Bench/MotionBench.swift ios/Tests/MotionBenchTests.swift -o "$out/motion-bench"
    "$out/motion-bench"
    swiftc -typecheck -D DEBUG -D MOTION_RECORDER "$recording" "$private" "$catalog" "$tempo" "$profile" "$vertical" ios/App/WatchApp/RepMotionDetector.swift ios/App/WatchApp/FreeLiftMotion.swift ios/Bench/MotionBench.swift ios/Bench/MotionBenchMain.swift
fi
swiftc "$private" "$catalog" "$tempo" "$profile" "$store" "$zones" ios/App/Shared/RehearsalCourse.swift ios/App/WatchApp/Plan.swift ios/App/WatchApp/GymSession.swift ios/Tests/WatchGymTests.swift -o "$out/gym"
"$out/gym"
swiftc "$zones" ios/App/Shared/RunWorkout.swift ios/Tests/WatchCardioTests.swift -o "$out/cardio"
"$out/cardio"
swiftc ios/App/Shared/LiftMirrorProtocol.swift ios/Tests/LiftMirrorTests.swift -o "$out/mirror"
"$out/mirror"

swiftc "$zones" ios/App/Shared/RehearsalCourse.swift ios/Tests/RehearsalCourseTests.swift -o "$out/rehearsal"
"$out/rehearsal"

swiftc ios/App/App/ClimbProtocol.swift ios/Tests/ClimbProtocolTests.swift -o "$out/climb-protocol"
"$out/climb-protocol"
if command -v node >/dev/null 2>&1; then
    node scripts/verify-incline-parity.mjs "$out/climb-protocol"
fi

swiftc ios/App/App/PhotosPlugin.swift ios/Tests/PhotoAlbumTests.swift -o "$out/photo-album"
"$out/photo-album"

swiftc ios/App/App/ClimbTreadmill.swift ios/Tests/ClimbDiscoveryTests.swift -o "$out/climb-discovery"
"$out/climb-discovery"
