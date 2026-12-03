import { DEFAULT_PROGRAM } from "./constants";
import { entryBackupError, restoreEntryBackup } from "./entryBackup";
import {
  MAX_WAITING_SENDS, mergeEntryDay, noteSaveAttempt, onServerCopy, rememberSavedDay, rememberServerDays, sameValue, serverCopy,
  serverDayRecords, settleSaveAttempts, waitingSends,
} from "./entrySync";
import { notePendingBase } from "./pendingSavesStore";
import { supabase } from "./supabaseClient";
import { DEFAULT_COACH_PREFERENCES, normalizeCoachPreferences } from "./coachMemory";

// User ID cache
// getUser() is called on every save (every 700ms of typing). The user ID never
// changes mid-session, so we resolve it once and reuse it. On sign-out the cache
// is cleared by clearCachedUserId() so the next login gets a fresh ID.
let _cachedUserId = null;

let authRevision = 0;
export function setCachedUserId(id) {
  if (id !== _cachedUserId) authRevision++;
  _cachedUserId = id;
}
export function clearCachedUserId() { authRevision++; _cachedUserId = null; }

export function backupSession(owner) {
  const revision = authRevision;
  return () => Boolean(owner) && _cachedUserId === owner && revision === authRevision;
}

async function getUserId() {
  if (_cachedUserId) return _cachedUserId;
  const revision = authRevision;
  const { data } = await supabase.auth.getUser();
  const id = data.user?.id ?? null;
  if (authRevision !== revision) return _cachedUserId === id ? id : null;
  if (id) setCachedUserId(id);
  return id;
}

// Entries

// Load ALL of the current user's entries, returned as a map keyed by date.
// Paginates in batches of 1000 to avoid Supabase's default row limit.
// Kept for import/export paths; the boot path now uses
// loadRecentEntries + loadOlderEntries so the blocking transfer stops growing
// with account age.
export async function loadAllEntries() {
  return (await loadAllEntriesChecked()).entries;
}

// Same pages, plus whether they all arrived, so an export can say
// when the server couldn't be reached instead of handing over a short file.
export async function loadAllEntriesChecked(owner) {
  const PAGE = 1000;
  const map = {};
  let from = 0;
  while (true) {
    let query = supabase.from("entries").select("entry_date, payload");
    if (owner) query = query.eq("user_id", owner);
    const { data, error } = await query.order("entry_date", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) { console.error("Load failed:", error); return { entries: map, complete: false }; }
    for (const row of data) map[row.entry_date] = row.payload;
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return { entries: map, complete: true };
}

// PostgREST's "no row" answer to .single(). A real answer, not a
// failed read: no program row is a new account; no profile row is a signup
// that never finished (see loadSettingsChecked).
const isNoRow = (error) => error?.code === "PGRST116";

// The boot window. YYYY-MM-DD cutoff for "recent", local-date based so
// the window matches what the user sees as "the last N days".
export function entriesWindowCutoff(days = 180) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Blocking boot load: only the recent window. One indexed range query
// for any realistic account (window row count ≪ page size). Same map shape as
// loadAllEntries, so every consumer is untouched. Pass `track` to learn each
// row's version (track.versions, date → updated_at) and whether every page
// arrived (track.complete).
export async function loadRecentEntries(days = 180, track) {
  const PAGE = 1000;
  const cutoff = entriesWindowCutoff(days);
  const map = {};
  const versions = {};
  if (track) Object.assign(track, { versions, complete: false });
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("entries")
      .select("entry_date, payload, updated_at")
      .gte("entry_date", cutoff)
      .order("entry_date", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) { console.error("Recent entries load failed:", error); return map; }
    for (const row of data) {
      map[row.entry_date] = row.payload;
      versions[row.entry_date] = row.updated_at;
    }
    if (data.length < PAGE) break;
    from += PAGE;
  }
  if (track) track.complete = true;
  return map;
}

