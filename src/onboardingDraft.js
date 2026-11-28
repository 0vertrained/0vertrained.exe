// Only the signed-in setup wizard writes this record. The signup form owns
// passwords and recovery phrases entirely in memory.
const draftKey = owner => "ovt-setup-v1:" + owner;
const choice = value => typeof value === "string" && value.length <= 64;
function choices(source, keys) {
  return Object.fromEntries(keys.filter(key => choice(source?.[key])).map(key => [key, source[key]]));
}
function sanitized(draft) {
  const builder = choices(draft.builder, ["equipment", "experience", "cardioPreference", "longRunDay"]);
  for (const key of ["equipmentChoices", "restDays"]) {
    const value = draft.builder?.[key];
    if (Array.isArray(value) && value.length <= 32 && value.every(choice)) builder[key] = value;
  }
  for (const key of ["trainingDaysPerWeek", "sessionLength"]) {
    const value = draft.builder?.[key];
    if (Number.isInteger(value) && value >= 0 && value <= 240) builder[key] = value;
  }
  if (typeof draft.builder?.adaptiveTraining === "boolean") builder.adaptiveTraining = draft.builder.adaptiveTraining;
  const targets = {};
  for (const key of ["calories", "protein", "carbs", "fats", "water"]) {
    const value = draft.targets?.[key];
    if (typeof value === "string" && /^\d{0,8}$/.test(value)) targets[key] = value;
  }
  return {
    phase: draft.phase === "setup" ? "setup" : "tour",
    slide: Number.isInteger(draft.slide) ? draft.slide : 0,
    step: Number.isInteger(draft.step) ? draft.step : 0,
    ...choices(draft, ["goal", "dataMode", "macroPreset"]),
    targets, builder,
  };
}
export function readSetupDraft(owner) {
  try {
    if (!owner) return {};
    const record = JSON.parse(localStorage.getItem(draftKey(owner)));
    return record?.version === 1 && record.owner === owner ? sanitized(record) : {};
  } catch { return {}; }
}
export function writeSetupDraft(owner, draft) {
  if (!owner) return;
  try { localStorage.setItem(draftKey(owner), JSON.stringify({ version: 1, owner, ...sanitized(draft) })); } catch { /* The current wizard can still finish. */ }
}
export function clearSetupDraft(owner) {
  if (owner) try { localStorage.removeItem(draftKey(owner)); } catch { /* Storage unavailable. */ }
}
