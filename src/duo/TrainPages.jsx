// src/duo/TrainPages.jsx
// Train on the iPhone Duo. Folded, the week is seven lines that fill the
// screen, with today in ink. Open, this week faces next week with each
// weekday on the same line, and a session moves to another day by its grip:
// the two days swap, for that week only.
//
// The rest of Train (the program, the block, the race plan, history) is one
// level down, behind the button in the heading.
import { Fragment, useRef, useState } from "react";
import { MoveDaySheet, blockedReason } from "../MoveDay";
import { spanLabel } from "../progressTrends";
import { dayLines } from "../trainWeek";
import { exerciseTargetSummary } from "../workoutLogging";
import { Icon, Sheet } from "../ui/ledger";
import { selectionHaptic } from "../native";
import { DuoHead } from "./Page";
import { isOpen } from "./position";

const WEEK_NAMES = ["this week", "next week"];
const weekSpan = (week) => spanLabel(week[0].dateKey, week[6].dateKey);

function DayText({ day }) {
  const { name, about } = dayLines(day);
  return (
    <>
      <span className="d-date"><span>{day.dayName.slice(0, 3)}</span><b>{Number(day.dateKey.slice(8))}</b></span>
      <span className="d-day-name"><b>{name}</b>{about && <span>{about}</span>}</span>
    </>
  );
}

// Where a day stands: done, part done, or today.
function DayMark({ day, gripped }) {
  if (day.done && day.when !== "ahead") return <svg className="i good" viewBox="0 0 24 24" role="img" aria-label="Done"><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></svg>;
  if (day.when === "past" && !day.isRest) return <span className="n-s">{day.liftCount ? `${day.doneCount} of ${day.liftCount}` : "not logged"}</span>;
  return day.when === "today" && !gripped ? <span className="t-ss">Today</span> : null;
}