// Deferred history hydrate: pages everything BEFORE the cutoff, newest
// first, invoking onBatch(chunkMap, versions) per page so the caller can merge
// progressively. Background-safe: errors log and stop (the recent window is
// already on screen; history arriving late is acceptable, history breaking
// boot is not). Returns the number of rows hydrated.
export async function loadOlderEntries(beforeDate, onBatch, onComplete) {
  const PAGE = 500;
  let from = 0;
  let total = 0;
  while (true) {
    const { data, error } = await supabase
      .from("entries")
      .select("entry_date, payload, updated_at")
      .lt("entry_date", beforeDate)
      .order("entry_date", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) { console.error("History hydrate failed:", error); return total; }
    if (data.length) {
      const chunk = {};
      const versions = {};
      for (const row of data) {
        chunk[row.entry_date] = row.payload;
        versions[row.entry_date] = row.updated_at;
      }
      total += data.length;
      try { await onBatch(chunk, versions); } catch { return total; }
    }
    if (data.length < PAGE) break;
    from += PAGE;
  }
  onComplete?.();
  return total;
}

// A backdated addition may reach a day before background history has loaded.
// A successful empty read is safe to create; an unavailable day must be retried.
export async function loadEntryForLog(owner, dateKey) {
  const { data, error } = await supabase.from("entries").select("payload, updated_at")
    .eq("user_id", owner).eq("entry_date", dateKey).maybeSingle();
  if (error) throw Error("Couldn’t check that date for existing workouts. Try again when connected.");
  const payload = data?.payload ?? null;
  // The logged day is built on this copy, unless history already showed one.
  if (!serverCopy(owner, dateKey)) rememberServerDays(owner, { [dateKey]: payload }, { [dateKey]: data?.updated_at ?? null });
  return payload;
}

// The days another device is most likely to have changed since this one
// loaded them. Rows are { entry_date, payload, updated_at }.
export async function loadRecentEntryRows(owner, days = 14) {
  if (!owner || await getUserId() !== owner) return { error: "Account changed before reading." };
  const { data, error } = await supabase.from("entries").select("entry_date, payload, updated_at")
    .eq("user_id", owner).gte("entry_date", entriesWindowCutoff(days));
  if (error) return { error: error.message || "Entries read failed" };
  return { rows: Array.isArray(data) ? data : [] };
}

// Guard: reject entries over 100KB — a legitimate day's log is well under 10KB.
// This prevents a runaway state mutation from bloating the database.
function oversizedEntry(entryDate, payload) {
  const payloadSize = JSON.stringify(payload).length;
  if (payloadSize <= 100_000) return null;
  console.error(`saveEntry: payload too large (${payloadSize} bytes) for ${entryDate}`);
  return { error: "Entry too large to save. Check for unexpected data." };
}

async function upsertEntry(userId, entryDate, payload) {
  const { error } = await supabase.from("entries").upsert(
    { user_id: userId, entry_date: entryDate, payload },
    { onConflict: "user_id,entry_date" }
  );
  if (error) { console.error("Save failed:", error); return { error: error.message }; }
  return { ok: true };
}

// Until migration_v42 is installed, a save replaces the whole day. Without it
// there's neither ovt_save_entry (with this signature) nor the
// entry_save_receipts table.
let versionedSaves = true;
const missingFunction = error => error?.code === "PGRST202" || error?.code === "42883";
const missingTable = error => error?.code === "PGRST205" || error?.code === "42P01";

