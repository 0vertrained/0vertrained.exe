// src/App.jsx
// App shell only: auth/session, data load + cache, save paths,
// theme, header, nav, overlays, and modals. The four tabs live in their own
// files (TodayTab/ProgressTab/FuelTab/TrainTab). DemoPage is lazy: it isn't
// needed for first paint, so it loads on demand and stays out of the initial
// bundle.
import { setEntryPath as setPath } from "./entryPath";
import { recordClimb } from "./climb/ledger";
import { rehearsalAttempt } from "./rehearsal/attempts";
import { preserveRehearsal, validCourseDate } from "./rehearsal/course";
import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from "react";
import { ThemeProvider, useTheme, SYSTEM_THEME, deviceTheme, rememberDeviceTheme, forgetDeviceTheme } from "./theme";
import { DEFAULT_PROGRAM, defaultDay, getTodayKey, getDayName, presetProgram } from "./constants";
import { recoveryVerdictFromLoad } from "./sharedCall";
import { shiftDate } from "./coachWindows";
import { changeHybridRacePlan } from "./hybridRaceAlignment";
import { ProContext, useProSubscription } from "./billing/useProSubscription";
import { trainingProgramForAccess } from "./billing/subscription";
import { liveTrainingWeek, snapshotOnTrainingWrite } from "./customTrainingDay";
import { detectDayZero, isOnboarded } from "./dayZero";
import { hasActualWorkout, withWorkoutReceipt } from "./workoutActivation";
import { markWorkoutFunnel, flushWorkoutFunnel } from "./workoutFunnel";
import { NextSessionPreview } from "./firstWorkout/NextSessionPreview";
import { completePreviews, nextSessionPreview, recordPreview, wasPreviewed } from "./firstWorkout/nextSession";
import { WorkoutChoices, WorkoutWelcome } from "./firstWorkout/WorkoutWelcome";
import { weightUnit } from "./weightUnits";
import { readOAuthReturn, cleanOAuthReturnUrl } from "./oauthReturn";
import { logFunnelEvent } from "./funnel";
import { logOut, ensureProfileExists } from "./auth";
import { useMediaQuery, useIsDesktop, BROADSHEET_QUERY } from "./ui/useMediaQuery";
import { CommandPalette } from "./ui/CommandPalette";
import { supabase } from "./supabaseClient";
import { PASTE_LIMIT_BYTES, createTrainingBackup, readTrainingBackup } from "./trainingBackup";
import { hydrateEntryDays, entryStatsCsv } from "./entryBackup";
import { backupSession, loadAllEntriesChecked, loadRecentEntries, loadRecentEntryRows, loadOlderEntries, loadEntryForLog, entriesWindowCutoff, saveEntry, restoreTrainingBackup, loadProgramChecked, saveProgram, loadSettingsChecked, saveSettings, patchSettings, DEFAULT_SETTINGS, setCachedUserId, clearCachedUserId } from "./data";
import { readCache, writeCache, writeCacheSoon, getCacheStatus } from "./appDataCache";
import { offlineSessionOwner } from "./offlineSession";
import { createEntrySaveQueue } from "./entrySaveQueue";
import { adoptServerRows, coverServerDays, forgetOtherAccounts, forgetServerDays, mergeEntryDay, omitDays, rememberEmptyDay, rememberLaunchRead, rememberServerDays, serverClock, serverCopy } from "./entrySync";
import { APP_FOREGROUND_EVENT } from "./integrations/appForeground";
import AuthScreen from "./AuthScreen";
import { clearSetupDraft } from "./onboardingDraft";
import { cleanDeletedDevice, clearLoggedOutDevice, clearSignedOutCaches, markDeletedForCleanup, requestDeletion, retryDeletedDeviceCleanup } from "./accountDeletion";
import { mergeOnboardingSettings, resolveOnboardingProgramPreset, buildOnboardingBuilderInput } from "./onboardingSetup";
import { buildProgramPlan, buildProgramBuilderSettingsPatch } from "./programBuilder";
import { loadOuraData, calcRecoveryScore as calcOuraRecovery } from "./oura";
import { loadWhoopData } from "./whoop";
import { scoreForRecoveryDay } from "./recovery/verdictResolver";
import { readWearableSnapshot } from "./wearableSnapshotCache";
import { editionWindow } from "./editionWindow";
import { perfStart, perfMark } from "./perf";
import { useCoachInvitation } from "./coachEnabled";
import { DEMO_USER, DEMO_SETTINGS, buildDemoEntries, buildDemoOuraData, getDemoWhoopData, isDemoMode } from "./demoData";
import { Header, syncState } from "./AppHeader";
import { BottomNav, QuickActionSheet, QUICK_ACTIONS, COACH_ACTION, TABS_ORDER } from "./AppBottomNav";
import { Flow, Icon, Sheet, Toast, TopBar } from "./ui/ledger";
import { NavMain } from "./ui/navTransition";
import { cancelRestAlert, hideRestTimer, nativePlugin, setUiHaptics } from "./native";
import { useAppIntegrationSync } from "./integrations/useAppIntegrationSync";
import { useHealthDaily } from "./health/useHealthDaily";
import { setWhoopBluetoothOwner } from "./whoop/bluetooth";
import { useHealthWrite } from "./health/useHealthWrite";
import { useWidgetCards } from "./widgets/useWidgetCards";
import { useMorningPlan } from "./reminders/useMorningPlan";
import { ShellProvider, useShellBar } from "./ui/shell";
import { LoadingShell, RefreshingBar } from "./ui/primitives";
import { getSkeletonPlan, resolveLoadState } from "./uiStability";
import { isFirstWeekUser, buildNewUserEmptyState, countLoggedDays } from "./firstWeekJourney";
import { ErrorBoundary } from "./ErrorBoundary";
import { TodayTab } from "./TodayTab";
import LiveLiftMirror from "./watch/LiveLiftMirror";
import { useWatchBridge } from "./watch/useWatchBridge";
import { useWatchRuns } from "./watch/useWatchRuns";
import { isOpen, useDuo } from "./duo/position";
import { buildTrainWeek, trainingStep } from "./trainWeek";
import { buildOperatingTargets } from "./physiqueOS";
import { APP_UPDATE_EVENT, OPEN_LINK_EVENT } from "./pwa";
import { linkedTab, withoutTabLink } from "./tabLink";

// Lazy chunks — DemoPage only loads on the #demo route.
// Everything not needed for first paint is now lazy. TodayTab stays
// eager (it IS first paint); the other three tabs, the Profile overlay,
// Settings, Tutorial, and Coach each load on demand. This cut the entry chunk
// from ~775 KB to roughly a third of that. Each lazy usage below sits inside
// a Suspense with a null/quiet fallback — these panels already render against
// loaded app state, so the flash-of-nothing is a single frame on a warm cache
// and a short beat on first visit.
const DemoPage = lazy(() => import("./DemoPage"));
const ProgressTab = lazy(() => import("./ProgressTab").then(m => ({ default: m.ProgressTab })));
const FuelTab = lazy(() => import("./FuelTab").then(m => ({ default: m.FuelTab })));
const ProfileScreen = lazy(() => import("./ProfileScreen").then(m => ({ default: m.ProfileScreen })));
// Profile's own screens, by the title each shows in the top bar.
const PROFILE_TITLES = { notifications: "Notifications", coach: "Coach", data: "Your data" };
const TrainTab = lazy(() => import("./TrainTab").then(m => ({ default: m.TrainTab })));
const RecoveryDashboard = lazy(() => import("./RecoveryDashboard").then(m => ({ default: m.RecoveryDashboard })));
const SettingsScreen = lazy(() => import("./SettingsScreen").then(m => ({ default: m.SettingsScreen })));
const Tutorial = lazy(() => import("./Tutorial").then(m => ({ default: m.Tutorial })));
const FirstWorkoutLogger = lazy(() => import("./firstWorkout/FirstWorkoutLogger"));
const DayZeroSpecimen = lazy(() => import("./DayZeroSpecimen").then(m => ({ default: m.DayZeroSpecimen })));
const Coach = lazy(() => import("./Coach").then(m => ({ default: m.Coach })));

// The app's <main>. How deep the screen is decides how it moves in: tabs at
// the top, a screen with Back one level down, Profile's own pages one below
// Profile, which itself opens with Close.
function AppMain({ overlay, tab, profilePage, title, back, ...rest }) {
  const depth = overlay === "profile" ? (profilePage ? 2 : 1) : (overlay || back) ? 1 : 0;
  const modal = overlay === "profile" && !profilePage;
  return <NavMain navKey={`${overlay || tab}|${profilePage || ""}|${title}`} depth={depth} modal={modal} {...rest} />;
}

