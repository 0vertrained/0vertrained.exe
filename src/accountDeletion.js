import { appApiFetch } from "./appApi";
import { supabase } from "./supabaseClient";
import { clearCache } from "./appDataCache";
import { clearPendingSaves } from "./pendingSavesStore";
import { clearWorkoutFunnel } from "./workoutFunnel";
import { clearRecoveryDashboardCache } from "./recoveryDashboardSessionCache";
import { clearWearableSnapshot } from "./wearableSnapshotCache";
import { getAlertHistoryKey } from "./oura/alerts";
import { clearSetupDraft } from "./onboardingDraft";
import { eraseDeviceHealth } from "./health/deviceHealthStorage";
import { nativePlugin } from "./native";
import { hasProgressPhotos, listPhotos, removePhoto } from "./photos/progressPhotos";
import { eraseClimbLibrary } from "./climb/library";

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
    for (const prefix of ["ovt_coach_history_", "ovt_exercise_notes_v2:", "ovt_superset_pairs_v2:", "ovt-whoop-morning-v1-", "ovt-local-reminders:", "ovt-morning-plan:", "ovt-oura-bedtime:", "ovt-local-reminders-set:"]) {
      localStorage.removeItem(prefix + owner);
    }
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
