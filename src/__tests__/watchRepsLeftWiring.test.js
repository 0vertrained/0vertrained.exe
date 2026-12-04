// @vitest-environment node
// src/__tests__/watchRepsLeftWiring.test.js
// The Watch's reps-left rules are plain Swift, run on the Mac by
// ios/Tests/WatchGymTests.swift (npm run test:watch-workouts). The lines that
// call those rules sit in SwiftUI views, the session store and the workout
// mirror, which no fixture can compile. These tests read the ones pinned
// below as text, the way privacyManifests.test.js reads native call order, so
// a change to one of those fails here and gets looked at. They show the
// pinned wiring still reads as it was reviewed, not that anything works on a
// Watch.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../scripts/check-privacy-manifests.mjs";

const watch = resolve(dirname(fileURLToPath(import.meta.url)), "../../ios/App/WatchApp");
const swift = file => stripComments(readFileSync(resolve(watch, file), "utf8"));
// The text between the first "{" at or after `from` and its matching "}".
const block = (source, from) => {
  const open = source.indexOf("{", from);
  let depth = 0;
  for (let at = open; at < source.length; at++) {
    if (source[at] === "{") depth++;
    else if (source[at] === "}" && --depth === 0) return source.slice(open + 1, at);
  }
  throw new Error("unbalanced braces after offset " + from);
};
// A declaration's body on one line, so re-indenting or re-wrapping it
// changes nothing here.
const body = (source, signature) => {
  const at = source.search(signature);
  expect(at, String(signature)).toBeGreaterThan(-1);
  return block(source, at).replace(/\s+/g, " ").trim();
};
const count = (text, part) => text.split(part).length - 1;
// What is left of a run of Swift once every balanced (...), [...] and {...}
// is taken out, innermost first. A chain of modifiers leaves only their names.
const withoutBrackets = (text) => {
  let rest = text;
  for (let last = ""; last !== rest;) {
    last = rest;
    rest = rest.replace(/\([^()[\]{}]*\)|\[[^()[\]{}]*\]|\{[^()[\]{}]*\}/g, "");
  }
  return rest;
};

