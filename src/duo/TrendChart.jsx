// src/duo/TrendChart.jsx
// The chart on the iPhone Duo's left page. Run a finger along it, or use the
// arrow keys, and the page facing it shows what is behind the point it is
// on. It fills whatever room the page gives it, one unit to the pixel.
import { useCallback, useRef, useState } from "react";
import { selectionHaptic } from "../native";
import { gridFor, shortDate } from "../sections/charts";

const TOP = 30;
const FOOT = 26;

function useSize() {
  const [size, setSize] = useState({ width: 400, height: 220 });
  const observer = useRef(null);
  const ref = useCallback((node) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      if (width > 0 && height > 0) setSize((now) => (now.width === width && now.height === height ? now : { width, height }));
    });
    observer.current.observe(node);
  }, []);
  return [ref, size];
}

export function TrendChart({ trend, at, onPick }) {
  const [ref, { width, height }] = useSize();
  const { points, kind, goal, unit } = trend;
  const picked = Math.max(0, points.findIndex((point) => point.key === at));
  const columns = kind === "columns";
  const values = points.flatMap((point) => [point.value, point.raw]).filter((value) => value != null);
  const { lo, hi, ticks } = gridFor(goal ? [...values, goal] : values.length ? values : [0, 1], columns ? { from: 0 } : {});
  const base = height - FOOT;
  // Room for the figures on the left, and half a column at either end.
  const left = 44;
  const slot = (width - left) / points.length;
  const x = (index) => left + slot * (index + 0.5);
  const y = (value) => base - ((value - lo) / (hi - lo)) * (base - TOP);
  const bar = Math.min(34, slot * 0.62);
  const figure = (value) => value.toLocaleString("en-US");
  const point = points[picked];
  const said = (item) => `${item.label}: ${item.value == null ? "nothing logged" : `${figure(item.value)}${unit ? ` ${unit}` : ""}`}`;

  const pick = (index) => {
    const next = points[Math.max(0, Math.min(points.length - 1, index))];
    if (!next || next.key === point.key) return;
    selectionHaptic();
    onPick(next.key);
  };
  const follow = (event) => pick(Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - left) / slot));
  const keys = { ArrowLeft: picked - 1, ArrowDown: picked - 1, ArrowRight: picked + 1, ArrowUp: picked + 1, Home: 0, End: points.length - 1 };
  // The date under the point and its figure stay on the page at either end.
  const edge = x(picked) < left + 40 ? "start" : x(picked) > width - 40 ? "end" : "middle";
  const beside = edge === "start" ? x(picked) - bar / 2 : edge === "end" ? width : x(picked);
  const far = (index) => Math.abs(x(index) - x(picked)) > 92;

  return (
    <div ref={ref} className="d-trend-chart" role="slider" tabIndex={0} aria-label={`${trend.caption}, by ${points[0].first ? "week" : "day"}`}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={picked + 1} aria-valuetext={said(point)}
      onKeyDown={(event) => { if (event.key in keys) { event.preventDefault(); pick(keys[event.key]); } }}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); follow(event); }}
      onPointerMove={(event) => { if (event.buttons) follow(event); }}>
      <svg className="ch" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <path className="ax" d={ticks.map((tick) => `M0 ${Math.round(y(tick)) + 0.5}h${width}`).join("")} />
        {ticks.map((tick, index) => (index || !columns) && <text key={tick} className="tx" x="0" y={Math.round(y(tick)) - 4}>{figure(tick)}</text>)}
        {goal && <path className="goal" d={`M${left} ${Math.round(y(goal)) + 0.5}H${width}`} />}
        <path className="d-at" d={`M${x(picked).toFixed(1)} ${TOP - 6}V${base}`} />
        {columns && <path className="d-at-foot" d={`M${(x(picked) - bar / 2 - 3).toFixed(1)} ${base + 3}h${(bar + 6).toFixed(1)}`} />}
        {columns ? points.map((item, index) => {
          const tall = item.value ? Math.max(3, base - y(item.value)) : 3;
          return <rect key={item.key} className={`${item.value && item.value >= (goal || 0) ? "col" : "col2"}${index === picked ? " d-at-col" : ""}`} x={(x(index) - bar / 2).toFixed(1)} y={(base - tall).toFixed(1)} width={bar.toFixed(1)} height={tall.toFixed(1)} />;
        }) : (
          <>
            {points.map((item, index) => item.raw != null && <circle key={item.key} className="raw" cx={x(index).toFixed(1)} cy={y(item.raw).toFixed(1)} r="3" />)}
            <polyline className="ln" points={points.map((item, index) => `${x(index).toFixed(1)},${y(item.value).toFixed(1)}`).join(" ")} />
            {points[0].raw == null && points.map((item, index) => <circle key={item.key} className="pt" cx={x(index).toFixed(1)} cy={y(item.value).toFixed(1)} r="3.5" />)}
            {point.value != null && <circle className="on" cx={x(picked).toFixed(1)} cy={y(point.value).toFixed(1)} r="6" />}
          </>
        )}
        <text className="d-at-n" x={beside.toFixed(1)} y={TOP - 12} textAnchor={edge}>{point.value == null ? "—" : figure(point.value)}{unit ? ` ${unit}` : ""}</text>
        {far(0) && <text className="tx" x={left} y={height - 7}>{shortDate(points[0].first || points[0].key)}</text>}
        {far(points.length - 1) && <text className="tx" x={width} y={height - 7} textAnchor="end">{shortDate(points[points.length - 1].key)}</text>}
        <text className="d-at-day" x={beside.toFixed(1)} y={height - 7} textAnchor={edge}>{point.label}</text>
      </svg>
    </div>
  );
}

export default TrendChart;
