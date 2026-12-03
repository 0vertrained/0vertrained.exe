import { appApiFetch } from "./appApi";
import { supabase } from "./supabaseClient";
import { clearCache } from "./appDataCache";
import { clearPendingSaves } from "./pendingSavesStore";
import { clearWorkoutFunnel } from "./workoutFunnel";
import { clearRecoveryDashboardCache } from "./recoveryDashboardSessionCache";
import { clearWearableSnapshot } from "./wearableSnapshotCache";
import { clearAlertHistory, getAlertHistoryKey } from "./oura/alerts";
import { clearSetupDraft } from "./onboardingDraft";
import { eraseDeviceHealth } from "./health/deviceHealthStorage";
import { nativePlugin } from "./native";
import { hasProgressPhotos, listPhotos, removePhoto } from "./photos/progressPhotos";
import { eraseClimbLibrary } from "./climb/library";
import { forgetProEntitlement } from "./billing/subscription";

const COACH_HISTORY_PREFIX = "ovt_coach_history_";
// What this device keeps for one athlete under its own key: the Coach
// conversation, lift notes and superset pairs, wearable and reminder
// settings, a race rehearsal's draft, map view and open attempt, and Race the
// Climb's distance units.
const OWNER_KEY_PREFIXES = [COACH_HISTORY_PREFIX, "ovt_exercise_notes_v2:", "ovt_superset_pairs_v2:", "ovt-whoop-morning-v1-",
  "ovt-local-reminders:", "ovt-morning-plan:", "ovt-oura-bedtime:", "ovt-local-reminders-set:",
  "0vt.courseDraft.v1.", "0vt.courseMapView.v1.", "0vt.rehearsal.current.v1.", "0vt.climb.units."];
// The device's theme names the account it came from (theme.jsx).
const DEVICE_THEME_KEY = "ovt-theme-v1";

function forgetDeviceThemeOf(owner) {
  try {
    if (JSON.parse(localStorage.getItem(DEVICE_THEME_KEY) || "null")?.owner === owner) localStorage.removeItem(DEVICE_THEME_KEY);
  } catch { /* An unreadable theme names no account. */ }
}

// Any sign-out removes what this device holds only as a copy of the account's
// server data: the cached history, Recovery's dashboard, the wearable
// snapshot and the alert history. Edits still waiting to upload stay (they
// sync at the next sign-in), and so does what exists only on this device:
// lift notes, superset pairs, reminder settings, WHOOP morning baselines, an
// unfinished setup, progress photos and climb data. Deleting the account
// removes those too (eraseOwnerData below).
export function clearSignedOutCaches(owner) {
  if (!owner) return;
  clearCache(owner);
  clearRecoveryDashboardCache(owner);
  clearWearableSnapshot(owner);
  clearAlertHistory(owner);
}

// Logging out also removes the Coach conversation, so it isn't left readable
// on a shared device. A session that ends on its own keeps it.
export function clearLoggedOutDevice(owner) {
  if (!owner) return;
  clearSignedOutCaches(owner);
  try { localStorage.removeItem(COACH_HISTORY_PREFIX + owner); } catch { /* Storage unavailable: nothing stored. */ }
}

export async function requestDeletion(owner, password, current) {
  const { data, error } = await supabase.auth.getSession();
  if (error || !current() || data?.session?.user?.id !== owner || !data.session.access_token) throw new Error("Your sign-in changed. Open your profile again.");
  let response;
  try {
    response = await appApiFetch("/api/account-delete", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + data.session.access_token },
      cache: "no-store", body: JSON.stringify({ expectedOwner: owner, password }),
    });
  } catch { throw new Error("Couldn’t confirm deletion. Check your connection and try again."); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.deleted !== true) throw new Error(result.error || "Couldn’t confirm deletion. Try again.");
}

const cleanupPrefix = "ovt-deleted-cleanup-v1:";
export function markDeletedForCleanup(owner) {
  try { localStorage.setItem(cleanupPrefix + owner, "1"); } catch { /* Attempt cleanup now regardless. */ }
}
export function retryDeletedDeviceCleanup() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(cleanupPrefix)) void cleanDeletedDevice(key.slice(cleanupPrefix.length));
    }
  } catch { /* A later startup can retry. */ }
}

// Every operation takes the erased identity explicitly, even when a different
// athlete has since signed in. Keep the marker when storage or an old bridge fails.
const inProgress = new Map();
export function cleanDeletedDevice(owner) {
  if (!owner) return Promise.resolve(false);
  if (!inProgress.has(owner)) {
    inProgress.set(owner, eraseOwnerData(owner).finally(() => inProgress.delete(owner)));
  }
  return inProgress.get(owner);
}
async function eraseOwnerData(owner) {
  try {
    clearCache(owner);
    clearPendingSaves(owner);
    clearWorkoutFunnel(owner);
    clearRecoveryDashboardCache(owner);
    clearWearableSnapshot(owner);
    localStorage.removeItem(getAlertHistoryKey(owner));
    clearSetupDraft(owner);
    eraseDeviceHealth(owner);
    for (const prefix of OWNER_KEY_PREFIXES) localStorage.removeItem(prefix + owner);
    forgetDeviceThemeOf(owner);
    forgetProEntitlement(owner);
    const jobs = [eraseClimbLibrary(owner)];
    if (hasProgressPhotos()) jobs.push((async () => {
      const { photos } = await listPhotos(owner);
      await Promise.all(photos.map(photo => removePhoto(owner, photo.id)));
    })());
    for (const name of ["OTWatch", "WhoopBluetooth", "OTSubscriptions"]) {
      const bridge = nativePlugin(name);
      if (bridge) jobs.push(Promise.resolve().then(() => bridge.eraseAccount({ owner })));
    }
    const results = await Promise.allSettled(jobs);
    if (results.some(result => result.status === "rejected")) return false;
    localStorage.removeItem(cleanupPrefix + owner);
    return true;
  } catch { return false; }
}