describe("reps left on the Watch: what a set keeps and what leaves", () => {
  const mirror = swift("WatchLiftMirror.swift");

  it("sends the iPhone live view the numbers of the lift's fields, not everything the set keeps", () => {
    const snapshot = body(mirror, /private func makeSnapshot\(includeDraft: Bool = true\) -> LiftMirrorSnapshot\?/);
    // The set's numbers go in through fieldValues, which the gym fixture
    // runs, and nowhere else. Without it the snapshot carries a reps left
    // nobody tapped, and the set before's under the next set.
    const taken = snapshot.indexOf("var values = exercise?.fieldValues(current?.values ?? [:]) ?? [:]");
    expect(taken).toBeGreaterThan(-1);
    expect(count(snapshot, "current?.values")).toBe(1);
    // The crown's edits are merged in next, then the unit is converted, and
    // what was converted is what's sent.
    const merged = snapshot.indexOf("values.merge(draft.values) { _, edited in edited }");
    expect(merged).toBeGreaterThan(taken);
    const shown = snapshot.indexOf("values = plan.liftingUnit.displayedValues(values)");
    expect(shown).toBeGreaterThan(merged);
    expect(snapshot.indexOf("fields: fields, values: values,")).toBeGreaterThan(shown);
    // Those four lines name `values` twice each and nothing else in the
    // function names it, so no other line puts the set's own numbers, with
    // its reps left, back in under any spelling.
    expect(count(snapshot, /\bvalues\b/)).toBe(8);
    // The crown's edits are cut down to the fields too before they are
    // kept, so a tapped choice doesn't ride along with them.
    const draft = body(mirror, /func updateDraft\(for key: ExerciseKey, index: Int, edits: \[String: Double\]\)/);
    expect(draft).toContain("let visible = edits.filter { edit in state.fields.contains { $0.prop == edit.key } }");
    expect(draft).toContain("draft = WristDraft(cursor: state.cursor, revision: UUID().uuidString, values: visible)");
  });

  it("queues and sends a logged set with the numbers the card passed in, while the Watch's copy keeps its reps left", () => {
    const logged = body(swift("SessionStore.swift"), /func logSet\(_ key: ExerciseKey, setIndex: Int, values: \[String: Double\]\) -> String\?/);
    // The Watch's own copy of the set keeps the reps left it carries when
    // the card sends none, as the phone's does (replaceValues, in the
    // fixture). The set is marked done, given the numbers and stamped, and
    // only then written back into the session, so the Watch's copy holds
    // the logged numbers.
    expect(logged).toContain("exercise.sets[setIndex].done = true exercise.sets[setIndex].replaceValues(values) " +
      "exercise.sets[setIndex].watchEventID = id exercise.sets[setIndex].completedAt = at " +
      "session.plan.sessions[section].exercises[row] = exercise");
    // The set is named once to check it is open and once in each of those
    // four lines. The lift's sets are named once more, to check the set is
    // there, and the lift's place in the session once where it is read and
    // once where it is written back. So no other line names the lift's sets
    // as `exercise.sets`, or that place, before or after the write-back, to
    // drop the reps left the set kept. A line that changed the set under
    // another name would still pass.
    expect(count(logged, "exercise.sets[setIndex]")).toBe(5);
    expect(count(logged, "exercise.sets")).toBe(6);
    expect(count(logged, ".exercises[row]")).toBe(2);
    // That kept value must stay here. `values` is never declared again, so
    // wherever the word stands it is what was passed in or the label it is
    // passed under. It stands five times: once in the replaceValues line
    // above, and twice each where the set waiting for the phone and the
    // event for the phone are built with it as it is. So no other line
    // reads it, to fill in a copy, or passes anything else under `values:`.
    expect(logged).not.toMatch(/\b(var|let) values\b/);
    expect(count(logged, /\bvalues\b/)).toBe(5);
    expect(logged).toMatch(/journal\.pending\.append\(PendingSet\([^()]*\bvalues: values,[^()]*\)\)/);
    expect(logged).toMatch(/let event = SetEvent\([^()]*\bvalues: values,[^()]*\)/);
    // And no line names a set's `.values`, to read them back or assign to them.
    expect(logged).not.toContain(".values");
  });

  it("keeps a set's reps left when the iPhone live view changes its target numbers", () => {
    const target = body(swift("SessionStore.swift"), /func setNextMirrorTarget\(_ key: ExerciseKey, index: Int, values: \[String: Double\]\) -> Bool/);
    // The live view sends the fields only, so plain assignment here would
    // erase a reps left the phone still holds for the set.
    expect(target).toContain("exercise.sets[index].replaceValues(values)");
    expect(target).not.toContain(".values");
  });

  it("passes a log or a new target from the iPhone live view on without the reps left beside the card's numbers", () => {
    const applied = body(mirror, /private func apply\(_ command: LiftMirrorCommand\) -> Bool/);
    // `original` is the card's numbers, which for an open set can be the set
    // before's with its reps left. storedValues only looks numbers up in it
    // and returns the keys it was given (the gym fixture). Its result is
    // taken as it is, with nothing merged in before the next line, and is
    // what both calls pass on.
    expect(applied).toContain("let values = unit.storedValues(entered, preserving: original) focus = key");
    expect(applied).toContain("store.setNextMirrorTarget(key, index: index, values: values)");
    expect(applied).toContain("store.logSet(key, setIndex: index, values: values)");
    // `values` is named eight times: where the command's, the card's and the
    // crown's are read, in that line, and twice in each call. So no other
    // line declares a `values` of its own for a call to pass instead.
    expect(count(applied, /\bvalues\b/)).toBe(8);
  });
});

