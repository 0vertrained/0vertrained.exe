// src/duo/CardioPages.jsx
// The interval runner on the iPhone Duo. Folded, it is the clock for the part
// you're in. Open, the whole session is on the left page, part by part, and
// the clock is on the right; before it starts, the page on the right is where
// it is set and the one on the left shows what that makes. Stood on a shelf
// half-folded, the half that faces you is the clock.
//
// The runner (src/CardioSession.jsx) keeps the time and hands it over as
// `run`, so folding or opening the phone changes the page and nothing else.
import { useEffect, useRef } from "react";
import { SEGMENT_NAMES, fmtSeconds } from "../cardioSession";
import { Icon } from "../ui/ledger";
import { spokenClock } from "../workout/words";
import { BigClock, Ink, useBarOnInk } from "./Clock";
import { Ruled } from "./Page";
import { Strip, StripAction, StripButton } from "./Strip";
import { isOpen } from "./position";

const nameOf = (part) => SEGMENT_NAMES[part.kind];

function Head({ title, note = null }) {
  return <div className="d-head"><h2 tabIndex={-1}>{title}</h2>{note && <span className="n-s">{note}</span>}</div>;
}

// Every part on its line: ink once it is done, grey while it is ahead.
function PartsPage({ run }) {
  const here = useRef(null);
  useEffect(() => { here.current?.scrollIntoView?.({ block: "nearest" }); }, [run.at]);
  return (
    <section className="d-page" aria-label="The whole session">
      <Head title={run.title} note={fmtSeconds(run.total)} />
      <ol className="d-parts">
        {run.parts.map((part, index) => {
          const now = run.phase === "running" && index === run.at;
          const done = run.phase !== "setup" && index < run.at;
          return (
            <li key={index} ref={now ? here : undefined} className="d-line d-part" data-done={done || undefined} aria-current={now ? "step" : undefined}>
              <span className="grow">{nameOf(part)}{part.kind === "work" && run.rounds > 1 ? ` ${part.round}` : ""}{done && <span className="sr">, done</span>}</span>
              {done && <Icon name="check" size="s" className="good" />}
              <span className="d-fig">{fmtSeconds(part.seconds)}</span>
            </li>
          );
        })}
      </ol>
      <Ruled />
    </section>
  );
}

const Clock = ({ run }) => <BigClock role="timer" aria-label={`${nameOf(run.part)}, ${spokenClock(run.left)} left`} text={fmtSeconds(run.left)} />;

function Partway({ run, onSkip, onEnd }) {
  return (
    <>
      <div className="d-line"><span className="grow c2">Elapsed</span><span className="n-s">{fmtSeconds(run.elapsed)}</span></div>
      <div className="d-line d-up-next"><span className="grow">{run.next ? `Then ${nameOf(run.next).toLowerCase()}` : "Then you’re done"}</span>{run.next && <span className="d-up-next-n">{fmtSeconds(run.next.seconds)}</span>}</div>
      <div className="d-three d-two">
        {run.next && <button type="button" onClick={onSkip}>Skip {nameOf(run.part).toLowerCase()}</button>}
        <button type="button" onClick={onEnd}>End</button>
      </div>
    </>
  );
}

const heading = (run) => ({
  title: run.paused ? "Paused" : nameOf(run.part),
  note: run.part.round ? `${run.part.round} of ${run.rounds}` : `of ${fmtSeconds(run.part.seconds)}`,
});

function ClockPage({ run, ink, ...buttons }) {
  return (
    <>
      <section className="d-page d-rest d-run" aria-label="Now">
        <Head {...heading(run)} />
        <Clock run={run} />
        <Partway run={run} {...buttons} />
      </section>
      {ink && <Ink key={run.at} level={run.level} startedAt={run.began} />}
    </>
  );
}

function BenchClock({ run, ...buttons }) {
  return (
    <div className="d-bench">
      <section className="d-bench-up" aria-label="Now">
        <Head {...heading(run)} />
        <Clock run={run} />
        <Ink key={run.at} level={run.level} startedAt={run.began} />
      </section>
      <section className="d-bench-down" aria-label="Controls"><Partway run={run} {...buttons} /></section>
    </div>
  );
}

function OverPage({ run, onLeave }) {
  return (
    <section className="d-page d-run" aria-label="Session over">
      <Head title="Session over" note={`of ${fmtSeconds(run.total)}`} />
      <BigClock aria-label={`${spokenClock(run.took)} in all`} text={fmtSeconds(run.took)} />
      {run.timeline}
      <div className="d-line d-then"><button type="button" className="d-link" onClick={onLeave}>Close without logging</button></div>
    </section>
  );
}

export function CardioPages({ duo, run, onStart, onPause, onResume, onSkip, onEnd, onLog, onClose, onLeave }) {
  const open = isOpen(duo.position);
  const running = run.phase === "running";
  const bench = running && duo.half && duo.position === "upright";
  // Upright, iOS's bar is over the page, and only the bench's clock inks that.
  useBarOnInk(running && (bench || duo.position !== "upright") ? run.level : null, bench);
  const page = running ? <ClockPage run={run} ink={!open} onSkip={onSkip} onEnd={onEnd} /> : run.phase === "done" ? <OverPage run={run} onLeave={onLeave} />
    : <section className="d-page" aria-label="Set it up"><Head title={open ? "Set it up" : run.title} /><div className="d-setup">{run.setup}</div></section>;
  return (
    <>
      {running && run.pulse}
      {running && <p className="sr" role="status">{run.says}</p>}
      {bench ? <BenchClock run={run} onSkip={onSkip} onEnd={onEnd} /> : open ? <div className="d-spread d-session"><PartsPage run={run} />{page}</div> : page}
      <Strip className="d-strip-work" role="group" aria-label="Session controls" ink={running && open && !bench ? run.level : null}>
        <StripButton icon="close" onClick={onClose}>Close</StripButton>
        <span className="d-strip-gap" />
        {run.phase === "setup" ? <StripAction icon="play" words="Start" onClick={onStart} />
          : run.phase === "done" ? <StripAction icon="check" words="Log it" label={`Log ${fmtSeconds(run.took)} to today`} onClick={onLog} />
          : run.paused ? <StripAction icon="play" words="Resume" onClick={onResume} />
          : <StripAction icon="pause" words="Pause" onClick={onPause} />}
      </Strip>
    </>
  );
}

export default CardioPages;
