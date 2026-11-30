// Both sides apply this allowlist. Imported activities, body metrics, recovery
// scores, device readings and old chat replies have no route into the request.
export const COACH_SHARING_VERSION = "ollama-question-v1";

function number(value) {
  if (value === "" || value == null || typeof value === "boolean") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function numericFields(input, names) {
  return Object.fromEntries(names.flatMap(name => {
    const value = number(input?.[name]);
    return value === null ? [] : [[name, value]];
  }));
}

const nutrients = ["calories", "protein", "carbs", "fats", "water"];

export function coachAttachments(input, sharing) {
  const result = {};
  if (sharing?.nutrition === true) {
    result.nutrition = {
      goals: numericFields(input?.nutrition?.goals, nutrients),
      today: numericFields(input?.nutrition?.today, nutrients),
    };
  }
  if (sharing?.strength === true && Array.isArray(input?.strength)) {
    result.strength = input.strength.slice(0, 12).flatMap(entry => {
      if (typeof entry?.exercise !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry?.day)) return [];
      const sets = Array.isArray(entry.sets) ? entry.sets.slice(0, 8).map(set => numericFields(set, ["reps", "weightLb"])).filter(set => set.reps > 0) : [];
      return sets.length ? [{ day: entry.day, exercise: entry.exercise.slice(0, 80), sets }] : [];
    });
  }
  if (sharing?.restrictions === true) {
    const rules = input?.restrictions;
    result.restrictions = Object.fromEntries(["exerciseHeartRateGuidance", "trainingRestrictions", "stopRules", "emergencyInstructions"].flatMap(key =>
      typeof rules?.[key] === "string" && rules[key].trim() ? [[key, rules[key].trim().slice(0, 500)]] : []));
  }
  return result;
}

export function buildSlice({ settings, data, todayKey, sharing } = {}) {
  const rules = settings?.coachingSystem?.clinicianGuardrails;
  const strength = [];
  if (sharing?.strength === true) {
    for (const day of Object.keys(data || {}).filter(day => day <= todayKey).sort().reverse()) {
      for (const [exercise, log] of Object.entries(data[day]?.workout?.exercises || {})) {
        const sets = (Array.isArray(log?.sets) ? log.sets : []).filter(set => set?.done === true && number(set.reps) > 0);
        if (sets.length) strength.push({ day, exercise: log.performedName || exercise, sets: sets.map(set => ({ reps: set.reps, weightLb: set.weight })) });
        if (strength.length >= 12) break;
      }
      if (strength.length >= 12) break;
    }
  }
  return coachAttachments({
    strength,
    nutrition: { goals: settings?.goals, today: data?.[todayKey]?.nutrition },
    restrictions: rules?.enabled ? rules : null,
  }, sharing);
}
