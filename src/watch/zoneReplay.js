// Watch reports measured intervals in elapsed seconds. A gap has no reading,
// and target 0 means there was no prescription at that point in the workout.
export function readZoneReplay(raw, elapsedSeconds = raw?.durationSeconds) {
  if (raw?.version !== 1 || !Array.isArray(raw.spans) || !raw.spans.length || raw.spans.length > 2048) return null;
  const spans = [];
  let last = 0;
  for (const row of raw.spans) {
    if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isSafeInteger)) return null;
    const [start, end, zone, target] = row;
    if (start < last || end <= start || zone < 1 || zone > 9 || target < 0 || target > 9) return null;
    spans.push([start, end, zone, target]);
    last = end;
  }
  const durationSeconds = elapsedSeconds ?? last;
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < last) return null;
  return { version: 1, spans, durationSeconds };
}

export function zoneSummary(spans, from, to) {
  let measured = 0, targeted = 0, on = 0, above = 0;
  for (const [start, end, zone, target] of spans) {
    const seconds = Math.max(0, Math.min(end, to) - Math.max(start, from));
    measured += seconds;
    if (!target) continue;
    targeted += seconds;
    if (zone === target) on += seconds;
    if (zone > target) above += seconds;
  }
  return { measured, targeted, on, above };
}

// Only label a return we actually observed at the same prescribed intensity.
// Changing targets, losing signal, or stopping the workout ends the comparison.
export function zoneReturns(spans) {
  const returns = [];
  let excursion = 0, previousEnd = 0, previousTarget = 0;
  for (const [start, end, zone, target] of spans) {
    if (start !== previousEnd || target !== previousTarget) excursion = 0;
    if (target && zone > target) excursion += end - start;
    else {
      if (excursion && zone === target) returns.push({ at: start, seconds: excursion });
      excursion = 0;
    }
    previousEnd = end;
    previousTarget = target;
  }
  return returns;
}