// What a day ahead holds, and the way to move it without dragging.
function DaySheet({ day, onMove, onClose }) {
  const lifts = day ? day.sessions.flatMap((session) => session.lifting || []) : [];
  const cardio = day ? day.sessions.filter((session) => session.cardio) : [];
  const reason = day && blockedReason(day, null);
  return (
    <Sheet open={Boolean(day)} title={day ? new Date(`${day.dateKey}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : ""} onClose={onClose}>
      {day && (
        <>
          <div className="kv"><h3 className="t-h">{day.title}</h3><p className="t-s c2">{day.detail}</p></div>
          {lifts.length + cardio.length > 0 && (
            <ul className="rows">
              {lifts.map((exercise, index) => <li key={`${exercise.name}-${index}`} className="row" style={{ minHeight: 44 }}><span className="grow">{exercise.name}</span><span className="t-s c2">{exerciseTargetSummary(exercise)}</span></li>)}
              {cardio.map((session) => <li key={session.id} className="row" style={{ minHeight: 44 }}><span className="grow">{session.cardio.type || "Cardio"}</span><span className="t-s c2">{session.cardio.effort || ""}</span></li>)}
            </ul>
          )}
          {reason ? <p className="t-s c2">{reason}, so this day stays where it is.</p>
            : <button type="button" className="btn btn-s btn-b" onClick={onMove}>Move it to another day</button>}
        </>
      )}
    </Sheet>
  );
}

function WeekRows({ week, onOpen, grip = null, drag = null }) {
  return (
    <ol className="d-week">
      {week.map((day, index) => {
        const lifted = drag && drag.from === index;
        const target = drag && drag.over === index;
        const partner = lifted && drag.over !== null ? dayLines(week[drag.over]) : null;
        const movable = grip && !blockedReason(day, null) && !day.isRest;
        return (
          <li key={day.dateKey} className="d-day-row" data-day={index} data-when={day.when} data-rest={day.isRest || undefined} data-open={day.when === "past" && !day.done && !day.started && !day.isRest ? "" : undefined} data-target={target || undefined} data-lifted={lifted || undefined}>
            <button type="button" className="d-day-open" aria-current={day.when === "today" ? "date" : undefined} onClick={() => onOpen(day)}>
              <DayText day={day} /><DayMark day={day} gripped={movable} />
            </button>
            {movable && <button type="button" className="d-grip" aria-label={`Move ${day.dayName}’s ${dayLines(day).name}`} {...grip(index)}><Icon name="grip" size="s" /></button>}
            {lifted && <span className="d-gap">{partner ? `${partner.name} moves here` : ""}</span>}
          </li>
        );
      })}
    </ol>
  );
}

// One week that can be rearranged by hand. The session under the finger
// follows it, the gap it left names the session that would take its place,
// and letting go over a day that can't change puts everything back.
function DragWeek({ week, name, onOpen, onPick, onSwap }) {
  const list = useRef(null);
  const held = useRef(null);
  const [drag, setDrag] = useState(null);

  const down = (index) => (event) => {
    if (event.button > 0) return;
    const rows = [...list.current.querySelectorAll("[data-day]")].map((row) => row.getBoundingClientRect());
    held.current = { id: event.pointerId, index, rows, grabbed: event.clientY - rows[index].top, startY: event.clientY, moved: false, over: null };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event) => {
    const now = held.current;
    if (!now || now.id !== event.pointerId) return;
    if (!now.moved && Math.abs(event.clientY - now.startY) < 6) return;
    if (!now.moved) selectionHaptic();
    now.moved = true;
    const row = now.rows.findIndex((rect) => event.clientY >= rect.top && event.clientY < rect.bottom && event.clientX >= rect.left - 40 && event.clientX <= rect.right + 40);
    const reason = row >= 0 && row !== now.index ? blockedReason(week[row], week[now.index]) : null;
    const over = row >= 0 && row !== now.index && !reason ? row : null;
    if (over !== now.over && over !== null) selectionHaptic();
    now.over = over;
    const rect = now.rows[now.index];
    setDrag({ from: now.index, over, reason, top: event.clientY - now.grabbed, left: rect.left, width: rect.width, height: rect.height });
  };
  const up = () => {
    const now = held.current;
    if (!now) return;
    if (now.moved && now.over !== null) onSwap(week[now.index], week[now.over]);
    setDrag(null);
  };
  const cancel = () => { held.current = null; setDrag(null); };
  // A tap on the grip, or VoiceOver's, opens the same move as a list.
  const tap = (index) => () => {
    const dragged = held.current?.moved;
    held.current = null;
    if (!dragged) onPick(week[index]);
  };

  const lines = drag && dayLines(week[drag.from]);
  return (
    <div ref={list} className="d-drag" data-dragging={drag ? "" : undefined}>
      <WeekRows week={week} onOpen={onOpen} drag={drag}
        grip={(index) => ({ onPointerDown: down(index), onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onClick: tap(index), "aria-haspopup": "dialog" })} />
      {/* The row stays where it was, unseen, so its grip keeps the pointer. */}
      {drag && (
        <div className="d-lifted" style={{ top: drag.top, left: drag.left + 12, width: drag.width - 24, height: drag.height }} aria-hidden="true">
          <span className="d-day-name"><b>{lines.name}</b><span>{drag.reason || [lines.about, drag.over !== null ? `moving to ${week[drag.over].dayName}` : null].filter(Boolean).join(", ") || name}</span></span>
          <Icon name="grip" size="s" />
        </div>
      )}
    </div>
  );
}

export function TrainPages({ shell, weeks, onOpenDay, onSwap, onReset, onOpenPlan }) {
  const open = isOpen(shell.position);
  const [looking, setLooking] = useState(null); // the day whose sheet is up
  const [moving, setMoving] = useState(null); // { day, week }: the day being moved from a list
  const openDay = (day) => { if (day.when === "ahead") setLooking(day); else onOpenDay(day.when === "today" ? null : day.dateKey); };
  const weekOf = (day) => weeks.findIndex((week) => week.some((entry) => entry.dateKey === day.dateKey));
  const more = <button type="button" className="ibtn" aria-label="The plan: program, block, race plan, history" onClick={onOpenPlan}><Icon name="more" /></button>;
  const titles = ["This week", "Next week"];
  return (
    <>
      {open ? (
        <div className="d-spread d-weeks">
          {weeks.map((week, index) => (
            <section key={week[0].dateKey} className="d-page" aria-label={titles[index]}>
              <DuoHead title={titles[index]} note={weekSpan(week)} shell={index === 1 ? shell : null}>{index === 0 && more}</DuoHead>
              <DragWeek week={week} name={WEEK_NAMES[index]} onOpen={openDay} onPick={(day) => setMoving({ day, week: index })} onSwap={(first, second) => onSwap(index, first.dayName, second.dayName)} />
            </section>
          ))}
        </div>
      ) : (
        <section className="d-page d-weeks" aria-label="This week">
          <DuoHead title="This week" note={weekSpan(weeks[0])} shell={shell}>{more}</DuoHead>
          <WeekRows week={weeks[0]} onOpen={openDay} />
        </section>
      )}
      <DaySheet day={looking} onClose={() => setLooking(null)} onMove={() => { setMoving({ day: looking, week: weekOf(looking) }); setLooking(null); }} />
      <Fragment key={moving?.day.dateKey || "none"}>
        {moving && (
          <MoveDaySheet open week={weeks[moving.week]} start={moving.day} weekName={WEEK_NAMES[moving.week]}
            onSwap={(first, second) => onSwap(moving.week, first, second)} onReset={onReset(moving.week)} onClose={() => setMoving(null)} />
        )}
      </Fragment>
    </>
  );
}

export default TrainPages;
