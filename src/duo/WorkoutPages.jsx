// src/duo/WorkoutPages.jsx
// The workout on the iPhone Duo. Folded, it is the set in front of you, and
// then the clock while you rest. Open, it is a training log: every lift on
// one line that runs across the fold, the last time it was trained on the
// left and today on the right, with the lift you're on spread over both.
//
// Nothing here holds the session. The runner (src/SessionMode.jsx) hands over
// what is true now as `run`, so folding or opening the phone in the middle of
// a set changes the page and nothing else.
import { useEffect, useRef, useState } from "react";
import { Icon, SyncStatus } from "../ui/ledger";
import { selectionHaptic } from "../native";
import { weightField } from "../weightUnits";
import { displaySet } from "../workoutLogging";
import { LoggedSets, ReserveScale } from "../workout/CurrentSetComposer";
import { lastTrained, lastTrainedName, logLine } from "../workout/liftLog";
import { dayMonth, fmtClock, spokenClock } from "../workout/words";
import { BigClock, Ink, useBarOnInk } from "./Clock";
import { Strip, StripAction, StripButton } from "./Strip";
import { isOpen } from "./position";

const NBSP = "\u00a0";
const DRAG_PX = 18;
const amount = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const tidy = (value) => String(Math.max(0, Math.round(value * 100) / 100));

