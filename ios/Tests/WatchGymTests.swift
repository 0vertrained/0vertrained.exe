import Foundation

// Host fixtures exercise the actual Watch gym operations without requiring
// WCSession, HealthKit, or a paired device.
struct RunSpec: Codable, Equatable {}
final class SessionStore {
    var athleteOwner: String? { today?.owner }
    var today: WatchPlan?
    var sent = [[String: Any]]()
    var isResting = false
    var canSave = true
    var activeLift: Bool? = true
    init(_ plan: WatchPlan) { today = plan }
    func sets(for key: ExerciseKey) -> [PlanSet] { today?.exercise(key)?.sets ?? [] }
    func nextOpenSet(for key: ExerciseKey) -> PlanSet? { sets(for: key).first { !$0.done } }
    func endRest() { isResting = false }
    @discardableResult
    func commitGymEdit<Event: Encodable>(_ event: Event, undoing id: String? = nil, _ edit: (inout WatchPlan) -> Void) -> Bool {
        guard canSave else { return false }
        edit(&today!)
        let data = try! JSONEncoder().encode(event)
        sent.append(try! JSONSerialization.jsonObject(with: data) as! [String: Any])
        return true
    }
}

@main
struct WatchGymTests {
    static func metricLoads() throws {
        let metric = LiftingUnit.kg
        let field = PlanField(prop: "assistance", label: "Assistance in pounds", unit: "lb assist", step: 5, max: 300, required: false)
        precondition(metric.field(field).unit == "kg assist" && metric.field(field).step == 2.5)
        precondition(metric.display(metric.pounds(100)) == 100 && metric.pounds(100) == 220.462262)
        precondition(metric.displayedValues(["weight": 100, "reps": 8]) == ["weight": 45.36, "reps": 8])
        let mirror = metric.storedValues(["weight": 45.36, "assistance": 20, "reps": 7], preserving: ["weight": 100, "assistance": 50, "reps": 8])
        precondition(mirror == ["weight": 100, "assistance": metric.pounds(20), "reps": 7])
        // It returns only the keys it was given. The numbers it is asked to
        // preserve can carry a reps left, which a set logged from the iPhone
        // live view must not pick up.
        precondition(metric.storedValues(["reps": 8], preserving: ["reps": 7, "rir": 2]) == ["reps": 8])
        // The iPhone live view is sent the numbers of the lift's own fields in
        // the athlete's unit, and not the reps left the set keeps beside them.
        let load = PlanField(prop: "weight", label: "Weight in pounds", unit: "lb", step: 5, max: 1500, required: true)
        let count = PlanField(prop: "reps", label: "Reps", unit: "reps", step: 1, max: 100, required: true)
        let press = PlanExercise(name: "Press", display: "Press", targetRir: "2", restSeconds: 90, fields: [load, count], sets: [])
        precondition(press.fieldValues(["weight": 100, "reps": 8, "rir": 3]) == ["weight": 100, "reps": 8])
        precondition(metric.displayedValues(press.fieldValues(["weight": 100, "reps": 8, "rir": 3])) == ["weight": 45.36, "reps": 8])
        precondition(press.fieldValues(["reps": 8, "rir": 0]) == ["reps": 8] && press.fieldValues(["rir": 1]).isEmpty)
        let assisted = PlanExercise(name: "Dip", display: "Dip", restSeconds: 90, fields: [field, count], sets: [])
        precondition(assisted.fieldValues(["assistance": 50, "reps": 8, "weight": 100, "rir": 2]) == ["assistance": 50, "reps": 8])
        // Zero is a number the athlete set, such as no assistance; dropped, the iPhone view would show the field blank.
        precondition(assisted.fieldValues(["assistance": 0, "reps": 8, "rir": 0]) == ["assistance": 0, "reps": 8])
        let rules = BarbellRules(bar: 20, plates: [20, 15, 10, 5, 2.5, 1.25], rampMinimum: 40, increment: 2.5, emptyReps: 10, steps: [.init(fraction: 0.55, reps: 5)])
        let key = ExerciseKey(session: "am", name: "Bench")
        let lift = PlanExercise(name: "Bench", display: "Bench", restSeconds: 90, fields: [], sets: [], barbell: true)
        let plan = WatchPlan(v: 1, date: "2026-11-26", sessions: [.init(id: "am", title: "Upper", exercises: [lift])],
                             weightUnit: "kg", metricBarbellRules: rules)
        let store = SessionStore(try JSONDecoder().decode(WatchPlan.self, from: JSONEncoder().encode(plan)))
        precondition(store.today?.loadingRules?.perSide(for: 100, unit: metric) == "2 × 20 / side")
        store.toggleWarmup(key, workingWeight: 100, index: 1)
        precondition(store.today?.exercise(key)?.warmupSets?.first?.weight == metric.pounds(55))
        precondition(store.sent.first?["workingWeight"] as? Double == metric.pounds(100))
        precondition(store.sent.first?["weightUnit"] as? String == "kg")
        store.toggleWarmup(key, workingWeight: 100, index: 1)
        precondition(store.today?.exercise(key)?.warmupSets?.first?.done == false)
    }
    static func repsLeft() {
        // Nothing is lit until the set has an answer, and any of the five
        // choices is one.
        let fresh = RepsLeft(stored: nil)
        precondition(fresh.selected == nil && fresh.spokenValue(target: "2") == "Unrecorded, target 2")
        precondition(RepsLeft.choices.allSatisfy { fresh.answer($0) == $0 } && fresh.answer(7) == nil && fresh.answer(-1) == nil)
        let answered = RepsLeft(stored: 2)
        precondition(answered.selected == 2 && answered.spokenValue(target: "2") == "2")
        // Another choice replaces the answer; the lit one changes nothing.
        precondition(answered.answer(0) == 0 && answered.answer(2) == nil)
        precondition(RepsLeft(stored: 4).spokenValue(target: "2") == "4 or more")
        precondition(RepsLeft.choices.map(RepsLeft.label) == ["0", "1", "2", "3", "4+"])
        precondition(RepsLeft.choices.map(RepsLeft.spokenLabel) ==
            ["0 reps left", "1 rep left", "2 reps left", "3 reps left", "4 or more reps left"])

        // A stored 7 lights 4+ and is left alone: answering it with 4+ would
        // only rewrite it as 4.
        let stored = RepsLeft(stored: 7)
        precondition(stored.selected == 4 && stored.spokenValue(target: "2") == "7")
        precondition(stored.answer(4) == nil && stored.answer(3) == 3)
        // 0 reps left is a set taken to failure, which the phone holds like
        // any other value. A stored 0 lights choice 0.
        let failure = RepsLeft(stored: 0)
        precondition(failure.selected == 0 && failure.spokenValue(target: "2") == "0" && failure.answer(0) == nil)
        // A number too large to count is no reps left at all, and must not
        // stop the app when it's read.
        for unusable in [-1, Double.nan, Double.infinity, -Double.infinity, 1e19, 1e300, Double.greatestFiniteMagnitude] {
            precondition(RepsLeft(stored: unusable) == RepsLeft(stored: nil))
        }
        // A fraction, as an older phone build could send, lights the choice
        // below it: 2.5 reps left is 2 whole ones, not 3.
        precondition(RepsLeft(stored: 2.5).stored == 2 && RepsLeft(stored: 2.5).selected == 2)
        precondition(RepsLeft(stored: 0.5).selected == 0 && RepsLeft(stored: 3.9).selected == 3)
        // A fraction of 4 or more, which the phone sends as it is, counts as
        // its whole part and lights 4+ as it does on the phone.
        let above = RepsLeft(stored: 4.5)
        precondition(above.selected == 4 && above.spokenValue(target: "2") == "4 or more" && above.answer(4) == nil && above.answer(2) == 2)

        // A set's own reps left stays with it through new numbers and an undo,
        // as it does on the phone, so the reopened set lights the same choice.
        var set = PlanSet(done: false, values: ["weight": 100, "reps": 8, "rir": 3])
        set.replaceValues(["weight": 105, "reps": 8])
        precondition(set.values == ["weight": 105, "reps": 8, "rir": 3])
        set.replaceValues(["weight": 105, "reps": 7, "rir": 1])
        precondition(set.values["rir"] == 1)
        var plain = PlanSet(done: false, values: ["weight": 100, "reps": 8])
        plain.replaceValues(["weight": 105, "reps": 8])
        precondition(plain.values == ["weight": 105, "reps": 8])
        // A reps left of 0 is kept through new numbers like any other.
        var failed = PlanSet(done: false, values: ["weight": 100, "reps": 8, "rir": 0])
        failed.replaceValues(["weight": 105, "reps": 8])
        precondition(failed.values == ["weight": 105, "reps": 8, "rir": 0])
        let logged = PlanSet(done: true, values: ["weight": 100, "reps": 8, "rir": 1], watchEventID: "effort", completedAt: "2026-11-27T00:00:00Z")
        let later = PlanSet(done: false, values: ["weight": 100, "reps": 8])
        let lift = PlanExercise(name: "Press", display: "Press", targetRir: "2", restSeconds: 90, fields: [], sets: [logged, later])
        let key = ExerciseKey(session: "main", name: "Press")
        let store = SessionStore(WatchPlan(v: 1, date: "2026-11-26", sessions: [.init(id: "main", title: "Upper", exercises: [lift])]))
        // Each set lights its own value, and one that isn't there lights none.
        precondition(lift.repsLeft(at: 0).selected == 1 && lift.repsLeft(at: 1).selected == nil && lift.repsLeft(at: 2).selected == nil)
        // A set that holds 0 lights choice 0, not a blank.
        let toFailure = PlanExercise(name: "Row", display: "Row", targetRir: "2", restSeconds: 90, fields: [], sets: [failed, later])
        precondition(toFailure.repsLeft(at: 0).selected == 0 && toFailure.repsLeft(at: 1).selected == nil)
        precondition(store.undoLastWatchSet() == key && store.sent.last?["type"] as? String == "undo")
        let reopened = store.today!.exercise(key)!
        precondition(!reopened.sets[0].done && reopened.repsLeft(at: 0).selected == 1)
        precondition(reopened.repsLeft(at: 1).selected == nil)

        // The phone drops a lift's sets when it's swapped, so swapping away
        // and back doesn't light a reps left that only the Watch still has.
        let other = PlanVariation(name: "Dumbbell Press", fields: [], sets: [later, later])
        store.today?.mutateExercise(key) { $0.swaps = [other] }
        store.swapExercise(key, to: other.name)
        precondition(store.today?.exercise(key)?.display == other.name)
        store.swapExercise(key, to: lift.name)
        precondition(store.today?.exercise(key)?.display == lift.name && store.sets(for: key) == [later, later])
    }
    /// The question that follows a logged set, and what its answer sends.
    static func repsLeftAsked() {
        let press = ExerciseKey(session: "main", name: "Press"), row = ExerciseKey(session: "main", name: "Row")
        let curl = ExerciseKey(session: "main", name: "Curl")
        func set(_ id: String?, _ at: String = "2026-11-27T00:00:00Z", rir: Double? = nil) -> PlanSet {
            var values = ["weight": 100.0, "reps": 8]
            values["rir"] = rir
            return PlanSet(done: true, values: values, watchEventID: id, completedAt: at)
        }
        let open = PlanSet(done: false, values: ["weight": 100, "reps": 8])
        func lift(_ name: String, target: String? = "2", _ sets: [PlanSet], paired: Bool = false) -> PlanExercise {
            PlanExercise(name: name, display: name, targetRir: target, restSeconds: 90, fields: [], sets: sets, pairNext: paired)
        }
        func plan(_ exercises: [PlanExercise]) -> SessionStore {
            SessionStore(WatchPlan(v: 1, date: "2026-11-26", sessions: [.init(id: "main", title: "Upper", exercises: exercises)]))
        }
        // Nothing to ask about before a set is logged here, after one the
        // phone logged, or for a lift with no target.
        precondition(plan([lift("Press", [open])]).repsLeftQuestion == nil)
        precondition(plan([lift("Press", [set(nil), open])]).repsLeftQuestion == nil)
        precondition(plan([lift("Press", target: nil, [set("a"), open])]).repsLeftQuestion == nil)

        // The answer goes on the set just logged, names the write it belongs
        // to, and leaves the rest running.
        let store = plan([lift("Press", [set("a", "2026-11-27T00:00:00Z", rir: 2), set("b", "2026-11-27T00:03:00Z"), open]), lift("Curl", [open])])
        store.isResting = true
        let asked = store.repsLeftQuestion!
        precondition(asked.key == press && asked.slot == 1 && asked.id == "b")
        precondition(store.answerRepsLeft(3, for: asked) && store.isResting)
        let sent = store.sent.last!
        precondition(sent["type"] as? String == "reserve" && sent["exercise"] as? String == "Press" && sent["session"] as? String == "main")
        precondition(sent["setIndex"] as? Int == 1 && sent["targetID"] as? String == "b" && sent["repsLeft"] as? Int == 3)
        precondition(store.today!.exercise(press)!.sets.map { $0.values["rir"] } == [2, 3, nil])
        precondition(store.today!.exercise(press)!.sets[1].done && store.today!.exercise(press)!.sets[1].watchEventID == "b")
        // It stays up with its answer lit, so a wrong tap can be put right.
        // The lit choice sends nothing.
        precondition(store.repsLeftQuestion?.id == "b" && !store.answerRepsLeft(3, for: asked) && store.sent.count == 1)
        precondition(store.answerRepsLeft(0, for: asked) && store.today!.exercise(press)!.sets[1].values["rir"] == 0 && store.sent.count == 2)
        // An answer can't land on a set that was undone, or that another
        // write replaced, and one that can't be saved changes nothing.
        store.canSave = false
        precondition(!store.answerRepsLeft(1, for: asked) && store.today!.exercise(press)!.sets[1].values["rir"] == 0)
        store.canSave = true
        precondition(store.undoLastWatchSet() == press && !store.answerRepsLeft(1, for: asked))
        precondition(!store.answerRepsLeft(1, for: (press, 1, "other")) && !store.answerRepsLeft(1, for: (press, 9, "b")))
        precondition(!store.answerRepsLeft(1, for: (ExerciseKey(session: "main", name: "Gone"), 0, "a")))

        // A superset rests once, after its second half, so both are asked, in
        // the order they were done.
        let pair = plan([lift("Press", [set("a1", "2026-11-27T00:00:00Z"), open], paired: true), lift("Row", [set("a2", "2026-11-27T00:01:00Z"), open]), lift("Curl", [open])])
        precondition(pair.repsLeftQuestion?.id == "a1")
        precondition(pair.answerRepsLeft(1, for: pair.repsLeftQuestion!) && pair.repsLeftQuestion?.id == "a2")
        precondition(pair.answerRepsLeft(2, for: pair.repsLeftQuestion!) && pair.repsLeftQuestion?.id == "a2")
        precondition(pair.today!.restTogether(press, row) && pair.today!.restTogether(curl, curl) && !pair.today!.restTogether(press, curl))
        // The half with no target isn't asked about, and a first half logged
        // on the phone isn't the Watch's to ask about.
        let half = plan([lift("Press", target: nil, [set("a1"), open], paired: true), lift("Row", [set("a2", "2026-11-27T00:01:00Z"), open])])
        precondition(half.repsLeftQuestion?.id == "a2")
        let mixed = plan([lift("Press", [set(nil), open], paired: true), lift("Row", [set("a2", "2026-11-27T00:01:00Z"), open])])
        precondition(mixed.repsLeftQuestion?.id == "a2")
    }
    static func main() throws {
        try metricLoads()
        repsLeft()
        repsLeftAsked()
        var gate = WristActionGate()
        let stale = gate.arm("set-1"), valid = gate.arm("set-2")
        precondition(gate.consume(stale, uptime: 1) == nil)
        precondition(gate.consume(valid, uptime: 4) == "set-2")
        precondition(gate.consume(valid, uptime: 8) == nil)
        let next = gate.arm("checkpoint")
        precondition(gate.consume(next, uptime: 4.5) == nil)
        precondition(gate.consume(next, uptime: 6) == "checkpoint")
        let beforeTempoSheet = gate.arm("lift:set-3")
        gate.disarm("lift:set-3")
        let afterReview = gate.arm("lift:set-3")
        precondition(beforeTempoSheet != afterReview && gate.consume(beforeTempoSheet, uptime: 8) == nil)
        precondition(gate.consume(afterReview, uptime: 8) == "lift:set-3")
        let slots = ["lift:am", "cardio:run", "rehearsal:race"]
        precondition(WristActionSelection.next(order: slots, eligible: slots, finished: ["lift:am"], kind: nil) == slots[1])
        precondition(WristActionSelection.next(order: [], eligible: slots, finished: [], kind: nil) == nil)
        precondition(WristActionSelection.next(order: nil, eligible: slots, finished: [], kind: "rehearsal") == slots[2])
        do {
            let names = ["Done", "A1", "A2", "Free", "Skipped", "Later"]
            let movements = names.map { name in PlanExercise(name: name, display: name, skipped: name == "Skipped", restSeconds: 90,
                fields: [], sets: [PlanSet(done: name == "Done", values: [:])], pairNext: name == "A1") }
            let s = SessionStore(WatchPlan(v: 1, owner: "athlete", date: "today", sessions: [.init(id: "main", title: "Training", exercises: movements)]))
            s.activeLift = nil
            s.moveExerciseBlock("Free", before: "A1", in: "main", stretch: ["A1", "Free"])
            precondition(s.sent.isEmpty)
            s.activeLift = true
            s.moveExerciseBlock("Free", before: "A1", in: "main", stretch: ["A1", "Free"])
            let restored = try JSONDecoder().decode(WatchPlan.self, from: JSONEncoder().encode(s.today))
            precondition(restored.sessions[0].exercises.map(\.name) == ["Done", "Free", "A1", "A2", "Skipped", "Later"])
            precondition(s.sent[0]["type"] as? String == "reorder" && restored.sessions[0].exercises[0].sets[0].done)
            s.moveExerciseBlock("Free", before: "Later", in: "main", stretch: ["Free", "A1"])
            s.moveExerciseBlock("A1", before: "Free", in: "main", stretch: ["A1", "Free"])
            precondition(s.sent.count == 1)
        }
        let open = PlanSet(done: false, values: ["weight": 185, "reps": 8])
        let choice = PlanVariation(name: "Dumbbell Bench Press", fields: [],
                                   sets: [PlanSet(done: false, values: ["weight": 50, "reps": 8]), open])
        let first = PlanExercise(name: "Bench", display: "Bench", restSeconds: 120, fields: [],
                                 sets: [open, open], swaps: [choice])
        let row = PlanExercise(name: "Row", display: "Row", restSeconds: 90, fields: [], sets: [open, open])
        let curl = PlanExercise(name: "Curl", display: "Curl", restSeconds: 90, fields: [], sets: [open])
        let a = ExerciseKey(session: "main", name: first.name)
        let b = ExerciseKey(session: "main", name: row.name)
        let store = SessionStore(WatchPlan(v: 1, date: "2026-11-26",
            sessions: [PlanSession(id: "main", title: "Upper", exercises: [first, row, curl])]))
        let rules = BarbellRules(bar: 45, plates: [45, 35, 25, 10, 5, 2.5], rampMinimum: 95,
                                 increment: 5, emptyReps: 10, steps: [.init(fraction: 0.55, reps: 5),
                                 .init(fraction: 0.70, reps: 3), .init(fraction: 0.85, reps: 2)])
        store.today?.barbellRules = rules
        store.today?.mutateExercise(a) { $0.barbell = true }
        precondition(rules.perSide(for: 225) == "2 × 45 / side")
        precondition(rules.perSide(for: 46)?.contains("0.5 lb short per side") == true)
        precondition(rules.perSide(for: 35) == nil && rules.ramp(to: 85).isEmpty)
        precondition(rules.ramp(to: 225).map(\.weight) == [45, 125, 160, 190])
        store.toggleWarmup(a, workingWeight: 225, index: 1)
        store.toggleWarmup(a, workingWeight: 185, index: 1)
        precondition(store.sets(for: a) == [open, open] && !store.isResting)
        precondition(store.sent.last?["type"] as? String == "warmup")
        precondition(store.sent.last?["workingWeight"] as? Double == 185)
        let persisted = try JSONDecoder().decode(WatchPlan.self, from: JSONEncoder().encode(store.today!))
        precondition(persisted.exercise(a)?.warmupSets?.map(\.weight) == [125, 100])
        store.toggleWarmup(a, workingWeight: 185, index: 1)
        precondition(store.today?.exercise(a)?.warmupSets?.last?.done == false)
        store.swapExercise(a, to: choice.name)
        precondition(store.today?.exercise(a)?.display == choice.name && store.sets(for: a)[0].values["weight"] == 50)
        precondition(store.today?.exercise(a)?.barbell != true && store.today?.exercise(a)?.warmupSets == nil)
        store.swapExercise(a, to: first.name)
        precondition(store.today?.exercise(a)?.display == first.name && store.sets(for: a)[0].values["weight"] == 185)
        store.pairExercise(a, enabled: true)
        precondition(store.supersetTransition(after: a)?.next == b && store.supersetTransition(after: a)?.rest == false)
        precondition(store.supersetTransition(after: b)?.next == a && store.supersetTransition(after: b)?.rest == true)
        store.pairExercise(b, enabled: true)
        precondition(store.today?.exercise(b)?.pairNext != true)
        store.today?.mutateExercise(a) { exercise in
            exercise.sets[0] = PlanSet(done: true, values: ["weight": 180, "reps": 8], watchEventID: "first", completedAt: "2026-11-27T00:00:00Z")
        }
        store.swapExercise(a, to: choice.name)
        precondition(store.today?.exercise(a)?.display == first.name)
        store.today?.mutateExercise(b) { exercise in
            exercise.sets[0] = PlanSet(done: true, values: [:], watchEventID: "second", completedAt: "2026-11-27T00:01:00Z")
            exercise.sets[1] = PlanSet(done: true, values: [:])
        }
        precondition(store.supersetTransition(after: a) == nil)
        let restored = SessionStore(try JSONDecoder().decode(WatchPlan.self, from: JSONEncoder().encode(store.today!)))
        restored.isResting = true
        precondition(restored.undoLastWatchSet() == b)
        precondition(!restored.sets(for: b)[0].done && restored.sets(for: b)[1].done && !restored.isResting)
        precondition(restored.sent.last?["targetID"] as? String == "second")
        precondition(restored.lastWatchSet?.id == "first")
        let owner = "undo-fixture-" + UUID().uuidString
        restored.today?.owner = owner
        restored.today?.mutateExercise(a) { $0.display = choice.name }
        let calibration = RepCalibrationStore(defaults: .standard)
        let id = RepMotionExercise.dumbbellBenchPress.rawValue
        defer { calibration.reset(owner: owner, exerciseID: id) }
        var profile = RepCalibrationProfile()
        let review = RepMotionEvidence(exercise: .dumbbellBenchPress, counts: [8,8,8,8,7], detected: 8, uninterrupted: true)
        precondition(profile.review(review, confirmed: 8, setID: "first"))
        calibration.save(profile, owner: owner, exerciseID: id)
        restored.canSave = false
        precondition(restored.undoLastWatchSet() == nil)
        precondition(calibration.profile(owner: owner, exerciseID: id).reviewCount() == 1)
        restored.canSave = true
        precondition(restored.undoLastWatchSet() == a)
        precondition(calibration.profile(owner: owner, exerciseID: id).reviewCount() == 0)
        print("Watch gym fixtures passed")
    }
}
