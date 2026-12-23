// src/duo/ProgressPages.jsx
// Progress on the iPhone Duo. Folded, it is the one thing the week points to,
// with the seven days it was read from. Open, a trend faces what is behind
// it: the finger on the chart picks a week, a session or a night, and the
// page beside it turns to the sets, runs or food that made that point.
//
// The phone's own Progress, with every trend and the weekly review, is one
// level down, behind the button in the heading.
import { useMemo, useState } from "react";
import { behindPoint, buildTrends, openingPoint, spanLabel, weekFinding } from "../progressTrends";
import { shiftDate } from "../coachWindows";
import { countLoggedDays } from "../firstWeekJourney";
import { ColumnChart } from "../sections/charts";
import { Icon, Sheet } from "../ui/ledger";
import { DuoHead, Ruled } from "./Page";
import { TrendChart } from "./TrendChart";
import { isOpen } from "./position";

// Seven days of training: a box each, inked when something was done.
function WeekMarks({ days }) {
  const done = days.filter((day) => day.met).length;
  return (
    <div className="d-marks" role="img" aria-label={`Trained on ${done} of the last 7 days`}>
      {days.map((day) => (
        <span key={day.key} data-done={day.met || undefined}><i>{day.met && <Icon name="check" size="s" />}</i>{day.letter}</span>
      ))}
    </div>
  );
}

function FindingPage({ finding, shell, note, more, edition, onReview, onBlock }) {
  const { days, goal, unit, trend } = finding;
  const block = finding.id === "training" && onBlock;
  return (
    <section className="d-page d-full d-finding" aria-labelledby="finding">
      <DuoHead title="This week" note={note} shell={shell}>{more}</DuoHead>
      {edition}
      <h2 id="finding" className="d-ask-big">{finding.words}</h2>
      <p className="d-reason">{finding.why}</p>
      <div className="d-evidence">
        {trend === "sessions" ? <WeekMarks days={days} />
          : <ColumnChart height={shell.position === "side" ? 116 : 150} goal={goal} label={`${finding.metric}. The last 7 days: ${days.map((day) => `${day.value || "none"}`).join(", ")}${unit ? ` ${unit}` : ""}.`}
              columns={days.map((day) => ({ key: day.key, value: day.value, x: day.letter, filled: day.met }))} />}
      </div>
      <div className="d-foot">
        <h3>{finding.next}</h3>
        <div className="d-foot-line">
          <span className="c2 grow">{finding.metric}</span>
          <button type="button" className="d-link" onClick={block || onReview}>{block ? "Open the block" : "Weekly review"}</button>
        </div>
      </div>
    </section>
  );
}

function TrendsPage({ trends, trend, at, flagged, note, more, edition, onTrend, onPick, onLift }) {
  return (
    <section className="d-page" aria-label="Trends">
      <DuoHead title="Trends" note={note}>{more}</DuoHead>
      {edition}
      <div className="d-line d-columns">
        <span className="grow">{trend.caption}</span>
        {trend.lifts?.length > 1 && <button type="button" className="d-link" aria-haspopup="dialog" onClick={onLift}>Another lift</button>}
      </div>
      {trend.points.length ? <TrendChart trend={trend} at={at} onPick={onPick} /> : <div className="d-trend-chart" />}
      <p className="d-says">{trend.says}</p>
      {trends.map((item) => (
        <button key={item.key} type="button" className="d-line d-trend" aria-pressed={item === trend} onClick={() => onTrend(item.key)}>
          <span className="grow d-name">{item.name}</span>
          {item.key === flagged && <span className="tag tag-f">Likely limiter</span>}
          <span className="d-fig">{item.now}</span>
        </button>
      ))}
    </section>
  );
}

// A line of what a point is made of. One that belongs to a day opens it.
function Behind({ row, onOpenDay }) {
  const body = (
    <>
      <span className="grow d-behind" data-strong={row.strong || undefined}>{row.name}{row.note && <small>{row.note}</small>}</span>
      {row.value ? <span className="d-fig" data-strong={row.strong || undefined}>{row.value}</span> : <span className="d-said" data-strong={row.strong || undefined}>{row.words}</span>}
    </>
  );
  return row.day
    ? <button type="button" className="d-line" onClick={() => onOpenDay(row.day)}>{body}<Icon name="next" size="s" className="d-edge" /></button>
    : <div className="d-line">{body}</div>;
}