// An id for one send of a day, unique across devices. A retry of the same
// send keeps its id (entrySync.noteSaveAttempt).
let sends = 0;
const sendId = () => `${Date.now().toString(36)}-${(++sends).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// Save a single day's entry. Uses cached user ID — no auth round-trip per save.
// The save names the server version this device's day was built on. If
// another device saved the day since, both sets of changes are merged and the
// save tries once more; a day that keeps changing is left to the queue's retry.
// Answers { ok: true, payload } when the saved day took in another device's
// changes, so the caller can show them.
//
// A send whose answer never came (the connection dropped, the app closed) may
// still have been saved. Each send has an id, an idempotency key: the server
// writes a receipt for it with the save and never saves the same id twice.
// The send is noted with the day's copy and kept with the waiting edit
// (pendingSavesStore) until an answer about the day comes; retries of it keep
// its id. Each request names the sends still waiting, and the answer says
// which of them were saved (a read of the receipts does the same). A saved one
// is what this device's day is now built on. Of the others, one sent over an
// earlier version than the answer's never will be saved; one sent over that
// version may still be on its way to the server, so it keeps waiting and the
// next send names it. So a change is never merged in a second time: water
// would count twice and a food taken off after the send would come back. The
// receipts are read after the day, so an answer can list a send saved just
// after its day was read: that day is never merged, or the send's changes
// would look taken off.
//
// The save queue is the only caller. It calls settleServerDay once it has
// carried the day's waiting edit onto the saved copy.
export async function saveEntry(entryDate, payload, expectedOwner) {
  const userId = await getUserId();
  if (!userId) return { error: "Not authenticated." };

  if (expectedOwner && expectedOwner !== userId) return { error: "Account changed before saving." };

  const oversized = oversizedEntry(entryDate, payload);
  if (oversized) return oversized;

  let copy = serverCopy(userId, entryDate);
  // This device's day on the copy it was built on. With no known copy to
  // compare against, this device's day wins as before.
  let local = onServerCopy(copy, payload);
  const saved = day => sameValue(day, payload) ? { ok: true } : { ok: true, payload: day };
  const done = (day, version) => {
    rememberSavedDay(userId, entryDate, day, version, payload);
    return saved(day);
  };
  // The copy and its waiting sends, kept beside the journaled day.
  const keep = () => notePendingBase(userId, entryDate, serverDayRecords(userId, [entryDate])[entryDate]);
  // Without versions a save replaces the day. It still remembers the content
  // it wrote, so the next read merges another device's changes against it.
  const replace = async day => {
    // No send of this day can have been saved without ovt_save_entry.
    settleSaveAttempts(userId, entryDate, [], null);
    const result = await upsertEntry(userId, entryDate, day);
    return result.ok ? done(day, undefined) : result;
  };
  if (!versionedSaves) return replace(local);

  let expected = copy?.version;
  // Whether the server's day last reported was read before a send it saved.
  let behind = false;
  // The server's day now, and which of this device's waiting sends it saved.
  // Built on the saved one, if any; otherwise another device's changes to
  // merge with.
  const meet = (server, version, savedIds) => {
    expected = version;
    const sent = settleSaveAttempts(userId, entryDate, savedIds, server, version);
    // That send was saved: this day is built on it. The server's day is
    // still that send's, or another device saved over it since. Sends that
    // may still be saved stay with the copy.
    if (sent) {
      const waiting = serverCopy(userId, entryDate)?.attempts;
      rememberSavedDay(userId, entryDate, sent.saving, sent.exact ? version : undefined, sent.local, waiting);
    }
    copy = serverCopy(userId, entryDate);
    keep();
    local = onServerCopy(copy, payload);
    // Or the day was read before that send was saved (its receipt read
    // after): it lacks that send's changes, so it isn't merged, or they'd
    // look taken off. This day goes over the version read, where it can't
    // be saved any more, and the answer has the server's day now.
    behind = Boolean(sent?.behind);
    if (sent?.exact || behind) return local;
    return copy && server ? mergeEntryDay(copy.payload, local, server) : local;
  };
  let saving = local;
  // The server already has the day to save, and no earlier send of it can
  // still be saved over it (else this one goes out, so that one can't be).
  const alreadySaved = day => !behind && Boolean(day) && sameValue(saving, day) && !waitingSends(serverCopy(userId, entryDate)).length;
  const waiting = waitingSends(copy);
  if (expected === undefined || waiting.length >= MAX_WAITING_SENDS) {
    // Only the content this day was built on is known, or nothing, or too
    // many sends wait for an answer: read the current version, and which of
    // those sends were saved, before sending anything new.
    const readRow = () => supabase.from("entries").select("payload, updated_at").eq("user_id", userId).eq("entry_date", entryDate).maybeSingle();
    const readReceipts = () => {
      const receipts = supabase.from("entry_save_receipts").select("save_id").eq("user_id", userId).eq("entry_date", entryDate);
      return waiting.length ? receipts.in("save_id", waiting) : receipts.limit(0);
    };
    // The receipts are read after the row, as ovt_save_entry reads them. A
    // send's receipt is written in the transaction that saves it, so they
    // list every send the row holds; one they don't list was never saved, or
    // was saved after the row was read, over the version read, and keeps
    // waiting. One saved between the two reads is listed though the row
    // doesn't hold it (meet). Sent at the same time, the receipts read could
    // run first and miss a send the row holds, which would then be taken for
    // one never saved. With no send waiting, it only finds whether the table
    // is there.
    const [row, receipted] = waiting.length
      ? [await readRow(), await readReceipts()]
      : await Promise.all([readRow(), readReceipts()]);
    if (missingTable(receipted.error)) {
      versionedSaves = false;
      return replace(local);
    }
    const error = row.error || receipted.error;
    if (error) { console.error("Save failed:", error); return { error: error.message }; }
    const { data } = row;
    saving = meet(data?.payload ?? null, data?.updated_at ?? null, (receipted.data || []).map(receipt => receipt.save_id));
    if (alreadySaved(data?.payload)) return done(data.payload, data.updated_at);
  } else if (!copy.attempts && sameValue(local, copy.payload)) {
    // The copy already holds this day: nothing to write. (After a send whose
    // answer never came, the server may hold that send instead.)
    return done(copy.payload, copy.version);
  }
  for (let round = 0; round < 2; round++) {
    const tooLarge = saving !== payload && oversizedEntry(entryDate, saving);
    if (tooLarge) return tooLarge;
    const id = noteSaveAttempt(userId, entryDate, { expected, local: payload, saving }, sendId)?.id ?? sendId();
    keep();
    const { data, error } = await supabase.rpc("ovt_save_entry", {
      p_owner: userId, p_entry_date: entryDate, p_payload: saving, p_expected_updated_at: expected, p_save: id,
      p_pending: waitingSends(serverCopy(userId, entryDate)).filter(other => other !== id),
    });
    if (missingFunction(error) || missingTable(error)) {
      versionedSaves = false;
      return replace(saving);
    }
    if (error) { console.error("Save failed:", error); return { error: error.message }; }
    if (data?.saved) return done(saving, data.updated_at);
    if (!data?.conflict) return { error: "The save couldn’t be confirmed." };
    // Not saved: another device saved this day first, or an earlier send of
    // this one did (or this very send, when it was a retry). Keep both and try
    // against its version.
    saving = meet(data.payload ?? null, data.updated_at ?? null, data.saved_ids);
    if (alreadySaved(data.payload)) return done(data.payload, data.updated_at);
  }
  return { error: "This day changed on another device. Trying again." };
}
// Bulk replace — used by JSON import. Validates shape before writing.
export async function importEntries(dataMap, expectedOwner) {
  const invalid = entryBackupError(dataMap);
  if (invalid) return { error: invalid };
  const userId = await getUserId();
  if (!userId || (expectedOwner && userId !== expectedOwner)) return { error: "Sign in again before importing." };

  const rows = Object.entries(restoreEntryBackup(dataMap)).map(([entry_date, payload]) => ({
    user_id: userId, entry_date, payload,
  }));
  const { error } = await supabase.from("entries").upsert(rows, { onConflict: "user_id,entry_date" });
  if (error) return { error: error.message };
  return { ok: true, count: rows.length };
}

// A failure rolls back the entries, program and preferences together.
// A backup whose program couldn't be read (program: null) keeps the
// account's current program and restores the rest.
export async function restoreTrainingBackup(backup, expectedOwner) {
  if (backup.legacy) return importEntries(backup.entries, expectedOwner);
  if (!expectedOwner || await getUserId() !== expectedOwner) return { error: "Sign in again before restoring." };
  let weeklyProgram = backup.program;
  if (!weeklyProgram) {
    const current = await loadProgramChecked();
    if (current.error) return { error: "Restore could not be confirmed. Keep this backup and retry when connected." };
    weeklyProgram = current.program ?? DEFAULT_PROGRAM;
  }
  const { error } = await supabase.rpc("restore_training_backup_v1", {
    expected_owner: expectedOwner, days: backup.entries, weekly_program: weeklyProgram, preferences: backup.preferences,
  });
  if (error?.code === "PGRST202") return { error: "Full restores are unavailable until the server update is installed. Your backup is safe to retry." };
  return error ? { error: "Restore could not be confirmed. Keep this backup and retry when connected." } : { ok: true };
}

// Program

export async function loadProgram() {
  return (await loadProgramChecked()).program;
}

// LoadProgram() answers null both for "no program saved yet" and for
// "couldn't reach the server", and the app shows DEFAULT_PROGRAM for null. At
// boot that swapped an athlete's program for the default one whenever the app
// opened offline. This keeps the two apart: error is set only for a failed read.
export async function loadProgramChecked() {
  const userId = await getUserId();
  if (!userId) return { program: null, error: "Not authenticated." };
  const { data, error } = await supabase
    .from("program")
    .select("payload")
    .eq("user_id", userId)
    .single();
  if (error) return isNoRow(error) ? { program: null, error: null } : { program: null, error: error.message || "Program read failed" };
  return { program: data?.payload ?? null, error: null };
}

export async function saveProgram(programPayload) {
  const userId = await getUserId();
  if (!userId) return { error: "Not authenticated." };
  const { error } = await supabase.from("program").upsert(
    { user_id: userId, payload: programPayload },
    { onConflict: "user_id" }
  );
  if (error) return { error: error.message };
  return { ok: true };
}

// Settings

export const DEFAULT_SETTINGS = {
  goals: {
    calories: 3600,
    protein: 200,
    carbs: 400,
    fats: 100,
    water: 128,
  },
  supplements: [
    "Creatine", "Whey", "Pre-WO", "Multivitamin",
    "Fish Oil", "Vitamin D", "Magnesium", "BCAAs", "Caffeine", "Electrolytes"
  ],
  dietaryRestrictions: [],
  theme: "system",
  trainingCues: { haptics: true, restAudio: false },
  onboarded: false,
  // First-run setup summary. Null fields until onboarding completes; the
  // app treats a missing/empty setup as "manual, not yet configured" — never
  // as an error, so older profiles keep working untouched.
  setup: {
    goal: null,
    dataMode: null,
    macroPreset: null,
    completedAt: null,
  },
  // Program Builder preferences. Null/empty until the athlete generates a
  // plan; a missing key is treated as "never used the builder" — never an error,
  // so older profiles keep working untouched.
  programBuilder: {
    goal: null,
    trainingDaysPerWeek: null,
    restDays: [],
    longRunDay: null,
    equipment: null,
    experience: null,
    sessionLength: null,
    cardioPreference: null,
    includeIntervals: null,
    varietyMode: "balanced",
    lastGeneratedAt: null,
  },
  // Coach Memory preferences. Disabled by default — the coach behaves
  // exactly as before until the athlete opts in. Suggest-only; never edits
  // programs or scores. See src/coachMemory.js for the normalization contract.
  coachPreferences: { ...DEFAULT_COACH_PREFERENCES },
};

export async function loadSettings() {
  return (await loadSettingsChecked()).settings;
}

// LoadSettings() answers DEFAULT_SETTINGS when the read fails, which
// looks exactly like a brand-new account (onboarded: false). At boot that put
// the setup wizard in front of an existing athlete who opened the app offline,
// and the next settings save could write the defaults over their profile.
// Same answer here, plus `error` when the read failed and `missing` when the
// account has no profile row at all (a signup whose profile insert failed
// and couldn't be healed — nothing can be saved for it until it exists).
export async function loadSettingsChecked() {
  const userId = await getUserId();
  if (!userId) return { settings: { ...DEFAULT_SETTINGS, username: null }, error: "Not authenticated.", missing: false };
  const { data, error } = await supabase
    .from("profiles")
    .select("settings, username")
    .eq("id", userId)
    .single();
  if (error) {
    const missing = isNoRow(error);
    return { settings: { ...DEFAULT_SETTINGS, username: null }, error: missing ? null : (error.message || "Settings read failed"), missing };
  }
  return { settings: normalizeStoredSettings(data), error: null, missing: false };
}

function normalizeStoredSettings(data) {
  const s = data?.settings || {};
  return {
    // Spread first so any stored field the app relies on (ouraConnected,
    // hrvSource, future keys) survives; normalized fields below then win.
    ...s,
    goals: { ...DEFAULT_SETTINGS.goals, ...(s.goals || {}) },
    supplements: s.supplements || DEFAULT_SETTINGS.supplements,
    dietaryRestrictions: s.dietaryRestrictions || DEFAULT_SETTINGS.dietaryRestrictions,
    theme: (function(th) {
      if (th === "minimal" || th === "instrumentLight") return "whitepaperLight";
      if (th === "instrument") return "whitepaperDark";
      if (th === "whitepaperLight" || th === "whitepaperDark" || th === "terminal" || th === "system") return th;
      // No saved choice: follow the phone's appearance, as the sign-in
      // screens do, rather than switching a dark phone to light at signup.
      return "system";
    })(s.theme),
    onboarded: s.onboarded === true || s.onboarded === "true",
    trainingCues: { ...DEFAULT_SETTINGS.trainingCues, ...(s.trainingCues || {}) },
    // Merge setup over defaults so older profiles (no setup key) still load.
    setup: { ...DEFAULT_SETTINGS.setup, ...(s.setup || {}) },
    // Merge programBuilder over defaults so older profiles (no key) still load.
    programBuilder: { ...DEFAULT_SETTINGS.programBuilder, ...(s.programBuilder || {}) },
    // Normalize coachPreferences so unknown enum values snap to defaults and a
    // older profile (no key) loads as disabled. Never trusts raw stored blob.
    coachPreferences: normalizeCoachPreferences(s.coachPreferences),
    username: data?.username || null,
  };
}

export async function saveSettings(settings) {
  const userId = await getUserId();
  if (!userId) return { error: "Not authenticated." };
  const { error } = await supabase.from("profiles").update({ settings }).eq("id", userId);
  if (error) { console.error("saveSettings failed:", error); return { error: error.message }; }
  return { ok: true };
}

// Patch a single key in the settings JSONB column without overwriting the rest.
export async function patchSetting(key, value) {
  const userId = await getUserId();
  if (!userId) return;
  const { data: current } = await supabase
    .from("profiles").select("settings").eq("id", userId).single();
  const merged = { ...(current?.settings || {}), [key]: value };
  await supabase.from("profiles").update({ settings: merged }).eq("id", userId);
}

// Merge a few keys into the stored settings, server-side, and report
// the result. Integrations uses it to save a confirmed connection flag. Unlike
// patchSetting() above, a failed read aborts: writing the patch over an empty
// object would wipe the profile. Merging into the server's copy (rather than
// saving this device's whole settings object) also means a device holding
// stale or default settings can't overwrite the real ones.
export async function patchSettings(patch) {
  const userId = await getUserId();
  if (!userId) return { error: "Not authenticated." };
  const { data, error } = await supabase.from("profiles").select("settings").eq("id", userId).single();
  if (error || !data) return { error: error?.message || "Settings read failed" };
  const merged = { ...(data.settings || {}), ...patch };
  const { error: writeError } = await supabase.from("profiles").update({ settings: merged }).eq("id", userId);
  if (writeError) return { error: writeError.message };
  return { ok: true };
}
