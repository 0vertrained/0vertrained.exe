// src/CardioSession.jsx
// The interval runner: the cardio counterpart to the session runner.
// Three phases: setup (presets and work, rest, rounds and warm-up steppers,
// filled from the plan's steps or notes when they are unambiguous), running
// (what you are in now, the time left in it, the round, what is next, and
// Pause, Skip segment and End), then done (the elapsed time and one tap to log
// it through the existing workout.cardio.time write path).
// Timer math is timestamp-based so a backgrounded tab does not drift.

import { useState, useEffect, useRef, useMemo } from "react";
import { Flow, Icon, TopBar } from "./ui/ledger";
import { CARDIO_PRESETS, SEGMENT_NAMES, normalizePlan, buildSegments, totalPlannedSeconds, fmtSeconds, suggestPlanForCardio } from "./cardioSession";
import { CardioPages } from "./duo/CardioPages";
import { useDuo } from "./duo/position";
import { triggerHaptic, useScreenWakeLock } from "./sessionDevice";
import { WhoopWorkoutPulse } from "./workout/WhoopWorkoutPulse";
import { WorkoutPulseTimeline } from "./workout/WorkoutPulseTimeline";
import { useWhoopBluetooth } from "./whoop/bluetooth";
import { selectionHaptic } from "./native";

const NBSP = "\u00a0";

// Seconds of the session up to `at`, less finished pauses and any pause
// still running.
function activeSeconds(startedAt, at, pausedMs, pausedAt) {
  if (!startedAt) return 0;
  const open = pausedAt !== null ? Math.max(0, at - pausedAt) : 0;
  return Math.max(0, Math.round((at - startedAt - pausedMs - open) / 1000));
}

function Stepper({ label, value, display, onChange, step, min, max }) {
  return (
    <div className="row" style={{ minHeight: 64 }}>
      <span className="t-bs grow">{label}</span>
      <div className="step" role="group" aria-label={label} style={{ width: 216 }}>
        <button type="button" aria-label={`Less ${label.toLowerCase()}`} onClick={() => { selectionHaptic(); onChange(Math.max(min, value - step)); }}><Icon name="minus" /></button>
        <span className="stepv"><span className="n-md">{display}</span></span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={() => { selectionHaptic(); onChange(Math.min(max, value + step)); }}><Icon name="plus" /></button>
      </div>
    </div>
  );
}

