import Foundation

// The ledger stores opaque cardio specs; this lift-only fixture runs without
// WorkoutKit on the same Linux CI runner as the phone bridge tests.
struct RunSpec: Codable, Equatable {}

@main
struct WatchJournalTests {
    static func main() throws {
        let start = Date(timeIntervalSince1970: 1_700_000_000)
        let first = "2026-11-27", next = "2026-11-28"
        let key = ExerciseKey(session: "main", name: "Bench Press")
        let move = PlanExercise(name: key.name, display: key.name, restSeconds: 120,
                                fields: [], sets: [PlanSet(done: false, values: ["reps": 8])])
        let plan = WatchPlan(v: 1, date: first, sessions: [PlanSession(id: key.session, title: "Lift", exercises: [move])])
        let tomorrow = WatchPlan(v: 1, date: next, sessions: [])
        let week = WatchWeek(days: [plan, tomorrow])
        var journal = LiftJournal()
        journal.begin(plan, at: start)
        let workoutID = journal.active!.id
        journal.begin(tomorrow, at: start.addingTimeInterval(120))
        precondition(journal.active?.id == workoutID)
        journal.rest = LiftJournal.Rest(endsAt: start.addingTimeInterval(120), seconds: 120, next: "Set 2")
        journal.active!.plan.mutateExercise(key) { $0.sets[0].done = true }
        journal.pending = [PendingSet(id: "set-A", date: first, session: key.session, exercise: key.name,
                                      setIndex: 0, values: ["reps": 8], loggedAt: start)]
        let original = #"{"id":"set-A","type":"set"}"#
        let undo = #"{"id":"undo-A","type":"undo","targetID":"set-A"}"#
        journal.outbox = [original, undo]

        let disk = try JSONEncoder().encode(journal)
        var restored = try JSONDecoder().decode(LiftJournal.self, from: disk)
        restored.receive(week, calendarDay: next)
        precondition(restored.day(next, week: week)?.date == first)
        precondition(restored.day(next, week: week)?.exercise(key)?.sets.first?.done == true)
        precondition(restored.rest?.endsAt == start.addingTimeInterval(120))
        precondition(restored.pendingSet(on: next, key: key, index: 0) == nil)
        precondition(restored.pendingSet(on: first, key: key, index: 0)?.id == "set-A")

        var phone = WatchInbox()
        precondition(phone.receive(restored.outbox + [original]).isEmpty)
        precondition(phone.events == [original, undo])
        phone.confirm(["set-A", "undo-A"])
        let savedPhone = try JSONEncoder().encode(phone)
        var reopened = try JSONDecoder().decode(WatchInbox.self, from: savedPhone)
        let recoveredReceipts = reopened.receive(restored.outbox)
        precondition(reopened.events.isEmpty && recoveredReceipts == ["set-A", "undo-A"])
        restored.acknowledge(Set(recoveredReceipts))
        precondition(restored.outbox.isEmpty && restored.pending.isEmpty)
        restored.close(at: start.addingTimeInterval(600))
        precondition(restored.lastFinish?.id == workoutID && restored.rest == nil)
        precondition(restored.day(next, week: week)?.date == next)
        var lift = LiftJournal.Session(id: "lift-A", startedAt: start, plan: plan)
        lift.plan.owner = "A"
        lift.healthStartedAt = start.addingTimeInterval(600)
        precondition(lift.matchesHealth(start: lift.healthStartedAt, owner: "A", taggedOwner: "A", workoutID: "lift-A"))
        precondition(!lift.matchesHealth(start: lift.healthStartedAt, owner: "B", taggedOwner: "A", workoutID: "lift-A"))
        precondition(!lift.matchesHealth(start: lift.healthStartedAt, owner: "A", taggedOwner: "A", workoutID: "lift-B"))
        precondition(!lift.matchesHealth(start: start, owner: "A", taggedOwner: nil, workoutID: nil))
        precondition(lift.matchesHealth(start: lift.healthStartedAt, owner: "A", taggedOwner: nil, workoutID: nil))

        let course = RehearsalCourse(id: "trail", name: "Trail", date: first,
            points: [.init(lat: 1, lon: 1), .init(lat: 1, lon: 1.1)],
            checkpoints: [.init(id: "water", name: "Water", kind: "water", pointIndex: 1, meters: 100)],
            distanceMeters: 100)
        var race = RehearsalAttempt(owner: "A", course: course, start: start)
        race.mark(taken: true, at: start.addingTimeInterval(20))
        var raceJournal = LiftJournal()
        raceJournal.rehearsal = race
        raceJournal = try JSONDecoder().decode(LiftJournal.self, from: JSONEncoder().encode(raceJournal))
        raceJournal.receive(week, calendarDay: next)
        precondition(raceJournal.rehearsal?.atStop == true && raceJournal.rehearsal?.course.date == first)
        precondition(!raceJournal.finishRehearsal(owner: "B", at: start.addingTimeInterval(25)))
        precondition(raceJournal.finishRehearsal(owner: "A", at: start.addingTimeInterval(30)))
        precondition(!raceJournal.finishRehearsal(owner: "A", at: start.addingTimeInterval(31)))
        var racePhone = WatchInbox()
        precondition(racePhone.receive(raceJournal.outbox).isEmpty && racePhone.events.count == 1)
        precondition(WatchInbox.owner(racePhone.events[0]) == "A" && WatchInbox.id(racePhone.events[0]) == race.id)
        racePhone.confirm([race.id])
        let receipts = racePhone.receive(raceJournal.outbox)
        raceJournal.acknowledge(Set(receipts))
        precondition(raceJournal.rehearsal == nil && raceJournal.outbox.isEmpty)
        try checkFreeLifting(plan: plan, rest: tomorrow, start: start, previous: restored)
        print("Watch offline rollover, restore, free-lifting snapshots, undo and receipt fixtures passed")
    }
    static func checkFreeLifting(plan: WatchPlan, rest: WatchPlan, start: Date, previous: LiftJournal) throws {
        var journal = previous
        let finishedPlanID = journal.lastFinish?.id
        journal.begin(rest, at: start)
        let id = journal.active!.id
        let owner = UUID().uuidString
        journal.active!.plan.owner = owner
        let candidate = FreeLiftMotionCandidate(reps: 8, durationSeconds: 20, rhythm: 0.9,
            signature: .init(arc: 0.4, rotation: 0.5, verticalShare: 0.3, period: 2.5, orientation: 0.5))
        journal.active!.free = FreeLiftSession(templateID: "upper", pending: candidate)
        journal = try JSONDecoder().decode(LiftJournal.self, from: JSONEncoder().encode(journal))
        precondition(journal.active?.free?.pending == candidate && journal.outbox.isEmpty)
        var free = journal.active!.free!
        let at = "2026-11-28T12:10:00.000Z"
        let set = FreeLiftSet(id: candidate.id.uuidString, movementID: "bench-press", values: ["weight": 135, "reps": 7], at: at)
        precondition(!free.confirm(set, mode: "loaded_reps", candidateID: UUID()))
        precondition(free.confirm(set, mode: "loaded_reps", candidateID: candidate.id))
        precondition(!free.confirm(set, mode: "loaded_reps", candidateID: nil))
        precondition(free.pending == nil && free.revision == 1)
        journal.active?.free = free
        var hints = plan
        hints.freeLiftLastValues = [set.movementID: ["weight": 115, "reps": 5]]
        hints.freeLiftLastAt = [set.movementID: "2026-11-27T12:00:00.000Z"]
        precondition(journal.lastFreeValues(set.movementID, hints: hints) == set.values)
        func snapshot(_ free: FreeLiftSession, finished: Bool = false) -> FreeLiftSnapshot {
            FreeLiftSnapshot(id: UUID().uuidString, owner: owner, date: rest.date, workoutID: id,
                revision: free.revision + (finished ? 1 : 0), startedAt: at, at: at, finished: finished, title: "Free lifting",
                templateID: free.templateID, sets: free.sets, endedAt: finished ? at : nil)
        }
        let first = snapshot(free)
        journal.queueFree(first, inFlight: [])
        precondition(!free.undo(id: UUID().uuidString) && free.undo(id: set.id))
        journal.active?.free = free
        journal.markFreeUndone(set)
        precondition(journal.lastFreeValues(set.movementID, hints: hints)["weight"] == 115)
        hints.freeLiftLastAt = [set.movementID: at]
        hints.freeLiftLastValues = [set.movementID: set.values]
        precondition(journal.lastFreeValues(set.movementID, hints: hints).isEmpty)
        journal.queueFree(snapshot(free), inFlight: [first.id])
        let terminal = snapshot(free, finished: true)
        journal.queueFree(terminal, inFlight: [first.id])
        journal.close(at: start.addingTimeInterval(300))
        precondition(journal.lastFinish?.id == finishedPlanID && journal.freeLastSets?.isEmpty != false)
        journal.acknowledge([first.id])
        let event = try JSONSerialization.jsonObject(with: Data(journal.outbox[0].utf8)) as! [String: Any]
        precondition(journal.outbox.count == 1 && event["id"] as? String == terminal.id)
        precondition(event["finished"] as? Bool == true && event["endedAt"] as? String == at &&
                     event["revision"] as? Int == 3 && (event["sets"] as? [[String: Any]])?.isEmpty == true)
        precondition(event["pending"] == nil && event["offlinePlan"] == nil)
        journal.acknowledge([terminal.id])
        precondition(journal.outbox.isEmpty)

        journal.begin(rest, at: start)
        journal.active?.free = FreeLiftSession(sets: [set], revision: 1)
        journal.close(at: start.addingTimeInterval(400))
        precondition(journal.lastFreeValues(set.movementID, hints: nil) == set.values)
        precondition(journal.day(rest.date, week: WatchWeek(days: [plan, rest]))?.date == rest.date)
        precondition(!FreeLiftSession.valid(["reps": 8], mode: "loaded_reps"))
        precondition(!FreeLiftSession.valid(["reps": 8.5], mode: "bodyweight_reps"))
        precondition(FreeLiftSession.valid(["reps": 8, "assistance": 0], mode: "assisted_reps"))
        precondition(!FreeLiftSession.valid(["reps": 8], mode: "assisted_reps"))
        precondition(FreeLiftSession.valid(["duration": 30], mode: "timed_hold"))
        precondition(FreeLiftSession.valid(["distance": 12.5, "weight": 40], mode: "carry"))
        precondition(!FreeLiftSession.valid(["distance": .infinity], mode: "carry"))
        precondition(!FreeLiftSession.valid(["duration": 10, "reps": 3], mode: "timed_hold"))
    }

}