function BehindPage({ trend, at, behind, shell, onPick, onOpenDay }) {
  const index = trend.points.findIndex((point) => point.key === at);
  const beside = [trend.points[index - 1], trend.points[index + 1]];
  return (
    <section className="d-page" aria-label="What is behind it">
      <DuoHead title={behind.title} shell={shell} />
      {behind.rows.map((row) => <Behind key={row.key} row={row} onOpenDay={onOpenDay} />)}
      {!behind.rows.length && <div className="d-line"><span className="c2">{trend.points.length ? trend.key === "miles" ? "No runs in these 7 days" : "Nothing logged" : "Nothing to follow back yet"}</span></div>}
      {behind.around && (
        <>
          <div className="d-line d-columns"><span>{behind.around.title}</span></div>
          {behind.around.rows.map((row) => <Behind key={row.key} row={row} />)}
        </>
      )}
      <Ruled />
      <div className="d-sums">
        {behind.total && (
          <div className="d-total d-made">
            <span className="grow d-behind">{behind.total.name}{behind.total.note && <small>{behind.total.note}</small>}</span>
            <span className="d-fig">{behind.total.value}</span>
          </div>
        )}
        <div className="d-turn">
          {beside.map((point, side) => (
            <button key={side} type="button" className="d-link" aria-disabled={!point || undefined} aria-label={point ? `${side ? "Later" : "Earlier"}: ${point.label}` : side ? "Nothing later" : "Nothing earlier"} onClick={() => point && onPick(point.key)}>
              {!side && <Icon name="back" size="s" />}{point ? point.first ? point.label : point.label.replace(/^\w+,\s/, "") : ""}{side > 0 && <Icon name="next" size="s" />}
            </button>
          ))}
          {behind.day && <button type="button" className="d-link" onClick={() => onOpenDay(behind.day)}>Open the day</button>}
        </div>
      </div>
    </section>
  );
}

/**
 * @param kept the trend and the point last looked at. It is handed back to
 *   onKeep on the way to another screen, so coming back finds it again.
 */
export function ProgressPages({ shell, data, goals, unit, review, limiter, todayKey, kept, onKeep, onAll, onReview, onBlock, onOpenDay, onEdition }) {
  const open = isOpen(shell.position);
  const [view, setView] = useState(kept);
  const [choosing, setChoosing] = useState(false);
  const leave = (go) => go && ((...args) => { onKeep(view); go(...args); });
  const soFar = useMemo(() => (shell.firstWeek ? countLoggedDays(data) : null), [shell.firstWeek, data]);
  const finding = useMemo(() => weekFinding({ limiter, review, goals, data, todayKey, soFar }), [limiter, review, goals, data, todayKey, soFar]);
  const trends = useMemo(() => (open ? buildTrends({ data, goals, review, todayKey, unit, lift: view.lift, water: finding.trend === "water" }) : []),
    [open, data, goals, review, todayKey, unit, view.lift, finding.trend]);

  const note = spanLabel(shiftDate(todayKey, -6), todayKey);
  const more = <button type="button" className="ibtn" aria-label="Every trend, the weekly review and your history" onClick={leave(onAll)}><Icon name="more" /></button>;
  // The line under the heading: the week's edition while it is out, and in
  // the first week how much there is to go on.
  const edition = onEdition ? <button type="button" className="d-line" onClick={onEdition}><span className="t-bs grow">The Sunday Edition is out</span><Icon name="next" size="s" className="d-edge" /></button>
    : shell.firstWeek ? <div className="d-line"><span className="c2">Trends firm up after 7 logged days.</span></div> : null;
  if (!open) return <FindingPage finding={finding} shell={shell} note={note} more={more} edition={edition} onReview={leave(onReview)} onBlock={leave(onBlock)} />;

  // It opens on what the week points to, and stays on what was picked.
  const flagged = ["none", "nodata"].includes(finding.id) ? null : finding.trend;
  const trend = trends.find((item) => item.key === (view.trend || flagged)) || trends.find((item) => item.key === "strength" && item.points.length) || trends[0];
  const at = trend.points.some((point) => point.key === view.at?.[trend.key]) ? view.at[trend.key] : openingPoint(trend, todayKey);
  const pick = (key) => setView({ ...view, trend: trend.key, at: { ...view.at, [trend.key]: key } });
  const behind = behindPoint({ data, trend, at, unit });
  return (
    <>
      <div className="d-spread d-follow">
        <TrendsPage trends={trends} trend={trend} at={at} flagged={flagged} note={note} more={more} edition={edition}
          onTrend={(key) => setView({ ...view, trend: key })} onPick={pick} onLift={() => setChoosing(true)} />
        <BehindPage trend={trend} at={at} behind={behind} shell={shell} onPick={pick} onOpenDay={leave(onOpenDay)} />
      </div>
      <Sheet open={choosing} title="Choose a lift" onClose={() => setChoosing(false)}>
        <p className="t-s c2">The lifts you have logged most.</p>
        <ul className="rows">
          {(trend.lifts || []).map((lift) => (
            <li key={lift.name}>
              <button type="button" className="row" style={{ minHeight: 56 }} aria-pressed={lift.name === trend.name}
                onClick={() => { setView({ ...view, trend: "strength", lift: lift.name, at: { ...view.at, strength: null } }); setChoosing(false); }}>
                <span className="t-bs grow">{lift.name}</span>
                {lift.name === trend.name && <Icon name="check" size="s" />}
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    </>
  );
}

export default ProgressPages;
