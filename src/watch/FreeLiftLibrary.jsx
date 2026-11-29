import { useMemo, useState } from "react";
import { FoldRow, Seg } from "../ui/ledger";
import { freeLiftMovement, freeLiftMovements, freeLiftWorkouts, searchFreeLiftMovements } from "./freeLiftCatalog";

const sections = [{ value: "workouts", label: "Workouts" }, { value: "movements", label: "Movements" }];
const equipmentOptions = [...new Set(freeLiftMovements.map(move => move.equipment))].sort();
const trackingLabels = {
  loaded_reps: "Weight and reps", bodyweight_reps: "Reps", assisted_reps: "Assistance and reps",
  timed_hold: "Hold duration", carry: "Load and distance",
};

function WorkoutLibrary() {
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

export default function FreeLiftLibrary() {
  const [section, setSection] = useState("workouts");
  return <div className="shell"><div className="main" style={{ gap: 16 }}>
    <p className="t-b">On your Apple Watch, open <strong>Free lifting</strong> and choose a workout by name, or tap <strong>Start empty</strong> to log your own.</p>
    <Seg label="Browse the free lifting library" options={sections} value={section} onChange={setSection} />
    {section === "workouts" ? <WorkoutLibrary /> : <MovementLibrary />}
  </div></div>;
}
