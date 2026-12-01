import { useEffect, useId, useMemo, useRef, useState } from "react";
import { exerciseChoices } from "../addedExercises";
import { cardioLabel, cardioResultText } from "../cardioLog";
import { shiftDate } from "../coachWindows";
import { Flow, Icon, TopBar } from "../ui/ledger";
import { toDisplayWeight, toStoredWeight } from "../weightUnits";
import { displaySet, TRACKING_MODES } from "../workoutLogging";
import { ACTIVITIES, liftMode, mergeQuickLog, prepareQuickLog, recentQuickSet } from "./quickWorkout";
import "./firstWorkout.css";

function Field({ label, value, onChange, ...props }) {
  return <label className="field"><span className="lbl">{label}</span>
    <input className="input" type="number" step="any" inputMode="decimal" autoComplete="off"
      value={value} onChange={event => onChange(event.target.value)} {...props} />
  </label>;
}

const SAVED_TAP_GUARD_MS = 500;
const dayLabel = date => new Date(date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

export default function FirstWorkoutLogger({ renderNextSession, todayKey, unit: initialUnit = "lb", initialKind = "lift", entries = {}, onSave, onClose, onPlan, isOnline = true }) {
  const listID = useId();
  const [unit, setUnit] = useState(initialUnit);
  const [draft, setDraft] = useState(() => ({
    kind: initialKind === "cardio" ? "cardio" : "lift", date: todayKey, name: "", reps: "", weight: "",
    bodyweight: false, seconds: "", yards: "", activity: "run", miles: "", minutes: "",
  }));
  const [dateChoice, setDateChoice] = useState("today");
  const [saved, setSaved] = useState(null);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useRef(null);
  const submitting = useRef(false);
  const feedback = useRef(null);
  // The saved view replaces the form in place. A fast second tap on Save must
  // not land on a button that leaves the flow before the athlete sees it.
  const savedAt = useRef(0);
  const leaveSaved = action => { if (Date.now() - savedAt.current >= SAVED_TAP_GUARD_MS) action(); };
  const mode = liftMode(draft.name, draft.bodyweight);
  const isLift = draft.kind === "lift";
  const hold = mode === TRACKING_MODES.TIMED_HOLD;
  const carry = mode === TRACKING_MODES.CARRY;
  const bodyweight = mode === TRACKING_MODES.BODYWEIGHT_REPS;
  const assisted = mode === TRACKING_MODES.ASSISTED_REPS;
  const choices = exerciseChoices({ query: draft.name, allData: entries, todayKey: draft.date, browse: true }).slice(0, 30);
  const previous = useMemo(() => isLift ? recentQuickSet(entries, draft.name, draft.date) : null, [isLift, entries, draft.name, draft.date]);
  const change = (key, value) => { setError(""); setDraft(current => ({ ...current, [key]: value, ...(key === "weight" && { storedWeight: null }) })); };
  function changeUnit(next) {
    if (unit === next) return;
    setDraft(current => {
      const pounds = current.storedWeight ?? toStoredWeight(current.weight, unit);
      return { ...current, storedWeight: pounds, weight: String(toDisplayWeight(pounds, next)) };
    });
    setUnit(next);
  }
  function usePrevious() {
    const set = previous.set;
    const pounds = previous.mode === TRACKING_MODES.ASSISTED_REPS ? set.assistance ?? set.weight : set.weight;
    setDraft(current => ({ ...current, name: previous.name, bodyweight: previous.mode === TRACKING_MODES.BODYWEIGHT_REPS,
      storedWeight: pounds ?? "", weight: String(toDisplayWeight(pounds, unit)), reps: String(set.reps || ""),
      seconds: String(set.duration || ""), yards: String(set.distance || "") }));
    setError("");
  }
  const close = () => { if (!submitting.current) onClose?.(); };

  useEffect(() => {
    if (saved || error) feedback.current?.focus();
  }, [saved, error]);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      if (!id.current) id.current = crypto.randomUUID();
      const log = prepareQuickLog(draft, { id: id.current, todayKey, unit, completedAt: new Date().toISOString() });
      const result = await onSave(log.date, current => mergeQuickLog(current, log, editing));
      if (result !== true && result?.ok !== true) throw Error(result?.error || "Couldn’t save this workout. Your details are still here.");
      savedAt.current = Date.now();
      setSaved(log);
      setEditing(null);
    } catch (reason) {
      setError(reason.message || "Couldn’t save this workout. Try again.");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const edit = () => { setEditing(saved); setSaved(null); };
  const addAnother = () => { id.current = null; setSaved(null); setEditing(null); };
  return <Flow label="Log a workout" onClose={close}>
    <div className="shell first-workout">
      <TopBar title="Log a workout" close="Close" onClose={close} />
      {saved ? <div className="main first-workout-content">
        <h2 className="t-xl" tabIndex={-1} ref={feedback}>Workout saved</h2>
        <div className="card first-workout-summary">
          <div className="row"><Icon name="done" className="good" />
            <span className="kv"><strong className="t-h">{saved.kind === "lift" ? saved.name : saved.block.type}</strong>
              <span className="t-s c2">{dayLabel(saved.date)}</span></span>
          </div>
          <p className="t-read">{saved.kind === "lift" ? displaySet(saved.set, { name: saved.name, trackingMode: saved.mode }, unit) : cardioResultText(saved.block)}</p>
        </div>
        {!isOnline && <p role="status" className="t-s c2">Saved on this device. It will sync when you’re online.</p>}
        {saved.kind === "lift" && <button className="btn btn-p btn-b" onClick={addAnother}>Add another set</button>}
        <button className="btn btn-s btn-b" onClick={edit}>Edit log</button>
        {renderNextSession?.(saved)}
        {onPlan && <button className="btn btn-s btn-b" onClick={() => leaveSaved(onPlan)}>Set up my plan</button>}
        <button className="btn btn-s btn-b" onClick={() => leaveSaved(close)}>Done</button>
      </div> : <form className="main first-workout-content" onSubmit={submit} noValidate>
        <fieldset className="first-workout-fields" disabled={saving}>
          {!editing && <div className="seg" role="group" aria-label="Workout type">
            <button type="button" aria-pressed={isLift} onClick={() => change("kind", "lift")}>Lift</button>
            <button type="button" aria-pressed={!isLift} onClick={() => change("kind", "cardio")}>Run or cardio</button>
          </div>}
          {editing ? <p className="t-s c2">{dayLabel(draft.date)}</p> : <>
            <label className="field"><span className="lbl">When</span>
              <select className="input" value={dateChoice} onChange={event => {
                const choice = event.target.value;
                setDateChoice(choice);
                // Another date starts from yesterday, a valid date to adjust.
                change("date", choice === "today" ? todayKey : shiftDate(todayKey, -1));
              }}>
                <option value="today">Today</option><option value="yesterday">Yesterday</option><option value="earlier">Another date</option>
              </select>
            </label>
            {dateChoice === "earlier" && <Field label="Workout date" type="date" inputMode={undefined} max={todayKey} value={draft.date} onChange={v => change("date", v)} />}
          </>}
          {isLift ? <>
            <Field label="Exercise" type="text" inputMode="text" list={listID} maxLength={60} disabled={Boolean(editing)} placeholder="Search or type a movement"
              value={draft.name} onChange={name => { setError(""); setDraft(current => ({ ...current, name, bodyweight: false })); }} />
            <datalist id={listID}>{choices.map(name => <option key={name} value={name} />)}</datalist>
            {previous && !editing && <button type="button" className="btn btn-s btn-b first-workout-history" onClick={usePrevious}>
              {draft.name.trim() ? "Use last set" : "Repeat " + previous.name} · {displaySet(previous.set, { name: previous.name, trackingMode: previous.mode }, unit)} · {dayLabel(previous.date)}
            </button>}
            {liftMode(draft.name, false) === TRACKING_MODES.LOADED_REPS && <label className="first-workout-toggle t-b">
              <input type="checkbox" checked={draft.bodyweight} disabled={Boolean(editing)} onChange={e => { change("bodyweight", e.target.checked); change("weight", ""); }} /> Bodyweight
            </label>}
            <div className="first-workout-pair">
              {hold ? <Field label="Hold time (seconds)" value={draft.seconds} onChange={v => change("seconds", v)} />
                : carry ? <Field label="Distance carried (yards)" value={draft.yards} onChange={v => change("yards", v)} />
                : <Field label="Reps" inputMode="numeric" step="1" min="1" value={draft.reps} onChange={v => change("reps", v)} />}
              <Field label={assisted ? "Assistance (" + unit + ")" : bodyweight || hold ? "Added weight (" + unit + ", optional)" : "Weight (" + unit + ")"}
                min="0" value={draft.weight} onChange={v => change("weight", v)} />
            </div>
            <div className="seg first-workout-units" role="group" aria-label="Weight unit">
              {["lb", "kg"].map(value => <button type="button" key={value} aria-pressed={unit === value} onClick={() => changeUnit(value)}>{value}</button>)}
            </div>
          </> : <>
            <label className="field"><span className="lbl">Activity</span>
              <select className="input" value={draft.activity} onChange={e => change("activity", e.target.value)}>
                {ACTIVITIES.map(activity => <option key={activity} value={activity}>{cardioLabel({ modality: activity })}</option>)}
              </select>
            </label>
            <p className="t-s c2">Enter time, distance, or both.</p>
            <div className="first-workout-pair">
              <Field label="Duration (minutes)" min="0" value={draft.minutes} onChange={v => change("minutes", v)} />
              <Field label="Distance (miles)" min="0" value={draft.miles} onChange={v => change("miles", v)} />
            </div>
          </>}
          {error && <p className="t-bs" role="alert" tabIndex={-1} ref={feedback}>{error}</p>}
          <button type="submit" className="btn btn-p btn-b">{saving ? "Saving…" : editing ? "Save changes" : isLift ? "Save set" : "Save cardio"}</button>
        </fieldset>
      </form>}
    </div>
  </Flow>;
}
