#!/bin/sh
set -eu

# Runs inside the iPhone app target before signing. Build products stay out of
# the checkout so a personal Run cannot overwrite a public archive's assets.
: "${SRCROOT:?}" "${TARGET_BUILD_DIR:?}" "${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}" "${DERIVED_FILE_DIR:?}" "${CONFIGURATION:?}"
repo=$(cd "$SRCROOT/../.." && pwd)
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$resources/public"
if [ "$CONFIGURATION" = PersonalDebug ]; then
  cp "$repo/ios/personal-capacitor.config.json" "$resources/capacitor.config.json"
  /usr/bin/rsync -a --delete "$repo/native-shell/" "$resources/public/"
  exit 0
fi

# Finder-launched Xcode doesn't inherit the interactive shell's Node PATH.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
node_binary=${NODE_BINARY:-node}
if ! command -v "$node_binary" >/dev/null || [ ! -d "$repo/node_modules/vite" ]; then
  echo "error: The public iPhone build needs Node 22.12+ and the repository dependencies. Run npm ci in the checkout. For your personal phone select the App Personal scheme." >&2
  exit 1
fi

cd "$repo"
"$node_binary" scripts/build-ios-web.mjs "$DERIVED_FILE_DIR/0vertrained-ui"
cp "$repo/ios/App/App/capacitor.config.json" "$resources/capacitor.config.json"
/usr/bin/rsync -a --delete "$DERIVED_FILE_DIR/0vertrained-ui/" "$resources/public/"
