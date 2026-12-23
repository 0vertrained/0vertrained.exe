// src/workout/words.js
// How the session runner writes a time and a date, on the screen and aloud.
const NBSP = "\u00a0";

export function fmtClock(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// A duration as it is read aloud: "1 minute 30 seconds".
export function spokenClock(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return [
    minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}` : null,
    rest || !minutes ? `${rest} second${rest === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" ");
}

export function dayMonth(dateKey) {
  return new Date(`${dateKey}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }).replace(" ", NBSP);
}