export function CardioSession({ open, onClose, cardio, onLogTime, onStartAt, showToast, settings, pulseSummary, onSavePulse }) {
  const suggested = useMemo(() => suggestPlanForCardio(cardio), [cardio]);
  const hapticsEnabled = settings?.trainingCues?.haptics !== false;
  useScreenWakeLock(open);
  const duo = useDuo();

  const [phase, setPhase] = useState("setup"); // setup | running | done
  const [plan, setPlan] = useState(() => suggested || normalizePlan(CARDIO_PRESETS[0]));
  const [segIdx, setSegIdx] = useState(0);
  const [segEndsAt, setSegEndsAt] = useState(null);
  const [pausedRemaining, setPausedRemaining] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [startedAt, setStartedAt] = useState(null);
  // Time spent paused is not session time. Resume pushes the segment's end
  // out by the pause, so it comes off every elapsed reading.
  const [pausedAt, setPausedAt] = useState(null);
  const [pausedMs, setPausedMs] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const wasOpen = useRef(false);
  const pulse = useRef(null);
  const strap = useWhoopBluetooth();
  const closeSession = () => { pulse.current?.flush(); onClose(); };

  const segments = useMemo(() => buildSegments(plan), [plan]);
  const seg = segments[segIdx] || null;

  useEffect(() => {
    // A checkpoint can refresh the plan object while the timer is running.
    if (open && !wasOpen.current) {
      setPhase("setup");
      setPlan(suggested || normalizePlan(CARDIO_PRESETS[0]));
      setSegIdx(0); setSegEndsAt(null); setPausedRemaining(null);
      setStartedAt(null); setPausedAt(null); setPausedMs(0); setElapsed(0);
    }
    wasOpen.current = open;
  }, [open, suggested]);

  useEffect(() => {
    if (phase !== "running") return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [phase]);

  const remaining = segEndsAt !== null ? (segEndsAt - now) / 1000 : (pausedRemaining ?? 0);

  // Segment complete → advance (or finish)
  useEffect(() => {
    if (phase !== "running" || segEndsAt === null || remaining > 0) return;
    let index = segIdx;
    let deadline = segEndsAt;
    while (deadline <= now && index < segments.length - 1) {
      index += 1;
      deadline += segments[index].seconds * 1000;
    }
    if (deadline > now) {
      triggerHaptic(segments[index].kind === "work" ? [200, 100, 200] : 200, hapticsEnabled);
      setSegIdx(index);
      setSegEndsAt(deadline);
    } else {
      triggerHaptic([300, 100, 300, 100, 300], hapticsEnabled);
      setElapsed(activeSeconds(startedAt, deadline, pausedMs, null));
      pulse.current?.flush();
      setSegIdx(segments.length); // past the last part
      setPhase("done");
    }
  }, [phase, remaining, segEndsAt, segIdx, segments, hapticsEnabled, now, startedAt, pausedMs]);

  if (!open) return null;

  const start = () => {
    const at = Date.now();
    onStartAt?.(new Date(at).toISOString());
    setNow(at);
    setStartedAt(at);
    setPausedAt(null);
    setPausedMs(0);
    setSegIdx(0);
    setSegEndsAt(at + segments[0].seconds * 1000);
    setPhase("running");
  };
  const pause = () => { setPausedRemaining(remaining); setSegEndsAt(null); setPausedAt(Date.now()); };
  const resume = () => {
    const at = Date.now();
    if (pausedAt !== null) setPausedMs(pausedMs + (at - pausedAt));
    setPausedAt(null);
    setSegEndsAt(at + (pausedRemaining ?? 0) * 1000);
    setPausedRemaining(null);
  };
  const finish = () => {
    pulse.current?.flush();
    setElapsed(activeSeconds(startedAt, Date.now(), pausedMs, pausedAt));
    setPhase("done");
  };
  const skip = () => {
    if (segIdx < segments.length - 1) {
      // Skipping out of a pause ends the pause.
      const at = Date.now();
      if (pausedAt !== null) setPausedMs(pausedMs + (at - pausedAt));
      setPausedAt(null);
      setSegIdx(segIdx + 1);
      setSegEndsAt(at + segments[segIdx + 1].seconds * 1000);
      setPausedRemaining(null);
    } else {
      finish();
    }
  };

  const workRounds = segments.filter(s => s.kind === "work").length;
  const completedRounds = segments.slice(0, segIdx).filter(s => s.kind === "work").length;
  const paused = phase === "running" && segEndsAt === null;
  const nextSeg = segments[segIdx + 1] || null;
  const elapsedNow = phase === "running" ? activeSeconds(startedAt, now, pausedMs, pausedAt) : 0;
  const steady = plan.kind === "steady";
  const planLine = steady ? `${fmtSeconds(plan.seconds)} steady` : `${plan.rounds}${NBSP}×${NBSP}${fmtSeconds(plan.work)} work${plan.rest ? ` · ${fmtSeconds(plan.rest)} rest` : ""}`;
  const title = cardio?.type || "Intervals";
  // The plan's own words, cut at a word when they run long.
  const notes = String(cardio?.notes || "").trim();
  const planNote = notes.length > 110 ? `${notes.slice(0, 110).replace(/\s+\S*$/, "")}…` : notes;
  const says = seg && (paused ? "Paused." : `${SEGMENT_NAMES[seg.kind]}${seg.round > 0 ? `, round ${seg.round} of ${workRounds}` : ""}.`);
  const log = () => { onLogTime?.(fmtSeconds(elapsed)); showToast?.("Time logged"); onClose(); };
  const heartRate = strap && onSavePulse && <WhoopWorkoutPulse compact={Boolean(duo.position)} personalSync={strap.personalSync} key={strap.owner} ref={pulse} saved={pulseSummary} onSave={onSavePulse} />;
  const setup = (
    <>
      {suggested && <p className="banner"><Icon name="info" size="s" /><span>Filled from today’s plan{planNote ? `: “${planNote}”` : "."}</span></p>}
      <section aria-labelledby="iv-presets" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 id="iv-presets" className="t-ss">Presets</h2>
        <div className="chips">
          {(suggested?.kind === "steady" || suggested?.cooldown != null) && <button type="button" className="chip" aria-pressed={plan === suggested} onClick={() => setPlan(suggested)}>Today’s plan</button>}
          {CARDIO_PRESETS.map((preset) => {
            const normal = normalizePlan(preset);
            const on = !steady && !plan.cooldown && normal.work === plan.work && normal.rest === plan.rest && normal.rounds === plan.rounds && normal.warmup === plan.warmup;
            return <button key={preset.key} type="button" className="chip" aria-pressed={on} onClick={() => setPlan(normal)}>{preset.label}</button>;
          })}
        </div>
      </section>
      <section aria-labelledby="iv-plan" style={{ display: "flex", flexDirection: "column" }}>
        <div className="sec"><h2 id="iv-plan" className="t-ss">Plan</h2><span className="t-s c2">Total {fmtSeconds(totalPlannedSeconds(plan))}</span></div>
        <div className="rows">
          {steady ? (
            <Stepper label="Duration" value={plan.seconds} display={fmtSeconds(plan.seconds)} step={60} min={1} max={Number.MAX_SAFE_INTEGER / 1000} onChange={v => setPlan({ ...plan, seconds: v })} />
          ) : (
            <>
              <Stepper label="Work" value={plan.work} display={fmtSeconds(plan.work)} step={15} min={5} max={3600} onChange={v => setPlan({ ...plan, work: v })} />
              <Stepper label="Rest" value={plan.rest} display={fmtSeconds(plan.rest)} step={15} min={0} max={3600} onChange={v => setPlan({ ...plan, rest: v })} />
              <Stepper label="Rounds" value={plan.rounds} display={String(plan.rounds)} step={1} min={1} max={50} onChange={v => setPlan({ ...plan, rounds: v })} />
              <Stepper label="Warm-up" value={plan.warmup} display={fmtSeconds(plan.warmup)} step={60} min={0} max={1800} onChange={v => setPlan({ ...plan, warmup: v })} />
              {plan.cooldown != null && <Stepper label="Cool-down" value={plan.cooldown} display={fmtSeconds(plan.cooldown)} step={60} min={0} max={1800} onChange={v => setPlan({ ...plan, cooldown: v })} />}
            </>
          )}
        </div>
      </section>
    </>
  );

  if (duo.position) {
    return (
      <Flow label="Cardio session" onClose={closeSession} data-screen="intervals">
        <CardioPages duo={duo} run={{
          phase, title, parts: segments, at: segIdx, part: seg, next: nextSeg, rounds: workRounds, total: totalPlannedSeconds(plan), setup,
          left: remaining, level: Math.max(0, Math.min(1, remaining / Math.max(1, seg?.seconds))), began: now - ((seg?.seconds || 0) - remaining) * 1000,
          paused, elapsed: elapsedNow, took: elapsed, says, pulse: heartRate, timeline: pulseSummary && <WorkoutPulseTimeline summary={pulseSummary} />,
        }} onStart={start} onPause={pause} onResume={resume} onSkip={skip} onEnd={finish} onLog={log} onClose={closeSession} onLeave={onClose} />
      </Flow>
    );
  }
  return (
    <Flow label="Cardio session" onClose={closeSession} data-screen="intervals">
      <div className="shell">
        <TopBar title={title} close="Close" onClose={closeSession} />

        {phase === "setup" && (
          <>
            <div className="main">{setup}</div>
            <div className="foot"><button type="button" className="btn btn-p btn-lg btn-b" onClick={start}>Start</button></div>
          </>
        )}

        {phase === "running" && seg && (
          <>
            <div className="main" style={{ gap: 16 }}>
              {heartRate}
              <p className="n">{planLine}</p>
              <p className="sr" role="status">{says}</p>
              <section className="card" aria-label="Current segment" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "24px 16px", ...(seg.kind === "work" && !paused ? { borderColor: "var(--ink)", borderWidth: 2 } : {}) }}>
                <p className="stamp" style={{ display: "flex", alignItems: "center", gap: 6 }}>{paused && <Icon name="pause" size="s" />}{paused ? "Paused" : SEGMENT_NAMES[seg.kind]}</p>
                <p role="timer" aria-label={`${fmtSeconds(remaining)} left in this segment`} style={{ font: "600 88px/88px var(--f-data)", letterSpacing: "-.03em", fontVariantNumeric: "tabular-nums", color: paused ? "var(--ink-2)" : "var(--ink)" }}>{fmtSeconds(remaining)}</p>
                <span className="bar bar-t" aria-hidden="true" style={{ width: "100%" }}><i style={{ width: `${Math.max(0, Math.min(100, (1 - remaining / Math.max(1, seg.seconds)) * 100))}%` }} /></span>
                {seg.round > 0 && <p className="t-b">Round <span className="n">{seg.round}</span> of <span className="n">{workRounds}</span></p>}
                {!steady && <div role="img" aria-label={`${completedRounds} of ${workRounds} work rounds done`} style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                  {segments.filter((s) => s.kind === "work").map((s) => {
                    const done = s.round <= completedRounds;
                    const here = seg.kind === "work" && s.round === seg.round;
                    return <i key={s.round} style={{ width: 14, height: 14, borderRadius: 3, border: here ? "3px solid var(--ink)" : "1px solid var(--edge)", background: done ? "var(--ink)" : "transparent" }} />;
                  })}
                </div>}
              </section>
              <div style={{ display: "flex", gap: 24 }}>
                <div className="kv grow"><span className="t-c c2">Next</span><span className="t-b">{nextSeg ? <>{SEGMENT_NAMES[nextSeg.kind]} <span className="n">{fmtSeconds(nextSeg.seconds)}</span></> : "Finish"}</span></div>
                <div className="kv grow"><span className="t-c c2">Elapsed</span><span className="n">{fmtSeconds(elapsedNow)}</span></div>
              </div>
            </div>
            <div className="foot">
              <button type="button" className="btn btn-p btn-lg btn-b" onClick={paused ? resume : pause}><Icon name={paused ? "play" : "pause"} size="s" />{paused ? "Resume" : "Pause"}</button>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <button type="button" className="btn btn-s" onClick={skip}>Skip segment</button>
                <button type="button" className="btn btn-s" onClick={finish}>End</button>
              </div>
            </div>
          </>
        )}

        {phase === "done" && (
          <>
            <div className="main" style={{ alignItems: "center", justifyContent: "center", textAlign: "center", gap: 8 }}>
              <p className="stamp">Session over</p>
              <p className="n-xl">{fmtSeconds(elapsed)}</p>
              <p className="t-s c2">{steady ? `${fmtSeconds(plan.seconds)} planned` : `${workRounds} rounds planned`} · {title}</p>
              {pulseSummary && <div style={{ width: "100%", textAlign: "left" }}><WorkoutPulseTimeline summary={pulseSummary} /></div>}
            </div>
            <div className="foot">
              <button type="button" className="btn btn-p btn-lg btn-b" onClick={log}>Log {fmtSeconds(elapsed)} to today</button>
              <button type="button" className="btn btn-s btn-b" onClick={onClose}>Close without logging</button>
            </div>
          </>
        )}
      </div>
    </Flow>
  );
}

export default CardioSession;
