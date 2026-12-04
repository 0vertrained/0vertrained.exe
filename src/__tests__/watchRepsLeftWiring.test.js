// @vitest-environment node
// src/__tests__/watchRepsLeftWiring.test.js
// The Watch's reps-left rules are plain Swift, run on the Mac by
// ios/Tests/WatchGymTests.swift (npm run test:watch-workouts). The lines that
// call those rules sit in SwiftUI views, the session store and the workout
// mirror, which no fixture can compile. These tests read those lines as text,
// the way privacyManifests.test.js reads native call order, so a change to
// one of them fails here and gets looked at. They show the wiring still reads
// as it was reviewed, not that anything works on a Watch.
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
    // Unit conversion still follows, and what was converted is what's sent.
    const shown = snapshot.indexOf("values = plan.liftingUnit.displayedValues(values)");
    expect(shown).toBeGreaterThan(taken);
    expect(snapshot.indexOf("fields: fields, values: values,")).toBeGreaterThan(shown);
    // The crown's edits are merged in between, and they are cut down to the
    // fields too, so a tapped choice doesn't ride along with them.
    const draft = body(mirror, /func updateDraft\(for key: ExerciseKey, index: Int, edits: \[String: Double\]\)/);
    expect(draft).toContain("let visible = edits.filter { edit in state.fields.contains { $0.prop == edit.key } }");
    expect(draft).toContain("draft = WristDraft(cursor: state.cursor, revision: UUID().uuidString, values: visible)");
  });

  it("queues and sends a logged set with the numbers the card passed in, while the Watch's copy keeps its reps left", () => {
    const logged = body(swift("SessionStore.swift"), /func logSet\(_ key: ExerciseKey, setIndex: Int, values: \[String: Double\]\) -> String\?/);
    // The Watch's own copy of the set keeps the reps left it carries when
    // the card sends none, as the phone's does (replaceValues, in the fixture).
    expect(logged).toContain("exercise.sets[setIndex].replaceValues(values)");
    // That kept value must stay here. The set waiting for the phone and the
    // event the phone gets are built from what was passed in, so reps left
    // goes only when the athlete tapped a choice.
    expect(logged).toMatch(/journal\.pending\.append\(PendingSet\([^()]*\bvalues: values,[^()]*\)\)/);
    expect(logged).toMatch(/let event = SetEvent\([^()]*\bvalues: values,[^()]*\)/);
    // And nothing in the function reads a set's values back or assigns them
    // whole, which is how a kept value would get out or be lost.
    expect(logged).not.toContain(".values");
  });

  it("keeps a set's reps left when the iPhone live view changes its target numbers", () => {
    const target = body(swift("SessionStore.swift"), /func setNextMirrorTarget\(_ key: ExerciseKey, index: Int, values: \[String: Double\]\) -> Bool/);
    // The live view sends the fields only, so plain assignment here would
    // erase a reps left the phone still holds for the set.
    expect(target).toContain("exercise.sets[index].replaceValues(values)");
    expect(target).not.toContain(".values");
  });
});
