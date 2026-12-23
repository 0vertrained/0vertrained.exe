import { formatWeight, toDisplayWeight, toStoredWeight, weightField, weightText, weightUnit } from "./weightUnits";
// src/TodayTab.jsx
// Today: how am I, what do I do, where am I on fuel. The check-in folds to a
// line, the call sits under it with the day's one primary action, then the
// plan, the day's progress and the daily log. The pieces private to this
// screen (FirstWeekCard, CardioFields, QuickEdit, DailyLog, CardioNotes,
// ExerciseLogger) live below it.
import { entryFieldPath } from "./entryPath";
import { useState, useEffect, useMemo, useRef, memo, lazy, Suspense } from "react";
import { useMediaQuery, BROADSHEET_QUERY } from "./ui/useMediaQuery";
import { buildWhoopSummary } from "./whoop";
import { perfStart, perfMark } from "./perf";
import { Icon, LinkRow, Switch } from "./ui/ledger";
import { copyToClipboard } from "./clipboard";
import { DEFAULT_PROGRAM, defaultDay, getTodayKey } from "./constants";
import { manualRecoveryForDay, resolveRecovery, computeRecoveryBaseline } from "./recovery";
import { isWhoopConnected, loadWhoopData } from "./whoop";
import { isStravaConnected, loadStravaActivities, groupStravaByDate, selectStravaLedgerSuggestion } from "./strava/dataLoading";
import { StravaCardioRow } from "./sections/StravaCardioRow";
import { isDemoMode } from "./demoData";
import { DEFAULT_SETTINGS } from "./data";
import { isOuraConnected, loadOuraData, normalizeActivity } from "./oura";
import { buildDailyLoads, computeRollingLoads, findUnloggedLoadDays, getLoadZoneInfo } from "./loadModel";
import { buildDecisionContext, getDailyRecommendation } from "./decisionEngine";
import { suggestWorkoutAdjustments } from "./adaptiveTraining";
import { computeStillNeeded } from "./fuelNeeds";
import { MorningCheckin } from "./MorningCheckin";
import { buildTodayDecision, buildDecisionResponseEntry, rememberedReadiness, rememberReadiness } from "./todayDecision";
import { recoveryReadFromLoad, recordRecoveryContext, resolveSharedCall } from "./sharedCall";
import { describeTodayCall } from "./recovery/verdictResolver";
import { getDecisionFeedbackBrief } from "./decisionFeedback";
import { SessionComplete } from "./SessionComplete";
import { LoadingShell } from "./ui/primitives";
import { getSkeletonPlan } from "./uiStability";
import { buildTodayPlan, buildNextAction } from "./todaySummary";
import { CascadeSet } from "./CascadeSet";
import { GhostChip } from "./GhostChip";
import { lastSessionSets, firstEmptyIndex, ghostForSet } from "./setGhosts";
import { buildBoxScore } from "./boxScore";
import { buildAggregatedRecoveryContext } from "./recovery/aggregationModel";
import { flattenProgramLifting, getProgramSessions, usesProgramSessions } from "./programSessions";
import { hasEntry, proposeSet } from "./workout/setFill";
import { sessionPrescription } from "./customTrainingDay";
import { formatPrescription } from "./progressionEngine";
import { addToDay, removeFromDay, withAdded } from "./addedExercises";
import { AddExerciseSheet } from "./AddExercise";
import { OuraBedtimeLine, OuraStressLine } from "./sections/OuraSignals";
import { RunSplits } from "./sections/RunSplits";
import { ZoneReplay } from "./sections/ZoneReplay";
import { buildWearableLoadRows } from "./wearableWorkoutLoad";
import { TRACKING_MODES, completedSetCount, exerciseTargetSummary, isCompletedSet, isExerciseHandled, reconcileExerciseSets, resolveTrackingMode, validateSet } from "./workoutLogging";
import { isFirstWeekUser, countLoggedDays, buildFirstWeekChecklist, summarizeChecklist, buildFirstWeekCoachCopy, buildBetaFeedbackText, resolveDataMode } from "./firstWeekJourney";
import { useDayOps, CallCard, FuelSnapshot, DayProgress, CallSheets } from "./TodayCall";
import { resolveDayMode } from "./physiqueOS";
import { describeRoadTrailWeek } from "./plans/roadTrailHybrid";
import { formatPlanDate, RaceWeekLine } from "./RaceWeekLine";
import { SessionSchedule } from "./MoveSession";
import { TodaySessionTimeline } from "./TodaySessionTimeline";
import { recentQuickSet } from "./firstWorkout/quickWorkout";
import { cardioLabel, cardioModality, cardioResultText, hasCardioResult, isRunCardio, legacyCardioSessionId } from "./cardioLog";
import { paceCheck, paceCheckText } from "./runPaceCheck";
import { tomorrowSummary } from "./tomorrowLine";
import { watchLiftLine, watchLiftSummary } from "./watch/liftSummary";
import { RaceLine, RaceSheet, likelyRaceDistance } from "./RaceResult";
import { normalizeRace, personalBests, raceBestKey, raceLabel, raceMiles, racePace, raceResults } from "./raceResults";
import { formatDuration, formatPace, parseRunTime } from "./runPaces";
import { isRunPlanSpec } from "./runPlanGenerator";
import { datedSessionEdits, movedFrom } from "./weekMoves";
import { readOpenRehearsal } from "./rehearsal/attempts";
import { readCheckin } from "./checkinMorning";
import { buildCallLedger, callReason } from "./callLedger";
import { useTopBar } from "./ui/shell";
import { TodayPages } from "./duo/TodayPages";

// SessionMode is lazy — it only loads when a session actually starts,
// keeping it out of the initial bundle.
const SessionMode = lazy(() => import("./SessionMode").then(m => ({ default: m.SessionMode })));
const CardioSession = lazy(() => import("./CardioSession.jsx").then(m => ({ default: m.CardioSession })));

// First week
// A new account's setup checklist: where the baseline stands, the one next
// step, and the full list behind a disclosure. It never blocks Today. In a
// sheet, which has its own heading, the full list is all there is (`bare`).
function FirstWeekCard({ settings, entries, program, ouraConnected, setTab, onLogWorkout, showToast, bare = false }) {
  const [expanded, setExpanded] = useState(bare);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [note, setNote] = useState("");
  const [fallbackText, setFallbackText] = useState(null);

  const checklist = buildFirstWeekChecklist({ settings, entries, program, ouraConnected });
  const summary = summarizeChecklist(checklist);
  const loggedDays = countLoggedDays(entries);
  const coach = buildFirstWeekCoachCopy({
    loggedDays,
    setupGoal: settings?.setup?.goal,
    dataMode: resolveDataMode(settings, ouraConnected),
  });

  const goTo = item => {
    if (item.id === "log-training" && onLogWorkout) onLogWorkout();
    else if (item.targetTab) setTab?.(item.targetTab);
  };

  const copyFeedback = async () => {
    const text = buildBetaFeedbackText({
      tab: "Today",
      settings,
      loggedDays,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
      note,
    });
    const ok = await copyToClipboard(text);
    if (ok) {
      setFallbackText(null);
      showToast?.("Feedback note copied");
    } else {
      setFallbackText(text);
      showToast?.("Select all, then copy");
    }
  };

  return (
    <section className={bare ? undefined : "card"} data-section="first-week" aria-label={bare ? "Setup" : undefined} aria-labelledby={bare ? undefined : "first-week"} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {!bare && <div className="sec"><h2 id="first-week" className="t-h">Baseline week</h2><span className="t-s c2">{summary.label}</span></div>}
      <p className="t-s c2">
        {summary.complete
          ? "Setup checklist complete. Keep logging to firm up your baseline."
          : "The app is learning what is normal for you. Aim for 3 to 7 logged days."}
      </p>

      {!bare && summary.next && (
        <div className="row" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
          <span className="kv grow"><span className="t-c c2">Next step</span><span className="t-bs">{summary.next.label}</span></span>
          <button type="button" className="btn btn-s btn-sm" onClick={() => goTo(summary.next)}>{summary.next.cta}</button>
        </div>
      )}

      {!bare && (
        <button type="button" className="btn btn-g btn-sm" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} style={{ alignSelf: "flex-start", paddingLeft: 0 }}>
          {expanded ? "Hide checklist" : `Show all steps (${summary.done} of ${summary.total})`}
        </button>
      )}

      {expanded && (
        <>
          <ul className="rows">
            {checklist.map((item) => (
              <li key={item.id} className="row" style={{ alignItems: "flex-start", paddingTop: 4 }}>
                <Icon name={item.status === "done" ? "done" : "open"} className={item.status === "done" ? "good" : "c2"} />
                <span className="kv grow"><span className="t-bs">{item.label}{item.status === "done" && <span className="sr"> (done)</span>}</span><span className="t-s c2">{item.detail}</span></span>
                {item.status !== "done" && <button type="button" className="btn btn-s btn-sm" onClick={() => goTo(item)}>{item.cta}</button>}
              </li>
            ))}
          </ul>
          <div className="kv" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            <h3 className="t-ss">{coach.headline}</h3>
            <p className="t-s c2">{coach.body}</p>
          </div>
        </>
      )}

      <div style={{ borderTop: "1px solid var(--line)", paddingTop: 4, display: "flex", flexDirection: "column", gap: 8 }}>
        {!feedbackOpen ? (
          <button type="button" className="btn btn-g btn-sm" onClick={() => setFeedbackOpen(true)} style={{ alignSelf: "flex-start", paddingLeft: 0 }}>Write an app feedback note</button>
        ) : (
          <>
            <label className="field" style={{ paddingTop: 6 }}>
              <span className="lbl">App feedback note</span>
              <span className="hint">Copies a plain-text note: app version, tab, logged days, setup goal and mode, browser. No personal logs or account details.</span>
              <textarea className="input area" value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="What worked, what was confusing, what you’d change" />
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-s btn-sm" onClick={copyFeedback}>Copy app feedback note</button>
              <button type="button" className="btn btn-g btn-sm" onClick={() => { setFeedbackOpen(false); setFallbackText(null); }}>Close</button>
            </div>
            {fallbackText && (
              <textarea className="input area n" readOnly aria-label="App feedback note to copy" value={fallbackText} onFocus={(e) => e.target.select()} rows={6} />
            )}
          </>
        )}
      </div>
    </section>
  );
}

// Record duration and heart rate for all cardio. Runs also accept mileage and
// pace. Distance-based cross-training keeps its prescribed distance field.
function CardioFields({ logged = {}, planned = null, running, onChange }) {
  const showMiles = running || Number(planned?.miles) > 0 || Number(logged.miles) > 0;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
      {showMiles && <label className="field"><span className="lbl">Miles</span><input className="input n" type="number" inputMode="decimal" autoComplete="off" placeholder={String(planned?.miles || "")} value={logged.miles || ""} onChange={(e) => onChange("miles", e.target.value)} /></label>}
      <label className="field"><span className="lbl">Time</span><input className="input n" type="text" autoComplete="off" placeholder="mm:ss" value={logged.time || ""} onChange={(e) => onChange("time", e.target.value)} /></label>
      {running && <label className="field"><span className="lbl">Pace</span><input className="input n" type="text" autoComplete="off" placeholder="/mi" value={logged.pace || ""} onChange={(e) => onChange("pace", e.target.value)} /></label>}
      <label className="field"><span className="lbl">Avg heart rate</span><input className="input n" type="number" inputMode="numeric" autoComplete="off" placeholder="bpm" value={logged.hr || ""} onChange={(e) => onChange("hr", e.target.value)} /></label>
    </div>
  );
}

