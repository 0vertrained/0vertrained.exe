// The version the iPhone app shows in Profile, Settings and support emails:
// Xcode's marketing version and build number, as the App Store and TestFlight
// show them ("1.0 (2)"). Xcode exports both build settings to the Run Script
// phase (scripts/bundle-ios-web.sh) that runs build-ios-web.mjs. A build run
// any other way falls back to package.json, which the web app always shows.
// The service worker's cache version is separate and stays package.json's.
const NUMBERED = /^\d+(\.\d+){0,2}$/;

export function iosDisplayVersion(env, fallback) {
  const marketing = String(env?.MARKETING_VERSION ?? "").trim();
  const build = String(env?.CURRENT_PROJECT_VERSION ?? "").trim();
  if (!NUMBERED.test(marketing)) return fallback;
  return NUMBERED.test(build) ? `${marketing} (${build})` : marketing;
}
