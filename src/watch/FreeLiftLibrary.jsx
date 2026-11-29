import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_FOREGROUND_EVENT } from "../integrations/appForeground";
import { nativePlugin } from "../native";
import { FoldRow, Seg } from "../ui/ledger";
import { freeLiftMovement, freeLiftMovements, freeLiftWorkouts, searchFreeLiftMovements } from "./freeLiftCatalog";

const workoutNames = new Map(freeLiftWorkouts.map(workout => [workout.id, workout.name]));
const sections = [{ value: "workouts", label: "Workouts" }, { value: "movements", label: "Movements" }];
const equipmentOptions = [...new Set(freeLiftMovements.map(move => move.equipment))].sort();
const trackingLabels = {
  loaded_reps: "Weight and reps", bodyweight_reps: "Reps", assisted_reps: "Assistance and reps",
  timed_hold: "Hold duration", carry: "Load and distance",
};

function useWorkoutQueue(owner) {
  const watch = nativePlugin("OTWatch");
  const [queue, setQueue] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const accept = useCallback(next => {
    if (Array.isArray(next?.items) && Number.isSafeInteger(next.revision)) {
      setQueue(prior => prior && prior.revision > next.revision ? prior : next);
    }
  }, []);
  useEffect(() => {
    if (!owner || !watch?.freeLiftQueue) return undefined;
    let live = true;
    const refresh = async () => {
      try {
        const state = await watch.freeLiftQueue({ owner });
        if (live) accept(state);
      } catch { /* Older native builds keep the catalog available for browsing. */ }
    };
    const listener = watch.addListener?.("freeLiftQueueChanged", refresh);
    void refresh();
    window.addEventListener(APP_FOREGROUND_EVENT, refresh);
    return () => {
      live = false;
      window.removeEventListener(APP_FOREGROUND_EVENT, refresh);
      Promise.resolve(listener).then(handle => handle?.remove?.()).catch(() => {});
    };
  }, [owner, watch, accept]);
  const change = async options => {
    if (!watch || busy || !queue) return;
    setBusy(true);
    setError("");
    try { accept(await watch.freeLiftQueue({ owner, ...options })); }
    catch { setError("Couldn’t update the Watch queue. Try again."); }
    finally { setBusy(false); }
  };
  return { queue, change, busy, error };
}

function WorkoutLibrary({ queue, change, busy, error }) {
  const [query, setQuery] = useState("");
  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/);
    if (!words[0]) return freeLiftWorkouts;
    const movements = new Set(searchFreeLiftMovements(query).map(move => move.id));
    return freeLiftWorkouts.filter(workout => {
      const description = [workout.name, workout.description].join(" ").toLowerCase();
      return words.every(word => description.includes(word)) || workout.movementIDs.some(id => movements.has(id));
    });
  }, [query]);
  return <>
    {queue?.items.length > 0 && <section aria-label="Watch queue">
      <h2 className="t-h">Watch queue</h2>
      <ol className="rows">{queue.items.map(item => <li key={item.id} className="row">
        <span className="kv grow"><span className="t-bs">{workoutNames.get(item.templateID) || "Workout"}</span>
          <span className="t-s c2">{item.ready ? "Ready on Watch" : "Queued on iPhone · waiting for Watch"}</span></span>
        <button type="button" className="btn btn-g btn-sm" aria-label={"Remove " + (workoutNames.get(item.templateID) || "workout") + " from queue"}
          disabled={busy} onClick={() => change({ removeID: item.id })}>Remove</button>
      </li>)}</ol>
    </section>}
    {error && <p className="t-s" role="alert">{error}</p>}
    <label className="field"><span className="lbl">Search workouts</span>
      <input className="input" type="search" value={query} placeholder="Workout, movement or equipment" onChange={event => setQuery(event.target.value)} />
    </label>
    <p className="t-s c2" role="status">{results.length} {results.length === 1 ? "workout" : "workouts"}</p>
    {results.length === 0 ? <p className="t-b c2">Try “barbell”, “RDL” or “full body”.</p> :
      <ul className="rows">{results.map(workout =>
        <FoldRow key={workout.id} title={workout.name} sub={workout.description}>
          <ol className="rows" aria-label={workout.name + " exercises"}>{workout.steps.map(step =>
            <li key={step.movementID} className="row">
              <span className="kv grow"><span className="t-bs">{freeLiftMovement(step.movementID).name}</span>
                <span className="t-s c2">{step.sets} sets · {step.target}</span></span>
            </li>)}</ol>
          {queue && <button type="button" className="btn btn-s" disabled={busy || queue.items.some(item => item.templateID === workout.id)}
            onClick={() => change({ templateID: workout.id })}>{queue.items.some(item => item.templateID === workout.id) ? "In Watch queue" : "Queue on Watch"}</button>}
        </FoldRow>)}</ul>}
  </>;
}

const movementPageSize = 40;
function MovementLibrary() {
  const [query, setQuery] = useState("");
  const [equipment, setEquipment] = useState("");
  const [limit, setLimit] = useState(movementPageSize);
  const results = useMemo(() => searchFreeLiftMovements(query).filter(move => !equipment || move.equipment === equipment), [query, equipment]);
  return <>
    <label className="field"><span className="lbl">Search movements</span>
      <input className="input" type="search" value={query} placeholder="Name, muscle group or alias"
        onChange={event => { setQuery(event.target.value); setLimit(movementPageSize); }} />
    </label>
    <label className="field"><span className="lbl">Equipment</span>
      <select className="input" value={equipment} onChange={event => { setEquipment(event.target.value); setLimit(movementPageSize); }}>
        <option value="">All equipment</option>{equipmentOptions.map(option => <option key={option}>{option}</option>)}
      </select>
    </label>
    <p className="t-s c2" role="status">{results.length} {results.length === 1 ? "movement" : "movements"}</p>
    {results.length === 0 ? <p className="t-b c2">Try another name or choose All equipment.</p> :
      <ul className="rows">{results.slice(0, limit).map(move =>
        <li className="row" key={move.id}>
          <span className="kv grow"><span className="t-bs">{move.name}</span>
            <span className="t-s c2">{move.equipment} · {move.group}</span>
            <span className="t-s c2">{trackingLabels[move.trackingMode]}{move.perSide ? " per side" : ""} · {move.motionFamily ? "Watch suggestions" : "Manual entry"}</span>
          </span>
        </li>)}</ul>}
    {limit < results.length && <button type="button" className="btn btn-g" onClick={() => setLimit(count => count + movementPageSize)}>Show more movements</button>}
  </>;
}

export default function FreeLiftLibrary({ owner }) {
  const watch = useWorkoutQueue(owner);
  const [section, setSection] = useState("workouts");
  return <div className="shell"><div className="main" style={{ gap: 16 }}>
    <p className="t-b">{watch.queue
      ? <>Queue a workout here, then open <strong>Free lifting</strong> on your Apple Watch to start it.</>
      : <>On your Apple Watch, open <strong>Free lifting</strong> and choose a workout by name, or tap <strong>Start empty</strong> to log your own.</>}</p>
    <Seg label="Browse the free lifting library" options={sections} value={section} onChange={setSection} />
    {section === "workouts" ? <WorkoutLibrary {...watch} /> : <MovementLibrary />}
  </div></div>;
}