// Once a planned easy run is logged: how its pace sat against the plan's
// easy range. Nothing for runs without a range or with faster parts.
function PaceCheck({ cardio, logged }) {
  if (normalizeRace(logged?.race)) return null;
  const check = paceCheck(cardio, logged);
  if (!check) return null;
  return <p className={`t-s ${check.status === "on" ? "good" : "c2"}`}>{paceCheckText(check)}</p>;
}

// Quick edit: every exercise of a session with its sets, for correcting a log
// without opening the runner. Same write path as the runner.
function QuickEdit({ lifting, unit, workout, allData, todayKey, updateToday, onPR, onAddExercise = null }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", paddingBottom: 8 }}>
      <ul className="rows" style={{ paddingBottom: 8 }}>
        {lifting.map((exercise, index) => {
          const exerciseData = workout.exercises[exercise.name] || {};
          const handled = isExerciseHandled(exercise, exerciseData);
          const logged = completedSetCount(exercise, exerciseData);
          return (
            <li key={`${exercise.name}-queue-${index}`} className="row" style={{ minHeight: 36 }}>
              <span className={`t-s grow clip${handled ? " c2" : ""}`}>{exerciseData.performedName || exercise.name}{exercise.added && <span className="c2"> · added today</span>}</span>
              {exercise.added && logged === 0 && !exerciseData.skipped && (
                <button type="button" className="btn btn-g btn-sm" onClick={() => updateToday("workout.added", removeFromDay(workout, exercise.name))} aria-label={`Remove ${exercise.name} from today`}>Remove</button>
              )}
              <span className="n-s c2">{exerciseData.skipped ? "Skipped" : `${logged}/${exercise.sets}`}</span>
            </li>
          );
        })}
      </ul>
      {lifting.map((ex, i) => (
        <ExerciseLogger unit={unit} key={ex.name + i} exercise={ex} data={workout.exercises[ex.name] || {}} lastSets={lastSessionSets(allData, workout.exercises[ex.name]?.performedName || ex.name, todayKey)} onChange={(v) => updateToday(entryFieldPath("workout", "exercises", ex.name), v)} onPR={onPR} />
      ))}
      {onAddExercise && (
        <button type="button" className="btn btn-s btn-b" onClick={onAddExercise} style={{ marginTop: 8 }}><Icon name="plus" size="s" />Add an exercise</button>
      )}
    </div>
  );
}

// A Race the Climb workout still open on this device, so Today can offer to
// resume it. The climb library loads only when it is needed.
function useActiveClimb(owner, enabled) {
  const [climb, setClimb] = useState(null);
  useEffect(() => {
    if (!owner || !enabled) return undefined;
    let current = true;
    import("./climb/library").then(({ readActiveClimb }) => readActiveClimb(owner))
      .then((value) => { if (current) setClimb(value); })
      .catch(() => { /* Today works without the climb library. */ });
    return () => { current = false; };
  }, [owner, enabled]);
  return owner && enabled ? climb : null;
}

// A phone race rehearsal still open on this device, running or waiting to be
// saved, so Today can offer to resume it.
function useOpenRehearsal(owner, enabled) {
  return useMemo(() => (owner && enabled ? readOpenRehearsal(owner) : null), [owner, enabled]);
}

