// src/duo/TodayPages.jsx
// Today on the iPhone Duo. Folded, it is the call: one instruction, the one
// reason for it, and the session. Open, it is the books behind the call: what
// the night earned and what that made of the plan on the left, and on the
// right the day's entries, grey until they are done.
//
// TodayTab works all of it out and hands it over. The phone's own Today (the
// plan row by row, quick edit, the daily log) is one level down, on every
// entry that leads there.
import { useState } from "react";
import { CheckinRows } from "../MorningCheckin";
import { callWords } from "../recovery/verdictResolver";
import { LineChart } from "../sections/charts";
import { Meter, Sheet } from "../ui/ledger";
import { useStripAction } from "../ui/shell";
import { DuoHead, Entry, Ruled } from "./Page";
import { isOpen } from "./position";

const NBSP = "\u00a0";

function CallMark({ call }) {
  return <><Meter level={call.level} label={`Effort level ${call.level} of 5`} /><span className="stamp">{call.stamp}</span></>;
}

function Score({ day }) {
  const { score } = day.ledger;
  return (
    <button type="button" className="d-score" onClick={day.openRecovery} aria-label={score === null ? "Recovery: no score yet. Open recovery detail." : `Recovery score ${score} of 100. Open recovery detail.`}>
      {score === null ? <span className="t-s c2">No score yet</span> : <><span className="n-md">{score}</span><span className="t-s c2">/100</span></>}
    </button>
  );
}

// ── Folded ───────────────────────────────────────────────────────────────────
// How you feel comes before the number that would tell you how to feel.
function CheckinPage({ day, shell }) {
  return (
    <section className="d-page d-full d-checkin" aria-labelledby="checkin-ask">
      <DuoHead title={day.weekday} note={day.date} shell={shell} />
      <h2 id="checkin-ask" className="d-ask-big">How do you feel?</h2>
      <p className="c2">Four answers, before you see the score.</p>
      <div className="d-checkin-rows"><CheckinRows body={day.body} updateToday={day.updateToday} /></div>
    </section>
  );
}

function CallPage({ day, shell }) {
  const { call, session } = day;
  const [big, then] = callWords(call.call);
  return (
    <section className={`d-page d-full d-call ${day.checkin.complete ? "is-ink" : "pencil"}`} aria-labelledby="call">
      <DuoHead title={day.weekday} note={day.date} shell={shell} />
      <div className="d-mark"><CallMark call={call} /><span className="grow" /><Score day={day} /></div>
      {day.notices.map((notice) => <Entry key={notice.key} icon={notice.icon} name={notice.name} value={notice.value} onClick={notice.onClick} />)}
      <h2 id="call" className="d-words"><span>{big}</span> <span>{then}</span></h2>
      {day.reason && <button type="button" className="d-reason" aria-haspopup="dialog" aria-label={`${day.reason} Why this plan.`} onClick={day.openWhy}>{day.reason}</button>}
      {!day.checkin.complete && <button type="button" className="d-link" style={{ alignSelf: "flex-start" }} onClick={day.askCheckin}>Check in first</button>}
      <div className="d-foot">
        <h3>{session.title}</h3>
        <div className="d-foot-line">
          <span className="c2 grow">{session.line}</span>
          {session.onBoxScore
            ? <button type="button" className="d-link" onClick={session.onBoxScore}>Box Score</button>
            : <button type="button" className="d-link" aria-haspopup="dialog" aria-label={`Day mode: ${day.modeLabel}. Change it.`} onClick={day.openMode}>Change</button>}
        </div>
      </div>
    </section>
  );
}

// ── Open ─────────────────────────────────────────────────────────────────────
// One tick to a point, so what the night cost shows before a number is read.
function Ticks({ points, of }) {
  return (
    <svg className="d-ticks" viewBox={`0 0 ${of * 5} 18`} preserveAspectRatio="none" style={{ "--of": of }} aria-hidden="true">
      {Array.from({ length: of }, (_, index) => {
        const earned = index < points;
        return <rect key={index} x={index * 5 + 0.5} y={earned ? 0 : 5} width="3" height={earned ? 18 : 8} fill={earned ? "var(--ink)" : "var(--edge)"} />;
      })}
    </svg>
  );
}

