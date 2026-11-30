#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

sources=ios/App/App
tests=ios/Tests
for parser in HeartRateMeasurement WhoopLiveProtocol; do
  swiftc -D DEBUG -D PERSONAL_WHOOP_SYNC "$sources/$parser.swift" "$tests/${parser}Tests.swift" -o "$out/$parser"
  "$out/$parser"
done
swiftc -D DEBUG -D PERSONAL_WHOOP_SYNC "$sources/WhoopLiveProtocol.swift" "$sources/WhoopPairing.swift" \
  "$tests/WhoopPairingTests.swift" -o "$out/WhoopPairing"
"$out/WhoopPairing"

set -- "$sources/WhoopLiveProtocol.swift" "$sources/WhoopHistory.swift"
if [ "$(uname -s)" = Darwin ]; then
  set -- "$@" "$sources/WhoopHistoryStore.swift"
fi
swiftc -D DEBUG -D PERSONAL_WHOOP_SYNC "$@" "$tests/WhoopHistoryTests.swift" -o "$out/WhoopHistory"
"$out/WhoopHistory"

profile_test() {
  mode=$1
  shift
  swiftc "$@" "$sources/WhoopPairing.swift" "$tests/HeartRateBluetoothProfileTests.swift" -o "$out/profile"
  "$out/profile" "$mode"
}
profile_test public "$@"
profile_test public -D DEBUG "$@"
profile_test public -D PERSONAL_WHOOP_SYNC "$@"
profile_test personal -D PERSONAL_WHOOP_SYNC -D DEBUG "$@"
