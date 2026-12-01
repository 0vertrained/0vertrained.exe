import { useState } from "react";
import { formatDuration } from "../runPaces";
import { readZoneReplay, zoneReturns, zoneSummary } from "../watch/zoneReplay";
import "./zoneReplay.css";

const clock = seconds => formatDuration(seconds) || "0:00";

export function ZoneReplay({ replay, marks = [], elapsedSeconds }) {
  const data = readZoneReplay(replay, elapsedSeconds);
  return data && <MeasuredReplay data={data} marks={marks} />;
}

function MeasuredReplay({ data: { spans, durationSeconds }, marks }) {
  const [cursor, setCursor] = useState(null);
  const at = Math.min(durationSeconds, cursor ?? spans[0][0]);
  const reading = spans.find(([start, end]) => start <= at && (at < end || (at === end && end === durationSeconds)));
  const totals = zoneSummary(spans, 0, durationSeconds);
  const arrivals = marks.filter(mark => mark.status === "taken");
  const recoveries = zoneReturns(spans);
  const sample = reading ? "Zone " + reading[2] + (reading[3] ? " · Target " + reading[3] : " · No target") : "No reading";
  const location = arrivals.find(mark => (mark.departedSeconds ?? mark.elapsedSeconds) > at);
  const label = location ? (at >= location.elapsedSeconds ? "At " : "Approaching ") + location.name : "";
  return <details className="zone-replay">
    <summary>Heart rate zone replay</summary>
    <div className="zone-replay-body">
      <p className="n-s">{totals.targeted > 0
        ? clock(totals.on) + " on target · " + clock(totals.above) + " above target"
        : clock(totals.measured) + " with a zone reading"}</p>
      {totals.targeted > 0 && <p className="t-s c2">{clock(totals.targeted)} with both a reading and a target</p>}
      <svg viewBox={'0 0 ' + durationSeconds + ' 10'} preserveAspectRatio="none" aria-hidden="true">
        {spans.map(([start, end, zone, target]) => <rect key={start} x={start} y={9 - zone} width={end - start} height={zone}
          className={target && zone > target ? "zone-above" : "zone-observed"} />)}
        <line x1={at} x2={at} y1="0" y2="10" vectorEffect="non-scaling-stroke" />
      </svg>
      <input type="range" aria-label="Zone replay elapsed time" aria-valuetext={clock(at) + ", " + sample + (label ? ", " + label : "")}
        min={0} max={durationSeconds} step={1} value={at} onChange={event => setCursor(Number(event.target.value))} />
      <p className="n-s">{clock(at)} · {sample}{label && " · " + label}</p>
      {totals.measured < durationSeconds && <p className="t-s c2">{clock(durationSeconds - totals.measured)} without a zone reading</p>}
      {arrivals.length > 0 && <ol className="rows" aria-label="Effort by checkpoint">
        {arrivals.map((mark, i) => {
          const from = i === 0 ? 0 : (arrivals[i - 1].departedSeconds ?? arrivals[i - 1].elapsedSeconds);
          const leg = zoneSummary(spans, from, mark.elapsedSeconds);
          return <li className="zone-leg" key={mark.checkpointId}><strong>{mark.name}</strong>
            <span>{leg.targeted ? clock(leg.above) + " above target" : leg.measured ? "No target recorded" : "No zone reading"}</span></li>;
        })}
      </ol>}
      {recoveries.length > 0 && <details><summary>Returns to target ({recoveries.length})</summary>
        <ol>{recoveries.map(item => <li key={item.at} className="t-s">At {clock(item.at)} · back on target after {clock(item.seconds)} above</li>)}</ol>
      </details>}
    </div>
  </details>;
}