// One of the set's two numbers. Drag it up or down, use the buttons beside
// it, or tap it to type.
function BigNumber({ field, from = null }) {
  const input = useRef(null);
  const held = useRef(null);
  const [dragged, setDragged] = useState(null);
  const [typing, setTyping] = useState(false);
  const shown = dragged ?? String(field.value ?? "");
  const [unit, ...more] = field.unit.split(" ");

  const nudge = (steps) => {
    selectionHaptic();
    field.change(tidy(amount(field.value) + steps * field.step));
  };
  const down = (event) => {
    if (typing || event.button > 0) return;
    held.current = { id: event.pointerId, y: event.clientY, start: amount(field.value), steps: 0, value: null };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event) => {
    const drag = held.current;
    if (!drag || drag.id !== event.pointerId) return;
    const steps = Math.trunc((drag.y - event.clientY) / DRAG_PX);
    if (steps === drag.steps) return;
    drag.steps = steps;
    drag.value = tidy(drag.start + steps * field.step);
    selectionHaptic();
    setDragged(drag.value);
  };
  // One change is saved for the whole drag, when it is let go.
  const up = () => {
    const drag = held.current;
    if (!drag || drag.value === null) return;
    field.change(drag.value);
    setDragged(null);
  };
  const tap = () => {
    const wasDrag = held.current?.value != null;
    held.current = null;
    if (wasDrag || typing) return;
    input.current?.focus();
    input.current?.select();
  };

  return (
    <div className="d-num" role="group" aria-label={field.label}>
      <button type="button" className="d-num-b" aria-label={field.less} onClick={() => nudge(-1)}><Icon name="minus" /></button>
      <div className="d-num-v" data-typing={typing || undefined} data-long={more.length ? "" : undefined} style={{ "--digits": Math.max(1, shown.length) }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={tap}>
        <span className="d-num-n" aria-hidden="true">{shown || "0"}</span>
        <input ref={input} className="stepin d-num-n" type="number" inputMode={field.inputMode} min="0" step="any" autoComplete="off" placeholder="0"
          value={shown} aria-label={field.label}
          onChange={(event) => field.change(event.target.value)}
          onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        <span className="d-num-u">{from && <small>{from}</small>}{unit}{more.length > 0 && <small> {more.join(" ")}</small>}</span>
      </div>
      <button type="button" className="d-num-b" aria-label={field.more} onClick={() => nudge(1)}><Icon name="plus" /></button>
    </div>
  );
}

// One end of the bar, loaded.
function PlateStack({ perSide }) {
  const heaviest = Math.max(...perSide, 45);
  const plates = perSide.slice(0, 6).reduce((stack, plate) => {
    const share = Math.sqrt(plate / heaviest);
    const before = stack[stack.length - 1];
    return [...stack, { x: before ? before.x + before.width + 2 : 38, width: Math.round(4 + 7 * share), height: Math.round(12 + 28 * share) }];
  }, []);
  return (
    <svg width="100" height="40" viewBox="0 0 100 40" aria-hidden="true" style={{ flex: "none" }}>
      <path d="M0 20h100" stroke="var(--edge)" strokeWidth="4" />
      <rect x="28" y="10" width="6" height="20" rx="1" fill="var(--edge)" />
      {plates.map(({ x, width, height }) => <rect key={x} x={x} y={20 - height / 2} width={width} height={height} rx="2" fill="var(--ink)" />)}
    </svg>
  );
}

const perSideText = ({ perSide }) => (perSide.length ? `${perSide.join(" + ")} a${NBSP}side` : "Empty bar");

// What sits with the numbers: the plates to load, or the same set last time.
function UnderNumbers({ run }) {
  const { plates, unit } = run;
  if (run.error) return <p className="err" role="alert"><Icon name="warn" size="s" />{run.error}</p>;
  if (plates) {
    const short = plates.remainder ? `, ${plates.remainder}${NBSP}${unit} short` : "";
    return plates.perSide.length
      ? <><PlateStack perSide={plates.perSide} /><span className="d-plates"><span className="n-s">{plates.perSide.join(" + ")}</span> <span className="t-s c2">a{NBSP}side{short}</span></span></>
      : <><PlateStack perSide={[]} /><span className="t-s c2">Empty bar{short}</span></>;
  }
  if (run.lastSet) return <><span className="t-s c2 grow">Last time, set {run.shown + 1}</span><span className="n-s">{displaySet(run.lastSet, run.exercise, unit)}</span></>;
  return <span className="t-s c2">{run.targetLine}</span>;
}

// "How many reps were left?" Asked once the set is over, when it is known.
function RepsLeft({ ask, short = false }) {
  return (
    <div className={short ? "d-line d-ask-line" : "d-ask"}>
      <p id="reps-left">
        <span className="grow">{short ? ask.short : ask.question}</span>
        {!short && ask.target && <span className="t-s">Aim for {ask.target}</span>}
      </p>
      <ReserveScale className="d-scale" aria-labelledby="reps-left" value={ask.rir} onChange={ask.answer} />
    </div>
  );
}

function Notice({ run }) {
  const [first, ...more] = run.notices;
  if (!first) return null;
  return (
    <button type="button" className="d-line d-notice" aria-haspopup="dialog" onClick={() => run.sheet("notices")}>
      <Icon name={first.icon} size="s" className={first.tone || "c2"} />
      <span className="t-ss grow clip">{first.title}{more.length ? `, and ${more.length} more` : ""}</span>
      <Icon name="next" size="s" className="c2" />
    </button>
  );
}

// ── Folded ───────────────────────────────────────────────────────────────────
function SetPage({ run }) {
  const { draft, shown, sets } = run;
  const fixing = run.view === "edit" && draft.stored.done;
  const [first, second] = draft.fields;
  return (
    <section className="d-page d-set" aria-label={`Set ${shown + 1} of ${sets.length}`}>
      <div className="d-head d-head-ui">
        <h2 tabIndex={-1}>{run.name}</h2>
        <span className="n-s">{fixing ? `set ${shown + 1}, logged` : `${shown + 1} of ${sets.length}`}</span>
      </div>
      <Notice run={run} />
      <div className="d-nums">
        <BigNumber key={first.prop} field={first} from={run.from} />
        <div className="d-under"><UnderNumbers run={run} /></div>
        <BigNumber key={second.prop} field={second} />
      </div>
      {fixing
        ? <RepsLeft short ask={{ short: "Reps left", rir: draft.stored.rir, answer: (rir) => run.answer(run.idx, shown, rir) }} />
        : (
          <button type="button" className="d-line d-then" aria-haspopup="dialog" onClick={() => run.sheet("queue")}>
            <span className="grow clip">{run.then}</span><Icon name="next" size="s" className="c2" />
          </button>
        )}
    </section>
  );
}

// The whole phone is the clock, from the moment a set is logged.
function RestPage({ run }) {
  const { rest, logged, ask, upNext } = run;
  return (
    <>
      <section className="d-page d-rest" aria-label="Resting">
        <div className="d-head">
          <h2 tabIndex={-1}>{rest.over ? "Rest over" : rest.pausedAt ? "Rest paused" : "Rest"}</h2>
          <span className="n-s">of {fmtClock(rest.seconds)}</span>
        </div>
        {logged && (
          <button type="button" className="d-line" aria-label={`Set ${logged.setIndex + 1} logged, ${logged.line}${logged.record ? ", a personal record" : ""}. Open to edit.`} onClick={() => run.openSet(logged.lift, logged.setIndex)}>
            <span className="grow">Set {logged.setIndex + 1} logged</span>
            {logged.record && <span className="t-ss">PR</span>}
            <span className="n-s">{logged.line}</span>
            <Icon name="next" size="s" />
          </button>
        )}
        <RestClock rest={rest} />
        {ask && <RepsLeft ask={ask} />}
        {upNext && (
          <button type="button" className="d-line d-up-next" data-lift={upNext.lift || undefined} onClick={upNext.onClick} aria-haspopup={upNext.sheet || undefined}>
            <span className="grow clip">{upNext.name}</span><span className="d-up-next-n">{upNext.line}</span>
          </button>
        )}
        <RestControls rest={rest} />
      </section>
      <Ink level={rest.level} startedAt={rest.startedAt} />
    </>
  );
}

function RestClock({ rest }) {
  return <BigClock role="timer" text={rest.over ? `+${fmtClock(-rest.remaining)}` : fmtClock(rest.remaining)}
    aria-label={rest.over ? `Rest over by ${spokenClock(-rest.remaining)}` : `Rest, ${spokenClock(rest.remaining)} left`} />;
}

function RestControls({ rest }) {
  return (
    <div className="d-three">
      <button type="button" aria-disabled={rest.over || undefined} onClick={() => { if (!rest.over) rest.pause(); }}>{rest.pausedAt ? "Resume" : "Pause"}</button>
      <button type="button" aria-label="Add 15 seconds" onClick={() => rest.add(15)}>+15{NBSP}s</button>
      <button type="button" aria-label="Add 30 seconds" onClick={() => rest.add(30)}>+30{NBSP}s</button>
    </div>
  );
}

function NextTime({ run }) {
  if (!run.nextTime) return null;
  return (
    <section className="d-next-time" data-testid="next-session-prescription">
      <h3 className="t-ss">Next time</h3>
      <p className="n">{run.nextTime.line}</p>
      <p className="t-s c2">{run.nextTime.why}</p>
    </section>
  );
}

function Skipped({ run }) {
  return (
    <div className="d-line">
      <span className="grow">Skipped today: {run.skipped}</span>
      <button type="button" className="d-link" onClick={run.undoSkip}>Undo skip</button>
    </div>
  );
}

// A lift that is finished or skipped, until you go on to the next one.
function DonePage({ run }) {
  const done = run.sets.filter((set) => set.done).length;
  return (
    <section className="d-page d-done" aria-label={`${run.name}, ${run.skipped ? "skipped" : "done"}`}>
      <div className="d-head d-head-ui"><h2 tabIndex={-1}>{run.name}</h2><span className="n-s">{done} of {run.sets.length}</span></div>
      <Notice run={run} />
      {run.skipped ? <Skipped run={run} />
        : <LoggedSets unit={run.unit} exercise={run.exercise} sets={run.sets} recordIndex={run.recordIndex} onSelect={(index) => run.openSet(run.idx, index)} />}
      {run.ask && <RepsLeft ask={run.ask} />}
      <NextTime run={run} />
      <button type="button" className="d-line d-then" aria-haspopup="dialog" onClick={() => run.sheet("queue")}>
        <span className="grow clip">{run.then}</span><Icon name="next" size="s" className="c2" />
      </button>
    </section>
  );
}

// ── Open ─────────────────────────────────────────────────────────────────────
const spokenLine = (line) => [line.load === "BW" ? "bodyweight" : line.load && line.load !== "—" ? line.load : null, line.cells.map((cell) => cell.load ? `${cell.text} at ${cell.load}` : cell.text).join(", ")].filter(Boolean).join(": ");

// A set's own load stands under its reps when it isn't the line's.
const Cell = ({ cell, className = "" }) => <span className={`d-cell ${className}`.trim()}>{cell.text}{cell.load && <small>{cell.load}</small>}</span>;

function PastCells({ line, soft = false }) {
  return (
    <>
      <span className="d-load">{line.load}</span>
      <span className="d-cells">{line.cells.map((cell, index) => <Cell key={index} cell={cell} className={soft ? "c2" : undefined} />)}</span>
    </>
  );
}

// Today's sets of one lift. Grey is planned, ink is done, and the boxed one is
// the set whose numbers are up. Any of them opens.
function TodayCells({ row, run }) {
  const open = row.index === run.idx;
  // The set being worked on can be filled from last time instead of today's
  // target, and the runner's draft is what knows.
  const values = row.sets.map((entry, index) => open && index === run.shown && !entry.done && run.draft ? run.draft.set : entry.set);
  const line = logLine(values, { ...row.exercise, name: row.name }, run.unit);
  const load = row.sets.length ? line.load : "—";
  return (
    <>
      <span className={`d-load${row.sets.some((set) => set.done) ? "" : " d-plan"}`}>{load}</span>
      <span className="d-cells">
        {row.sets.map((entry, index) => {
          const now = open && index === run.shown;
          const record = open && index === run.recordIndex;
          return (
            <button key={index} type="button" data-done={entry.done || undefined} aria-current={now || undefined}
              aria-label={`${row.name}, set ${index + 1}, ${entry.done ? "logged" : "planned"} ${displaySet({ ...values[index], rir: "" }, { ...row.exercise, name: row.name }, run.unit)}${record ? ", a personal record" : ""}`}
              onClick={() => run.openSet(row.index, index)}>
              <span><Cell cell={line.cells[index]} />{record ? <b className="tag tag-e">PR</b> : entry.done && <Icon name="check" size="s" className="good" />}</span>
            </button>
          );
        })}
      </span>
    </>
  );
}

function OpenLift({ row, run, headDate }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: "nearest" }); }, [row.index]);
  const shape = { ...row.exercise, name: row.name };
  const [last, ...before] = row.past;
  const lines = Math.max(0, 3 - before.length);
  return (
    <li ref={ref} className="d-pair d-open" aria-current="step">
      <div className="d-l">
        <div className="d-line d-lift">
          <h3><span className="d-name">{row.name}</span>{row.name !== row.exercise.name && <small>in place of {row.exercise.name}</small>}</h3>
          {last ? <PastCells line={logLine(last.sets, shape, run.unit)} /> : <span className="t-s c2">First time</span>}
        </div>
        {before.map((session) => (
          <div key={session.date} className="d-line d-lift"><span className="n-s c2">{dayMonth(session.date)}</span><PastCells soft line={logLine(session.sets, shape, run.unit)} /></div>
        ))}
        {Array.from({ length: lines }, (_, index) => <div key={index} className="d-line" />)}
        <p className="d-why">{run.why}</p>
        {last && last.date !== headDate && <p className="sr">Last trained {dayMonth(last.date)}.</p>}
      </div>
      <div className="d-r">
        <div className="d-line d-lift"><TodayCells row={row} run={run} /></div>
        {run.skipped ? <Skipped run={run} /> : run.draft && run.shown >= 0 ? (
          <>
            {run.draft.fields.map((field) => <BigNumber key={`${run.shown}-${field.prop}`} field={field} />)}
            {run.view === "edit" && run.draft.stored.done
              ? <RepsLeft short ask={{ short: `Reps left, set ${run.shown + 1}`, rir: run.draft.stored.rir, answer: (rir) => run.answer(run.idx, run.shown, rir) }} />
              : run.ask && run.ask.rir === "" ? <RepsLeft short ask={run.ask} />
              : <div className="d-line d-under"><UnderNumbers run={run} /></div>}
          </>
        ) : (
          <>
            <NextTime run={run} />
            {run.ask && <RepsLeft short ask={run.ask} />}
          </>
        )}
      </div>
    </li>
  );
}