function AppInner({ onThemeChange }) {
  const { themeId } = useTheme();
  const demoMode = isDemoMode();
  const isDesktop = useIsDesktop();
  const duo = useDuo();
  // A screen one level down names itself and its Back here (see ui/shell).
  const screenBar = useShellBar();
  const [user, setUser]           = useState(undefined);
  const coachEnabled = useCoachInvitation(demoMode ? null : user?.id);
  // A link can open the app on a screen: /?tab=Recovery from a notification
  // (see src/tabLink.js).
  const [tab, setTab]             = useState(() => { const linked = linkedTab(window.location.href); return linked && linked !== "Recovery" ? linked : "Today"; });
  const [appUpdateReady, setAppUpdateReady] = useState(false);
  const tabScrollPositions = useRef({ Today: 0 });
  // A screen shown in place of the tab: "profile" (account, settings, data)
  // or "recovery" (the detail behind the call). null means the tab shows.
  const [overlay, setOverlay]     = useState(() => (linkedTab(window.location.href) === "Recovery" ? "recovery" : null)); // null | "profile" | "recovery"
  // Which of Profile's own screens is showing: home | notifications | coach | data.
  const [profileView, setProfileView] = useState("home");
  const openProfile = () => { setProfileView("home"); setOverlay("profile"); };
  const [sheetOpen, setSheetOpen] = useState(false); // the Log sheet
  // What Today should do when it next shows: start the session or open the
  // run log. The nonce makes the same request twice still count twice.
  const [todayIntent, setTodayIntent] = useState(null);
  // Today and Progress can open the training block directly.
  const [climbHistoryRequest, setClimbHistoryRequest] = useState(null);
  const [trainLanding, setTrainLanding] = useState(null);
  // Counts taps on Train or Progress while it shows; each takes the tab to
  // its first screen.
  const [trainHome, setTrainHome] = useState(0);
  const [progressHome, setProgressHome] = useState(0);
  // Today and Progress can ask Recovery to open on the week's edition.
  const [editionAsked, setEditionAsked] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false); // Coach chat sheet — was a floating self-positioned
                                                      // button that overlapped the header; now a normal
                                                      // controlled overlay triggered from the quick-action sheet.
  // Wraps setTab so callers that still name the old "More" and "Recovery"
  // tabs land where those now live: Profile, and the detail behind the call.
  const navigateTo = (t) => {
    setSheetOpen(false);
    if (t === "More") { openProfile(); return; }
    if (t === "Recovery") {
      tabScrollPositions.current[tab] = window.scrollY;
      setOverlay("recovery");
      requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
      return;
    }
    setOverlay(null);
    if (t === tab) return;
    tabScrollPositions.current[tab] = window.scrollY;
    setTab(t);
    const nextTop = tabScrollPositions.current[t] ?? 0;
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: nextTop, left: 0, behavior: "auto" })));
  };
  const [data, renderData] = useState({});
  const currentEntries = useRef({});
  const olderHistoryOwner = useRef(null);
  // Phone and Watch can produce several edits in the same render. Apply each
  // against the latest snapshot and finish local persistence inside the event.
  const setData = useCallback((value) => {
    const next = typeof value === "function" ? value(currentEntries.current) : value;
    currentEntries.current = next;
    renderData(next);
  }, []);
  const [program, setProgram]     = useState(null); // null = not loaded yet
  const [myUsername, setMyUsername]   = useState(null);
  const [settings, setSettings]       = useState(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  // Where Settings opens and the one status line it shows there
  // (Recovery's links and the wearable OAuth return land on Integrations).
  // `from` names the screen Settings goes back to (Profile, Recovery), when it
  // was opened from one; otherwise it closes.
  const [settingsLanding, setSettingsLanding] = useState({ section: null, notice: null, from: null });
  const openSettings = (section = null, notice = null, from = null) => {
    setSettingsLanding({ section, notice, from });
    setSettingsOpen(true);
    setSheetOpen(false);
  };
  // Latest settings for async merges that outlive the render that started them.
  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);
  // The theme the server last stored for this account: set where its settings
  // arrive (the cached copy, then the server's) and on each theme save the
  // server confirms. A failed theme save goes back to it (handleThemeChange).
  const confirmedTheme = useRef(null);
  const [showTutorial, setShowTutorial] = useState(false);
  const [quickWorkout, setQuickWorkout] = useState(null);
  const [exploringOwner, setExploringOwner] = useState(null);
  // Null, or why this account can't be shown: "unreachable" (the
  // settings read failed and nothing is cached on this device), "missing" (no
  // profile row) or "cap" (no profile row, and signup is at its user limit).
  // While set, the tabs and Profile show a retry panel instead: setup and the
  // Day Zero samples would otherwise run off default settings, and any
  // settings or program save would write those defaults over the account.
  const [accountUnavailable, setAccountUnavailable] = useState(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [loaded, setLoaded]       = useState(false);
  const [loadedOwner, setLoadedOwner] = useState(null);
  // This account's settings are known: from a successful read or from
  // its own cache. Until then the in-memory settings are defaults, so nothing
  // may write them anywhere: edits and queued saves skip the cache, the queue
  // waits, and Profile and Settings stay closed.
  const accountReady = loaded && !accountUnavailable;
  const accountReadyRef = useRef(accountReady);
  useEffect(() => { accountReadyRef.current = accountReady; }, [accountReady]);
  // True while a background stale-while-revalidate fetch runs on top of already
  // shown (cached) content. Drives the quiet RefreshingBar so a cached tab never
  // blanks between the cache paint and the network refresh.
  const [refreshing, setRefreshing] = useState(false);
  const [accountNotice, setAccountNotice] = useState("");
  useEffect(() => {
    if (demoMode) return;
    retryDeletedDeviceCleanup();
    window.addEventListener(APP_FOREGROUND_EVENT, retryDeletedDeviceCleanup);
    return () => window.removeEventListener(APP_FOREGROUND_EVENT, retryDeletedDeviceCleanup);
  }, [demoMode]);
  const [authReady, setAuthReady] = useState(false);
  const [offlineIdentity, setOfflineIdentity] = useState(false);
  const [saving, setSaving]       = useState(false);
  const [, setSelectedDay] = useState(null);
  const [logDate, setLogDate]     = useState(null); // null = today; "YYYY-MM-DD" = past date
  const isBroadsheet = useMediaQuery(BROADSHEET_QUERY); // broadsheet shell tier
  // ⌘K palette: the FAB's quick actions, desktop-native.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The check-in sits at the top of Today, so land there at the top.
  const openCheckin = () => {
    setLogDate(null);
    tabScrollPositions.current.Today = 0;
    navigateTo("Today");
    if (tab === "Today") window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    // The iPhone Duo keeps it behind the day's first entry.
    if (duo.position) setTodayIntent({ kind: "checkin", nonce: Date.now() });
  };
  useEffect(() => {
    if (!isBroadsheet) return;
    const h = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPaletteOpen(v => !v); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [isBroadsheet]);
  const [toast, setToast]         = useState(null);
  // A toast says what just happened. Pass { action, onAction } and it carries
  // a button (Undo) and stays up longer; the newest toast replaces the last.
  const showToast = useCallback((msg, options) => {
    setToast(options?.action ? { text: msg, action: options.action, onAction: options.onAction } : { text: msg });
  }, []);
  // Each toast is a new object, so a repeat of the same words starts its own
  // time on screen.
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), toast.action ? 6000 : 2200);
    return () => clearTimeout(timer);
  }, [toast]);
  const [exportModal, setExportModal] = useState(null);
  const [restorePreview, setRestorePreview] = useState(null);
  const [fileImportError, setFileImportError] = useState(null);
  const activeFileRead = useRef(null);
  const restoreLock = useRef(false);
  const [importOpen, setImportOpen]   = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [entrySync, setEntrySync] = useState({ pending: {} });
  // What the cache keeps beside the entries, for saves and reads that finish
  // outside a render. Null until this account's settings are known.
  const entryCacheFields = useRef(null);
  const cacheEntriesSoon = useCallback((entries) => {
    const fields = entryCacheFields.current;
    if (fields) writeCacheSoon(fields.owner, { entries, program: fields.program, settings: fields.settings, myUsername: fields.myUsername });
  }, []);
  // A day saved together with another device's changes shows both, and an
  // edit made during the save keeps its own.
  const showMergedDay = useCallback((day, sent, merged) => {
    setData(previous => ({ ...previous, [day]: previous[day] ? mergeEntryDay(sent, previous[day], merged) : merged }));
    cacheEntriesSoon(currentEntries.current);
  }, [setData, cacheEntriesSoon]);
  // A failed upload says so once, as it happens; the queue keeps retrying.
  const [entryQueue] = useState(() => {
    let failed = false;
    const queue = createEntrySaveQueue({ upload: saveEntry, notify: (state) => {
      setEntrySync(state);
      if (state.failed && !failed) showToast("Save pending — will retry", { action: "Retry now", onAction: queue.retry });
      failed = state.failed;
    } });
    return queue;
  });
  useEffect(() => entryQueue.onMerged(showMergedDay), [entryQueue, showMergedDay]);
  const pendingSaves = entrySync.owner === user?.id ? entrySync.pending : {};
  const [bootRecovery, setBootRecovery] = useState(null);
  // One call across the app (sharedCall.js): Recovery's latest data load and
  // Today's own read, each tagged with the account it belongs to.
  const [recoveryLoad, setRecoveryLoad] = useState(null);
  const accountOwner = user?.id ?? null;
  const previousOwner = useRef(null);
  const localBackupSession = useRef(null);
  useEffect(() => {
    if (previousOwner.current && previousOwner.current !== accountOwner) {
      cancelRestAlert();
      hideRestTimer();
    }
    previousOwner.current = accountOwner;
    const session = { owner: accountOwner };
    localBackupSession.current = session;
    return () => { localBackupSession.current = null; };
  }, [accountOwner, offlineIdentity]);
  const localAccountReady = accountReady && !demoMode && Boolean(accountOwner) && loadedOwner === accountOwner;
  useEffect(() => {
    entryCacheFields.current = localAccountReady ? { owner: accountOwner, program, settings, myUsername } : null;
  }, [localAccountReady, accountOwner, program, settings, myUsername]);
  const integrationAccountReady = localAccountReady && !offlineIdentity;
  const pro = useProSubscription(localAccountReady ? accountOwner : null, integrationAccountReady, demoMode);
  const trainingProgram = useMemo(() => trainingProgramForAccess(program, pro.allowed), [program, pro.allowed]);
  const hasWorkoutHistory = useMemo(() => Object.values(data).some(hasActualWorkout), [data]);
  useEffect(() => {
    if (!integrationAccountReady) return;
    const flush = () => { void flushWorkoutFunnel(accountOwner); };
    flush();
    window.addEventListener("online", flush);
    window.addEventListener(APP_FOREGROUND_EVENT, flush);
    return () => {
      window.removeEventListener("online", flush);
      window.removeEventListener(APP_FOREGROUND_EVENT, flush);
    };
  }, [accountOwner, integrationAccountReady]);
  const openQuickWorkout = kind => {
    if (!localAccountReady) return;
    if (!hasWorkoutHistory && kind !== "choose") markWorkoutFunnel(accountOwner, "started");
    setQuickWorkout({ owner: accountOwner, kind });
  };
  const handleQuickAction = (key) => {
    setSheetOpen(false);
    setPaletteOpen(false);
    if (key === "coach") { setCoachOpen(true); return; }
    setOverlay(null);
    setSelectedDay(null);
    if (key === "meal") navigateTo("Fuel");
    else if (key === "checkin") openCheckin();
    else {
      // Workouts and runs are logged on Today.
      navigateTo("Today");
      if (localAccountReady && (!hasWorkoutHistory || !isOnboarded(settings))) {
        openQuickWorkout(key === "run" ? "cardio" : "lift");
      } else {
        setTodayIntent({ kind: key === "run" ? "run" : "workout", nonce: Date.now() });
      }
    }
  };
  const integrationRevision = useAppIntegrationSync({ owner: accountOwner, ready: integrationAccountReady });
  const currentLoad = recoveryLoad?.owner === accountOwner ? recoveryLoad : null;
  const currentDayKey = getTodayKey();
  const bootSample = bootRecovery?.owner === accountOwner ? bootRecovery?.sample : null;
  const liveSample = currentLoad?.snapshot?.recovery;
  const wearableSample = currentLoad ? liveSample : bootSample;
  const ouraRecovery = scoreForRecoveryDay(wearableSample, currentDayKey);
  const acceptRecoveryLoad = useCallback((out, owner) => {
    setRecoveryLoad(previous => previous?.owner === owner && previous.startedAt > out.startedAt ? previous : { ...out, owner });
  }, []);
  const [todayCall, setTodayCall] = useState(null);
  const [showDemo, setShowDemo] = useState(() => typeof window !== "undefined" && /#\/?demo\b/.test(window.location.hash || ""));
  const [, setCacheStatus] = useState({ cached: false }); // track cache status for potential UI feedback
  const fileRef    = useRef();

  const hasLoadedRef = useRef(null); // stores the user id that was last loaded
  // Demo page is a hash route (#/demo) so it's shareable and works logged-out.
  useEffect(() => {
    const onHash = () => setShowDemo(/#\/?demo\b/.test(window.location.hash || ""));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // If an Oura ring is connected, load its biometric recovery score so the
  // decision engine can prefer it over the subjective score (HRV/RHR/sleep are
  // stronger signals). Display-only fallback to subjective when absent.
  //
  // Snapshot-first. The persisted wearable snapshot (written by
  // RecoveryDashboard and the hourly server-prefetch hydration) already holds
  // this EXACT number — calcOuraRecovery IS calcRecoveryScore, aliased — so a
  // same-day snapshot answers with zero network. Otherwise: one trimmed direct
  // oura_data query; an empty result means "not connected", so no /status
  // invocation is needed at all. The old path burned a status function call
  // (3–5 backend round trips incl. possible token self-heal) plus the full
  // 14-day dataset with raw heartrate series, on every boot, for this one
  // number.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (demoMode) {
          // The demo decision engine runs on the demo wearable data —
          // same math, seeded inputs.
          const rec = calcOuraRecovery(buildDemoOuraData(), DEMO_SETTINGS, getDemoWhoopData());
          if (!cancelled) { setBootRecovery({ owner: accountOwner, sample: rec }); perfMark("boot", "wearable-score-ready"); }
          return;
        }
        if (!user?.id) { if (!cancelled) setBootRecovery(null); return; }
        const snap = readWearableSnapshot(user.id);
        if (scoreForRecoveryDay(snap?.recovery, currentDayKey) !== null) {
          if (!cancelled) { setBootRecovery({ owner: accountOwner, sample: snap.recovery }); perfMark("boot", "wearable-score-ready"); }
          return;
        }
        // Whoop rides along (single-flighted — collapses with
        // TodayTab's concurrent load) so the boot score inherits the ladder.
        const [oura, whoopForScore] = await Promise.all([
          loadOuraData(14),
          loadWhoopData(14).catch(() => null),
        ]);
        const rec = calcOuraRecovery(oura, settings, whoopForScore);
        if (!cancelled) {
          setBootRecovery({ owner: accountOwner, sample: rec });
          perfMark("boot", "wearable-score-ready");
        }
      } catch {
        if (!cancelled) setBootRecovery(null);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.id, accountOwner, currentDayKey, demoMode, settings]);

  // Recovery's data, loaded once when the account is ready, so Today shows
  // Recovery's verdict before Recovery is opened. Recovery hands back every
  // load it makes after that. The module loads with this, not with the app.
  const recoveryInputs = useRef({ data, settings });
  useEffect(() => { recoveryInputs.current = { data, settings }; });
  useEffect(() => {
    if (!loaded || accountUnavailable) return undefined;
    if (!demoMode && !integrationAccountReady) return undefined;
    const controller = new AbortController();
    const owner = user?.id ?? null;
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const yesterday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    import("./recoveryLoad")
      .then(({ loadRecoveryData }) => loadRecoveryData({ ...recoveryInputs.current, yesterdayKey: yesterday, userId: owner ?? undefined, signal: controller.signal }))
      .then((out) => { if (out && !controller.signal.aborted) acceptRecoveryLoad(out, owner); })
      .catch(() => {});
    return () => controller.abort();
  }, [loaded, accountUnavailable, integrationAccountReady, demoMode, user?.id, currentDayKey, acceptRecoveryLoad, integrationRevision]);

  // Auth bootstrap — wait for INITIAL_SESSION before doing anything else.
  // onAuthStateChange fires synchronously with the current session on subscribe,
  // but the token may not be attached to outgoing requests yet on cold start.
  // Waiting for the INITIAL_SESSION event guarantees the session is fully hydrated.
  useEffect(() => {
    if (demoMode) {
      setUser(DEMO_USER);
      setAuthReady(true);
      setCachedUserId(DEMO_USER.id);
      return;
    }
    let cachedOwner = offlineSessionOwner();
    if (cachedOwner && readCache(cachedOwner)?.settings) {
      setOfflineIdentity(true);
      setUser({ id: cachedOwner });
      setAuthReady(true);
    } else cachedOwner = null;
    // The account whose local copies a sign-out clears. Tracked here: this
    // effect runs once, so `user` would be the launch value, and
    // acceptIdentity() resets hasLoadedRef after an offline cold start.
    let signedInOwner = cachedOwner;
    const acceptIdentity = () => {
      if (!cachedOwner) return;
      cachedOwner = null;
      hasLoadedRef.current = null;
      setOfflineIdentity(false);
    };
    const confirmOnline = () => {
      // getSession uses the SDK refresh flow when the cached token expired.
      // Keep local edits journaled until the SDK confirms this account.
      if (cachedOwner && navigator.onLine) {
        void supabase.auth.getSession().then(({ data }) => {
          if (cachedOwner && data?.session?.user) {
            acceptIdentity();
            signedInOwner = data.session.user.id;
            setCachedUserId(data.session.user.id);
            setUser(data.session.user);
          }
        }).catch(() => {});
      }
    };
    window.addEventListener("online", confirmOnline);
    window.addEventListener(APP_FOREGROUND_EVENT, confirmOnline);
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const u = session?.user ?? null;
      if (event === "INITIAL_SESSION" && !u && cachedOwner) return;
      if (u?.id) signedInOwner = u.id;
      if (u || event === "SIGNED_OUT") acceptIdentity();
      if (["INITIAL_SESSION", "SIGNED_IN", "TOKEN_REFRESHED", "SIGNED_OUT"].includes(event)) {
        void setWhoopBluetoothOwner(event === "SIGNED_OUT" ? null : u?.id ?? null);
      }
      if (event === "INITIAL_SESSION") {
        // Session fully hydrated — safe to load data now
        setUser(u);
        setAuthReady(true);
        if (u?.id) setCachedUserId(u.id);
      } else if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
        setUser(prev => prev?.id === u?.id ? prev : u);
        if (u?.id) setCachedUserId(u.id);
      } else if (event === "SIGNED_OUT") {
        // SIGNED_OUT carries no session user: clear the account signed in until now.
        const priorUserId = signedInOwner;
        signedInOwner = null;
        setUser(null);
        clearCachedUserId();
        clearSignedOutCaches(priorUserId);
      }
    });
    return () => {
      cachedOwner = null;
      window.removeEventListener("online", confirmOnline);
      window.removeEventListener(APP_FOREGROUND_EVENT, confirmOnline);
      data.subscription.unsubscribe();
    };
  }, [demoMode]);

  // Load entries + program — only after auth is confirmed ready
  // Strategy: read cache first (if valid) and hydrate immediately, then revalidate in background.
  useEffect(() => {
    if (!authReady) return;
    if (demoMode) {
      setData(buildDemoEntries());
      setProgram(DEFAULT_PROGRAM);
      setMyUsername(DEMO_SETTINGS.username);
      setSettings(DEMO_SETTINGS);
      setShowTutorial(false);
      setLoaded(true);
      return;
    }
    if (!user) {
      setData({}); setProgram(null); setLoaded(false); setLoadedOwner(null); setRefreshing(false);
      // Nothing from the last account carries into the next one on this
      // page: its settings and username, its in-memory save queue (persisted
      // under its own key, it flushes when that account signs back in), and
      // any save still waiting on its debounce timer.
      setSettings(DEFAULT_SETTINGS); setMyUsername(null); entryQueue.open(null); forgetOtherAccounts(null);
      setShowTutorial(false); setAccountUnavailable(null);
      setQuickWorkout(null); setExploringOwner(null); setTodayIntent(null);
      // Any way of being signed out (Log out, or another tab), not just Log out:
      // close what was open (the export screen holds the last account's whole
      // history) and start the next sign-in on Today.
      setOverlay(null); setSettingsOpen(false); setTab("Today");
      setExportModal(null); setImportOpen(false); setRestorePreview(null); setFileImportError(null); activeFileRead.current = null; setLogDate(null); setCoachOpen(false);
      hasLoadedRef.current = null;
      setCacheStatus({ cached: false });
      return;
    }
    // Guard against re-loading for the same user (e.g. token refresh events)
    // but allow reload if a different user logs in
    if (hasLoadedRef.current === user.id) return;
    hasLoadedRef.current = user.id;
    let cancelled = false;

    perfStart("boot"); // instrumentation — Settings → About → Diagnostics

    // Step 1: Try to read from cache synchronously
    const cachedData = readCache(user.id);
    const cacheStatus = getCacheStatus(user.id);
    setCacheStatus(cacheStatus);

    // Overlay the durable offline queue onto whatever loads. A queued
    // entry exists precisely because the server hasn't accepted it yet, so the
    // local copy is canonical over both the cache snapshot and the fresh fetch
    // (whole-day payloads; last local edit wins — single-account beta). The
    // flush effect below retries each one once the load settles.
    const storedPending = entryQueue.open(user.id);
    olderHistoryOwner.current = null;
    setShowTutorial(false);
    // What each shown day was built on, for saves that meet another device's
    // changes. A day journaled by an earlier launch keeps the copy stored with
    // it (the queue restored it on open); without one, it's this device's own
    // edit on a copy no longer known.
    forgetOtherAccounts(user.id);
    forgetServerDays(user.id, Object.keys(storedPending).filter(date => !serverCopy(user.id, date)));

    // A cache without settings can't stand in for the account (the
    // paint would run on defaults with Profile and Settings open), so it gets
    // the skeleton like no cache at all.
    if (cachedData?.settings) {
      // Cache hit — hydrate immediately (fast perceived load)
      setData(hydrateEntryDays({ ...(cachedData.entries || {}), ...storedPending }));
      // Edits made before the fresh read arrives are built on the cached days.
      rememberServerDays(user.id, omitDays(cachedData.entries, storedPending));
      perfMark("boot", "cache-paint");
      setProgram(cachedData.program || DEFAULT_PROGRAM);
      setMyUsername(cachedData.myUsername || null);
      setSettings(cachedData.settings || DEFAULT_SETTINGS);
      // The best record of the stored theme until the server answers.
      confirmedTheme.current = cachedData.settings.theme ?? null;
      setLoadedOwner(user.id);
      setLoaded(true);
      setRefreshing(true);
    } else {
      // No cache for this user/session: show the stable skeleton until the first
      // fresh load completes. This prevents stale content from a prior account or
      // demo session from remaining visible during revalidation.
      setLoaded(false);
      setRefreshing(false);
    }

    if (offlineIdentity) {
      setRefreshing(false);
      return;
    }

    // Step 2: Revalidate in background regardless (stale-while-revalidate)
    (async () => {
      let unavailable = false;
      try {
        // Signup-orphan self-heal: a session with no profiles row (auth
        // succeeded, profile insert failed) finishes setting itself up here.
        // Runs before the loads so profile-dependent reads see the healed row.
        let healReason = null;
        if (!demoMode) {
          const healed = await ensureProfileExists();
          if (cancelled) return;
          healReason = healed.ok ? null : healed.reason;
          if (healed.ok && healed.existed === false) {
            showToast(healed.needsRecoveryPhrase
              ? "Account setup finished — set a recovery phrase in Settings → Account"
              : "Account setup finished");
          } else if (!healed.ok && healed.reason === "cap") {
            showToast("Account setup is paused right now. Try again later.");
          }
        }
        // Windowed boot. The blocking load fetches
        // only the last 180 days — one indexed range query, capped forever
        // instead of growing with account age. Older history arrives three
        // ways, all non-blocking: (1) the SWR cache already holds the full map
        // from prior sessions and is retained under the fresh window below;
        // (2) a background hydrate pages the remainder from the server and
        // merges UNDER current state, so fresher keys always win; (3) the
        // final cache write persists the fully merged map for the next boot.
        const HISTORY_CUTOFF = entriesWindowCutoff(180);
        const recentRead = {};
        const [recent, programRead, settingsRead] = await Promise.all([loadRecentEntries(180, recentRead), loadProgramChecked(), loadSettingsChecked()]);
        if (cancelled) return;

        // A failed read is not a new account. The plain loaders answer
        // defaults when the server can't be reached, so opening the app offline
        // swapped in the default program, put the setup wizard in front of an
        // existing athlete, and wrote both into the cache. When a read fails,
        // keep this account's cached copy; the next launch reads again. Never
        // fall back to what's in memory: it can be another account's.
        const programReadFailed = Boolean(programRead.error);
        const settingsReadFailed = Boolean(settingsRead.error);
        const prog = programReadFailed ? (cachedData?.program ?? null) : programRead.program;
        const userSettings = settingsRead.missing ? null : settingsReadFailed ? (cachedData?.settings ?? null) : settingsRead.settings;
        const username = settingsReadFailed ? (cachedData?.myUsername ?? null) : settingsRead.settings.username;
        if (!userSettings || (programReadFailed && !prog)) {
          // Nothing trustworthy to show: no profile row, or no answer and
          // nothing cached (for settings or for the program, which would
          // otherwise show and cache the default plan as this athlete's).
          // Show the retry panel rather than setup and the samples running
          // off defaults.
          unavailable = true;
          setAccountUnavailable(settingsRead.missing ? (healReason === "cap" ? "cap" : "missing") : "unreachable");
          setLoaded(true);
          return;
        }
        setAccountUnavailable(null);

        // Update state with fresh data. Merge order (lowest → highest
        // precedence): cached history · fresh recent window · queued offline
        // days (their server copy is by definition stale or absent).
        const cachedHistory = cachedData?.entries || {};
        const bootEdits = entryQueue.finishBootRead();
        let mergedEntries = { ...cachedHistory, ...recent, ...bootEdits };
        setData(hydrateEntryDays(mergedEntries));
        // Days shown from this read are built on it, and cached days it
        // didn't return on the cached copy shown again; this device's edits
        // keep the copy they were made on. A complete read also says which
        // days have no row yet.
        rememberLaunchRead(user.id, { cached: cachedHistory, recent, versions: recentRead.versions, edits: bootEdits });
        if (recentRead.complete) coverServerDays(user.id, HISTORY_CUTOFF);
        perfMark("boot", "revalidate-done");
        setProgram(prog || DEFAULT_PROGRAM);
        setMyUsername(username);
        setSettings(userSettings);
        confirmedTheme.current = userSettings.theme ?? null;
        // Update cache with fresh data
        writeCache(user.id, {
          entries: mergedEntries,
          program: prog || DEFAULT_PROGRAM,
          settings: userSettings,
          myUsername: username,
        });

        // Update cache status to reflect the fresh load
        setCacheStatus(getCacheStatus(user.id));

        setLoadedOwner(user.id);
        setLoaded(true);

        // Background history hydrate: pages entries older than the window and
        // merges them beneath whatever is already in state (state wins per
        // key — it holds the fresh window, any cached-history edits, and the
        // offline queue). Fire-and-forget; a failure leaves the cached history
        // in place and never affects the visible boot.
        loadOlderEntries(HISTORY_CUTOFF, (chunk, versions) => {
          if (cancelled) throw new Error("cancelled");
          mergedEntries = { ...chunk, ...mergedEntries };
          const olderDays = hydrateEntryDays(chunk);
          rememberServerDays(user.id, omitDays(chunk, currentEntries.current), versions);
          setData((prev) => ({ ...olderDays, ...prev }));
        }, () => { if (!cancelled) olderHistoryOwner.current = user.id; }).then((count) => {
          if (cancelled) return;
          perfMark("boot", "entries-hydrated");
          if (count > 0) {
            const latest = readCache(user.id);
            if (latest) writeCache(user.id, { ...latest, entries: { ...mergedEntries, ...latest.entries } });
          }
        }).catch(() => {});
      } finally {
        if (!cancelled) setRefreshing(false);
        // Back from a wearable's OAuth screen (or an old /settings
        // link): once this account's settings are fresh, open Integrations
        // with the result, then take the markers out of the address so a
        // reload doesn't replay it.
        // Not while the account is unavailable: Settings would show defaults,
        // and a save from there would write them over the profile. The markers
        // stay in the address for the retry.
        const landing = cancelled || unavailable ? null : readOAuthReturn(window.location);
        if (landing) {
          try { window.history.replaceState(window.history.state, "", cleanOAuthReturnUrl(window.location)); } catch { /* best-effort */ }
          openSettings(landing.section, landing.notice);
        }
      }
    })();
    return () => { cancelled = true; };
    // The saved theme is applied by the theme effect below, not here: as a
    // dependency, the cached paint's theme switch cancelled this run before
    // the revalidation (and the OAuth return) could finish. bootAttempt is the
    // retry panel's "Try again".
  }, [user, authReady, demoMode, bootAttempt, entryQueue, setData, offlineIdentity, showToast]);

  useEffect(() => {
    const onUpdate = () => setAppUpdateReady(true);
    window.addEventListener(APP_UPDATE_EVENT, onUpdate);
    return () => window.removeEventListener(APP_UPDATE_EVENT, onUpdate);
  }, []);

  // A tapped notification brings this window forward with a link to show.
  // The launch's own link was read into the first tab and overlay; it comes
  // out of the address so a reload doesn't replay it.
  const openLinked = useRef(null);
  useEffect(() => { openLinked.current = navigateTo; });
  useEffect(() => {
    const clean = withoutTabLink(window.location.href);
    if (clean) { try { window.history.replaceState(window.history.state, "", clean); } catch { /* best-effort */ } }
    const onOpen = (event) => {
      const target = linkedTab(event.detail?.url);
      if (target) openLinked.current?.(target);
    };
    window.addEventListener(OPEN_LINK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_LINK_EVENT, onOpen);
  }, []);

  // Only the Today editor follows the day opened from History.
  const todayKey = tab === "Today" && logDate ? logDate : currentDayKey;
  const todayName = getDayName(new Date(todayKey + "T12:00:00"));
  const todayData = data[todayKey] || defaultDay();
  // Race-build overlay: consuming surfaces see the current build week;
  // Train's program screens keep the raw template so edits target the source of truth.
  // Use the same dated wearable warnings, sleep debt and check-in ceiling
  // displayed on Recovery when deciding whether today's loads can advance.
  const customReadiness = useMemo(() => {
    if (!Object.values(program || {}).some(day => day?.adaptivePlan)) return undefined;
    const verdict = recoveryVerdictFromLoad(currentLoad, { data, todayKey: currentDayKey,
      yesterdayKey: shiftDate(currentDayKey, -1), settings });
    return { capped: "moderate", easy: "pull_back", recover: "rest" }[verdict?.call];
  }, [program, currentLoad, data, settings, currentDayKey]);
  // Adaptive targets step and round in the plates the athlete loads.
  const liftUnit = weightUnit(settings);
  const liveProgram = useMemo(() => liveTrainingWeek({ program: trainingProgram, data, dateKey: todayKey, currentDateKey: currentDayKey, wearableScore: ouraRecovery, readiness: customReadiness, unit: liftUnit }),
    [trainingProgram, data, todayKey, currentDayKey, ouraRecovery, customReadiness, liftUnit]);
  // Train puts next week beside this one when the iPhone Duo is open.
  const twoWeeks = isOpen(duo.position) && tab === "Train";
  const nextWeekProgram = useMemo(() => twoWeeks ? liveTrainingWeek({ program: trainingProgram, data, dateKey: shiftDate(currentDayKey, 7), currentDateKey: currentDayKey, wearableScore: ouraRecovery, readiness: customReadiness, unit: liftUnit }) : null,
    [twoWeeks, trainingProgram, data, currentDayKey, ouraRecovery, customReadiness, liftUnit]);
  const recoveryProgram = todayKey === currentDayKey ? liveProgram : liveTrainingWeek({ program: trainingProgram, data, dateKey: currentDayKey, currentDateKey: currentDayKey, wearableScore: ouraRecovery, readiness: customReadiness, unit: liftUnit });

  const scheduleSave = (dateKey, dayPayload) => {
    if (localAccountReady) entryQueue.stage(accountOwner, { [dateKey]: dayPayload });
  };

  useEffect(() => {
    if (integrationAccountReady) entryQueue.start(accountOwner);
    else entryQueue.suspend();
    return () => entryQueue.suspend();
  }, [entryQueue, integrationAccountReady, accountOwner]);

  // A device that turned notifications on before the push endpoint was
  // routed holds a subscription the server never stored. Send it again once
  // the account is loaded (push.js runs it once per page load). Only devices
  // with permission granted load the push module at all.
  useEffect(() => {
    if (!loaded || !user?.id || demoMode) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    import("./push").then((m) => m.resyncPushSubscription()).catch(() => {});
  }, [loaded, user?.id, demoMode]);

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const handleOnline = () => {
      setIsOnline(true);
      const count = Object.keys(entryQueue.pending()).length;
      if (count) showToast(`Back online — retrying ${count} save${count === 1 ? "" : "s"}`);
      entryQueue.retry();
    };
    const handleOffline = () => {
      setIsOnline(false);
      showToast("Offline mode — saves queued");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener(APP_FOREGROUND_EVENT, entryQueue.retry);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener(APP_FOREGROUND_EVENT, entryQueue.retry);
    };
  }, [entryQueue, showToast]);

  // Another device may have changed recent days while this one was in the
  // background or offline. Coming back re-reads the last two weeks and shows
  // the server's days, except those with edits still waiting to upload: they
  // keep this device's changes and merge when they save.
  useEffect(() => {
    if (!integrationAccountReady) return undefined;
    const owner = accountOwner;
    let active = true;
    let reading = false;
    // The launch read, while it's out, is the fresher read: what it shows
    // for each day must be what that day's copy was built on.
    const refresh = async () => {
      if (reading || !navigator.onLine || entryQueue.isPaused() || entryQueue.awaitsBootRead()) return;
      reading = true;
      const since = serverClock();
      try {
        const { rows } = await loadRecentEntryRows(owner);
        if (!active || !rows || entryQueue.isPaused() || entryQueue.awaitsBootRead()) return;
        const updates = adoptServerRows(owner, currentEntries.current, rows, { pending: entryQueue.pending(), since });
        if (!Object.keys(updates).length) return;
        setData(previous => ({ ...previous, ...updates }));
        cacheEntriesSoon(currentEntries.current);
      } catch {
        // The next return to the app reads again.
      } finally {
        reading = false;
      }
    };
    window.addEventListener("online", refresh);
    window.addEventListener(APP_FOREGROUND_EVENT, refresh);
    return () => {
      active = false;
      window.removeEventListener("online", refresh);
      window.removeEventListener(APP_FOREGROUND_EVENT, refresh);
    };
  }, [integrationAccountReady, accountOwner, entryQueue, setData, cacheEntriesSoon]);

  const updateEntryAtDate = (dateKey, path, value, source = "manual") => {
    setData(prev => {
      // A day not on this device yet is built on an empty one: its save keeps
      // what another device logged there instead of replacing it.
      if (!prev[dateKey] && localAccountReady) rememberEmptyDay(accountOwner, dateKey);
      const current = prev[dateKey] || defaultDay();
      const beforeEdit = snapshotOnTrainingWrite({ entry: current, program: trainingProgram, data: prev, dateKey, currentDateKey: currentDayKey, wearableScore: ouraRecovery, readiness: customReadiness, unit: liftUnit, path });
      const updated = withWorkoutReceipt(current, setPath(beforeEdit, path, value), { source });
      const next = { ...prev, [dateKey]: updated };
      // Reserve storage for the unsynced edit before refreshing the disposable
      // account cache, especially on devices close to their storage quota.
      // The cache write waits for a pause in typing.
      scheduleSave(dateKey, updated);
      if (!demoMode && user?.id && accountReadyRef.current) {
        writeCacheSoon(user.id, { entries: next, program, settings, myUsername });
      }
      return next;
    });
  };

  const updateToday = (path, value) => updateEntryAtDate(todayKey, path, value);

  // Save the complete set or activity as one edit. A second tap, Watch
  // delivery or another edit within the same render sees the latest day.
  const commitWorkoutDay = useCallback((dateKey, updateDay, storedDay) => {
    if (!demoMode && (!localAccountReady || entryQueue.isPaused())) return false;
    const entries = currentEntries.current;
    const current = entries[dateKey] || storedDay || defaultDay();
    const nextDay = updateDay(current);
    if (!nextDay) return false;
    if (nextDay === current) return true;
    const updated = withWorkoutReceipt(current, nextDay);
    if (!demoMode && !entries[dateKey] && !storedDay) rememberEmptyDay(accountOwner, dateKey);
    if (!demoMode && !entryQueue.stage(accountOwner, { [dateKey]: updated }, { requireDurable: true })) return false;
    const next = { ...entries, [dateKey]: updated };
    setData(next);
    if (!demoMode) writeCacheSoon(accountOwner, { entries: next, program, settings, myUsername });
    return true;
  }, [demoMode, localAccountReady, entryQueue, accountOwner, setData, program, settings, myUsername]);

  // Preview attribution lives with the athlete's existing durable daily entry.
  // Watch deliveries and offline reopens can therefore complete the same
  // recommendation; a restored or already-finished one keeps its receipt.
  useEffect(() => {
    if (!localAccountReady || entryQueue.isPaused()) return;
    const at = new Date().toISOString();
    for (const [date, day] of Object.entries(data)) {
      if (!Array.isArray(day.nextSessionPreviews?.completed) || !day.nextSessionPreviews.completed.includes(null)) continue;
      const next = completePreviews(day, data, currentDayKey, at);
      if (next !== day) commitWorkoutDay(date, current => current === day ? next : completePreviews(current, currentEntries.current, currentDayKey, at));
    }
  }, [data, localAccountReady, currentDayKey, entryQueue, commitWorkoutDay]);

  const renderNextSession = saved => <NextSessionPreview key={saved?.id || saved?.date || currentDayKey}
    build={() => nextSessionPreview({ program: isOnboarded(settings) ? trainingProgram : null, currentDay: recoveryProgram?.[getDayName(new Date(currentDayKey + "T12:00:00"))],
      entries: currentEntries.current, today: currentDayKey, saved, unit: weightUnit(settings) })}
    onOpen={rule => {
      if (localAccountReady && saved?.date && !wasPreviewed(currentEntries.current, rule)) commitWorkoutDay(saved.date, day => recordPreview(day, rule, new Date().toISOString()));
    }} />;
  const saveQuickWorkout = async (dateKey, updateDay) => {
    if (!localAccountReady || !validCourseDate(dateKey) || dateKey > getTodayKey()) return false;
    let storedDay;
    if (dateKey < entriesWindowCutoff(180) && !currentEntries.current[dateKey] && olderHistoryOwner.current !== accountOwner) {
      if (!navigator.onLine) throw Error("Reconnect to check this older date for existing workouts. Your details are still here.");
      const session = localBackupSession.current;
      const payload = await loadEntryForLog(accountOwner, dateKey);
      if (!session || session !== localBackupSession.current || session.owner !== accountOwner) return false;
      if (payload) storedDay = hydrateEntryDays({ [dateKey]: payload })[dateKey];
    }
    return commitWorkoutDay(dateKey, updateDay, storedDay);
  };

  // In the iPhone app: today's lifting to the watch, and the sets logged on
  // the watch into the log. Nothing in a browser.
  const stageWatchDays = days => {
    if (!integrationAccountReady || entryQueue.isPaused()) return false;
    for (const date of Object.keys(days)) {
      if (!currentEntries.current[date]) rememberEmptyDay(accountOwner, date);
    }
    return entryQueue.stage(accountOwner, days, { requireDurable: true });
  };
  const stageWatchLifts = days => stageWatchDays(Object.fromEntries(Object.entries(days).map(([date, day]) =>
    [date, withWorkoutReceipt(currentEntries.current[date], day, { source: "watch" })])));
  const saveRehearsalAttempt = (dateKey, raw) => {
    const attempt = rehearsalAttempt(raw);
    if (!attempt || !validCourseDate(dateKey) || (!demoMode && !integrationAccountReady)) return false;
    return commitWorkoutDay(dateKey, day => day.workout?.raceRehearsals?.[attempt.id] ? day :
      setPath(day, ["workout", "raceRehearsals", attempt.id], attempt));
  };
  const saveClimbAttempt = value => {
    if (!demoMode && !integrationAccountReady) return false;
    const { dateKey } = value;
    const owner = demoMode ? "demo" : accountOwner;
    return commitWorkoutDay(dateKey, day => {
      const workout = recordClimb(day.workout, value, owner, program);
      if (!workout) return null;
      return workout === day.workout ? day : { ...day, workout };
    });
  };
  useWatchBridge({ owner: accountOwner, weightUnit: settings?.weightUnit, builderPreferences: settings?.programBuilder, ready: integrationAccountReady, data, program: trainingProgram, wearableScore: ouraRecovery, readiness: customReadiness, updateEntryAtDate: (date, path, value) => updateEntryAtDate(date, path, value, "watch"), stageDays: stageWatchLifts });
  const updateImportedEntry = (date, path, value) => updateEntryAtDate(date, path, value, "import");
  useWatchRuns({ owner: accountOwner, ready: integrationAccountReady, data, program, updateEntryAtDate: updateImportedEntry, showToast, stageDays: stageWatchDays });
  useHealthDaily({ owner: accountOwner, ready: integrationAccountReady, data, wearables: Boolean(settings?.ouraConnected || settings?.whoopConnected), updateEntryAtDate: updateImportedEntry });
  useWidgetCards({ ready: accountReady && !demoMode && Boolean(user?.id), data, program: trainingProgram, wearableScore: ouraRecovery, readiness: customReadiness });
  useHealthWrite({ owner: accountOwner, ready: integrationAccountReady, data });
  useMorningPlan({ owner: demoMode ? null : accountOwner, authReady, ready: integrationAccountReady, program });
  // The app's light taps on controls follow the runner's haptics setting.
  const uiHapticsOn = settings?.trainingCues?.haptics !== false;
  useEffect(() => { setUiHaptics(uiHapticsOn); }, [uiHapticsOn]);

  // Save user settings to Supabase — merge with existing state so onboarded/theme are never wiped
  const handleSaveSettings = async (newSettings) => {
    setSettingsBusy(true);
    // Always carry forward the fields that SettingsScreen doesn't touch (onboarded, theme)
    const merged = { ...settings, ...newSettings };
    if (demoMode) {
      setSettings(merged);
      setSettingsBusy(false);
      setSettingsOpen(false);
      showToast("Demo settings updated locally");
      return;
    }
    const res = await saveSettings(merged);
    setSettingsBusy(false);
    if (res.error) { showToast("Settings save error"); return; }
    // The whole object went to the server, theme included.
    confirmedTheme.current = merged.theme ?? null;
    setSettings(merged);
    // Keep cache warm after successful settings save
    if (user?.id) {
      writeCache(user.id, {
        entries: data,
        program,
        settings: merged,
        myUsername,
      });
    }
    setSettingsOpen(false);
    showToast("Settings saved");
  };

  // Quiet patch for Integrations: it persists a connection flag the
  // moment the server confirms the connection. The Save path above closes
  // Settings and toasts, which would shut the screen right after an OAuth
  // return lands there. This keeps you on Integrations and only speaks up on
  // failure.
  // The write is a server-side merge (patchSettings), never this device's whole
  // settings object: right after an OAuth return the device copy can be the
  // defaults (a failed read), and saving those would wipe the profile.
  const handlePatchSettings = async (patch) => {
    if (!demoMode) {
      const res = await patchSettings(patch);
      if (res?.error) { showToast("Settings save error"); return { ok: false, error: res.error }; }
    }
    setSettings((prev) => ({ ...prev, ...patch }));
    // Gated: a sign-out during the save resets settingsRef to the defaults.
    if (!demoMode && user?.id && accountReadyRef.current) writeCache(user.id, { entries: data, program, settings: { ...settingsRef.current, ...patch }, myUsername });
    return { ok: true };
  };

  // Persist the clinician guardrails (settings.coachingSystem) from
  // Progress → Coach without opening or closing the generic Settings screen.
  const handleSaveCoachingSystemSettings = async (nextSettings) => {
    const merged = { ...settings, ...nextSettings };
    if (demoMode) {
      setSettings(merged);
      showToast("Coaching system updated locally");
      return { ok: true };
    }
    const res = await saveSettings(merged);
    if (res.error) {
      showToast("Coaching system save error");
      return { ok: false, error: res.error };
    }
    confirmedTheme.current = merged.theme ?? null;
    setSettings(merged);
    if (user?.id) {
      writeCache(user.id, { entries: data, program, settings: merged, myUsername });
    }
    return { ok: true };
  };

  // Persist the opt-in Coach Memory preferences from the More hub. This is
  // a light patch (it never opens/closes the Settings modal). Demo mode updates
  // local state only. Suggest-only: nothing here edits programs or scores.
  const handleSaveCoachPreferences = async (coachPreferences) => {
    const merged = { ...settings, coachPreferences };
    if (demoMode) { setSettings(merged); showToast("Coach preferences updated locally"); return; }
    const res = await saveSettings(merged);
    if (res.error) { showToast("Coach prefs save error"); return; }
    confirmedTheme.current = merged.theme ?? null;
    setSettings(merged);
    if (user?.id) writeCache(user.id, { entries: data, program, settings: merged, myUsername });
    showToast("Coach preferences saved");
  };

  // Handle tutorial completion — apply full setup payload + mark onboarded.
  // Backward compatible: older callers pass a bare program-preset id string.
  const handleTutorialComplete = async (payload) => {
    const owner = user?.id;
    const current = demoMode ? () => true : backupSession(owner);
    if (!current()) return;
    const setup = typeof payload === "string" ? { programPreset: payload } : (payload || {});

    // Merge onboarding fields over existing settings without clobbering
    // theme / dietary / supplements / oura state.
    let mergedSettings = mergeOnboardingSettings(settings, {
      goal: setup.goal,
      dataMode: setup.dataMode,
      macroPreset: setup.macroPreset,
      customGoals: setup.customGoals,
      completedAt: new Date().toISOString(),
    });

    // Resolve the starter program. If onboarding collected Program Builder
    // preferences, generate a plan from them and save it + the builder prefs.
    // Otherwise fall back to the legacy preset path (back-compatible with the
    // bare program-preset string payload).
    let programToSave;
    if (setup.builderPrefs) {
      const input = buildOnboardingBuilderInput({
        goal: setup.goal,
        builderPrefs: setup.builderPrefs,
        generatedAt: new Date().toISOString(),
      });
      const plan = buildProgramPlan(input);
      programToSave = plan.program;
      const patch = buildProgramBuilderSettingsPatch(plan.input, plan);
      mergedSettings = {
        ...mergedSettings,
        programBuilder: { ...(settings.programBuilder || {}), ...patch.programBuilder },
      };
    } else {
      // Legacy preset path: explicit choice wins, else derive from goal.
      const programPreset = setup.programPreset || resolveOnboardingProgramPreset(setup.goal);
      // Every listed preset carries its own program (hybrid included);
      // an unknown id still falls back to DEFAULT_PROGRAM.
      programToSave = presetProgram(programPreset);
    }

    programToSave = preserveRehearsal(program, programToSave);

    if (!demoMode) {
      // Setup only counts once it's saved: on a failed save the wizard stays on its last step
      // and Finish retries. Settings (the onboarded flag) only save after the
      // program does, so a half-saved setup never marks the account set up.
      // Setup's own fields land together in one server-side merge
      // (patchSettings), so the account's other stored settings are kept even
      // when this device's copy is stale or the defaults (a failed read).
      const onboardingPatch = {
        setup: mergedSettings.setup,
        onboarded: mergedSettings.onboarded,
        goals: mergedSettings.goals,
        ...(setup.builderPrefs ? { programBuilder: mergedSettings.programBuilder } : {}),
      };
      let programRes, settingsRes;
      try {
        programRes = await saveProgram(programToSave);
        if (!current()) return;
        settingsRes = programRes?.error ? null : await patchSettings(onboardingPatch);
      } catch (e) {
        programRes = { error: e?.message || "save failed" };
      }
      if (!current()) return;
      if (programRes?.error || settingsRes?.error) {
        showToast("Setup didn't save. Check your connection and tap Go to Today again.");
        return;
      }
    }
    clearSetupDraft(owner);
    setShowTutorial(false);
    setProgram(programToSave);
    setSettings(mergedSettings);
    if (!demoMode && user?.id) {
      writeCache(user.id, {
        entries: data,
        program: programToSave,
        settings: mergedSettings,
        myUsername,
      });
    }
    // Land the athlete on Today with their first task ready.
    setOverlay(null);
    navigateTo("Today");
    setSelectedDay(null);
    showToast("Setup complete");
  };

  // The theme follows the account once its settings are known, and the
  // phone while signed out. This device keeps the account's choice so the
  // next cold start paints it at once (see App); until this account's
  // settings are known, the launch's theme stays.
  const themeOwner = !demoMode && user && loadedOwner === user.id ? user.id : null;
  const accountTheme = demoMode ? (loaded && settings.theme) || DEMO_SETTINGS.theme
    : user === null ? SYSTEM_THEME
    : themeOwner ? settings.theme || SYSTEM_THEME
    : null;
  useEffect(() => {
    if (!accountTheme) return;
    onThemeChange(accountTheme);
    if (themeOwner) rememberDeviceTheme(themeOwner, accountTheme);
    else if (!demoMode) forgetDeviceTheme();
  }, [accountTheme, themeOwner, demoMode, onThemeChange]);

  // A theme from Settings shows at once and is merged into the stored
  // settings on the server. Saving this device's whole settings object could
  // overwrite newer settings saved from another device. Saves go one at a
  // time, in the order chosen, so the server ends on the last one that
  // succeeded; when the latest choice fails, the app and this device go back
  // to the theme the server last stored, not to an earlier unsaved choice.
  const latestThemeChoice = useRef(0);
  const themeSaves = useRef(Promise.resolve());
  // This device's copy of the account (appDataCache) paints the next launch,
  // and sets the theme the device keeps, until the server answers. Only its
  // theme changes here, and only in a copy that exists.
  const cacheTheme = (owner, theme) => {
    const cached = readCache(owner);
    if (cached?.settings) writeCache(owner, { ...cached, settings: { ...cached.settings, theme } });
  };
  const handleThemeChange = async (newThemeId) => {
    const choice = ++latestThemeChoice.current;
    onThemeChange(newThemeId);
    setSettings(prev => ({ ...prev, theme: newThemeId }));
    if (demoMode) return;
    const owner = user?.id;
    const session = localBackupSession.current;
    const sameAccount = () => Boolean(owner) && session === localBackupSession.current;
    // A choice still waiting when another account signs in is never sent.
    const save = themeSaves.current.then(() => sameAccount() ? patchSettings({ theme: newThemeId }) : { error: "Account changed" });
    themeSaves.current = save.catch(() => {});
    const res = await save.catch(error => ({ error }));
    // Another account owns the theme now.
    if (!sameAccount()) return;
    if (!res?.error) confirmedTheme.current = newThemeId;
    // A later choice owns what shows. The cached copy still takes a theme the
    // server confirmed, so a launch before that choice settles paints it.
    if (choice !== latestThemeChoice.current || !accountReadyRef.current) {
      if (!res?.error) cacheTheme(owner, newThemeId);
      return;
    }
    if (res?.error) {
      const stored = confirmedTheme.current || SYSTEM_THEME;
      setSettings(prev => ({ ...prev, theme: stored }));
      rememberDeviceTheme(owner, stored);
      cacheTheme(owner, stored);
      showToast("Theme not saved. Check your connection and try again.");
      return;
    }
    writeCache(owner, { entries: data, program, settings: { ...settingsRef.current, theme: newThemeId }, myUsername });
  };

  // Save updated program to Supabase + local state
  const handleSaveProgram = async (incomingProgram, { savedMessage = "Program saved" } = {}) => {
    const newProgram = preserveRehearsal(program, incomingProgram);
    setSaving(true);
    if (demoMode) {
      setProgram(newProgram);
      setSaving(false);
      showToast("Demo program updated locally");
      return true;
    }
    const res = await saveProgram(newProgram);
    setSaving(false);
    if (res.error) { showToast(res.error || "Program save error"); return false; }
    setProgram(newProgram);
    // Keep cache warm after successful program save
    if (user?.id) {
      writeCache(user.id, {
        entries: data,
        program: newProgram,
        settings,
        myUsername,
      });
    }
    showToast(savedMessage);
    return true;
  };
  // A race result's paces, written into the race plan.
  const applyRaceToPaces = (benchmark) => {
    if (!program?.__raceBuild || !benchmark) return Promise.resolve(false);
    return handleSaveProgram(changeHybridRacePlan(program, { ...program.__raceBuild, benchmark }, data, currentDayKey), { savedMessage: "Training paces updated" });
  };

  // Apply a Program Builder V2 generated plan. Explicit user action from
  // the builder panel's Apply button — nothing here runs before Apply. Saves the
  // generated program via the existing program path AND merges the builder
  // preferences into settings.programBuilder WITHOUT clobbering other settings.
  const handleApplyGeneratedProgram = async ({ program: incomingProgram, preferences }) => {
    const generatedProgram = preserveRehearsal(program, incomingProgram);
    const builderPatch = { programBuilder: { ...settingsRef.current.programBuilder, ...preferences } };
    if (demoMode) {
      setProgram(generatedProgram);
      setSettings(prev => ({ ...prev, ...builderPatch }));
      showToast("Demo plan applied locally");
      return true;
    }
    setSaving(true);
    const res = await saveProgram(generatedProgram);
    if (res.error) { setSaving(false); showToast(res.error || "Program save error"); return false; }
    // Program is saved; persist preferences too. If preferences fail we keep the
    // applied program and surface a softer message rather than rolling back.
    const sres = await patchSettings(builderPatch);
    setSaving(false);
    setProgram(generatedProgram);
    setSettings(prev => ({ ...prev, ...builderPatch }));
    if (user?.id && accountReadyRef.current) {
      writeCache(user.id, { entries: data, program: generatedProgram, settings: { ...settingsRef.current, ...builderPatch }, myUsername });
    }
    showToast(sres?.error ? "Plan applied · prefs not saved" : "Plan applied");
    return true;
  };

  // Export / import helpers
  // Note: one line about what the file holds (an incomplete export),
  // shown on the export screen and in the "Shared" toast. A separate toast
  // would sit under the full-screen export screen, or be replaced by "Shared".
  const [importing, setImporting] = useState(null);
  const beginBackup = () => {
    if (demoMode || integrationAccountReady) return backupSession(accountOwner);
    const session = localBackupSession.current;
    return () => Boolean(localAccountReady && session && session.owner === accountOwner && localBackupSession.current === session);
  };
  const deliver = async (current, text, filename, mime, label, note = null) => {
    if (!current()) return;
    try {
      const file = new File([text], filename, { type: mime });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        if (current()) showToast(note ? `Shared. ${note}` : "Shared");
        return;
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
    if (!current()) return;
    try {
      const blob = new Blob([text], { type: mime });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {}
    setExportModal({ owner: accountOwner, text, filename, label, note });
  };

  // Exports cover the whole history. In-memory `data` is the 180-day
  // boot window plus whatever older history the background hydrate merged, so
  // after a failed hydrate a "Full Backup" was quietly short. Page everything
  // from the server and lay the in-memory map over it: queued or unsaved local
  // edits win, and nothing in memory is lost if the fetch comes back partial.
  const loadFullHistory = async (current) => {
    if (!current()) return null;
    if (demoMode) return { history: data, note: null };
    if (offlineIdentity) return { history: data, note: "Offline export includes the history saved on this device." };
    const initial = currentEntries.current;
    const pendingAtStart = entryQueue.pending();
    let server = {};
    let complete = false;
    try { ({ entries: server, complete } = await loadAllEntriesChecked(accountOwner)); } catch { /* keep what's in memory */ }
    if (!current()) return null;
    // A second device may have changed a previously cached day. Keep fresh
    // server values unless this phone actually edited the day during export.
    const currentDays = currentEntries.current;
    const edited = Object.fromEntries(Object.entries(currentDays).filter(([date, day]) => day !== initial[date]));
    const merged = { ...currentDays, ...server, ...pendingAtStart, ...edited, ...entryQueue.pending() };
    return {
      history: Object.fromEntries(Object.keys(merged).sort().map((key) => [key, merged[key]])),
      note: complete ? null : "The server couldn't be reached, so this has only what's on this device.",
    };
  };
  const exportJSON = async () => {
    const current = beginBackup();
    const result = await loadFullHistory(current);
    if (result && current()) return deliver(current, JSON.stringify(createTrainingBackup({ entries: result.history,
      program: program || DEFAULT_PROGRAM, settings: settingsRef.current, complete: !result.note })), `athlete_data_${getTodayKey()}.json`, "application/json", "JSON Backup", result.note);
  };
  const exportCSV = async () => {
    const current = beginBackup();
    const result = await loadFullHistory(current);
    if (result && current()) return deliver(current, entryStatsCsv(result.history), `athlete_stats_${getTodayKey()}.csv`, "text/csv", "CSV Export", result.note);
  };

  const importFromText = (text, current = beginBackup(), fromFile = false) => {
    if (!current()) return;
    if (typeof text !== "string") return "Could not read the backup.";
    if (!fromFile && new Blob([text]).size > PASTE_LIMIT_BYTES) return "For backups over 50 MB, choose Import from a file.";
    let raw;
    try { raw = JSON.parse(text); } catch {
      return fromFile ? "This file does not contain valid JSON. Choose a JSON backup file." : "Invalid JSON. Paste the full text of your backup.";
    }
    const backup = readTrainingBackup(raw);
    if (backup.error) return backup.error;
    setRestorePreview({ owner: accountOwner, current, backup });
    setImportOpen(false);
  };

  const confirmRestore = async () => {
    const { backup, current } = restorePreview;
    if (!current() || restoreLock.current) return;
    if (!demoMode && (!integrationAccountReady || refreshing)) return "Reconnect and finish syncing this account before restoring.";
    if (!demoMode && Object.keys(entryQueue.pending()).length) {
      entryQueue.retry();
      return "Sync your pending changes before restoring. Then try again.";
    }
    restoreLock.current = true;
    setImporting({ owner: accountOwner, current });
    const resumeUploads = !demoMode && entryQueue.pauseUploads();
    try {
      if (!demoMode) {
        await entryQueue.whenIdle();
        if (!current()) return;
        const res = await restoreTrainingBackup(backup, accountOwner);
        if (!current()) return;
        if (res.error) return res.error;
      }
      const imported = { ...hydrateEntryDays(backup.entries), ...(!demoMode && entryQueue.pending()) };
      const nextSettings = { ...settingsRef.current, ...backup.preferences };
      // The restored days are the server's copies now (a day edited during
      // the restore keeps the copy its edit was made on).
      if (!demoMode) rememberServerDays(accountOwner, omitDays(backup.entries, entryQueue.pending()));
      setData(previous => ({ ...previous, ...imported }));
      if (!backup.legacy) {
        // A program the file couldn't hold stays as it is.
        if (backup.program) setProgram(backup.program);
        setSettings(nextSettings);
        // The restore wrote the file's preferences, theme included.
        if (!demoMode) confirmedTheme.current = nextSettings.theme ?? null;
      }
      if (!demoMode) {
        const cached = readCache(accountOwner);
        writeCache(accountOwner, { entries: { ...cached?.entries, ...currentEntries.current },
          program: backup.program ?? program, settings: nextSettings, myUsername });
      }
      setRestorePreview(null);
      showToast(demoMode ? "Backup restored in demo" : "Backup restored");
    } catch { if (current()) return "Restore could not be confirmed. Keep the file and try again."; }
    finally {
      if (resumeUploads) resumeUploads();
      restoreLock.current = false;
      setImporting(previous => previous?.current === current ? null : previous);
    }
  };

  const clearFileImport = () => {
    activeFileRead.current = null;
    setFileImportError(null);
  };

  const importFile = event => {
    clearFileImport();
    const file = event.target.files[0];
    event.target.value = "";
    const session = beginBackup();
    if (!file || !session()) return;
    const reader = new FileReader();
    activeFileRead.current = reader;
    const current = () => activeFileRead.current === reader && session();
    const report = message => {
      if (current()) setFileImportError({ owner: accountOwner, session, message });
    };
    reader.onload = () => {
      if (!current()) return;
      const error = importFromText(reader.result, session, true);
      if (error) report(error);
    };
    const readFailed = () => report("Could not read the backup file. Choose the file again.");
    reader.onerror = readFailed;
    try { reader.readAsText(file); } catch { readFailed(); }
  };

  // Funnel: mark the wearable-connected step once per session. Lives
  // above ALL early returns (rules-of-hooks); the derivation is inlined here
  // because the render-side `ouraConnected` const is computed after them.
  useEffect(() => {
    const connected = settings?.ouraConnected === true || ouraRecovery != null;
    if (connected && loaded) logFunnelEvent("oura_connected");
  }, [settings?.ouraConnected, ouraRecovery, loaded]);

  if (user === undefined) return (
    <div className="ot" style={{ alignItems: "center", justifyContent: "center" }}>
      <p className="t-s c2" role="status">Loading…</p>
    </div>
  );
  if (showDemo) return <Suspense fallback={null}><DemoPage signedIn={Boolean(user)} onClose={() => { try { history.replaceState(null, "", window.location.pathname + window.location.search); } catch {} setShowDemo(false); }} /></Suspense>;
  if (!user && !demoMode) return <AuthScreen initialNotice={accountNotice} onAuthed={u => { setAccountNotice(""); void setWhoopBluetoothOwner(u?.id ?? null); setUser(u); }} />;

  const yesterdayKey = (() => {
    const d = new Date(); d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  })();

  // First-week baseline state for the additive per-tab guidance banners. Gated on
  // `loaded` so a tab never flashes a banner before its real data resolves.
  const ouraConnected = settings?.ouraConnected === true || ouraRecovery != null;
  // Day Zero — per-tab zero states. Computed every render (cheap:
  // key scans over the entries map); gated on `loaded` at the render sites so
  // specimens never flash during boot. Demo mode counts as real data.
  const dayZero = detectDayZero({ data, settings, ouraConnected, demoMode });
  const noWorkouts = localAccountReady && !hasWorkoutHistory;
  const explored = exploringOwner === accountOwner;
  // On the iPhone Duo the first workout is one of Today's entries, so there the
  // welcome is only for someone without a plan.
  const showWelcome = noWorkouts && !logDate && !explored && !(duo.position && isOnboarded(settings));
  const welcomeOnly = showWelcome && !isOnboarded(settings) && !program?.__climbs?.[todayKey];
  const openProgramSetup = () => { setQuickWorkout(null); setShowTutorial(true); };
  const quickKind = localAccountReady && quickWorkout?.owner === accountOwner && quickWorkout.kind;
  // The retry panel's "Try again": run the launch again for this account.
  // Loading state first, so the tabs show their skeletons, not samples built
  // from the defaults, until the account answers.
  const retryBoot = () => { hasLoadedRef.current = null; setLoaded(false); setAccountUnavailable(null); setBootAttempt((n) => n + 1); };
  const handleDeleteAccount = async password => {
    if (demoMode || !integrationAccountReady) throw new Error("Open your signed-in profile to delete your account.");
    const owner = accountOwner;
    const current = backupSession(owner);
    await requestDeletion(owner, password, current);
    markDeletedForCleanup(owner);
    const receipt = "Your 0VERTRAINED account has been deleted.";
    if (current()) {
      entryQueue.open(null);
      hasLoadedRef.current = null;
      setLoadedOwner(null);
      setAccountNotice(receipt);
      window.location.hash = "signin";
      void nativePlugin("OTWidget")?.update({ cards: "[]" })?.catch(() => {});
      void setWhoopBluetoothOwner(null);
      // Supabase's local scope removes this device's auth session after the server deletes the identity.
      const signingOut = supabase.auth.signOut({ scope: "local" });
      clearCachedUserId();
      setUser(previous => previous?.id === owner ? null : previous);
      await signingOut.catch(() => {});
    }
    const cleaned = await cleanDeletedDevice(owner);
    if (!cleaned) setAccountNotice(previous => previous === receipt
      ? "Your account has been deleted. Reopen the app to finish removing local data. On iPhone, install the latest version and unlock the phone."
      : previous);
  };
  const handleLogout = async () => { if (!demoMode) { const id = user?.id || hasLoadedRef.current; await logOut(); void setWhoopBluetoothOwner(null); clearLoggedOutDevice(id); } setUser(demoMode ? DEMO_USER : null); hasLoadedRef.current = null; };
  const firstWeek = loaded && isFirstWeekUser(settings, data);
  const appLoadState = resolveLoadState({ loaded, refreshing });


  const isPastDay = Boolean(logDate) && logDate !== getTodayKey();
  const shortDay = (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const closeOverlay = () => {
    setOverlay(null);
    setEditionAsked(false);
    const top = tabScrollPositions.current[tab] ?? 0;
    requestAnimationFrame(() => window.scrollTo({ top, left: 0, behavior: "auto" }));
  };
  // What the top bar shows: the screen's own request first, then the overlay,
  // then the tab.
  const tabBar = overlay === "profile" && PROFILE_TITLES[profileView] ? { title: PROFILE_TITLES[profileView], back: "Profile", onBack: () => setProfileView("home") }
    : overlay === "profile" ? { title: "Profile", close: "Close", onClose: closeOverlay }
    : overlay === "recovery" ? { title: "Recovery", back: tab, onBack: closeOverlay }
    : tab === "Today" && isPastDay ? { title: shortDay(new Date(`${logDate}T12:00:00`)), sub: " · past day" }
    : { title: tab, sub: tab === "Today" || tab === "Fuel" ? ` · ${shortDay(new Date())}` : "" };
  const bar = (!overlay && screenBar) || tabBar;
  const logActions = coachEnabled ? [...QUICK_ACTIONS, COACH_ACTION] : QUICK_ACTIONS;
  const changeTab = (t) => {
    // The tab that is showing, tapped again: back to its first screen, at the
    // top. Train checks its editor for unsaved changes first; Progress goes
    // back from any depth; the other tabs go back from the screen they have open.
    if (t === tab && !overlay) {
      setSheetOpen(false);
      if (t === "Train") setTrainHome((n) => n + 1);
      else if (t === "Progress") setProgressHome((n) => n + 1);
      else screenBar?.onBack?.();
      tabScrollPositions.current[t] = 0;
      window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
      return;
    }
    setClimbHistoryRequest(null); setTrainLanding(null); navigateTo(t); setSelectedDay(null);
  };
  // The Sunday Edition is drawn from wearable mornings, so its doors show only
  // on a connected account, and only while an edition is out.
  const openEdition = ouraConnected && !dayZero.recovery.isZero && editionWindow(new Date()).available
    ? () => { setEditionAsked(true); navigateTo("Recovery"); }
    : null;

  const startToday = () => { setLogDate(null); navigateTo("Today"); setTodayIntent({ kind: "workout", nonce: Date.now() }); };

  // On the iPhone Duo each tab's first screen is one of the two designs in
  // src/duo, with its own heading. A past day and a tab with nothing in it
  // yet keep the phone's screens, beside the same strip.
  const duoScreen = Boolean(duo.position) && !overlay && !screenBar && loaded && !accountUnavailable && (
    tab === "Today" ? !showWelcome && !isPastDay
    : tab === "Fuel" ? !dayZero.fuel.isZero
    : tab === "Progress" ? !dayZero.progress.isZero
    : true);
  const duoShell = duo.position ? {
    ...duo,
    firstWeek,
    status: syncState({ isOnline, saving: saving || entrySync.uploading, pendingCount: Object.keys(pendingSaves).length, demoMode, storageRisk: entrySync.storageRisk }),
    onProfile: openProfile,
    onLog: () => setSheetOpen(true),
  } : null;
  // Today's read of the day, while it is still this account's and this day's.
  const callToday = todayCall?.dateKey === currentDayKey && todayCall.owner === (user?.id ?? null) ? todayCall : null;
  // What the strip offers on a screen with no next step of its own: today's
  // session, then food until the protein is in. Before anything is logged
  // Today is a welcome, and the next step is the first workout.
  const nextStep = () => {
    if (welcomeOnly) return { go: "log", icon: "plus", words: "Log workout", label: "Log your first workout" };
    const training = trainingStep(buildTrainWeek({ program: recoveryProgram, entries: data, todayKey: currentDayKey }).find((day) => day.when === "today"));
    if (training) return { go: "train", ...training };
    const day = data[currentDayKey] || {};
    const { protein } = buildOperatingTargets({ mode: day.intelligence?.physiqueOS?.mode || callToday?.mode, goals: settings?.goals, settings });
    const left = Math.round(protein - (Number(day.nutrition?.protein) || 0));
    return left > 0 ? { go: "eat", icon: "fuel", words: "Eat next", label: `Eat next: ${left} grams of protein to go` } : null;
  };
  const duoStep = duo.position && loaded && !accountUnavailable ? nextStep() : null;
  const takeStep = () => {
    if (duoStep.go === "log") openQuickWorkout("choose");
    else if (duoStep.go === "eat") changeTab("Fuel");
    else startToday();
  };

  return (
    <ProContext.Provider value={pro}><div className={`ot ovt-app-shell${isDesktop ? "" : " has-tabs"}${duoScreen ? " d-own" : ""}`}>
      <a className="skip" href="#main">Skip to content</a>
      {showTutorial && (demoMode || localAccountReady) && (
        <Suspense fallback={null}>
          <Tutorial owner={demoMode ? null : user?.id} onComplete={handleTutorialComplete} onClose={() => setShowTutorial(false)} />
        </Suspense>
      )}
      <Header hidden={duoScreen} title={bar.title} sub={bar.sub} back={bar.back} onBack={bar.onBack} close={bar.close} onClose={bar.onClose} storageRisk={entrySync.storageRisk} saving={saving || entrySync.uploading} demoMode={demoMode} onOpenProfile={overlay === "profile" && !isDesktop ? undefined : openProfile} isOnline={isOnline} pendingSaves={pendingSaves} currentTab={overlay === "profile" ? null : tab} onTabChange={changeTab} onQuickAction={() => setSheetOpen(true)} onOpenPalette={() => setPaletteOpen(true)} tabsOrder={TABS_ORDER} />
      {integrationAccountReady && <LiveLiftMirror key={accountOwner} owner={accountOwner} />}
      {appLoadState.showRefreshing && <RefreshingBar label="Refreshing your latest data in the background" />}

      <AppMain overlay={overlay} tab={tab} profilePage={overlay === "profile" && PROFILE_TITLES[profileView] ? profileView : null} title={bar.title} back={bar.back} enabled={!isDesktop} id="main" tabIndex={-1} style={{ outline: "none", display: "flex", flexDirection: "column", flex: "1 1 auto", minWidth: 0 }}>
        {isDesktop && <ScreenTitle bar={bar} />}

        {/* Profile: account, settings and data, behind the top bar on every screen. */}
        {overlay === "profile" && (
          <div className={!accountUnavailable && loaded ? "tab-screen" : "legacy-screen"} style={isBroadsheet ? { maxWidth: "var(--ovt-content-width)" } : undefined}>
            {accountUnavailable ? <AccountUnavailable reason={accountUnavailable} onRetry={retryBoot} onLogout={handleLogout} /> : !loaded ? <AccountLoading /> : (<>
            <BaselineBanner tab="More" firstWeek={firstWeek} settings={settings} entries={data} program={liveProgram} ouraConnected={ouraConnected} />
            <ErrorBoundary label="Profile">
            <Suspense fallback={<LoadingShell plan={getSkeletonPlan("Profile")} />}>
            <ProfileScreen
              owner={integrationAccountReady ? accountOwner : null} view={profileView} onView={setProfileView}
              username={myUsername} demoMode={demoMode}
              exportJSON={exportJSON} exportCSV={exportCSV} fileRef={fileRef}
              fileImportError={fileImportError?.owner === accountOwner && fileImportError?.session() ? fileImportError.message : null}
              onPasteImport={() => setImportOpen(accountOwner)}
              onSettings={(section) => openSettings(section || null, null, "Profile")}
              onLogout={handleLogout} onDelete={handleDeleteAccount}
              settings={settings}
              allData={data}
              showToast={showToast}
              onSaveCoachPreferences={handleSaveCoachPreferences}
              onSaveCoachingSettings={handleSaveCoachingSystemSettings}
            />
            </Suspense>
            </ErrorBoundary>
            </>)}
          </div>
        )}

        {/* Recovery: the detail behind the call, one level down from the tab it was opened on. */}
        {overlay === "recovery" && (
          <div className={!accountUnavailable && loaded && !dayZero.recovery.isZero ? "tab-screen" : "legacy-screen"}>
            <ErrorBoundary label="Recovery">
            <Suspense fallback={<LoadingShell plan={getSkeletonPlan("Recovery")} />}>
            {accountUnavailable ? <AccountUnavailable reason={accountUnavailable} onRetry={retryBoot} /> : loaded && dayZero.recovery.isZero
              ? <DayZeroSpecimen tab="Recovery" onAction={() => openSettings("integrations")} />
              : <><BaselineBanner tab="Recovery" firstWeek={firstWeek} settings={settings} entries={data} program={liveProgram} ouraConnected={ouraConnected} /><RecoveryDashboard key={accountOwner} integrationRevision={integrationRevision} data={data} settings={settings} yesterdayKey={yesterdayKey} appLoaded={loaded} userId={user?.id} todayKey={currentDayKey} todayName={getDayName()} onOpenCheckin={openCheckin} programDay={recoveryProgram?.[getDayName()] || DEFAULT_PROGRAM[getDayName()]} todayPlan={recoveryProgram?.[getDayName()]?.type || null} onOpenIntegrations={() => openSettings("integrations", null, "Recovery")} openEdition={editionAsked} onEditionClosed={() => setEditionAsked(false)} onLoaded={(out) => acceptRecoveryLoad(out, accountOwner)} todayCall={todayCall && todayCall.owner === (user?.id ?? null) && todayCall.dateKey === getTodayKey() ? todayCall : null} /></>}
            </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {!overlay && (
          /* key={tab} resets the boundary on tab switch, so a crash in one tab
             never leaves another tab stuck on the fallback. */
          <ErrorBoundary key={tab} label={`${tab} tab`}>
          <Suspense fallback={<LoadingShell plan={getSkeletonPlan(tab)} />}>
          {accountUnavailable ? <div className="legacy-screen"><AccountUnavailable reason={accountUnavailable} onRetry={retryBoot} /></div> : (<>
          {tab === "Today" && (
            <div className={loaded && !welcomeOnly ? "tab-screen" : "legacy-screen"}>
            {showWelcome && <WorkoutWelcome owner={accountOwner} onChoose={openQuickWorkout}
              onPlan={isOnboarded(settings) ? null : openProgramSetup} onExplore={() => setExploringOwner(accountOwner)} />}
            {localAccountReady && !showWelcome && !isOnboarded(settings) && !logDate && !duoScreen && (
              <div className="first-workout-links first-workout-shortcuts">
                <button className="btn btn-p" type="button" onClick={() => openQuickWorkout("choose")}>Log a workout</button>
                <button className="btn btn-g" type="button" onClick={openProgramSetup}>Build my program</button>
              </div>
            )}
            {!welcomeOnly && <TodayTab renderNextSession={renderNextSession} owner={demoMode ? "demo" : localAccountReady ? accountOwner : null} onLogWorkout={localAccountReady ? () => openQuickWorkout("choose") : undefined} reminderOwner={integrationAccountReady ? accountOwner : null} onOpenClimb={() => { setClimbHistoryRequest(null); setTrainLanding("climb"); navigateTo("Train"); }} onOpenRehearsal={() => { setClimbHistoryRequest(null); setTrainLanding("rehearsal"); navigateTo("Train"); }} key={accountOwner} integrationRevision={integrationRevision} todayName={todayName} todayData={todayData} updateToday={updateToday} updateEntryAtDate={updateEntryAtDate} showToast={showToast} onExport={exportJSON} loaded={loaded} program={liveProgram} baseProgram={program} onSaveProgram={handleSaveProgram} onUseRaceForPaces={applyRaceToPaces} settings={settings} allData={data} logDate={logDate} setLogDate={setLogDate} ouraRecovery={ouraRecovery} wearableSample={wearableSample} setTab={navigateTo} onChangeStartDate={() => { setTrainLanding("block"); navigateTo("Train"); }} saving={saving || entrySync.uploading} storageRisk={entrySync.storageRisk} isOnline={isOnline} savePending={Boolean(pendingSaves[todayKey])} intent={todayIntent} onIntentHandled={() => setTodayIntent(null)} onOpenEdition={openEdition} duo={showWelcome ? null : duoShell} onBuildProgram={isOnboarded(settings) ? null : openProgramSetup} recoveryLoad={currentLoad} onCall={(read) => setTodayCall({ ...read, owner: user?.id ?? null })} />}
            </div>
          )}
          {tab === "Train" && (
            <TrainTab
              key={(accountOwner || "demo") + (trainLanding || "home")} initialView={trainLanding} homeRequest={trainHome} initialHealthRun={trainLanding === "climb" && climbHistoryRequest?.owner === accountOwner ? climbHistoryRequest?.run : null}
              watchQueueOwner={localAccountReady ? accountOwner : null}
              owner={demoMode ? "demo" : localAccountReady ? accountOwner : null} onSaveClimbAttempt={saveClimbAttempt} onSaveRehearsalAttempt={saveRehearsalAttempt}
              program={program} liveProgram={recoveryProgram} nextProgram={nextWeekProgram} duo={duoShell} entries={data} settings={settings}
              onSaveProgram={handleSaveProgram} onApplyGeneratedProgram={handleApplyGeneratedProgram}
              onStartToday={startToday}
              onOpenDay={(dateKey) => { setLogDate(dateKey); navigateTo("Today"); }}
            />
          )}
          {tab === "Fuel" && (
            <div className={loaded && !dayZero.fuel.isZero ? "tab-screen" : "legacy-screen"}>
            {loaded && dayZero.fuel.isZero
              ? <DayZeroSpecimen tab="Fuel" onAction={() => setShowTutorial(true)} />
              : <><BaselineBanner tab="Fuel" firstWeek={firstWeek && !duoScreen} settings={settings} entries={data} program={liveProgram} ouraConnected={ouraConnected} /><FuelTab key={todayKey} settings={settings} todayData={todayData} updateToday={updateToday} updateEntryAtDate={updateEntryAtDate} showToast={showToast} todayKey={todayKey} loaded={loaded} data={data} onPatchSettings={handlePatchSettings} duo={duoShell} dayMode={todayKey === currentDayKey ? callToday?.mode : null} /></>}
            </div>
          )}
          {tab === "Progress" && (
            <div className={loaded && !dayZero.progress.isZero ? "tab-screen" : "legacy-screen"}>
            {!dayZero.progress.isZero && <BaselineBanner tab="Progress" firstWeek={firstWeek && !duoScreen} settings={settings} entries={data} program={liveProgram} ouraConnected={ouraConnected} />}
            <ProgressTab duo={dayZero.progress.isZero ? null : duoShell} progressInfo={dayZero.progress} homeRequest={progressHome} onRaceClimb={run => { setClimbHistoryRequest({ owner: accountOwner, run }); setTrainLanding("climb"); navigateTo("Train"); }} owner={integrationAccountReady ? accountOwner : null} data={data} settings={settings} program={recoveryProgram} baseProgram={program} loaded={loaded} updateEntryAtDate={updateEntryAtDate} showToast={showToast} onOpenDay={(dateKey) => { setLogDate(dateKey); navigateTo("Today"); }} onOpenEdition={openEdition} onOpenBlock={() => { setTrainLanding("block"); navigateTo("Train"); }} />
            </div>
          )}
          </>)}
          </Suspense>
          </ErrorBoundary>
        )}
      </AppMain>

      <BottomNav currentTab={overlay === "profile" ? null : tab} onTabChange={changeTab} tabsOrder={TABS_ORDER} onQuickAction={() => setSheetOpen(true)} action={duoStep} onAction={takeStep} />

      {isBroadsheet && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          actions={logActions}
          tabs={TABS_ORDER}
          onAction={handleQuickAction}
          onNavigate={(t) => { setPaletteOpen(false); setOverlay(null); navigateTo(t); setSelectedDay(null); }}
        />
      )}
      <QuickActionSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        actions={logActions}
        onAction={handleQuickAction}
      />
      <Sheet open={quickKind === "choose"} title="Log a workout" onClose={() => setQuickWorkout(null)}>
        <WorkoutChoices onChoose={openQuickWorkout} />
      </Sheet>
      {(quickKind === "lift" || quickKind === "cardio") && (
        <Suspense fallback={<LoadingShell plan={getSkeletonPlan("Today")} />}>
          <FirstWorkoutLogger renderNextSession={renderNextSession} key={accountOwner + quickKind} initialKind={quickKind} entries={data}
            todayKey={currentDayKey} unit={weightUnit(settings)} isOnline={isOnline} onSave={saveQuickWorkout}
            onClose={() => setQuickWorkout(null)} onPlan={isOnboarded(settings) ? undefined : openProgramSetup} />
        </Suspense>
      )}

      <div className="toast-dock">
        {appUpdateReady && <UpdateNotice onReload={() => window.location.reload()} onDismiss={() => setAppUpdateReady(false)} />}
        {toast && <Toast action={toast.action} onAction={() => { toast.onAction?.(); setToast(null); }}>{toast.text}</Toast>}
      </div>
      <input ref={fileRef} type="file" accept=".json" aria-label="Import data from JSON file" style={{ display:"none" }} onClick={clearFileImport} onChange={importFile} />
      {exportModal && exportModal.owner === accountOwner && <ExportModal modal={exportModal} onClose={() => setExportModal(null)} showToast={showToast} />}
      {settingsOpen && accountReady && <Suspense fallback={null}><SettingsScreen key={accountOwner} owner={integrationAccountReady ? accountOwner : null} integrationRevision={integrationRevision} settings={settings} onSave={handleSaveSettings} onPatch={handlePatchSettings} onClose={() => setSettingsOpen(false)} busy={settingsBusy} onThemeChange={handleThemeChange} currentTheme={themeId} initialSection={settingsLanding.section} notice={settingsLanding.notice} backLabel={settingsLanding.from} loggedDays={countLoggedDays(data)} currentTab={tab} /></Suspense>}
      {restorePreview?.owner === accountOwner && restorePreview?.current() && <RestorePreview backup={restorePreview.backup}
        busy={importing?.owner === accountOwner} onConfirm={confirmRestore} onClose={() => !restoreLock.current && setRestorePreview(null)} />}
      {importOpen && importOpen === accountOwner && <ImportModal busy={importing?.owner === accountOwner} onImport={importFromText} onClose={() => setImportOpen(false)} />}
      {/* Remounting the chat resets permission and attachment selections. */}
      {coachEnabled && coachOpen && <Suspense fallback={null}><Coach key={user?.id} data={data} settings={settings} todayKey={todayKey} userId={user?.id} open={coachOpen} onClose={() => setCoachOpen(false)} /></Suspense>}
    </div></ProContext.Provider>
  );
}


// Today Tab
// Daily Coach Hero
// Shown in place of the tabs and Profile while the account can't be
// loaded (see accountUnavailable in AppInner). Nothing behind it may run off
// default settings: no setup, no samples, no settings or program saves.
const ACCOUNT_UNAVAILABLE_COPY = {
  unreachable: { title: "Couldn't reach your account", body: "The server didn't answer, and nothing from this account is saved on this device yet. Your data is safe. Check your connection and try again." },
  missing: { title: "Your account isn't set up yet", body: "Signing up didn't finish on the server, so there's nothing to load yet. Try again in a moment." },
  cap: { title: "Your account isn't set up yet", body: "New accounts are paused right now, so account setup is too. Nothing is lost. Try again later." },
};
function AccountUnavailable({ reason, onRetry, onLogout }) {
  const copy = ACCOUNT_UNAVAILABLE_COPY[reason] || ACCOUNT_UNAVAILABLE_COPY.unreachable;
  return (
    <section role="alert" data-testid="account-unavailable" className="card" style={{ display: "flex", flexDirection: "column", gap: 12, margin: "12px 16px" }}>
      <h2 className="t-title">{copy.title}</h2>
      <p className="t-b c2">{copy.body}</p>
      <button type="button" className="btn btn-p btn-b" onClick={onRetry}>Try again</button>
      {onLogout && <button type="button" className="btn btn-s btn-b" onClick={onLogout}>Log out</button>}
    </section>
  );
}

// A newer version of the web app is waiting. It sits above any other toast
// until Reload or Dismiss, so an Undo or a failed save still shows.
function UpdateNotice({ onReload, onDismiss }) {
  return (
    <div className="toast mo-toast" role="status" aria-live="polite" data-testid="update-notice">
      <span className="grow">A new version is ready.</span>
      <button type="button" className="btn btn-sm" onClick={onReload} style={{ color: "var(--bg)", textDecoration: "underline" }}>Reload</button>
      <button type="button" className="btn btn-sm" onClick={onDismiss} aria-label="Dismiss" style={{ color: "var(--bg)", paddingInline: 10 }}><Icon name="close" size="s" /></button>
    </div>
  );
}

// At 1024 px and up the tabs sit in the top bar, so the screen's h1 moves into
// the page, with Back or Close beside it when the screen is one level down.
function ScreenTitle({ bar }) {
  return (
    <div className="screen-title">
      {bar.back && <button type="button" className="back" data-nav="back" style={{ marginLeft: 0 }} onClick={bar.onBack}><Icon name="back" size="s" />{bar.back}</button>}
      {bar.close && <button type="button" className="back" style={{ marginLeft: 0, gap: 4 }} onClick={bar.onClose}><Icon name="close" size="s" />{bar.close}</button>}
      <h1 className="t-xl" tabIndex={-1}>{bar.title}</h1>
      {bar.sub && <p className="t-b c2">{bar.sub.replace(/^ · /, "")}</p>}
    </div>
  );
}

// Profile while the account is still loading: its settings aren't
// known yet, so Settings and the program editors wait.
function AccountLoading() {
  return <p role="status" className="t-b c2" style={{ margin: 0, padding: "24px 16px" }}>Loading your account…</p>;
}

// The first week, while the app learns your normal range: one line above the
// tab saying what the tab needs.
function BaselineBanner({ tab, firstWeek, settings, entries, program, ouraConnected }) {
  if (!firstWeek) return null;
  const es = buildNewUserEmptyState(tab, { settings, entries, program, ouraConnected });
  if (!es) return null;
  return (
    <p className="banner" style={{ margin: "12px 16px 0" }}>
      <span><b>{es.title}.</b> {es.message}</span>
    </p>
  );
}

// A backup to copy, shown after an export: the share sheet or download may
// not be available, and the text is always here to copy by hand.
function ExportModal({ modal, onClose, showToast }) {
  const taRef = useRef();
  const copyAll = async () => {
    try { await navigator.clipboard.writeText(modal.text); showToast("Copied to clipboard"); }
    catch { if (taRef.current) { taRef.current.focus(); taRef.current.select(); } showToast("Select all + copy"); }
  };
  return (
    <Flow label={modal.label} onClose={onClose}>
      <div className="shell" style={{ maxWidth: "var(--ovt-content-width)" }}>
        <TopBar title={modal.label} close="Close" onClose={onClose} />
        <div className="main" style={{ gap: 12 }}>
          <p className="t-b">Copy it and keep it anywhere.{/\.json$/i.test(modal.filename || "") ? " Restore it later from Profile, under Your data." : ""}</p>
          {modal.note && <p className="banner" role="status">{modal.note}</p>}
          <textarea ref={taRef} className="input area n" readOnly rows={12} value={modal.text} aria-label={`${modal.label} text`} onFocus={(e) => e.target.select()} style={{ fontSize: 14 }} />
        </div>
        <div className="foot"><button type="button" className="btn btn-p btn-b" onClick={copyAll}>Copy all</button></div>
      </div>
    </Flow>
  );
}

function RestorePreview({ backup, busy, onConfirm, onClose }) {
  const [error, setError] = useState("");
  const restore = async () => {
    setError("");
    const message = await onConfirm();
    if (message) setError(message);
  };
  const dates = Object.keys(backup.entries).sort();
  return <Flow label="Review backup" onClose={onClose}><div className="shell">
    <TopBar title="Review backup" close="Cancel" onClose={onClose} />
    <div className="main" style={{ gap: 12 }}>
      <h2 className="t-h">{dates.length} {dates.length === 1 ? "training day" : "training days"}</h2>
      {dates.length > 0 && <p className="t-b">{dates[0]} through {dates.at(-1)}. Matching dates will be replaced. Other dates stay in your history.</p>}
      <p className="t-b">{backup.legacy ? "This older backup contains daily logs only." : backup.program ? "Restore the weekly program, its race and session schedule, and the training preferences in this file." : "Restore the training preferences in this file."}</p>
      {!backup.legacy && <p className="t-s c2">Your account and connected devices keep their current settings.</p>}
      {backup.programNotice && <p role="status">{backup.programNotice}</p>}
      {backup.partial && <p role="status">This file was exported with an incomplete history.</p>}
    </div><div className="foot">{error && <p className="err" role="alert">{error}</p>}<button type="button" className="btn btn-p btn-b" disabled={busy} onClick={restore}>{busy ? "Restoring…" : "Restore backup"}</button></div>
  </div></Flow>;
}

// Paste a backup's JSON and import it.
function ImportModal({ onImport, onClose, busy }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const empty = !text.trim();
  return (
    <Flow label="Import from pasted text" onClose={onClose}>
      <div className="shell" style={{ maxWidth: "var(--ovt-content-width)" }}>
        <TopBar title="Import from pasted text" close="Close" onClose={onClose} />
        <div className="main" style={{ gap: 12 }}>
          <p className="t-b">Paste the text of an exported backup (JSON), then import it.</p>
          <label className="field"><span className="lbl">Backup</span><textarea className="input area" rows={10} value={text} aria-invalid={error ? true : undefined} aria-describedby={error ? "paste-backup-error" : undefined} onChange={(e) => { setText(e.target.value); setError(""); }} spellCheck={false} /></label>
        </div>
        <div className="foot">{error && <p className="err" role="alert" id="paste-backup-error">{error}</p>}<button type="button" className="btn btn-p btn-b" disabled={busy || empty} onClick={() => setError(onImport(text) || "")}>{busy ? "Reading…" : "Review backup"}</button></div>
      </div>
    </Flow>
  );
}
export default function App() {
  // The first paint uses the theme this device kept for the signed-in
  // account, so a cold start doesn't flash the other theme (or flip the
  // iPhone's status bar) while the account loads. Signed out, or with nothing
  // kept, it follows the phone's appearance, live, as the static /legal pages
  // do. AppInner's theme effect takes over once it knows the account.
  const [themeId, setThemeId] = useState(() => (isDemoMode() ? DEMO_SETTINGS.theme : deviceTheme() || SYSTEM_THEME));
  return (
    <ThemeProvider themeId={themeId}>
      <ErrorBoundary label="App">
        <ShellProvider>
          <AppInner onThemeChange={setThemeId} />
        </ShellProvider>
      </ErrorBoundary>
    </ThemeProvider>
  );
}