function BooksPage({ day }) {
  const { ledger, call, history } = day;
  const points = history.map((point, index, all) => {
    const window = all.slice(Math.max(0, index - 2), index + 1);
    return { date: point.date, value: Math.round(Number(point.value) || 0), also: all.length >= 4 ? Math.round(window.reduce((sum, item) => sum + (Number(item.value) || 0), 0) / window.length) : null };
  });
  // With no wearable the check-in is the whole account, so it is asked here.
  const asking = !ledger.night && !day.checkin.complete;
  return (
    <section className="d-page" aria-label="How the call was made">
      <DuoHead title={asking ? "How do you feel?" : ledger.title} note={asking ? `${day.checkin.answered} of ${day.checkin.total}` : ledger.rows.length ? "points" : null} />
      {asking && <div className="d-checkin-rows"><CheckinRows body={day.body} updateToday={day.updateToday} /></div>}
      {!asking && ledger.rows.length > 0 && (
        <table className="d-books" style={{ "--most": Math.max(...ledger.rows.map((row) => row.max || 0)) }} aria-label="What each signal earned towards the recovery score">
          <tbody>
            {ledger.rows.map((row) => (
              <tr key={row.key} data-off={!row.counted || undefined}>
                {/* The answers that only move the score a little have no ticks. */}
                <th scope="row" colSpan={row.max ? undefined : 2}><span>{row.name}</span><small>{row.note}</small></th>
                {row.max && <td>{row.counted && <Ticks points={row.points} of={row.max} />}</td>}
                <td>{row.counted ? <><b>{row.max ? row.points : `${row.points > 0 ? "+" : "−"}${Math.abs(row.points)}`}</b>{row.max && <small>/{row.max}</small>}</> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="d-total d-recovery" onClick={day.openRecovery} aria-label={ledger.score === null ? "Recovery: no score yet. Open recovery detail." : `Recovery score ${ledger.score} of 100. Open recovery detail.`}>
        <span className="grow">Recovery{ledger.outOf && <small> from {ledger.outOf} points measured</small>}</span>
        {ledger.score === null ? <span className="t-s c2">No score yet</span> : <span className="d-total-n">{ledger.score}</span>}
      </button>
      {ledger.limit && (
        <button type="button" className="d-line d-limit" aria-haspopup="dialog" aria-label={`${ledger.limit.cause}: ${ledger.limit.effect}. Why this plan.`} onClick={day.openWhy}>
          <span className="grow">{ledger.limit.cause}</span><span className="t-bs">{ledger.limit.effect}</span>
        </button>
      )}
      <div className={`d-verdict ${day.checkin.complete ? "is-ink" : "pencil"}`}>
        <div className="d-mark"><CallMark call={call} /></div>
        <h2>{call.headline}</h2>
      </div>
      {points.length > 1 && (
        <figure className="d-chart">
          <figcaption><span className="t-ss grow">Score, {points.length} days</span>{points[0].also !== null && <span className="t-c c2"><svg width="22" height="4" aria-hidden="true"><path d="M0 2h22" stroke="var(--s2)" strokeWidth="2" strokeDasharray="6 4" /></svg>3-day average</span>}</figcaption>
          <LineChart label={`Recovery score over ${points.length} days, from ${points[0].value} to ${points[points.length - 1].value}.`} points={points} second={points[0].also !== null} height={104} />
        </figure>
      )}
    </section>
  );
}

function DayPage({ day, shell, open }) {
  // Folded, the notices are on the call. Open, they head the entries, less
  // any that is an entry already.
  const notices = open ? day.notices.filter((notice) => !day.entries.some((entry) => entry.key === notice.key)) : [];
  return (
    <section className="d-page d-day" aria-label="The day’s entries">
      {/* Folded, this is under the call, which has the date and Profile. */}
      <DuoHead title="Today" note={open ? day.date : null} shell={open ? shell : null} />
      {[...notices, ...day.entries].map(({ key, ...entry }) => <Entry key={key} {...entry} />)}
      {day.stress}
      <Ruled />
    </section>
  );
}

export function TodayPages({ shell, day }) {
  const open = isOpen(shell.position);
  const [skipped, setSkipped] = useState(false);
  const asking = !open && !day.checkin.complete && !skipped;
  const page = { ...day, askCheckin: () => open ? day.openCheckin() : setSkipped(false) };
  useStripAction(asking ? { icon: "next", words: `See the${NBSP}call`, label: "See the call without checking in", onClick: () => setSkipped(true) } : day.next);
  return (
    <>
      {open ? (
        <div className="d-spread"><BooksPage day={page} /><DayPage day={page} shell={shell} open /></div>
      ) : (
        <>
          {asking ? <CheckinPage day={page} shell={shell} /> : <CallPage day={page} shell={shell} />}
          <DayPage day={page} shell={shell} open={false} />
        </>
      )}
      <Sheet open={day.sheet === "checkin"} title="How do you feel?" onClose={day.closeSheet}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <CheckinRows body={day.body} updateToday={day.updateToday} />
          <button type="button" className="btn btn-p btn-b" onClick={day.closeSheet}>Done</button>
        </div>
      </Sheet>
      <Sheet open={day.sheet === "setup"} title="Baseline week" onClose={day.closeSheet}>{day.setup}</Sheet>
    </>
  );
}

export default TodayPages;
