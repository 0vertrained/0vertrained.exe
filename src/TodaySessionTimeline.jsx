import { useState } from "react";
import { cardioModality, cardioResultText, hasCardioResult } from "./cardioLog";
import { SessionSheet, useScheduleSave } from "./MoveSession";
import { plannedSessionTime } from "./programSessions";
import { completedSetCount } from "./workoutLogging";

const dayLabel = key => new Date(key + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const period = label => label && label !== "Session" ? label + " · " : "";

export function TodaySessionTimeline({ sessions, workout, logFor, cardioTarget, openLifts, nextLiftId, nextCardioId,
  startLift, startCardio, finished, schedule, edits, todayKey }) {
  const [pick, setPick] = useState(null);
  const { save, saving, error } = useScheduleSave(schedule?.program, schedule?.entries, todayKey, schedule?.onSaveProgram);
  const restore = edit => <button type="button" className="btn btn-g btn-sm" disabled={saving}
    aria-label={"Undo " + edit.title} onClick={() => save({ ...edit, undo: true }, "Session restored")}>Undo</button>;

  // A moved run keeps its own log ID at the destination. Leave its original
  // row in the itinerary as a receipt, without exposing a start or log action.
  const rows = sessions.map(session => ({ session, time: plannedSessionTime(session),
    edit: edits.find(item => item.to === todayKey && session.id === `moved-${item.from}-${item.id}`) }));
  for (const edit of edits.filter(item => item.from === todayKey && !sessions.some(s => s.id === item.id))) {
    rows.push({ edit, time: plannedSessionTime({ timeOfDay: edit.id }) });
  }
  rows.sort((a, b) => a.time.localeCompare(b.time));
  return <>
    <ul aria-label="Today’s sessions" className="rows today-session-timeline">
      {rows.map(({ session, edit }) => {
        if (!session) return <li key={edit.from + edit.id}>
          <span className="t-bs">{period(/^(am|pm)$/i.test(edit.id) ? edit.id.toUpperCase() : "")}{edit.title}</span>
          <span className="t-s c2">{edit.to ? "Moved to " + dayLabel(edit.to) : "Skipped"}</span>
          {schedule && <div className="session-actions">{restore(edit)}</div>}
        </li>;
        const label = period(session.label) + session.title;
        const lifts = session.lifting;
        const logged = logFor(session);
        const cardioDone = session.cardio && hasCardioResult(logged);
        const liftOpen = lifts.length > 0 && openLifts.some(lift => lift.id === session.id);
        const sets = lifts.reduce((sum, exercise) => sum + completedSetCount(exercise, workout.exercises?.[exercise.name]), 0);
        const state = workout.sessionState?.[session.id]?.status;
        const started = state === "active" || sets > 0;
        const setLine = sets + (sets === 1 ? " set logged" : " sets logged");
        const title = session.label === "Session" ? "" : session.label + " ";
        const modality = cardioModality(session.cardio) === "run" ? "run" : "cardio";
        const canSchedule = schedule && !edit && !started && !cardioDone && (!lifts.length || liftOpen);
        const detail = [];
        if (lifts.length) {
          if (state === "partial") detail.push("Ended early", setLine);
          else if (!liftOpen) detail.push("Completed", setLine);
          else detail.push(started ? "In progress · " + setLine : lifts.length + (lifts.length === 1 ? " exercise" : " exercises"));
        }
        if (session.cardio) {
          if (cardioDone) detail.push("Logged", cardioResultText(logged));
          else detail.push("Upcoming", cardioTarget(session.cardio));
        }
        if (edit) detail.push("Moved from " + dayLabel(edit.from));
        return <li key={session.id} aria-label={label}>
          <span className="t-bs">{label}</span>
          <span className="t-s c2">{detail.filter(Boolean).join(" · ")}</span>
          <div className="session-actions">
            {liftOpen && <button type="button" className={"btn btn-sm " + (session.id === nextLiftId ? "btn-p" : "btn-s")}
              onClick={() => startLift(session.id)}>{started ? "Resume " : "Start "}{title}lift</button>}
            {session.cardio && !cardioDone && <button type="button" className={"btn btn-sm " + (session.id === nextCardioId ? "btn-p" : "btn-s")}
              onClick={() => startCardio(session.id)}>Start {title}{modality}</button>}
            {canSchedule && ["move", "skip"].map(action => {
              const verb = action === "move" ? "Move" : "Skip";
              return <button type="button" key={action} className="btn btn-g btn-sm" aria-haspopup="dialog" disabled={saving}
                aria-label={verb + " " + title + (lifts.length ? "session" : modality)}
                onClick={() => setPick({ id: session.id, action })}>{verb}</button>;
            })}
            {schedule && edit && restore(edit)}
            {finished && !liftOpen && lifts.length > 0 && session.id === sessions.find(s => s.lifting.length)?.id &&
              <button type="button" className="btn btn-s btn-sm" onClick={finished.onOpen}>Box Score</button>}
          </div>
        </li>;
      })}
    </ul>
    {error && <p className="t-s" role="alert">{error}</p>}
    {pick && schedule && <SessionSheet {...schedule} todayKey={todayKey} days={[{ dateKey: todayKey, sessions }]} edits={edits}
      initialId={pick.id} fixedAction={pick.action} onClose={() => setPick(null)} />}
  </>;
}
