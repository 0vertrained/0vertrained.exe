import { useEffect } from "react";
import { LinkRow } from "../ui/ledger";
import { markWorkoutFunnel } from "../workoutFunnel";

export function WorkoutChoices({ onChoose }) {
  return <div className="rows">
    <LinkRow label="Lift" sub="Record an exercise and a set" icon="train" onClick={() => onChoose("lift")} />
    <LinkRow label="Run or cardio" sub="Record time or distance" icon="run" onClick={() => onChoose("cardio")} />
  </div>;
}

export function WorkoutWelcome({ owner, onChoose, onExplore, onPlan }) {
  useEffect(() => { markWorkoutFunnel(owner, "shown"); }, [owner]);
  return (
    <section className="card first-workout-welcome" aria-labelledby="first-workout-title">
      <h2 id="first-workout-title" className="t-xl">Log your first workout</h2>
      <p className="t-b c2">Start with a set or record a session you’ve already finished.</p>
      <WorkoutChoices onChoose={onChoose} />
      <div className="first-workout-links">
        {onExplore && <button className="btn btn-s" type="button" onClick={onExplore}>Explore the app</button>}
        {onPlan && <button className="btn btn-g" type="button" onClick={onPlan}>Build my program</button>}
      </div>
    </section>
  );
}