export function TodayTab({ renderNextSession, owner, reminderOwner, onOpenClimb, onOpenRehearsal, onLogWorkout, integrationRevision = 0, todayName, todayData, updateToday, updateEntryAtDate, showToast, loaded, program, baseProgram = null, onSaveProgram = null, onChangeStartDate = null, onUseRaceForPaces = null, settings, allData, logDate, setLogDate, ouraRecovery, wearableSample = null, setTab, saving = false, isOnline = true, savePending = false, storageRisk = false, intent = null, onIntentHandled = null, onOpenEdition = null , recoveryLoad = null, onCall = null, duo = null, onBuildProgram = null}) {
  // Broadsheet: below 1440px every wrapper is display:contents and
  // this component lays out as before.
  const isBroadsheet = useMediaQuery(BROADSHEET_QUERY);
  const activeProgram = program || DEFAULT_PROGRAM;
  const wo  = todayData.workout;
  // The day's plan, with any exercises added for this day alone.
  const p   = withAdded(activeProgram[todayName] || DEFAULT_PROGRAM[todayName], wo);
  const programSessions = getProgramSessions(p);
  const sessionAwareProgram = usesProgramSessions(p);
  const plannedLifting = flattenProgramLifting(p);
  const hasPlannedCardio = programSessions.some((s) => !!s.cardio);
  const nut = todayData.nutrition;
  const bod = todayData.body;
  const realToday = getTodayKey();
  const todayKey  = logDate || realToday;
  const isLoggingPast = logDate && logDate !== realToday;
  const activeClimb = useActiveClimb(owner, Boolean(onOpenClimb));
  const openRehearsal = useOpenRehearsal(owner, Boolean(onOpenRehearsal));
  // Load grouped Oura + Whoop data for the aggregation model. Only
  // fetches when both wearables are connected; otherwise the aggregated
  // context is null and the decision engine runs its existing Oura-only path.
  const [ouraGrouped, setOuraGrouped] = useState(null);
  const [whoopGrouped, setWhoopGrouped] = useState(null);
  const [stravaByDate, setStravaByDate] = useState(null); // normalized Strava activities, grouped by local day
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!loaded || isDemoMode()) return;
      try {
        perfStart("today"); // instrumentation — Settings → About → Diagnostics
        // These three probes are memoized (60s) + single-flighted, so they now
        // share answers with App boot and the Recovery tab instead of firing
        // three more /status function invocations of their own.
        const [ouraOn, whoopOn, stravaOn] = await Promise.all([
          isOuraConnected().catch(() => false),
          isWhoopConnected().catch(() => false),
          isStravaConnected().catch(() => false),
        ]);
        const [oura, whoop, strava] = await Promise.all([
          ouraOn ? loadOuraData(28).catch(() => ({})) : Promise.resolve(null),
          whoopOn ? loadWhoopData(28).catch(() => ({})) : Promise.resolve(null),
          // 28 days so Strava fills reach the full acute:chronic window.
          stravaOn ? loadStravaActivities(28).catch(() => []) : Promise.resolve([]),
        ]);
        if (!alive) return;
        setOuraGrouped(oura);
        setWhoopGrouped(whoop);
        setStravaByDate(groupStravaByDate(strava));
        perfMark("today", "wearables-ready");
      } catch {
        if (alive) { setOuraGrouped(null); setWhoopGrouped(null); setStravaByDate(null); }
      }
    })();
    return () => { alive = false; };
  }, [loaded, settings?.ouraConnected, settings?.whoopConnected, settings?.stravaConnected, integrationRevision]);

  const stravaSuggestion = selectStravaLedgerSuggestion({
    stravaByDate,
    entries: allData,
    displayedDate: todayKey,
    todayKey: realToday,
  });

  const goals = settings?.goals || { calories:3600, protein:200, carbs:400, fats:100, water:128 };
  const userSupps = settings?.supplements || DEFAULT_SETTINGS.supplements;

  // First-week baseline state — drives the compact setup card near the top of
  // Today. Oura counts as connected when the ring is linked or a live biometric
  // score is present. Never blocks the normal Today content.
  const ouraConnected = settings?.ouraConnected === true || ouraRecovery != null;
  const firstWeek = isFirstWeekUser(settings, allData);

  const doneExercises = plannedLifting.filter((exercise) =>
    isExerciseHandled(exercise, wo.exercises[exercise.name] || {})
  ).length;


  // Recovery score from yesterday
  const yesterdayKey = (() => {
    const d = new Date(todayKey + "T12:00:00"); d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  })();
  const subjectiveRecovery = manualRecoveryForDay(allData, todayKey, yesterdayKey);
  const recovery = resolveRecovery({ subjective: subjectiveRecovery, ouraScore: todayKey === realToday ? ouraRecovery : null, wearableSource: wearableSample?.source });
  // Personal baseline applies to the subjective scorer only — Oura's own readiness
  // is already personalized against the wearer's HRV/RHR baselines.
  const recoveryPersonal = (recovery?.source === "subjective" && allData) ? computeRecoveryBaseline(allData, yesterdayKey, 30) : null;
  const dailyLoads = allData ? buildWearableLoadRows({ entries: allData, ouraData: ouraGrouped || {}, whoopData: whoopGrouped || {}, stravaByDate: stravaByDate || {}, maxDays: 28, asOf: todayKey }) : [];
  const trainingLoad = computeRollingLoads(dailyLoads);
  const dailyRecommendation = getDailyRecommendation(buildDecisionContext({
    todayProgram: p,
    entries: allData || {},
    settings,
    trainingLoad,
    todayKey,
    recovery,
    personal: recoveryPersonal,
    // The band this day last showed keeps it from flickering at a cut point.
    // It is kept per day, so navigating to another date and back, or
    // reopening Today, shows the same band.
    previousReadiness: rememberedReadiness(owner, todayKey),
  }));
  useEffect(() => {
    rememberReadiness(owner, todayKey, dailyRecommendation.readiness);
  }, [owner, todayKey, dailyRecommendation.readiness]);
  const adaptiveSuggestion = p.adaptation ? null : suggestWorkoutAdjustments({
    recommendation: dailyRecommendation,
    todayProgram: p,
    recentEntries: allData || {},
    settings,
  });
  const todayFuelNeeds = computeStillNeeded(nut, goals);
  const bsLoad = isBroadsheet
    ? { daily: dailyLoads, rolling: trainingLoad, zoneInfo: getLoadZoneInfo(trainingLoad.zone) }
    : null;
  const bsWhoop = isBroadsheet && whoopGrouped ? buildWhoopSummary(whoopGrouped) : null;
  const todayOuraSteps = (() => {
    const activity = normalizeActivity(ouraGrouped?.[todayKey]?.activity);
    return Number.isFinite(activity?.steps) ? activity.steps : null;
  })();
  const bsOuraLatest = (() => {
    if (!isBroadsheet || !ouraGrouped) return null;
    const dates = Object.keys(ouraGrouped).sort().reverse();
    return dates.length ? { date: dates[0], day: ouraGrouped[dates[0]] } : null;
  })();
  // Aggregated recovery context (enrichment layer). Null when Whoop is
  // not connected, so the decision engine runs its existing Oura-only path.
  const aggregatedContext = (ouraGrouped?.[todayKey] && whoopGrouped?.[todayKey] && ouraRecovery != null && todayKey === realToday)
    ? buildAggregatedRecoveryContext({
        ouraData: ouraGrouped, whoopData: whoopGrouped, manualData: bod,
        recovery, trainingLoad, settings, recommendation: dailyRecommendation,
      })
    : null;
  // Recovery's verdict for today, read from the recovery data the app loads
  // at start (and refreshes whenever Recovery is open). Today's call never
  // runs less cautious than it, so the two screens show the same call.
  const isRealToday = todayKey === realToday;
  const recoveryRead = isRealToday
    ? recoveryReadFromLoad(recoveryLoad, { data: allData || {}, todayKey: realToday, yesterdayKey, settings })
    : null;
  const recoveryVerdict = recoveryRead?.verdict || null;
  const todayDecision = buildTodayDecision({
    recommendation: dailyRecommendation,
    recovery,
    nutrition: nut,
    goals,
    todayProgram: p,
    fuelNeeds: todayFuelNeeds,
    trainingLoad,
    manualBody: bod,
    adaptiveSuggestion,
    conflicts: aggregatedContext?.conflicts || null,
    aggregatedConfidence: aggregatedContext?.aggregatedConfidence || null,
    recoveryVerdict,
  });
  // The one call both screens show, with the recovery score Recovery shows.
  const sharedCall = isRealToday
    ? resolveSharedCall({
        todayCall: todayDecision.engineCall || todayDecision.call,
        recoveryVerdict,
        score: recovery?.score,
      })
    : null;
  // Today's own read goes to the app, so Recovery can show the same call and
  // Fuel can ask for the same protein.
  const dayMode = resolveDayMode({ storedMode: todayData.intelligence?.physiqueOS?.mode, decision: todayDecision, recommendation: dailyRecommendation, body: todayData.body });
  const callForApp = isRealToday
    ? JSON.stringify({ dateKey: realToday, mode: dayMode, wearableScore: ouraRecovery ?? null, readiness: dailyRecommendation.readiness, manualScore: subjectiveRecovery?.score ?? null, call: todayDecision.engineCall || todayDecision.call, subtitle: todayDecision.engineNote || null, reasons: todayDecision.reasons || [] })
    : "";
  const onCallRef = useRef(onCall);
  useEffect(() => { onCallRef.current = onCall; });
  useEffect(() => {
    if (callForApp) onCallRef.current?.(JSON.parse(callForApp));
  }, [callForApp]);
  const acceptedTrainingSuggestion = todayData.intelligence?.acceptedTrainingSuggestion;
  const keptOriginalTrainingPlan = todayData.intelligence?.keptOriginalTrainingPlan;
  const decisionResponse = todayData.intelligence?.todayDecisionResponse?.response || null;
  const decisionFeedbackBrief = getDecisionFeedbackBrief(allData || {});
  const recordDecisionResponse = (response) => {
    const context = isRealToday ? recordRecoveryContext({
      asOf: realToday, todayCall: todayDecision.engineCall || todayDecision.call,
      wearable: wearableSample, load: recoveryLoad, read: recoveryRead, manualScore: subjectiveRecovery?.score,
    }) : null;
    updateToday("intelligence.todayDecisionResponse", buildDecisionResponseEntry(todayDecision.call, response, context));
    showToast(`Decision marked: ${response}`);
  };
  useEffect(() => {
    const miles = parseFloat(wo.cardio?.miles);
    const time  = wo.cardio?.time || "";
    const pace  = wo.cardio?.pace || "";
    const recorded = wo.cardio?.modality || wo.cardio?.type || wo.cardio?.activityRefs?.length ? wo.cardio : null;
    const running = cardioModality(recorded || (!sessionAwareProgram && p.cardio) || wo.cardio) === "run";
    // Wait for a complete clock value; the first digit typed into 30:00
    // is also a valid duration in plain minutes.
    const seconds = /^\d{1,3}:\d{2}(?::\d{2})?$/.test(time) && parseRunTime(time);
    if (running && miles > 0 && seconds && !pace) updateToday("workout.cardio.pace", formatPace(seconds / miles));
  }, [wo.cardio, sessionAwareProgram, p.cardio, updateToday]);

  // PR flash — detect if any set today is a new personal best
  const [prFlash, setPrFlash] = useState(null);
  const [sessionDone, setSessionDone] = useState(false);

  const checkPR = (exName, newWeight) => {
    if (!allData || !newWeight) return;
    const w = parseFloat(newWeight);
    if (!w) return;
    const prevBest = priorBestWeight(allData, exName, todayKey);
    if (w > prevBest && prevBest > 0) {
      setPrFlash({ name: exName, weight: w });
      setTimeout(() => setPrFlash(null), 3500);
    }
  };

  // The Box Score opens when the runner's Finish session is tapped, and from
  // the call card once every exercise is done or skipped. It never opens by
  // itself over whatever is on screen.
  const totalExercises = plannedLifting.length;
  const skippedExercises = plannedLifting.filter((exercise) => wo.exercises[exercise.name]?.skipped).length;
  const liftingSessions = programSessions.filter(session => session.lifting.length > 0);
  const endedEarly = session => wo.sessionState?.[session.id]?.status === "partial";
  const openLifts = liftingSessions.filter(session => !endedEarly(session)
    && session.lifting.some(exercise => !isExerciseHandled(exercise, wo.exercises[exercise.name] || {})));
  const lastOpened = session => {
    const state = wo.sessionState?.[session.id];
    return state?.cursor?.updatedAt || Date.parse(state?.startedAt) || 0;
  };
  const startedLift = openLifts.filter(session => wo.sessionState?.[session.id]?.status === "active"
    || session.lifting.some(exercise => completedSetCount(exercise, wo.exercises[exercise.name] || {}) > 0))
    .sort((first, second) => lastOpened(second) - lastOpened(first))[0];
  const liftingDone = totalExercises > 0 && openLifts.length === 0;
  const partialLift = liftingSessions.some(endedEarly);

  // Compute total volume for the completion overlay
  // ── Command-center summaries — pure reshaping of already-computed values ──
  // Planned-vs-today plan for the Today Plan card, and the quick-log status
  // strip. Both are display-only (see src/todaySummary.js); no persistence.
  const todayPlan = buildTodayPlan({ programDay: p, decision: todayDecision });

  // Single "Do next" row — the emphasized primary action derived from current
  // logging state. Display-only; the button just scrolls to the right inputs.
  const legacyCardioId = sessionAwareProgram ? legacyCardioSessionId(programSessions, wo) : null;
  const logFor = session => sessionAwareProgram && session.id !== legacyCardioId ? wo.cardioSessions?.[session.id] : wo.cardio;
  const pendingCardio = programSessions.find(session => session.cardio &&
    !hasCardioResult(logFor(session)));
  const cardioLogged = hasPlannedCardio && !pendingCardio;
  const nextAction = buildNextAction({
    totalExercises,
    doneExercises, liftingFinished: liftingDone, liftingStarted: Boolean(startedLift),
    hasCardio: hasPlannedCardio,
    cardioLogged,
    isRest: todayPlan.isRest,
  });
  const [sessionModeOpen, setSessionModeOpen] = useState(false); // focused workout runner
  const [addFor, setAddFor] = useState(null); // session an exercise is being added to
  const [activeLiftingSessionId, setActiveLiftingSessionId] = useState(null);
  const [cardioSessionOpen, setCardioSessionOpen] = useState(false); // interval runner
  const [activeCardioSessionId, setActiveCardioSessionId] = useState(null);
  const [quickEditOpen, setQuickEditOpen] = useState({}); // Today is the launchpad; grids are deliberate quick edit.
  const activeLiftingSession = programSessions.find((s) => s.id === activeLiftingSessionId) || programSessions.find((s) => (s.lifting || []).length > 0) || { lifting: plannedLifting };
  const activeCardioSession = programSessions.find((s) => s.id === activeCardioSessionId && s.cardio) || pendingCardio || programSessions.find((s) => s.cardio) || { id: "main", cardio: p.cardio };
  const checkinRef = useRef(null);
  const planRef = useRef(null);
  // The run-by-hand fields: opened on request, and whenever a run sits there.
  const hasPlainCardio = !!legacyCardioId || (!sessionAwareProgram && Boolean(p.cardio));
  const unplannedLogged = !hasPlainCardio && hasCardioResult(wo.cardio);
  const plainRunning = !unplannedLogged || cardioModality(wo.cardio) === "run";
  const [runOpen, setRunOpen] = useState(false);
  // The run whose race sheet is open: { path, race, defaultDistance }.
  const [raceSheet, setRaceSheet] = useState(null);

  // Targets, day mode, closeout and the sheets behind the call.
  const ops = useDayOps({
    todayKey, todayData, updateToday, showToast, goals, settings,
    recommendation: dailyRecommendation, decision: todayDecision, adaptiveSuggestion,
    programDay: p, totalExercises, doneExercises, hasCardio: hasPlannedCardio, cardioLogged,
    isRest: todayPlan.isRest, wearableSteps: todayOuraSteps,
  });

  // The call card's primary action runs the same ladder as before: start or
  // continue opens the session runner, cardio opens the interval runner, and
  // a finished or rest day goes to closing it out. No new write paths: these
  // are the same setters the plan rows use.
  const runNextAction = () => {
    if (!nextAction) return;
    if (nextAction.status === "cardio") {
      const sid = pendingCardio?.id;
      if (sid) setActiveCardioSessionId(sid);
      setCardioSessionOpen(true);
      return;
    }
    if (nextAction.status !== "start" && nextAction.status !== "continue") { ops.setSheet("closeout"); return; }
    const nextLift = startedLift || openLifts[0];
    if (nextLift) setActiveLiftingSessionId(nextLift.id);
    setSessionModeOpen(true);
  };

  // A request from outside Today (the Log sheet, or Train): start the session
  // if there is one to start, or show the run fields. It is handed back once
  // acted on, so coming back to Today later does not repeat it.
  const intentNonce = intent?.nonce;
  // On the iPhone Duo (`duo`) Today is the call and the day's entries, and
  // the plan row by row is a screen one level down from them.
  const [planOpen, setPlanOpen] = useState(false);
  const [duoSheet, setDuoSheet] = useState(null);
  const onDuo = Boolean(duo) && !isLoggingPast;
  useTopBar(onDuo && planOpen ? { title: "Today’s plan", back: "Today", onBack: () => setPlanOpen(false) } : null);
  const openPlan = () => { setPlanOpen(true); requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" })); };
  useEffect(() => {
    if (!intentNonce || !loaded) return;
    const toPlan = () => { if (onDuo) setPlanOpen(true); requestAnimationFrame(() => planRef.current?.scrollIntoView?.({ behavior: "auto", block: "start" })); };
    if (intent.kind === "checkin") { if (onDuo) setDuoSheet("checkin"); }
    else if (intent.kind === "run") { setRunOpen(true); toPlan(); }
    else if (!isLoggingPast && ["start", "continue", "cardio"].includes(nextAction?.status)) runNextAction();
    else toPlan();
    onIntentHandled?.();
  }, [intentNonce, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stable loading shell — render a non-empty skeleton instead of a blank
  // Today while data loads.
  if (!loaded) return <LoadingShell plan={getSkeletonPlan("Today")} />;

  const sessionTitle = todayPlan.plannedLabel || todayName;
  // With one lifting session the call card starts it and its plan row only
  // edits; with several, each row starts its own.
  const liftingSessionCount = programSessions.filter((s) => (s.lifting || []).length > 0).length;
  const longDay = (date) => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const shiftDay = (offset) => {
    const date = new Date(`${todayKey}T12:00:00`);
    date.setDate(date.getDate() + offset);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return { key, date };
  };
  const prevDay = shiftDay(-1);
  const nextDay = shiftDay(1);
  // The one primary action on the call card, from the same ladder as before:
  // start, continue, cardio, then closing out the day.
  const primary = isLoggingPast ? null
    : !nextAction ? null
    : nextAction.status === "start" ? { label: "Start session", words: "Start", onGo: runNextAction }
    : nextAction.status === "continue" ? { label: "Resume session", words: "Resume", onGo: runNextAction }
    : nextAction.status === "cardio" ? { label: isRunCardio(pendingCardio?.cardio) ? "Start run" : "Start cardio", onGo: runNextAction }
    : null;
  // Once the lifting is done the card names it and offers the Box Score, and
  // closing out the day becomes the next thing to do.
  const boxScore = liftingDone && !isLoggingPast ? buildBoxScore({ data: allData, todayKey, todayName: sessionTitle }) : null;
  const finished = boxScore ? {
    line: `${partialLift ? "Ended early" : "Done"} · ${doneExercises - skippedExercises} of ${totalExercises}\u00a0exercises${skippedExercises ? `, ${skippedExercises} skipped` : ""}`,
    onOpen: () => setSessionDone(true),
  } : null;
  const sessionEdits = datedSessionEdits(baseProgram).filter(edit => edit.from === todayKey || edit.to === todayKey);
  const splitTimeline = !isLoggingPast && (sessionEdits.length > 0 || (sessionAwareProgram &&
    (programSessions.length > 1 || programSessions.some(session => /^(am|pm)$/i.test(session.label)))));
  const launchLift = id => { setActiveLiftingSessionId(id); setSessionModeOpen(true); };
  const launchCardio = id => { setActiveCardioSessionId(id); setCardioSessionOpen(true); };
  const closeIsNext = !isLoggingPast && !primary && Boolean(nextAction) && (nextAction.status === "done" || nextAction.status === "rest");

  const hybridWeek = describeRoadTrailWeek(baseProgram || activeProgram, todayKey);
  const upcomingHybridStart = hybridWeek?.weekNumber === 0 ? formatPlanDate(hybridWeek.startDate || hybridWeek.startMonday) : null;
  // Tomorrow comes from the plan itself, before any date-specific adjustments.
  const tomorrow = tomorrowSummary(baseProgram || activeProgram, todayKey);
  const watchLine = watchLiftLine(watchLiftSummary(todayData));

  // Races: a logged run can be marked as one. The plan's own race and test
  // runs offer it before anything is logged; any other run once it is.
  const raceSpec = isRunPlanSpec((baseProgram || activeProgram)?.__raceBuild) ? (baseProgram || activeProgram).__raceBuild : null;
  const bests = personalBests(raceResults(allData || {}));
  const blockAt = (path) => path.split(".").reduce((node, key) => node?.[key], todayData) || {};
  const cardioPath = session => sessionAwareProgram && session.id !== legacyCardioId ? `workout.cardioSessions.${session.id}` : "workout.cardio";
  const logCardioField = (path, planned, field, value) => {
    const logged = blockAt(path);
    // Confirm the sport once, alongside the measurement, so a later plan
    // change cannot turn a bike ride into a run in the athlete's history.
    if (!logged.modality && !logged.type && !logged.activityRefs?.length && value !== "") {
      const activity = planned || { type: "Run", modality: "run" };
      updateToday(`${path}.type`, cardioLabel(activity));
      updateToday(`${path}.modality`, cardioModality(activity));
      if (planned?.effort) updateToday(`${path}.plannedEffort`, planned.effort);
      if (!planned) updateToday(`${path}.unplanned`, true);
    }
    updateToday(`${path}.${field}`, value);
  };
  const raceLine = (path, logged, planned = null) => {
    const race = normalizeRace(logged?.race);
    const loggedRun = Number.parseFloat(logged?.miles) > 0 || String(logged?.time || "").trim() !== "";
    const planRace = planned?.planRole === "race" || planned?.planRole === "benchmark";
    if (!race && !loggedRun && !planRace) return null;
    const best = race ? bests[raceBestKey(race)] : null;
    return (
      <RaceLine
        race={race}
        isBest={Boolean(best && best.dateKey === todayKey && best.seconds === race.seconds)}
        onOpen={() => setRaceSheet({
          path, race, defaultDistance: likelyRaceDistance({ planned, spec: raceSpec, miles: logged?.miles }),
          defaultSurface: planned?.raceSurface || "road", defaultTime: formatDuration(parseRunTime(logged?.time)),
        })}
      />
    );
  };
  const saveRace = (result) => {
    const path = raceSheet?.path;
    if (!path) return;
    if (!result) {
      updateToday(`${path}.race`, null);
      showToast?.("This run is no longer marked as a race");
      return;
    }
    const logged = blockAt(path);
    const others = { ...(allData || {}) };
    delete others[todayKey];
    const before = personalBests(raceResults(others))[raceBestKey(result)];
    updateToday(`${path}.race`, result);
    if (!logged.modality) updateToday(`${path}.modality`, "run");
    if (!(Number.parseFloat(logged.miles) > 0)) updateToday(`${path}.miles`, String(raceMiles(result.distance)));
    if (!String(logged.time || "").trim()) updateToday(`${path}.time`, formatDuration(result.seconds));
    if (!String(logged.pace || "").trim()) updateToday(`${path}.pace`, formatPace(racePace(result)));
    showToast?.(before && result.seconds < before.seconds
      ? `New ${raceLabel(result.distance, result.surface)} ${result.surface === "trail" ? "best" : "PR"}: ${formatDuration(result.seconds)}, ${formatDuration(before.seconds - result.seconds)} faster`
      : "Race saved");
  };

  // Show the prescription beside the measurements for this activity.
  const cardioBlock = ({ cardio, logged, path, onStart, startLabel }) => {
    const recorded = logged.modality || logged.type || logged.activityRefs?.length ? logged : cardio;
    const running = cardioModality(recorded) === "run";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "4px 0 8px" }}>
        <div className="row">
          <Icon name="run" />
          <span className="kv grow"><span className="t-bs clip">{cardioLabel(recorded)}</span><span className="t-s c2">{cardioMeta(cardio) || "Cardio"}</span></span>
          {!isLoggingPast && onStart && <button type="button" className="btn btn-s btn-sm" onClick={onStart}>{startLabel}</button>}
        </div>
        {logged.plannedSeconds > 0 && logged.time && <p className="t-s c2">Planned {formatDuration(logged.plannedSeconds)} · Recorded {logged.time}</p>}
        {logged.segments?.length > 0 && <details>
          <summary className="t-s">Recorded segments ({logged.segments.length})</summary>
          <ol>{logged.segments.map((segment, index) => <li className="t-s" key={index}>
            {segment.label || "Segment"} · {formatDuration(segment.seconds)}{segment.targetSeconds > 0 && ` (target ${formatDuration(segment.targetSeconds)})`}
          </li>)}</ol>
        </details>}
        {cardio.notes && <CardioNotes notes={cardio.notes} />}
        <CardioFields logged={logged} planned={cardio} running={running} onChange={(field, value) => logCardioField(path, cardio, field, value)} />
        {running && <PaceCheck cardio={cardio} logged={logged} />}
        <ZoneReplay replay={logged.zoneReplay} />
        {running && <RunSplits cardio={logged} />}
        {running && raceLine(path, logged, cardio)}
        {hasCardioResult(logged) && renderNextSession?.({ kind: "cardio", date: todayKey, block: { ...cardio, ...logged } })}
      </div>
    );
  };

  // ── The iPhone Duo (src/duo/TodayPages.jsx) ────────────────────────────────
  const duoDay = () => {
    const grouped = (value) => Math.round(value).toLocaleString("en-US");
    const isDone = (key) => ops.closeout.items.find((item) => item.key === key)?.done === true;
    const checkin = readCheckin(bod);
    const call = sharedCall || describeTodayCall(todayDecision.call);
    const feel = { very_sore: "very sore", slept_poorly: "slept poorly", high_stress: "high stress", low_energy: "low energy", illness_or_injury: "ill or injured" }[checkin.flags[0]];
    const openFuel = () => setTab?.("Fuel");
    const taken = userSupps.filter((name) => todayData.supplements?.[name]).length;
    const loggedRuns = [
      !hasPlainCardio && unplannedLogged ? wo.cardio : null,
      ...Object.entries(wo.cardioSessions || {}).filter(([id, logged]) => (logged?.quickLogID || logged?.activityRefs?.some((ref) => ref.source === "apple"))
        && !(sessionAwareProgram && programSessions.some((session) => session.id === id && session.cardio))).map(([, logged]) => logged),
    ].filter(hasCardioResult);
    const setup = firstWeek ? summarizeChecklist(buildFirstWeekChecklist({ settings, entries: allData, program, ouraConnected })) : null;
    const openSetup = () => setDuoSheet("setup");
    const fromSetup = (go) => go && ((...args) => { setDuoSheet(null); go(...args); });
    const climb = activeClimb ? { name: "Resume climb", value: null } : baseProgram?.__climbs?.[todayKey] ? { name: "Race the Climb", value: null } : null;
    const sessions = programSessions.flatMap((session, index) => {
      const lifts = session.lifting || [];
      const handled = lifts.filter((exercise) => isExerciseHandled(exercise, wo.exercises[exercise.name] || {})).length;
      const done = lifts.length > 0 && (endedEarly(session) || handled === lifts.length);
      const title = sessionAwareProgram ? [session.label, session.title].filter(Boolean).join(" · ") : sessionTitle;
      return [
        lifts.length > 0 && { key: `lift-${session.id}`, name: title, big: liftingSessionCount === 1, done, value: done ? `${handled} of ${lifts.length}` : handled ? `${handled} of ${lifts.length}` : liftingSessionCount > 1 ? `${lifts.length} lifts` : "", onClick: openPlan },
        session.cardio && { key: `cardio-${session.id || index}`, name: [cardioLabel(session.cardio), cardioTarget(session.cardio)].filter(Boolean).join(", "), big: totalExercises === 0 && programSessions.length === 1,
          done: hasCardioResult(logFor(session)), value: hasCardioResult(logFor(session)) ? cardioResultText(logFor(session)) : "", onClick: openPlan },
      ].filter(Boolean);
    });
    return {
      weekday: todayName, date: new Date(`${todayKey}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }).replace(" ", "\u00a0"),
      body: bod, updateToday, checkin, call,
      ledger: buildCallLedger({ call, recovery, load: recoveryLoad, verdict: recoveryVerdict, decision: todayDecision, body: bod, todayKey }),
      reason: callReason({ call, checkin, load: recoveryLoad, verdict: recoveryVerdict, decision: todayDecision, todayKey }),
      history: recoveryLoad?.snapshot?.recoveryHistory || [],
      modeLabel: ops.targets.modeLabel,
      session: todayPlan.isRest ? { title: "Rest day", line: "Planned in your program" }
        : finished ? { title: sessionTitle, line: finished.line, onBoxScore: finished.onOpen }
        : { title: splitTimeline ? (startedLift || openLifts[0])?.title || sessionTitle : sessionTitle,
          line: `${programSessions.length > 1 ? `${programSessions.length} sessions` : totalExercises ? `${totalExercises}\u00a0exercises` : cardioTarget(p.cardio) || "Cardio"}, ${ops.targets.modeLabel} day` },
      notices: [
        setup?.next && { key: "setup", icon: "open", name: setup.next.label, value: `${setup.done} of ${setup.total}`, onClick: openSetup },
        onBuildProgram && { key: "plan", icon: "plus", name: "Build my program", onClick: onBuildProgram },
        prFlash ? { key: "pr", icon: "done", name: `PR: ${prFlash.name}`, value: formatWeight(prFlash.weight, weightUnit(settings)) }
          : boxScore?.prs?.length > 0 && { key: "pr", icon: "done", name: `New best: ${boxScore.prs.map((pr) => pr.name).join(", ")}`, onClick: () => setSessionDone(true) },
        typeof onOpenEdition === "function" && { key: "edition", icon: "progress", name: "The Sunday Edition is out", onClick: onOpenEdition },
        upcomingHybridStart && { key: "start", icon: "today", name: `Road & Trail Hybrid starts ${upcomingHybridStart}`, onClick: onChangeStartDate || openPlan },
      ].filter(Boolean),
      entries: [
        setup && { key: "setup", name: "Baseline week", done: setup.complete, value: `${setup.done} of ${setup.total}`, onClick: openSetup },
        { key: "checkin", name: "Check-in", done: checkin.complete, value: checkin.complete ? feel || "no flags" : `${checkin.answered} of ${checkin.total}`, onClick: () => setDuoSheet("checkin") },
        ...(sessions.length ? sessions : [{ key: "rest", name: "Rest day", big: true, done: true, value: "", onClick: openPlan }]),
        ...loggedRuns.map((logged, index) => ({ key: `run-${index}`, name: cardioLabel(logged), done: true, value: cardioResultText(logged), onClick: openPlan })),
        onOpenClimb && climb && { key: "climb", ...climb, onClick: onOpenClimb },
        onOpenRehearsal && openRehearsal && { key: "rehearsal", name: "Resume rehearsal", value: null, onClick: onOpenRehearsal },
        ops.nextMeal && { key: "meal", name: ops.nextMeal.name, value: Number.isFinite(ops.nextMeal.protein) ? `${ops.nextMeal.protein}\u00a0g` : "", onClick: openFuel },
        { key: "protein", name: "Protein", done: isDone("protein"), value: `${grouped(ops.protein)} of ${grouped(ops.targets.protein)}\u00a0g`, onClick: openFuel },
        { key: "calories", name: "Calories", done: isDone("calories"), value: `${grouped(ops.calories)} of ${grouped(ops.targets.calories)}`, onClick: openFuel },
        { key: "steps", name: "Steps", done: isDone("steps"), value: `${grouped(ops.steps)} of ${grouped(ops.targets.steps)}`, onClick: () => ops.setSheet("closeout") },
        { key: "log", name: "Weight and supplements", done: Boolean(bod.weight) && taken === userSupps.length, value: [bod.weight ? formatWeight(bod.weight, weightUnit(settings)) : null, userSupps.length ? `${taken} of ${userSupps.length}` : null].filter(Boolean).join(", "), onClick: openPlan },
        { key: "sleep", name: "Sleep tonight", value: `${ops.targets.sleepHours}\u00a0h`, onClick: () => ops.setSheet("mode") },
        { key: "closeout", name: ops.storedCloseout ? "Day closed" : "Close out the day", done: Boolean(ops.storedCloseout), value: ops.storedCloseout ? `${ops.score}%` : "", onClick: () => ops.setSheet("closeout") },
        { key: "add", icon: "plus", name: "Add a run, a lift or a meal", onClick: duo.onLog },
      ].filter(Boolean),
      stress: <OuraStressLine owner={reminderOwner} enabled={ouraConnected} todayKey={todayKey} body={bod} updateToday={updateToday} fill />,
      next: primary ? { icon: "play", words: primary.words || primary.label, label: primary.label, onClick: primary.onGo }
        : !closeIsNext || ops.storedCloseout ? null
        // Training is done, so food is next until the protein is in or the
        // evening is here.
        : !isDone("protein") && new Date().getHours() < 20 ? { icon: "fuel", words: "Eat next", label: `Eat next: ${grouped(ops.targets.protein - ops.protein)} grams of protein to go`, onClick: openFuel }
        : { icon: "done", words: "Close day", label: "Close out the day", onClick: () => ops.setSheet("closeout") },
      setup: setup && <FirstWeekCard bare settings={settings} entries={allData} program={program} ouraConnected={ouraConnected} setTab={fromSetup(setTab)} onLogWorkout={fromSetup(onLogWorkout)} showToast={showToast} />,
      sheet: duoSheet, closeSheet: () => setDuoSheet(null), openCheckin: () => setDuoSheet("checkin"),
      openWhy: () => ops.setSheet("detail"), openMode: () => ops.setSheet("mode"), openRecovery: () => setTab?.("Recovery"),
    };
  };

  return (
    <div className="shell" data-screen="today">
      <RaceSheet
        open={Boolean(raceSheet)}
        race={raceSheet?.race || null}
        defaultDistance={raceSheet?.defaultDistance || "5k"}
        defaultSurface={raceSheet?.defaultSurface}
        defaultTime={raceSheet?.defaultTime}
        dateKey={todayKey}
        spec={raceSpec}
        onSave={saveRace}
        onUsePaces={onUseRaceForPaces}
        onClose={() => setRaceSheet(null)}
      />
      {/* The Box Score, built at the moment of completion from the data
          already in hand; the finisher writes to the active session's cardio
          slot (or the plain slot on single-session days). */}
      {sessionDone && !isLoggingPast && (
        <SessionComplete
          unit={weightUnit(settings)} boxScore={boxScore || buildBoxScore({ data: allData, todayKey, todayName: sessionTitle })}
          dateKey={todayKey}
          sessionName={sessionTitle}
          partialSetCount={endedEarly(activeLiftingSession) ? activeLiftingSession.lifting.reduce((count, exercise) =>
            count + completedSetCount(exercise, wo.exercises[exercise.name] || {}), 0) : null}
          pulse={wo.whoopHeartRate?.[activeLiftingSession.id || "main"]} workout={wo} data={allData}
          nextPreview={(() => {
            const result = recentQuickSet({ [todayKey]: todayData }, "", todayKey);
            return result && renderNextSession?.({ ...result, kind: "lift" });
          })()}
          effort={wo.rpe}
          onEffort={(score) => updateToday("workout.rpe", String(score))}
          finisher={pendingCardio ? {
            label: [pendingCardio.cardio.type, cardioTarget(pendingCardio.cardio)].filter(Boolean).join(" · "),
            onLog: () => {
              const c = pendingCardio.cardio;
              const path = cardioPath(pendingCardio);
              if (Number(c.minutes) > 0) logCardioField(path, c, "time", formatDuration(c.minutes * 60));
              else if (Number(c.miles) > 0) logCardioField(path, c, "miles", String(c.miles));
              else {
                setActiveCardioSessionId(pendingCardio.id);
                setCardioSessionOpen(true);
              }
              if (cardioTarget(c)) showToast?.("Finisher logged.");
              setSessionDone(false);
            },
          } : null}
          onDismiss={() => { setSessionDone(false); }}
        />
      )}

      {onDuo && !planOpen ? <TodayPages shell={duo} day={duoDay()} /> : (
      /* Keep these regions mounted as the available space changes. */
      <div className="main today-layout" style={isBroadsheet ? { display: "grid", gridTemplateColumns: "var(--ovt-rail-m) 1fr var(--ovt-rail-s)", gap: 24, alignItems: "start" } : undefined}>

      {/* Logging a past day: step by a day, pick a date, and say plainly that
          the call belongs to today only. */}
      {isLoggingPast && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12, ...(isBroadsheet ? { gridColumn: "1 / -1" } : null) }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="ibtn ibtn-o" aria-label={`Previous day, ${longDay(prevDay.date)}`} onClick={() => setLogDate(prevDay.key)}><Icon name="back" /></button>
            <label className="grow" style={{ display: "flex", minWidth: 0 }}>
              <span className="sr">Day being logged</span>
              <input className="input n" type="date" value={logDate || realToday} max={realToday} onChange={(e) => setLogDate(!e.target.value || e.target.value === realToday ? null : e.target.value)} />
            </label>
            <button type="button" className="ibtn ibtn-o" aria-label={`Next day, ${longDay(nextDay.date)}`} onClick={() => setLogDate(nextDay.key >= realToday ? null : nextDay.key)}><Icon name="next" /></button>
          </div>
          <p className="banner"><Icon name="info" size="s" /><span>You are editing a past day. The call is only shown for today.</span></p>
        </div>
      )}

      {/* A record: the tag is stamped, then one pass of light crosses it. */}
      {prFlash ? (
        <div className="banner" role="status" style={{ alignItems: "center", borderColor: "var(--earned)", ...(isBroadsheet ? { gridColumn: "1 / -1" } : null) }}>
          <span className="tag tag-e mo-stamp mo-foil" style={{ "--d": "200ms" }}>PR</span>
          <span className="grow"><span className="t-ss">{prFlash.name}</span><br /><span className="t-s c2">{formatWeight(prFlash.weight, weightUnit(settings))} is your heaviest set on record.</span></span>
        </div>
      ) : boxScore?.prs?.length > 0 && (
        <button type="button" className="banner" onClick={() => setSessionDone(true)} aria-label={`Personal record: ${boxScore.prs.map((pr) => pr.name).join(", ")}. New best estimated one-rep max today. Open the Box Score.`} style={{ alignItems: "center", textAlign: "left", width: "100%", borderColor: "var(--earned)", ...(isBroadsheet ? { gridColumn: "1 / -1" } : null) }}>
          <span className="tag tag-e">PR</span>
          <span className="grow"><span className="t-ss">{boxScore.prs.map((pr) => pr.name).join(", ")}</span><br /><span className="t-s c2">New best estimated one-rep max today.</span></span>
          <Icon name="next" size="s" className="c2" />
        </button>
      )}

      {!onDuo && (
      <section data-section="decision-rail" className="today-rail" style={isBroadsheet ? { display: "flex", flexDirection: "column", gap: 12, minWidth: 0 } : undefined}>

      {/* First-week setup: new accounts only, and only for today. */}
      {!isLoggingPast && firstWeek && (
        <FirstWeekCard settings={settings} entries={allData} program={program} ouraConnected={ouraConnected} setTab={setTab} onLogWorkout={onLogWorkout} showToast={showToast} />
      )}

      {/* The check-in comes before the call: rate how you feel before the
          number tells you. It folds to one line once answered. */}
      <MorningCheckin body={bod} updateToday={updateToday} />

      {!isLoggingPast && (
        <>
          {/* Sunday evening: the week's edition, while it is out. */}
          {typeof onOpenEdition === "function" && (
            <LinkRow label="The Sunday Edition is out" sub="Your week, ending on one change" onClick={onOpenEdition} style={{ borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }} />
          )}
          <CallCard ops={ops} decision={todayDecision} recommendation={dailyRecommendation} call={sharedCall} sessionTitle={sessionTitle} exerciseCount={totalExercises} primary={splitTimeline ? null : primary} isRest={todayPlan.isRest} upcomingHybridStart={upcomingHybridStart} onChangeStartDate={isLoggingPast ? null : onChangeStartDate} finished={finished} onOpenRecovery={() => setTab?.("Recovery")}>
            {splitTimeline && <TodaySessionTimeline key={todayKey} sessions={programSessions} workout={wo} logFor={logFor}
              cardioTarget={cardioTarget} openLifts={openLifts} nextLiftId={(startedLift || openLifts[0])?.id}
              nextCardioId={nextAction?.status === "cardio" ? pendingCardio?.id : null} finished={finished}
              startLift={launchLift} startCardio={launchCardio} todayKey={todayKey} edits={sessionEdits}
              schedule={onSaveProgram && baseProgram ? { program: baseProgram, entries: allData, onSaveProgram } : null} />}
          </CallCard>
          <FuelSnapshot ops={ops} onOpenFuel={() => setTab?.("Fuel")} />
          <OuraStressLine owner={reminderOwner} enabled={ouraConnected} todayKey={todayKey} body={bod} updateToday={updateToday} fill />
        </>
      )}
      </section>
      )}

      <section data-section="session-ledger" ref={planRef} aria-labelledby="today-plan" className="today-plan">
        <h2 id="today-plan" className="t-ss">{isLoggingPast ? "Training" : "Today’s plan"}</h2>

        {p.adaptation?.reason && <p className="t-s c2" aria-label="Custom training adjustment">{p.adaptation.reason}</p>}
        {/* Race plan line: week of the plan, phase, countdown. Renders nothing without a plan. */}
        {!isLoggingPast && onOpenClimb && (activeClimb
          ? <LinkRow label="Resume climb" sub={activeClimb.name || "Race the Climb"} onClick={onOpenClimb} />
          : baseProgram?.__climbs?.[todayKey] && <LinkRow label="Race the Climb" sub={baseProgram.__climbs[todayKey].name} onClick={onOpenClimb} />)}
        {!isLoggingPast && onOpenRehearsal && openRehearsal && <LinkRow label="Resume rehearsal" sub={openRehearsal.attempt.name} onClick={onOpenRehearsal} />}
        <RaceWeekLine program={activeProgram} dateKey={todayKey} />
        {movedFrom(baseProgram || activeProgram, todayKey) && <p className="t-s c2">Moved here from {movedFrom(baseProgram || activeProgram, todayKey)} this week.</p>}

        {!splitTimeline && !isLoggingPast && onSaveProgram && baseProgram && (
          <SessionSchedule program={baseProgram} entries={allData} todayKey={todayKey} onSaveProgram={onSaveProgram}
            week={[{ dateKey: todayKey, split: sessionAwareProgram, sessions: programSessions }]} buttonLabel="Manage today’s sessions" />
        )}

        <div className="rows">
        {sessionAwareProgram && programSessions.map((session) => {
          const lifts = session.lifting || [];
          const sessionDoneCount = lifts.filter((exercise) => isExerciseHandled(exercise, wo.exercises[exercise.name] || {})).length;
          const sessionStarted = wo.sessionState?.[session.id]?.status === "active" || lifts.some((exercise) => completedSetCount(exercise, wo.exercises[exercise.name] || {}) > 0 || Boolean(wo.exercises[exercise.name]?.skipped));
          const open = Boolean(quickEditOpen[session.id]);
          return (
            <div key={session.id}>
              {lifts.length > 0 && (
                <div className="row">
                  <Icon name="train" />
                  <span className="kv grow"><span className="t-bs clip">{session.label} · {session.title}</span><span className="t-s c2">{endedEarly(session) ? "Ended early" : "Lifting"} · {sessionDoneCount} of {lifts.length}{"\u00a0"}exercises done</span></span>
                  {!splitTimeline && !isLoggingPast && liftingSessionCount > 1 && !endedEarly(session) && sessionDoneCount < lifts.length && (
                    <button type="button" className="btn btn-s btn-sm" onClick={() => { setActiveLiftingSessionId(session.id); setSessionModeOpen(true); }}>{sessionStarted ? "Resume" : "Start"}</button>
                  )}
                  <button type="button" className="btn btn-s btn-sm" aria-expanded={open} onClick={() => setQuickEditOpen((current) => ({ ...current, [session.id]: !open }))}>{open ? "Hide" : "Quick edit"}</button>
                </div>
              )}
              {session.emphasis && <p className="t-s c2" style={{ paddingBottom: 4 }}>{session.emphasis}</p>}
              {open && <QuickEdit unit={weightUnit(settings)} lifting={lifts} workout={wo} allData={allData} todayKey={todayKey} updateToday={updateToday} onPR={checkPR} onAddExercise={() => setAddFor(session.id)} />}
              {session.cardio && cardioBlock({
                cardio: session.cardio,
                logged: logFor(session) || {},
                path: cardioPath(session),
                onStart: splitTimeline ? null : () => launchCardio(session.id),
                startLabel: isRunCardio(session.cardio) ? "Start run" : "Start cardio",
              })}
            </div>
          );
        })}

        {!sessionAwareProgram && plannedLifting.length > 0 && (
          <div>
            <div className="row">
              <Icon name="train" />
              <span className="kv grow"><span className="t-bs clip">{plannedLifting.every((exercise) => exercise.added) ? "Added today" : p.type || "Lifting"}</span><span className="t-s c2">{partialLift ? "Ended early" : "Lifting"} · {doneExercises - skippedExercises} of {plannedLifting.length}{"\u00a0"}exercises done{skippedExercises ? `, ${skippedExercises} skipped` : ""}</span></span>
              <button type="button" className="btn btn-s btn-sm" aria-expanded={Boolean(quickEditOpen.main)} onClick={() => setQuickEditOpen((current) => ({ ...current, main: !current.main }))}>{quickEditOpen.main ? "Hide" : "Quick edit"}</button>
            </div>
            {quickEditOpen.main && <QuickEdit unit={weightUnit(settings)} lifting={plannedLifting} workout={wo} allData={allData} todayKey={todayKey} updateToday={updateToday} onPR={checkPR} onAddExercise={() => setAddFor("main")} />}
          </div>
        )}

        {!sessionAwareProgram && p.cardio && cardioBlock({
          cardio: p.cardio,
          logged: wo.cardio || {},
          path: "workout.cardio",
          onStart: () => setCardioSessionOpen(true),
          startLabel: isRunCardio(p.cardio) ? "Start run" : "Start cardio",
        })}

        {/* No lifting planned: an exercise can still be added for this day. */}
        {plannedLifting.length === 0 && (
          <div className="row">
            <Icon name="train" />
            <span className="kv grow"><span className="t-bs">Lifting</span><span className="t-s c2">None planned. Add an exercise for this day only.</span></span>
            <button type="button" className="btn btn-s btn-sm" onClick={() => setAddFor(sessionAwareProgram ? programSessions[0]?.id || "main" : "main")}>Add</button>
          </div>
        )}

        {/* A run nobody planned still gets logged: the same three fields, on any day. */}
        {Object.entries(wo.cardioSessions || {}).filter(([id, logged]) =>
          (logged?.quickLogID || logged?.activityRefs?.some(ref => ref.source === "apple")) && hasCardioResult(logged) &&
          !(sessionAwareProgram && programSessions.some(session => session.id === id && session.cardio))
        ).map(([id, logged]) => <div key={id}>
          {cardioBlock({ cardio: logged, logged, path: `workout.cardioSessions.${id}` })}
        </div>)}
        {!hasPlainCardio && (
          <div>
            <div className="row">
              <Icon name="run" />
              <span className="kv grow"><span className="t-bs">{unplannedLogged ? cardioLabel(wo.cardio) : hasPlannedCardio ? "Another run" : "Run"}</span><span className="t-s c2">{unplannedLogged ? cardioResultText(wo.cardio) : "Not logged"}</span></span>
              <button type="button" className="btn btn-s btn-sm" aria-expanded={runOpen} onClick={() => setRunOpen((open) => !open)}>{runOpen ? "Hide" : unplannedLogged ? "Edit" : "Log run"}</button>
            </div>
            {unplannedLogged && renderNextSession?.({ kind: "cardio", date: todayKey, block: wo.cardio })}
            {runOpen && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 8 }}>
                <CardioFields logged={wo.cardio || {}} running={plainRunning} onChange={(field, value) => logCardioField("workout.cardio", null, field, value)} />
                <ZoneReplay replay={wo.cardio?.zoneReplay} />
                {plainRunning && <RunSplits cardio={wo.cardio || {}} />}
                {plainRunning && raceLine("workout.cardio", wo.cardio || {})}
              </div>
            )}
          </div>
        )}

        {isLoggingPast && plannedLifting.length === 0 && !hasPlannedCardio && (
          <div className="row"><Icon name="done" className="good" /><span className="kv grow"><span className="t-bs">Rest day</span><span className="t-s c2">No training was planned.</span></span></div>
        )}
        </div>

        {/* Time, heart rate and calories from the watch, once it has tracked a lift. */}
        {watchLine && <p className="t-s c2" style={{ paddingTop: 4 }}>On your watch: {watchLine}.</p>}

        {/* What tomorrow holds, so there's time to get ready. */}
        {!isLoggingPast && tomorrow && <p className="t-s c2" style={{ paddingTop: 4 }}>{tomorrow}</p>}
        {!isLoggingPast && <OuraBedtimeLine enabled={ouraConnected} />}

        {/* Strava: appears only when the displayed day has a recorded
            activity and no cardio logged by hand. One tap fills the same
            cardio fields the loggers above write. */}
        {stravaSuggestion && (() => {
          const suggestionEntry = stravaSuggestion.dateKey === todayKey ? todayData : (allData?.[stravaSuggestion.dateKey] || defaultDay());
          const applyAtDate = (path, value) => {
            if (stravaSuggestion.dateKey === todayKey) updateToday(path, value);
            else updateEntryAtDate?.(stravaSuggestion.dateKey, path, value);
          };
          return (
            <StravaCardioRow
              activities={stravaSuggestion.activities}
              cardio={suggestionEntry.workout?.cardio}
              cardioSessions={suggestionEntry.workout?.cardioSessions}
              dateKey={stravaSuggestion.dateKey}
              dayLabel={stravaSuggestion.dayLabel}
              isToday={stravaSuggestion.dateKey === realToday}
              onApply={(fill) => {
                applyAtDate("workout.cardio.miles", fill.miles);
                applyAtDate("workout.cardio.time", fill.time);
                applyAtDate("workout.cardio.activityRefs", fill.activityRefs);
                const label = stravaSuggestion.dayLabel === "Today" ? "Today’s cardio"
                  : stravaSuggestion.dayLabel === "Yesterday" ? "Yesterday’s cardio"
                  : `Cardio for ${stravaSuggestion.dayLabel}`;
                showToast(`${label} filled from Strava`);
              }}
            />
          );
        })()}
      </section>

      <section data-section="telemetry" className="today-rail" style={isBroadsheet ? { display: "flex", flexDirection: "column", gap: 12, minWidth: 0 } : undefined}>
        {!isLoggingPast && (
          <div style={isBroadsheet ? undefined : { borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            <DayProgress ops={ops} primary={closeIsNext} />
          </div>
        )}

        <div ref={checkinRef} style={{ scrollMarginTop: 64, borderTop: "1px solid var(--line)", paddingTop: 4 }}>
          <DailyLog unit={weightUnit(settings)} bod={bod} wo={wo} supplements={todayData.supplements} userSupps={userSupps} updateToday={updateToday} defaultOpen={Boolean(isLoggingPast)} />
        </div>

        {isLoggingPast && <button type="button" className="btn btn-p btn-b" onClick={() => setLogDate(null)}>Back to today</button>}

        {/* Telemetry: 1440 px and up only. */}
        {isBroadsheet && !isLoggingPast && (<>
          <section className="card" data-plate="load-model" aria-labelledby="load-model" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="sec"><h2 id="load-model" className="t-ss">Training load</h2><span className="t-s c2">{bsLoad?.zoneInfo?.label || ""}</span></div>
            {bsLoad && bsLoad.rolling.zone !== "insufficient_data" ? (
              <>
                <dl style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                  <div className="kv"><dt className="t-c c2">Last 7 days</dt><dd className="n-md">{Math.round(bsLoad.rolling.acute)}</dd></div>
                  <div className="kv"><dt className="t-c c2">Last 28 days</dt><dd className="n-md">{Math.round(bsLoad.rolling.chronic)}</dd></div>
                  <div className="kv"><dt className="t-c c2">Ratio</dt><dd className="n-md">{bsLoad.rolling.ratio.toFixed(2)}</dd></div>
                </dl>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 32 }} role="img" aria-label="Daily load over the last 14 days">
                  {bsLoad.daily.slice(0, 14).reverse().map((d, i) => {
                    const max = Math.max(...bsLoad.daily.slice(0, 14).map((x) => x.load || 0), 1);
                    return <div key={i} style={{ flex: 1, height: `${Math.max(((d.load || 0) / max) * 100, 4)}%`, background: (d.load || 0) > 0 ? "var(--ink)" : "var(--line)", borderRadius: 1 }} />;
                  })}
                </div>
                <p className="t-c c2">Daily load, last 14 days</p>
                {(() => { const f = (whoopGrouped || stravaByDate) ? findUnloggedLoadDays(buildDailyLoads(allData, 28, todayKey), whoopGrouped, { window: 14, stravaByDate }) : []; return f.length > 0 ? (
                  <p className="t-s c2" style={{ display: "flex", alignItems: "flex-start", gap: 6 }}><Icon name="warn" size="s" /><span>{f.length === 1 ? "1 day" : `${f.length} days`} with imported training {f.length === 1 ? "has" : "have"} no manual workout entry. The load estimate includes identifiable workouts from your connected devices.</span></p>
                ) : null; })()}
              </>
            ) : (
              <p className="t-s c2">Not enough training history for the load ratio yet. It needs about two weeks of logged sessions.</p>
            )}
          </section>
          {(bsWhoop?.cycle || bsOuraLatest?.day?.activity) && (
            <section className="card" data-plate="wearable-load" aria-labelledby="wearable-load" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div className="sec"><h2 id="wearable-load" className="t-ss">From your wearables</h2><span className="t-s c2">Shown only, never scored</span></div>
              <ul className="rows">
                {Number.isFinite(bsWhoop?.cycle?.strain) && (
                  <li className="row" style={{ minHeight: 36 }}><span className="t-s grow">Whoop strain</span><span className="n-s">{bsWhoop.cycle.strain.toFixed(1)}</span></li>
                )}
                {bsOuraLatest?.day?.activity && (
                  <li className="row" style={{ minHeight: 36 }}>
                    <span className="t-s grow">Oura activity</span>
                    <span className="n-s">
                      {[Number.isFinite(bsOuraLatest.day.activity.active_calories) ? `${bsOuraLatest.day.activity.active_calories} kcal` : null,
                        Number.isFinite(bsOuraLatest.day.activity.steps) ? `${bsOuraLatest.day.activity.steps.toLocaleString()} steps` : null,
                      ].filter(Boolean).join(" · ") || "synced"}
                    </span>
                  </li>
                )}
              </ul>
            </section>
          )}
        </>)}
      </section>
      </div>
      )}

      {!isLoggingPast && (
        <CallSheets
          ops={ops}
          decision={todayDecision}
          currentResponse={decisionResponse}
          onResponse={recordDecisionResponse}
          feedbackBrief={decisionFeedbackBrief}
          onOpenRecovery={() => setTab?.("Recovery")}
          adjustment={adaptiveSuggestion && !todayPlan.isRest ? {
            suggestion: adaptiveSuggestion,
            accepted: acceptedTrainingSuggestion,
            keptOriginal: keptOriginalTrainingPlan,
            onAccept: () => updateToday("intelligence.acceptedTrainingSuggestion", {
              version: 1,
              acceptedAt: new Date().toISOString(),
              mode: adaptiveSuggestion.mode,
              title: adaptiveSuggestion.title,
            }),
            onKeepOriginal: () => updateToday("intelligence.keptOriginalTrainingPlan", {
              version: 1,
              keptAt: new Date().toISOString(),
              title: adaptiveSuggestion.title,
            }),
          } : null}
        />
      )}

      {/* Cardio session runner overlay (lazy) */}
      {cardioSessionOpen && (
        <Suspense fallback={null}>
          <CardioSession key={`${todayKey}-${activeCardioSession.id || "main"}`}
            open={cardioSessionOpen}
            onClose={() => setCardioSessionOpen(false)}
            cardio={activeCardioSession.cardio}
            pulseSummary={wo.whoopHeartRate?.[`cardio-${activeCardioSession.id || "main"}`]}
            onSavePulse={isLoggingPast ? undefined : summary => updateToday(`workout.whoopHeartRate.cardio-${activeCardioSession.id || "main"}`, { ...summary, label: activeCardioSession.cardio?.type || "Cardio" })}
            onStartAt={!isLoggingPast && sessionAwareProgram && !wo.cardioSessions?.[activeCardioSession.id]?.startedAt
              ? at => updateToday(cardioPath(activeCardioSession) + ".startedAt", at) : undefined}
            onLogTime={(mmss) => logCardioField(cardioPath(activeCardioSession), activeCardioSession.cardio, "time", mmss)}
            showToast={showToast}
            settings={settings}
          />
        </Suspense>
      )}

      <AddExerciseSheet
        open={addFor !== null}
        onClose={() => setAddFor(null)}
        allData={allData}
        todayKey={todayKey}
        existing={plannedLifting.map((exercise) => exercise.name)}
        onAdd={(item) => {
          const session = addFor;
          updateToday("workout.added", addToDay(wo, { ...item, session }));
          setAddFor(null);
          setQuickEditOpen((current) => ({ ...current, [session]: true }));
          showToast?.(`${item.name} added for ${isLoggingPast ? "this day" : "today"}`);
        }}
      />

      {/* Session Mode overlay (lazy-loaded, only fetched on open) */}
      {sessionModeOpen && (
        <Suspense fallback={null}>
          <SessionMode
            owner={owner} open={sessionModeOpen}
            onClose={() => setSessionModeOpen(false)}
            lifting={activeLiftingSession.lifting || plannedLifting}
            workoutData={wo}
            onUpdate={updateToday}
            todayKey={todayKey}
            allData={allData}
            onPR={checkPR}
            todayName={todayName}
            settings={settings}
            sessionId={activeLiftingSession.id || "main"}
            onFinish={() => setSessionDone(true)}
            sessionLabel={[activeLiftingSession.label && activeLiftingSession.label !== "Session" ? activeLiftingSession.label : null, activeLiftingSession.title || null].filter(Boolean).join(" · ") || sessionTitle || "Lifting session"}
            saving={saving}
            savePending={savePending} storageRisk={storageRisk}
            appOnline={isOnline}
            programDay={p}
            bodyData={bod}
            safetyFlag={Boolean(todayData?.intelligence?.physiqueOS?.safetyFlag)}
          />
        </Suspense>
      )}
    </div>
  );
}

// Daily log
// Weight, sleep and the optional recovery numbers, the illness flag,
// supplements and a note, behind one disclosure. Every updateToday path
// (body.*, supplements.<name>, workout.notes) is the one it has always been.
function DailyLog({ unit = "lb", bod, wo, supplements, userSupps, updateToday, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const [moreOpen, setMoreOpen] = useState(false);
  const taken = userSupps.filter((s) => supplements?.[s]).length;
  // What is in the log so far, in plain words, for the closed row.
  const summary = [
    bod.weight ? formatWeight(bod.weight, unit) : null,
    bod.sleep ? `${bod.sleep}\u00a0h sleep` : null,
    userSupps.length ? `${taken} of ${userSupps.length} supplements` : null,
    wo.notes ? "note added" : null,
  ].filter(Boolean).join(" · ") || "Nothing logged yet";
  const field = (key, label, inputMode) => (
    <label className="field" key={key}>
      <span className="lbl">{label}</span>
      <input className="input n" type="number" inputMode={inputMode} autoComplete="off" step={inputMode === "decimal" ? "any" : "1"} placeholder={key === "weight" ? unit : undefined}
        value={key === "weight" ? toDisplayWeight(bod[key], unit) : bod[key] || ""}
        onChange={(e) => updateToday(`body.${key}`, key === "weight" ? String(toStoredWeight(e.target.value, unit)) : e.target.value)} />
    </label>
  );

  return (
    <section data-section="daily-log" aria-label="Daily log" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <button type="button" className="row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="kv grow">
          <span className="t-bs">Daily log</span>
          <span className="t-s c2">{open ? "Weight, sleep, resting heart rate, HRV, supplements, notes" : summary}</span>
        </span>
        <Icon name={open ? "up" : "down"} size="s" className="c2" />
      </button>

      {open && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px 16px" }}>
            {field("weight", `Weight (${unit})`, "decimal")}
            {field("sleep", "Sleep (h)", "decimal")}
            {field("restingHeartRate", "Resting HR (bpm)", "numeric")}
            {field("hrv", "HRV (ms)", "decimal")}
          </div>

          <button type="button" className="btn btn-g btn-sm" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)} style={{ alignSelf: "flex-start", paddingLeft: 0 }}>
            {moreOpen ? "Hide motivation and illness flag" : "More: motivation, illness flag"}
          </button>
          {moreOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label className="field" style={{ maxWidth: 180 }}>
                <span className="lbl">Motivation (1 to 10)</span>
                <input className="input n" type="number" inputMode="numeric" min="1" max="10" autoComplete="off" value={bod.motivation || ""} onChange={(e) => updateToday("body.motivation", e.target.value)} />
              </label>
              <div style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 44 }}>
                <span className="kv grow"><span id="illness-flag" className="t-bs">Illness or injury today</span><span className="t-s c2">When this is on, the call stays easy at most.</span></span>
                <Switch checked={Boolean(bod.illnessOrInjury)} onChange={(next) => updateToday("body.illnessOrInjury", next)} labelledBy="illness-flag" />
              </div>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="sec"><h3 className="t-ss">Supplements</h3><span className="t-s c2">{taken} of {userSupps.length}</span></div>
            <div className="chips">
              {userSupps.map((s) => {
                const on = Boolean(supplements?.[s]);
                return <button key={s} type="button" className="chip" aria-pressed={on} onClick={() => updateToday(`supplements.${s}`, !on)}>{s}</button>;
              })}
            </div>
          </div>

          <label className="field">
            <span className="lbl">Notes for today (optional)</span>
            <textarea className="input area" rows={2} value={wo.notes || ""} onChange={(e) => updateToday("workout.notes", e.target.value)} />
          </label>
        </>
      )}
    </section>
  );
}

// Epley formula: weight × (1 + reps/30). Only meaningful for sets ≤ 12 reps.
// Epley1RM moved to sessionIntelligence.js (canonical home for lift
// math); imported for local use in ExerciseLogger and re-exported so
// existing importers (ProgressTab) keep working.
import { epley1RM, effectiveE1RM, priorBestWeight } from "./sessionIntelligence";
export { epley1RM };

// Planned minutes (race-plan runs carry them), effort, and the pace target
// when the plan has one. Old programs show the effort alone.
function cardioTarget(cardio) {
  if (Number(cardio?.minutes) > 0) return `${cardio.minutes}\u00a0min`;
  if (Number(cardio?.miles) > 0) return `${cardio.miles}\u00a0mi`;
  return "";
}

function cardioMeta(cardio) {
  return [
    cardioTarget(cardio),
    cardio?.effort || null,
    cardio?.targetPace || null,
  ].filter(Boolean).join(" · ");
}

// Session notes above the cardio fields. A short note is shown as it is; a
// long one (interval ladders, alternating weeks) folds behind a disclosure so
// the fields stay in reach, and opens as one line per sentence.
function CardioNotes({ notes }) {
  const [open, setOpen] = useState(false);
  if (notes.length <= 60) return <p className="t-s c2">{notes}</p>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <button type="button" className="btn btn-g btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ alignSelf: "flex-start", paddingLeft: 0 }}>{open ? "Hide session notes" : "Session notes"}</button>
      {open && <ul className="lst">{notes.split(/(?<=\.)\s+/).map((line, i) => <li key={i}>{line}</li>)}</ul>}
    </div>
  );
}

// Exercise logger
// One exercise as a grid of sets: load, reps, reps in reserve, and a done
// toggle per row. Quick edit uses it to correct a log without the runner.
// memo: keeps every grid from re-rendering when unrelated state changes
// (a keystroke in a nutrition field, say).
const ExerciseLogger = memo(function ExerciseLogger({ unit = "lb", exercise, data, onChange, onPR, lastSets = null }) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [errors, setErrors] = useState({});
  const mode = resolveTrackingMode(exercise);
  const sets = reconcileExerciseSets(exercise, data.sets || []);
  const done = sets.filter((set) => isCompletedSet(set, exercise)).length;
  const name = data.performedName || exercise.name;
  const best1RM = sets.reduce((best, set) => {
    if (!isCompletedSet(set, exercise) || (set.type && set.type !== "straight")) return best;
    const estimate = effectiveE1RM(set.weight, set.reps, set.rir);
    return estimate && estimate > best ? estimate : best;
  }, 0);

  const updateSet = (index, field, value) => {
    onChange({ ...data, sets: sets.map((set, setIndex) => setIndex === index ? { ...set, watchEventID: undefined, [field]: value } : set) });
    if (errors[index]) setErrors((current) => ({ ...current, [index]: "" }));
  };
  const toggleDone = (index) => {
    const set = sets[index];
    if (set.done) {
      const { completedAt, watchEventID, ...reopened } = set;
      void completedAt; void watchEventID;
      onChange({ ...data, sets: sets.map((entry, setIndex) => setIndex === index ? { ...reopened, done: false } : entry) });
      return;
    }
    const validation = validateSet(set, exercise);
    if (!validation.valid) {
      setErrors((current) => ({ ...current, [index]: validation.message }));
      return;
    }
    onChange({ ...data, skipped: undefined, sets: sets.map((entry, setIndex) => setIndex === index ? { ...entry, done: true, completedAt: new Date().toISOString() } : entry) });
    if (onPR && set.weight) onPR(name, set.weight);
  };

  // Column heads and the two fields each tracking mode logs. Each field keeps
  // the set property it has always written.
  const columns = mode === TRACKING_MODES.TIMED_HOLD ? [
    { head: "Seconds", prop: "duration", label: "duration", inputMode: "numeric", placeholder: String(exercise.reps) },
    { head: `Added ${unit}`, prop: "weight", label: "added load", inputMode: "decimal", placeholder: "0" },
  ] : mode === TRACKING_MODES.CARRY ? [
    { head: unit, prop: "weight", label: "load", inputMode: "decimal", placeholder: "" },
    { head: "Yards", prop: "distance", label: "distance", inputMode: "numeric", placeholder: String(exercise.reps) },
  ] : mode === TRACKING_MODES.ASSISTED_REPS ? [
    { head: `Assist ${unit}`, prop: "assistance", label: "assistance", inputMode: "decimal", placeholder: "" },
    { head: "Reps", prop: "reps", label: "reps", inputMode: "numeric", placeholder: String(exercise.reps) },
  ] : [
    { head: mode === TRACKING_MODES.BODYWEIGHT_REPS ? `Added ${unit}` : unit, prop: "weight", label: "load", inputMode: "decimal", placeholder: mode === TRACKING_MODES.BODYWEIGHT_REPS ? "0" : "" },
    { head: "Reps", prop: "reps", label: "reps", inputMode: "numeric", placeholder: String(exercise.reps) },
  ];
  const target = exercise.adaptivePrescription && sessionPrescription({ exercise, performedName: name });
  const targetIndex = target ? sets.findIndex(set => !set.done && !hasEntry(set, exercise)) : -1;
  const ghostable = !target && mode !== TRACKING_MODES.TIMED_HOLD && mode !== TRACKING_MODES.CARRY;

  return (
    <section className="sets" aria-label={name}>
      <div className="sec">
        <h3 className="t-ss grow clip">{name}</h3>
        <span className="n-s c2">{done}/{exercise.sets} done</span>
      </div>
      <p className="t-s c2">{exerciseTargetSummary(exercise)}</p>
      {target && (
        <p className="t-s c2">Target · {formatPrescription(target, unit)}. {weightText(target.rationale, unit)}</p>
      )}
      {best1RM > 0 && <p className="t-s c2">Estimated one-rep max <span className="n-s">{formatWeight(best1RM, unit)}</span></p>}
      {exercise.notes && (
        <>
          <button type="button" className="btn btn-g btn-sm" aria-expanded={noteOpen} onClick={() => setNoteOpen((open) => !open)} style={{ alignSelf: "flex-start", paddingLeft: 0 }}>{noteOpen ? "Hide exercise note" : "Show exercise note"}</button>
          {noteOpen && <p className="banner">{exercise.notes}</p>}
        </>
      )}
      {data.skipped && (
        <div className="row" data-testid="skip-tag">
          <span className="t-s c2 grow">Skipped: {data.skipped}</span>
          <button type="button" className="btn btn-s btn-sm" onClick={() => onChange({ ...data, skipped: undefined })}>Undo skip</button>
        </div>
      )}
      <div className="sets-h" aria-hidden="true"><span>Set</span><span>{columns[0].head}</span><span>{columns[1].head}</span><span>RIR</span><span>Done</span></div>
      {sets.map((set, index) => (
        <div key={index} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {index === targetIndex && <button type="button" className="btn btn-g btn-sm" style={{ alignSelf: "flex-start" }}
            onClick={() => {
              const proposal = proposeSet({ set, setIndex: index, sets, exercise, prescription: target, choice: "target" });
              onChange({ ...data, sets: sets.map((entry, i) => i === index ? proposal.set : entry) });
            }}>Use target for set {index + 1}</button>}
          {ghostable && index === firstEmptyIndex(sets) && (
            <GhostChip unit={unit} ghost={ghostForSet(sets, index, lastSets)} onFill={({ weight, reps }) => onChange({ ...data, sets: sets.map((entry, setIndex) => setIndex === index ? { ...entry, weight, reps } : entry) })} />
          )}
          <div className={`sets-r${set.done ? " is-done" : ""}`}>
            <span className="n-s c2">{index + 1}</span>
            {columns.map((column) => (
              <input key={column.prop} className="input n" type="number" inputMode={column.inputMode} autoComplete="off" placeholder={column.placeholder} step="any" value={weightField(column.prop) ? toDisplayWeight(set[column.prop], unit) : set[column.prop] || ""} onChange={(event) => updateSet(index, column.prop, weightField(column.prop) ? String(toStoredWeight(event.target.value, unit)) : event.target.value)} aria-label={`${name}, set ${index + 1} ${column.label}`} aria-invalid={errors[index] ? "true" : undefined} />
            ))}
            <input className="input n" type="number" inputMode="numeric" min="0" max="9" autoComplete="off" value={set.rir || ""} onChange={(event) => updateSet(index, "rir", event.target.value)} aria-label={`${name}, set ${index + 1} reps in reserve`} />
            <button type="button" className="ibtn ibtn-o" aria-pressed={Boolean(set.done)} aria-label={`${name}, set ${index + 1} done`} onClick={() => toggleDone(index)}><Icon name="check" size="s" /></button>
          </div>
          {errors[index] && <p className="err" role="alert"><Icon name="warn" size="s" />{errors[index]}</p>}
          <CascadeSet unit={unit} set={set} showOffer isLast={index === sets.length - 1} onChange={(nextSet) => onChange({ ...data, sets: sets.map((entry, setIndex) => setIndex === index ? { ...nextSet, watchEventID: undefined } : entry) })} />
        </div>
      ))}
    </section>
  );
}); // end memo(ExerciseLogger)

