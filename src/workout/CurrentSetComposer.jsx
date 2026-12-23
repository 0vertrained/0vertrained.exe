import { displayWeightIncrement, toDisplayWeight, toStoredWeight, weightField, weightText } from "../weightUnits";
// src/workout/CurrentSetComposer.jsx
// The current set, as the hero of the runner: what it is filled from, the two
// numbers on steppers big enough for a gym floor, reps in reserve, and the
// rarely needed details (set type, how it felt, the pain flag) behind More.
// LoggedSets is the list above it: each logged set on one line, open to edit.
import { useState } from "react";
import { evaluateSetOutcome, formatPrescription } from "../progressionEngine";
import { CascadeSet } from "../CascadeSet";
import { Icon, Seg, Switch } from "../ui/ledger";
import { defaultWeightIncrement, displaySet } from "../workoutLogging";
import { proposeSet, setFields } from "./setFill";
import { selectionHaptic } from "../native";

const SET_TYPES = [
  ["straight", "Straight"],
  ["drop", "Drop"],
  ["myo", "Myo-rep"],
  ["rp", "Rest-pause"],
  ["partial", "Partial"],
];
const FEEL = [
  ["clean", "Clean"],
  ["grind", "Grind"],
  ["form_break", "Form break"],
];

const numeric = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

// One number on a stepper: 64 px buttons either side, and the value itself is
// a field, so 187.5 can be typed.
function Stepper({ field, value, step, onChange }) {
  const text = String(value ?? "");
  const nudge = (delta) => {
    selectionHaptic();
    onChange(String(Math.max(0, Math.round((numeric(value) + delta) * 100) / 100)));
  };
  return (
    <div className="step step-xl" role="group" aria-label={field.label}>
      <button type="button" aria-label={field.less} onClick={() => nudge(-step)}><Icon name="minus" /></button>
      <span className="stepv">
        <input
          className={`stepin ${text.length > 4 ? "n-lg" : "n-xl"}`}
          type="number"
          inputMode={field.inputMode}
          min="0" step="any"
          autoComplete="off"
          placeholder="0"
          value={text}
          onChange={(event) => onChange(event.target.value)}
          aria-label={field.label}
          style={{ width: `${Math.max(2, text.length || 1)}ch` }}
        />
        <span className="t-b c2">{field.unit}{field.optional ? ", optional" : ""}</span>
      </span>
      <button type="button" aria-label={field.more} onClick={() => nudge(step)}><Icon name="plus" /></button>
    </div>
  );
}