describe("reps left on the Watch: the set card", () => {
  const card = swift("SetLoggerView.swift");
  const logger = () => body(card, /private func logger\(_ exercise: PlanExercise, current: SetState, total: Int\) -> some View/);
  const row = () => body(card, /private func reserveRow\(_ reserve: RepsLeft, target: String, current: SetState\) -> some View/);
  const shortcut = /doubleTapPresses|handGestureShortcut|wristWorkoutAction/;

  it("shows the row only for a lift with an effort target, lit from the set's own reps left and this set's tap", () => {
    // repsLeft(at:) reads the set's own value; the card's numbers for an
    // open set follow the set before it and would bring that set's along.
    // isEdited is what ties the card's edits to the set they were made for,
    // so a choice left from another set doesn't light this one. It tells
    // sets apart by setKey, which names the day, the session, the lift and
    // the set's place in it.
    expect(logger()).toContain("if let target = exercise.targetRir { " +
      "reserveRow(exercise.repsLeft(at: current.index, tapped: isEdited(current) ? edits[\"rir\"] : nil), target: target, current: current) }");
    expect(body(card, /private func isEdited\(_ current: SetState\) -> Bool/)).toBe("editsFor == setKey(current) && !edits.isEmpty");
    expect(body(card, /private func setKey\(_ current: SetState\) -> String/)).toBe(
      "\"\\(store.today?.date ?? \"\")/\\(key.session)/\\(key.name)#\\(current.index)\"");
    // Declared once and shown once, so there is no second row without the condition.
    expect(count(card, "reserveRow(")).toBe(2);
  });

  it("lights the choice the set will hold, and a tap keeps the athlete's own choice for the set on the card", () => {
    const choices = row();
    // What is kept is the tap (nil when it is taken back), never the lit
    // choice: storing that would rewrite a stored 7 as 4 when 4+ is tapped.
    // A tap that changes nothing stores nothing.
    expect(choices).toContain("var next = reserve next.tap(choice) guard next != reserve else { return } editReserve(next.tapped, current: current)");
    expect(choices).toContain(".buttonStyle(ChoiceButtonStyle(selected: reserve.selected == choice))");
    expect(choices).toContain(".accessibilityAddTraits(reserve.selected == choice ? .isSelected : [])");
    // A tap on another set's card starts that set's edits afresh.
    expect(body(card, /private func editReserve\(_ value: Int\?, current: SetState\)/)).toBe(
      "if editsFor != setKey(current) { edits = [:] editsFor = setKey(current) } edits[\"rir\"] = value.map { Double($0) }");
  });

  it("starts a set's edits afresh when a number is changed on another set's card", () => {
    // The Digital Crown changes a number through this binding's setter. The
    // setter begins by dropping the edits made for any other set, a tapped
    // choice among them. Left in, that choice would light this set's row
    // and go with this set when logged. The set is told apart by setKey,
    // taken when the binding is made.
    const number = body(card, /private func binding\(_ field: PlanField, current: SetState\) -> Binding<Double>/);
    expect(number).toContain("let forSet = setKey(current) return Binding(");
    expect(number).toContain("set: { newValue in if editsFor != forSet { edits = [:] editsFor = forSet } ");
  });

  it("keeps the line saying where the numbers came from when only a choice was tapped", () => {
    // numbersEdited leaves a reps-left choice out (changesNumbers, in the
    // fixture). A test of isEdited in the condition, or between it and the
    // line it shows, would make the line vanish on a tap and move the row
    // and Log set under the finger. So the whole condition is read, through
    // to that line.
    const view = logger();
    const from = view.indexOf("if let label = current.sourceLabel, !numbersEdited(current), " +
      "label != \"Target\" || exercise.sets[current.index].target == nil { Text(\"From \\(label.lowercased())\")");
    expect(from).toBeGreaterThan(-1);
    // isEdited is called once on the card, where the row reads this set's
    // tap, so it is not tested in an `if` put around that one either.
    expect(count(view, "isEdited(")).toBe(1);
    // And the only braces still open where that `if` starts are the scroll
    // view's and the stack's, so no outer `if` wraps it, however its test is
    // spelled. A modifier that hid the line would still pass.
    expect(withoutBrackets(view.slice(0, from))).toMatch(/^ScrollView \{ VStack \{ [^{}]*$/);
    expect(body(card, /private func numbersEdited\(_ current: SetState\) -> Bool/)).toBe("editsFor == setKey(current) && RepsLeft.changesNumbers(edits)");
  });

  it("sends reps left with a logged set only when a choice was tapped on this card for this set", () => {
    const log = body(card, /private func log\(_ exercise: PlanExercise, current: SetState\)/);
    // What is sent starts empty and takes the card's number for each of the
    // lift's fields. Only the card's own reps-left edit is added, and only
    // for the set it was made for. The value the set already carries is not
    // sent: the phone keeps its own when none arrives, and sending the
    // Watch's copy could overwrite a newer one. Then it is sent. These lines
    // are read as one run, so no line between them puts anything else in,
    // such as the numbers the card or the set carries with their reps left.
    expect(log).toContain("var logged: [String: Double] = [:] " +
      "for field in exercise.fields { let number = value(field, current: current) " +
      "if field.required || number > 0 || field.prop == \"assistance\" { logged[field.prop] = number } } " +
      "if exercise.targetRir != nil, isEdited(current), let reserve = edits[\"rir\"] { logged[\"rir\"] = reserve } " +
      "guard let setID = store.logSet(key, setIndex: current.index, values: logged) else { return }");
    // "rir" is written only in that one line of Log, to read the edit and to add it.
    expect(count(log, "\"rir\"")).toBe(2);
  });

  it("leaves Double Tap and the Action button with Log set, so a choice never logs the set", () => {
    const choices = row();
    expect(choices).not.toMatch(shortcut);
    expect(choices).not.toMatch(/\blog\(|logSet/);
    // Nor does it take the Digital Crown away from the number it is turning.
    expect(choices).not.toMatch(/\bfocus\b/);
    // One of each on the card, and both on Log set.
    const view = logger();
    expect(count(view, ".doubleTapPresses()")).toBe(1);
    expect(count(view, ".wristWorkoutAction(")).toBe(1);
    const at = view.indexOf("Button(\"Log set\") { log(exercise, current: current) }");
    expect(at).toBeGreaterThan(-1);
    const next = view.indexOf("Button(", at + 1);
    const logSet = view.slice(at, next < 0 ? view.length : next);
    expect(logSet).toContain(".doubleTapPresses()");
    expect(logSet).toContain(".wristWorkoutAction(");
    expect(body(swift("Ledger.swift"), /struct ChoiceButtonStyle: ButtonStyle/)).not.toMatch(shortcut);
  });

  it("ticks only the chosen one of a row of choices", () => {
    const style = body(swift("Ledger.swift"), /struct ChoiceButtonStyle: ButtonStyle/);
    const from = style.indexOf("Image(systemName: \"checkmark\")");
    const to = style.indexOf("configuration.label");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    // The tick is what marks the choice without colour. One opacity is set
    // between the tick image and the label: 1 on the chosen one, 0 on the rest.
    const tick = style.slice(from, to);
    const shown = tick.indexOf(".opacity(selected ? 1 : 0)");
    expect(shown).toBeGreaterThan(-1);
    expect(count(tick, ".opacity(")).toBe(1);
    // The opacity is the tick image's own. Between the image and it there is
    // only a chain of modifiers, so it isn't set on something laid over or
    // behind the tick while the tick itself shows on every choice.
    expect(withoutBrackets(tick.slice("Image(systemName: \"checkmark\")".length, shown))).toMatch(/^(\s*\.\w+)*\s*$/);
  });
});
