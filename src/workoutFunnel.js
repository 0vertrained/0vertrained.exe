import { appApiFetch } from "./appApi";
import { supabase } from "./supabaseClient";

const steps = { shown: "first_workout_choice_shown", started: "first_workout_logger_started" };
const flights = new Map();
const key = (owner, step) => "ovt-workout-funnel:" + owner + ":" + step;

function read(marker) {
  try { return JSON.parse(localStorage.getItem(marker)); } catch { return null; }
}

async function deliver(owner, step) {
  const marker = key(owner, step);
  const record = read(marker);
  if (!record?.at || record.acknowledged) return;
  const { data } = await supabase.auth.getSession();
  const session = data?.session;
  if (session?.user?.id !== owner || !session.access_token) return;
  const response = await appApiFetch("/api/log-event", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + session.access_token },
    body: JSON.stringify({ name: steps[step], at: record.at }),
  });
  if (response.ok && (await response.json()).recorded === true && read(marker)?.at === record.at) {
    localStorage.setItem(marker, JSON.stringify({ at: record.at, acknowledged: true }));
  }
}

// Two fixed milestones per locally signed-in account. A failed transmission
// retains its original time and gets another attempt on the next flush.
export function flushWorkoutFunnel(owner) {
  if (!owner || owner === "demo" || globalThis.navigator?.onLine === false) return Promise.resolve();
  return Promise.all(Object.keys(steps).map(step => {
    const marker = key(owner, step);
    const pending = read(marker);
    if (!pending || pending.acknowledged) return;
    if (!flights.has(marker)) {
      const job = deliver(owner, step).catch(() => {}).finally(() => flights.delete(marker));
      flights.set(marker, job);
    }
    return flights.get(marker);
  }));
}

export function markWorkoutFunnel(owner, step) {
  if (!owner || owner === "demo" || !Object.hasOwn(steps, step)) return;
  const marker = key(owner, step);
  try {
    if (!read(marker)) localStorage.setItem(marker, JSON.stringify({ at: new Date().toISOString() }));
  } catch { return; }
  return flushWorkoutFunnel(owner);
}

export function clearWorkoutFunnel(owner) {
  for (const step of Object.keys(steps)) localStorage.removeItem(key(owner, step));
}
