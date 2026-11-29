// These readers keep unscheduled lifting independent from program completion.
// Empty snapshots retain a revision so a delayed transmission cannot restore an undone set.
export function freeLiftSessions(workout) {
  return Object.values(workout?.freeLifts || {}).filter(session => Array.isArray(session?.sets) && session.sets.length)
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
}

export function freeLiftExercises(session) {
  const exercises = new Map();
  for (const set of session.sets) {
    if (!set?.name || !set.values) continue;
    if (!exercises.has(set.name)) exercises.set(set.name, { trackingMode: set.trackingMode, freeLiftSessionID: session.id, freeLiftAliases: session.aliases?.[set.movementID], sets: [] });
    // Existing workout summaries use yards for carries. Free-lift history keeps the original meters.
    const values = { ...set.values };
    if (values.distance != null) {
      values.distanceMeters = values.distance;
      values.distance = Number((values.distance / 0.9144).toFixed(2));
    }
    exercises.get(set.name).sets.push({ ...values, done: true, completedAt: set.at, movementID: set.movementID });
  }
  return [...exercises];
}

export function loggedLiftEntries(workout) {
  const planned = Object.entries(workout?.exercises || {});
  const free = freeLiftSessions(workout).flatMap(freeLiftExercises);
  if (!free.length) return planned;
  // Last-performance readers take the first matching lift on a day. A second
  // workout can repeat a planned exercise, in either order.
  const latest = exercise => (exercise?.sets || []).reduce((at, set) =>
    set?.done ? Math.max(at, Date.parse(set.completedAt) || 0) : at, 0);
  return [...planned, ...free].map(row => ({ row, at: latest(row[1]) }))
    .sort((a, b) => b.at - a.at).map(item => item.row);
}

export function matchesLiftName(performedName, entry, targetName) {
  const target = targetName.toLowerCase();
  return performedName.toLowerCase() === target ||
    (Array.isArray(entry?.freeLiftAliases) && entry.freeLiftAliases.some(alias => alias.toLowerCase() === target));
}
