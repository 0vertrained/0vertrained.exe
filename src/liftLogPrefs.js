// src/liftLogPrefs.js
// Lifting quality-of-life persistence: per-exercise sticky notes ("seat
// 4, pin 7, elbows tucked") and superset pairing memory (so Tuesday's
// curls+pushdowns pairing survives to next Tuesday). localStorage, same
// precedent as the race plan and energy goal — device-local, versioned key,
// normalize-on-read. These are conveniences, not training data: losing them
// costs annoyance, not history.

// Earlier, unscoped v1 notes and pairs have no trustworthy owner. Never adopt
// them on sign-in. Each athlete starts their own local preferences.
const notesKey = owner => `ovt_exercise_notes_v2:${owner}`;
const pairsKey = owner => `ovt_superset_pairs_v2:${owner}`;
const NOTE_MAX = 200;

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" ? v : {};
  } catch { return {}; }
}
function writeJson(key, obj) {
  try { localStorage.setItem(key, JSON.stringify(obj)); return true; } catch { return false; }
}

// Sticky notes
export function readExerciseNote(owner, exerciseName) {
  if (!owner || !exerciseName) return "";
  const notes = readJson(notesKey(owner));
  return typeof notes[exerciseName] === "string" ? notes[exerciseName] : "";
}

export function writeExerciseNote(owner, exerciseName, note) {
  if (!owner || !exerciseName) return false;
  const notes = readJson(notesKey(owner));
  const trimmed = String(note || "").slice(0, NOTE_MAX).trim();
  if (trimmed) notes[exerciseName] = trimmed;
  else delete notes[exerciseName];
  return writeJson(notesKey(owner), notes);
}

// Superset pairing memory
// Keyed by day name + the exercise it pairs FORWARD to (exercise i pairs with
// i+1 in the session order). Stored as { "<dayName>|<exerciseName>": true }.
const pairKey = (dayName, exerciseName) => `${dayName || "any"}|${exerciseName}`;

export function readSupersetPref(owner, dayName, exerciseName) {
  if (!owner || !exerciseName) return false;
  return readJson(pairsKey(owner))[pairKey(dayName, exerciseName)] === true;
}

export function writeSupersetPref(owner, dayName, exerciseName, paired) {
  if (!owner || !exerciseName) return false;
  const pairs = readJson(pairsKey(owner));
  if (paired) pairs[pairKey(dayName, exerciseName)] = true;
  else delete pairs[pairKey(dayName, exerciseName)];
  return writeJson(pairsKey(owner), pairs);
}

// Preset-declared supersets. A program exercise may carry
// `pairNext: true` — on preset apply, this seeds the sticky pairing pref for
// that weekday+exercise so the Session Mode superset flow works on day one
// with zero taps. Seeding is additive only: it never unpairs anything the
// user set themselves.
export function seedSupersetPrefsFromProgram(owner, program) {
  if (!owner) return 0;
  let seeded = 0;
  try {
    for (const [dayName, day] of Object.entries(program || {})) {
      const lists = Array.isArray(day?.sessions) && day.sessions.length
        ? day.sessions.map((s) => s?.lifting || [])
        : [day?.lifting || []];
      for (const lifting of lists) {
        lifting.forEach((ex, i) => {
          if (ex?.pairNext === true && lifting[i + 1]) {
            if (writeSupersetPref(owner, dayName, ex.name, true)) seeded++;
          }
        });
      }
    }
  } catch { /* prefs are localStorage sugar — never let seeding throw */ }
  return seeded;
}