function LogPages({ run }) {
  const { log } = run;
  const headDate = lastTrained(log);
  const doneToday = log.reduce((count, row) => count + row.sets.filter((set) => set.done).length, 0);
  const planned = log.reduce((count, row) => count + row.sets.length, 0);
  const lastSets = log.reduce((count, row) => count + (row.past[0]?.date === headDate ? row.past[0].sets.length : 0), 0);
  const columns = Math.min(6, Math.max(4, ...log.map((row) => Math.max(row.sets.length, row.past[0]?.sets.length || 0))));
  return (
    <div className="d-log" style={{ "--sets": columns }}>
      <div className="d-pair d-pair-head">
        <div className="d-l"><div className="d-head"><h2 tabIndex={-1}>{lastTrainedName(headDate, run.todayKey)}</h2><span className="n-s">{headDate && <>{dayMonth(headDate)}<span className="d-extra">, {lastSets} sets</span></>}</span></div></div>
        <div className="d-r"><div className="d-head"><h2>{run.dayName}</h2><span className="n-s">{doneToday} of {planned} sets</span></div></div>
      </div>
      {run.notices.length > 0 && <div className="d-pair"><div className="d-l"><Notice run={run} /></div><div className="d-r"><div className="d-line" /></div></div>}
      <ol aria-label={`${run.label}, lift by lift`}>
        {log.map((row) => {
          if (row.index === run.idx) return <OpenLift key={row.index} row={row} run={run} headDate={headDate} />;
          const shape = { ...row.exercise, name: row.name };
          const last = row.past[0];
          const line = logLine(last?.sets, shape, run.unit);
          return (
            <li key={row.index} className="d-pair" data-superset={row.superset || undefined}>
              <div className="d-l">
                <div className="d-line d-lift">
                  <button type="button" aria-label={`${row.name}. ${last ? `${dayMonth(last.date)}, ${spokenLine(line)}` : "First time"}${row.superset === "first" ? ". Superset with the next lift" : ""}. Open.`} onClick={() => run.goTo(row.index)}>
                    <span className="d-name">{row.name}</span>
                    {(line.counts || (last && last.date !== headDate)) && <small>{[line.counts, last && last.date !== headDate ? dayMonth(last.date) : null].filter(Boolean).join(", ")}</small>}
                  </button>
                  {last ? <PastCells line={line} /> : <span className="t-s c2">First time</span>}
                </div>
              </div>
              <div className="d-r">
                <div className="d-line d-lift">
                  {row.skipped ? <button type="button" className="t-s c2 grow" onClick={() => run.goTo(row.index)}>Skipped: {row.skipped}</button> : <TodayCells row={row} run={run} />}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="d-pair d-pair-rest" aria-hidden="true"><div className="d-l"><div className="d-ruled" /></div><div className="d-r"><div className="d-ruled" /></div></div>
    </div>
  );
}

// A set as large as the clock: "185×6", or "+45×8" for load on top of
// bodyweight. The line under it has the units.
function bigSet(fields) {
  const load = fields.find((field) => weightField(field.prop));
  const count = fields.find((field) => field !== load);
  const heavy = load && (amount(load.value) || !load.optional) ? `${load.optional ? "+" : ""}${load.value || 0}` : null;
  return [heavy, count && (count.value || "0")].filter(Boolean).join("×");
}

// ── Half-folded ──────────────────────────────────────────────────────────────
// Stood on a bench with the fold level. The half that faces you is only there
// to be read, from as far off as the bar: the clock while you rest, and the
// set while you lift. Everything to touch lies flat in front of it.
function BenchPage({ run }) {
  const { rest, view, draft, ask, upNext, shown, sets } = run;
  const resting = view === "rest";
  const elsewhere = resting && upNext?.lift; // the rest leads to another lift
  const figures = draft ? bigSet(draft.fields) : "";
  return (
    <div className="d-bench">
      <section className="d-bench-up" aria-label={resting ? "Resting" : `Set ${shown + 1} of ${sets.length}`}>
        <div className="d-head d-head-ui">
          <h2 tabIndex={-1}>{elsewhere ? upNext.name : run.name}</h2>
          <span className="n-s">{elsewhere ? "next" : shown >= 0 ? `Set ${shown + 1} of ${sets.length}` : `${sets.filter((set) => set.done).length} of ${sets.length} done`}</span>
        </div>
        {resting ? <RestClock rest={rest} /> : <BigClock aria-hidden="true" text={figures} />}
        <div className="d-bench-next">
          {resting ? upNext && <span className="d-bench-set">{upNext.line}</span>
            : draft && <span className="n-s grow">{displaySet({ ...draft.set, rir: "" }, { ...run.exercise, name: run.name }, run.unit)}</span>}
          {run.plates && !elsewhere && <span className="n-s">{perSideText(run.plates)}</span>}
        </div>
        {resting && <Ink level={rest.level} startedAt={rest.startedAt} />}
      </section>
      <section className="d-bench-down" aria-label="Controls">
        <Notice run={run} />
        {draft && <div className="d-bench-nums">{draft.fields.map((field) => <BigNumber key={`${shown}-${field.prop}`} field={field} />)}</div>}
        {run.error && <p className="err" role="alert"><Icon name="warn" size="s" />{run.error}</p>}
        {!draft && <NextTime run={run} />}
        {ask && <RepsLeft ask={ask} />}
        {resting ? <RestControls rest={rest} /> : (
          <>
            {run.lastSet && <div className="d-line"><span className="c2 grow">Last time, set {shown + 1}</span><span className="n-s">{displaySet(run.lastSet, run.exercise, run.unit)}</span></div>}
            <p className="d-why">{run.why}</p>
            <button type="button" className="d-line d-then" aria-haspopup="dialog" onClick={() => run.sheet("queue")}><span className="grow clip">{run.then}</span><Icon name="next" size="s" className="c2" /></button>
          </>
        )}
      </section>
    </div>
  );
}

// ── Both ─────────────────────────────────────────────────────────────────────
// A clinician's stop rule outranks the design: the same words the phone shows.
function StopPages({ stop, open }) {
  return open
    ? <div className="d-spread d-stop"><section className="d-page">{stop.notice}</section><section className="d-page">{stop.rules}{stop.mistake}</section></div>
    : <section className="d-page d-stop">{stop.notice}{stop.rules}{stop.mistake}</section>;
}

export function WorkoutPages({ duo, run: state, pulse = null, stop = null, primary, onExit, onPauseRest, onAddRest }) {
  const run = { ...state, primary, exit: onExit, rest: state.rest && { ...state.rest, pause: onPauseRest, add: onAddRest } };
  const open = isOpen(duo.position);
  const { rest, view } = run;
  const resting = rest && view === "rest";
  const bench = duo.half && duo.position === "upright" && (view === "set" || resting);
  // Upright, iOS's bar is over the page, and only the bench's clock inks that.
  const inked = duo.position === "upright" ? bench && resting : open || resting;
  useBarOnInk(rest && inked ? rest.level : null, bench);
  return (
    <>
      {pulse}
      {view === "stop" ? <StopPages stop={stop} open={open} />
        : bench ? <BenchPage key={resting ? rest.startedAt : "set"} run={run} />
        : open ? <LogPages run={run} />
        : view === "rest" ? <RestPage key={rest.startedAt} run={run} />
        : view === "done" || view === "skipped" ? <DonePage run={run} />
        : <SetPage run={run} />}
      <Strip className="d-strip-work" role="group" aria-label="Workout controls" ink={open && rest && !(bench && resting) ? rest.level : null}>
        <StripButton icon="close" onClick={run.exit}>Exit</StripButton>
        {view !== "stop" && <StripButton icon="more" aria-haspopup="dialog" aria-label="Options: this set, queue, swap, notes, warm-up, skip" onClick={() => run.sheet("options")}>Options</StripButton>}
        {run.status.key !== "synced" && <span className="d-sync"><SyncStatus status={run.status} /></span>}
        <span className="d-strip-gap" />
        {rest && !(resting && (!open || bench))
          ? <p className="d-strip-clock" role="timer" aria-label={rest.over ? "Rest is over" : `${spokenClock(rest.remaining)} of rest left`} style={open ? { "--ink-level": rest.level } : undefined}>{rest.over ? `+${fmtClock(-rest.remaining)}` : fmtClock(rest.remaining)}</p>
          : run.hint && view === "set" && <p className="d-hint">{run.hint.words}{run.hint.clock && <b>{run.hint.clock}</b>}</p>}
        <StripAction {...run.primary} />
      </Strip>
    </>
  );
}

export default WorkoutPages;