// The sets already logged for this exercise. A row opens its set for editing;
// the heaviest set on record carries the PR tag.
export function LoggedSets({ exercise, sets, unit = "lb", activeIndex = -1, freshIndex = -1, recordIndex = -1, onSelect }) {
  const logged = sets.map((set, index) => ({ set, index })).filter((entry) => entry.set.done);
  if (!logged.length) return null;
  return (
    <ul className="rows" aria-label="Logged sets" style={{ borderTop: "1px solid var(--line)", paddingTop: 4 }}>
      {logged.map(({ set, index }) => {
        const fresh = index === freshIndex;
        const line = displaySet(set, exercise, unit);
        const outcome = set.progressionTarget && set.progressionTarget.kind !== "establish"
          ? { met: "Target met", missed: "Outside target", unknown: "Target unassessed" }[evaluateSetOutcome(set.progressionTarget, set)] : null;
        return (
          <li key={index}>
            <button type="button" className="row" aria-current={index === activeIndex ? "true" : undefined} aria-label={`Set ${index + 1}, logged: ${line}${outcome ? `, ${outcome}` : ""}${index === recordIndex ? ", a personal record" : ""}. Open to edit.`} onClick={() => onSelect(index)}>
              <Icon name="done" className="good" />
              <span className={`t-bs${fresh ? " mo-write" : ""}`}>Set {index + 1}</span>
              {index === recordIndex && <span className={`tag tag-e${fresh ? " mo-stamp mo-foil" : ""}`} style={fresh ? { "--d": "260ms" } : undefined}>PR</span>}
              <span className="kv grow" style={{ textAlign: "right" }}>
                <span className={`n${fresh ? " mo-write" : ""}`}>{line}</span>
                {outcome && <span className="t-s c2">{outcome}</span>}
              </span>
              <Icon name="next" size="s" className="c2" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// One set as it is being worked on: what it shows, where that came from, and
// everything that changes it. The iPhone Duo lays the same set out its own way
// (src/duo/WorkoutPages.jsx), so the working is here, apart from the layout.
export function setDraft({
  exercise,
  unit = "lb",
  sets,
  setIndex,
  onReplaceSet,
  lastRaw,
  prescription = null,
  onAcceptPrescription = null,
  choice = null,
  onChoice = null,
}) {
  const stored = sets[setIndex] || {};
  const { set, options, source, proposed } = proposeSet({ set: stored, setIndex, sets, exercise, prescription, lastRaw, choice, unit });
  const fields = setFields(exercise, unit);
  const increment = displayWeightIncrement(defaultWeightIncrement(exercise), unit);

  // Any edit starts from what is on screen, so the first tap on a stepper
  // keeps the proposal's other number.
  const patch = (field, value) => onReplaceSet(setIndex, { ...set, [field]: value });
  const patchDetail = (field, value) => onReplaceSet(setIndex, { ...(proposed ? stored : set), [field]: value });

  const fillFrom = (key) => {
    const option = options.find((entry) => entry.key === key);
    if (!option) return;
    onChoice?.(key);
    // An empty set only needs the choice; a set with an entry is overwritten.
    if (!proposed || !onChoice) onReplaceSet(setIndex, { ...stored, ...option.values, done: false });
    if (key === "target") onAcceptPrescription?.(setIndex, { ...stored, ...option.values, done: false });
  };
  const matches = (option) => fields.every((field) => String(set[field.prop] ?? "") === String(option.values[field.prop] ?? set[field.prop] ?? ""));
  const chosen = proposed ? source : options.find(matches) || null;

  const chooseType = (nextType) => {
    const next = { ...(proposed ? stored : set), type: nextType };
    if (nextType !== "drop" && nextType !== "rp") delete next.segments;
    onReplaceSet(setIndex, next);
  };

  return {
    stored, set, options, chosen, fillFrom,
    type: stored.type || "straight", chooseType,
    detail: patchDetail,
    replace: (next) => onReplaceSet(setIndex, next),
    targetRir: exercise.rir != null && String(exercise.rir).trim() !== "" ? String(exercise.rir) : null,
    status: stored.done ? "Logged"
      : chosen ? chosen.source
      : fields.some((field) => String(stored[field.prop] ?? "") !== "") ? "Edited by you"
      : "",
    fields: fields.map((field) => ({
      ...field,
      step: field.step ?? increment,
      value: weightField(field.prop) ? toDisplayWeight(set[field.prop], unit) : set[field.prop] ?? "",
      change: (value) => patch(field.prop, weightField(field.prop) ? String(toStoredWeight(value, unit)) : value),
    })),
  };
}

// Where an open set is filled from.
export function SetSource({ draft }) {
  if (draft.stored.done || !draft.options.length) return null;
  return (
    <Seg
      label="Fill this set from"
      options={draft.options.slice(0, 2).map((option) => ({
        value: option.key,
        label: <span style={{ minWidth: 0, whiteSpace: "normal", overflowWrap: "anywhere" }}>{option.label}</span>,
      }))}
      value={draft.chosen?.key}
      onChange={draft.fillFrom}
    />
  );
}

// Today's target for the exercise, and why.
export function SetTarget({ prescription, unit = "lb" }) {
  if (!prescription) return null;
  return (
    <div data-testid="progression-prescription" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <p className="t-s c2"><span className="t-ss" style={{ color: "var(--ink)" }}>Today’s target: {formatPrescription(prescription, unit)}.</span> {weightText(prescription.rationale, unit)}</p>
      {prescription.caution && <p className="t-s" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}><Icon name="warn" size="s" className="caution" /><span>{weightText(prescription.caution, unit)}</span></p>}
    </div>
  );
}

// Reps in reserve, 0 to 4 and over. The one that is on is turned off by
// choosing it again.
export function ReserveScale({ value, onChange, className = "seg", ...rest }) {
  return (
    <div className={className} role="group" {...rest}>
      {[0, 1, 2, 3, 4].map((rir) => {
        const selected = String(value ?? "") === String(rir) || (rir === 4 && numeric(value) >= 4);
        return (
          <button key={rir} type="button" className="n" aria-pressed={selected} aria-label={rir === 4 ? "4 or more" : String(rir)} onClick={() => onChange(selected ? "" : String(rir))}>
            {rir === 4 ? "4+" : rir}
          </button>
        );
      })}
    </div>
  );
}

// The rarely needed rest of a set: its type, how it felt, the pain flag.
export function SetDetails({ draft, unit = "lb" }) {
  const { stored, set, type } = draft;
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span id="set-type" className="lbl">Set type</span>
        <div className="chips" role="radiogroup" aria-labelledby="set-type">
          {SET_TYPES.map(([value, label]) => (
            <button key={value} type="button" className="chip" role="radio" aria-checked={type === value} onClick={() => draft.chooseType(value)}>{label}</button>
          ))}
        </div>
      </div>
      {(type === "drop" || type === "rp") && <CascadeSet unit={unit} set={set} onChange={draft.replace} />}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span id="set-feel" className="lbl">How it felt (optional)</span>
        <div className="seg" role="group" aria-labelledby="set-feel">
          {FEEL.map(([value, label]) => {
            const selected = stored.quality === value;
            return <button key={value} type="button" aria-pressed={selected} onClick={() => draft.detail("quality", selected ? "" : value)}>{label}</button>;
          })}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 48 }}>
        <span id="set-pain" className="t-bs grow">Pain on this set</span>
        <Switch checked={Boolean(stored.pain)} onChange={(next) => draft.detail("pain", next)} labelledBy="set-pain" />
      </div>
    </>
  );
}

export function CurrentSetComposer({ onReopenSet = null, error = "", unit = "lb", prescription = null, sets, setIndex, ...props }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const draft = setDraft({ ...props, unit, prescription, sets, setIndex });
  const { stored, status, targetRir } = draft;

  return (
    <div data-testid="current-set-composer" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <section className="card" aria-labelledby="current-set" style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12 }}>
        <div className="sec"><h3 id="current-set" className="t-h">Set {setIndex + 1} of {sets.length}</h3>{status && <span className="t-s c2">{status}</span>}</div>

        <SetSource draft={draft} />
        {!stored.done && <SetTarget prescription={prescription} unit={unit} />}

        {draft.fields.map((field) => (
          <Stepper key={field.prop} field={field} value={field.value} step={field.step} onChange={field.change} />
        ))}

        {error && <p className="err" role="alert"><Icon name="warn" size="s" />{error}</p>}

        {stored.done && onReopenSet && (
          <button type="button" className="btn btn-s btn-sm" onClick={() => onReopenSet(setIndex)} style={{ alignSelf: "flex-start" }}>Mark as not done</button>
        )}
      </section>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="sec"><span id="set-rir" className="lbl">Reps in reserve (RIR)</span>{targetRir && <span className="t-s c2">Target {targetRir}</span>}</div>
        <ReserveScale aria-labelledby="set-rir" value={stored.rir} onChange={(rir) => draft.detail("rir", rir)} />
      </div>

      <button type="button" className="row" aria-expanded={moreOpen} aria-controls="set-more" onClick={() => setMoreOpen((open) => !open)}>
        <span className="t-bs grow">More: set type, how it felt, pain flag</span>
        <Icon name={moreOpen ? "up" : "down"} size="s" className="c2" />
      </button>
      {moreOpen && <div id="set-more" style={{ display: "flex", flexDirection: "column", gap: 12 }}><SetDetails draft={draft} unit={unit} /></div>}
    </div>
  );
}

export default CurrentSetComposer;
