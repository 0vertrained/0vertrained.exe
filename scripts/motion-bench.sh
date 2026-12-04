#!/bin/sh
# Builds the replay bench with the Swift compiler on this Mac and runs it on a
# folder of wrist-motion recordings (docs/personal-motion-recorder.md).
# Usage: npm run bench:motion -- [folder]   (default: motion-recordings)
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
watch=$root/ios/App/WatchApp
# The recording format exists only under the personal build's two conditions.
# The bench is no part of any app, so setting them here reaches no build.
swiftc -O -D DEBUG -D MOTION_RECORDER "$root/ios/App/Shared/MotionRecording.swift" "$root/ios/App/Shared/PrivateWorkoutStorage.swift" \
    "$watch/RepExerciseCatalog.swift" "$watch/RepTempo.swift" "$watch/RepCalibration.swift" "$watch/VerticalRepTracker.swift" \
    "$watch/RepMotionDetector.swift" "$watch/FreeLiftMotion.swift" "$root/ios/Bench/MotionBench.swift" \
    "$root/ios/Bench/MotionBenchMain.swift" -o "$out/motion-bench"
"$out/motion-bench" "$@"
