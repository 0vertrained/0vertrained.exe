import Foundation

/// The plan and edits for one workout are committed with its outgoing events.
struct LiftJournal: Codable {
    struct Session: Codable {
        var id: String
        var startedAt: Date
        var plan: WatchPlan
        var exercise: ExerciseKey?
        var mirrorRevision: String?
        var healthStartedAt: Date?
        var free: FreeLiftSession?
        var repeatedWorkout: FreeLiftWorkout?
        var actionSection: String?

        func matchesHealth(start: Date?, owner: String?, taggedOwner: String?, workoutID: String?) -> Bool {
            guard plan.owner == nil || plan.owner == owner, taggedOwner == nil || taggedOwner == owner else { return false }
            if let workoutID { return workoutID == id }
            guard let start else { return false }
            if let healthStartedAt { return abs(start.timeIntervalSince(healthStartedAt)) < 2 }
            // Earlier builds could start Health after the first offline set.
            if let taggedOwner, taggedOwner == owner, start >= startedAt { return true }
            return abs(start.timeIntervalSince(startedAt)) < 2
        }
    }
    struct Rest: Codable, Equatable {
        var endsAt: Date
        var seconds: Int
        var next: String?
    }

    // Keyed by local day so an offline second press after a morning workout
    // can choose the evening one. The journal is already per athlete.
    var completedActionSlots: [String: Set<String>]?
    mutating func finishActionSlot(_ slot: String, day: String) {
        var days = completedActionSlots ?? [:]
        days[day, default: []].insert(slot)
        for stale in days.keys.sorted().dropLast(8) { days.removeValue(forKey: stale) }
        completedActionSlots = days
    }
    var rehearsal: RehearsalAttempt?
    var active: Session?
    var lastFinish: Session?
    var finishedAt: Date?
    var rest: Rest?
    var pending: [PendingSet] = []
    var outbox: [String] = []
    var freeQueue: WristFreeLiftQueue?
    var lastFreeTemplateID: String?
    var lastUnstructuredWorkout: FreeLiftWorkout?
    var freeLastSets: [String: FreeLiftSet]?
    /// Phone plans may echo a set while the newer undo is still in flight.
    var freeUndoneDates: [String: [String]]?

    func lastFreeValues(_ id: String, hints: WatchPlan?) -> [String: Double] {
        if let current = active?.free?.sets.last(where: { $0.movementID == id }) { return current.values }
        let previous = freeLastSets?[id]
        if let remote = hints?.freeLiftLastValues?[id], let at = hints?.freeLiftLastAt?[id],
           freeUndoneDates?[id]?.contains(at) != true, previous == nil || at > (previous?.at ?? "") {
            return remote
        }
        return previous?.values ?? [:]
    }

    mutating func markFreeUndone(_ set: FreeLiftSet) {
        var dates = freeUndoneDates ?? [:]
        dates[set.movementID] = Array(((dates[set.movementID] ?? []) + [set.at]).suffix(FreeLiftSession.limit))
        freeUndoneDates = dates
    }

    mutating func begin(_ plan: WatchPlan, at now: Date) {
        guard active == nil else { return }
        active = Session(id: UUID().uuidString, startedAt: now, plan: plan)
    }

    func day(_ calendarDay: String, week: WatchWeek?) -> WatchPlan? {
        if let active { return active.plan }
        if let finished = lastFinish, finished.plan.date == calendarDay { return finished.plan }
        return week?.days.first { $0.date == calendarDay }
    }

    func pendingSet(on date: String, key: ExerciseKey, index: Int) -> PendingSet? {
        pending.last { $0.date == date && $0.session == key.session && $0.exercise == key.name && $0.setIndex == index }
    }

    mutating func close(at now: Date) {
        if let free = active?.free {
            if !free.sets.isEmpty {
                lastFreeTemplateID = free.templateID
                lastUnstructuredWorkout = free.templateID == nil ? Self.replayWorkout(free.sets) : nil
            }
            for set in free.sets {
                if freeLastSets == nil { freeLastSets = [:] }
                if let previous = freeLastSets?[set.movementID], previous.at > set.at { continue }
                freeLastSets?[set.movementID] = set
            }
        } else {
            if let active {
                for section in active.plan.sessions where section.id == active.actionSection ||
                    section.exercises.contains(where: { exercise in
                        exercise.sets.contains(where: { $0.done && $0.watchEventID != nil })
                    }) {
                    finishActionSlot("lift:" + section.id, day: active.plan.date)
                }
            }
            lastFinish = active
            finishedAt = now
        }
        active = nil
        rest = nil
    }

    private static func replayWorkout(_ sets: [FreeLiftSet]) -> FreeLiftWorkout {
        let grouped = Dictionary(grouping: sets, by: \.movementID)
        var seen = Set<String>()
        let steps = sets.compactMap { set -> FreeLiftWorkoutStep? in
            guard seen.insert(set.movementID).inserted, let same = grouped[set.movementID] else { return nil }
            let metric = [("reps", "reps"), ("distance", "m"), ("duration", "s")].first { set.values[$0.0] != nil }
            let target: String
            if let (field, unit) = metric {
                let values = same.compactMap { $0.values[field] }
                let low = values.min() ?? 0, high = values.max() ?? low
                let amount = low == high ? low.formatted() : low.formatted() + "–" + high.formatted()
                target = amount + " " + unit
            } else { target = "As last logged" }
            return FreeLiftWorkoutStep(movementID: set.movementID, sets: same.count, target: target)
        }
        return FreeLiftWorkout(id: "repeat-free-lift", name: "Free lifting", description: "Your last completed session.", steps: steps)
    }

    /// Each free-lifting message supersedes earlier snapshots of this workout.
    /// Preserve transfers currently awaiting a receipt, including their IDs.
    mutating func queueFree(_ snapshot: FreeLiftSnapshot, inFlight: Set<String>) {
        guard let data = try? JSONEncoder().encode(snapshot), let raw = String(data: data, encoding: .utf8) else { return }
        outbox.removeAll { event in
            guard let body = try? JSONSerialization.jsonObject(with: Data(event.utf8)) as? [String: Any],
                  body["type"] as? String == "freeLift", body["workoutID"] as? String == snapshot.workoutID,
                  let id = body["id"] as? String else { return false }
            return !inFlight.contains(id)
        }
        outbox.append(raw)
    }

    /// Persist the result and clear the pinned course together. A replay cannot
    /// publish somebody else's attempt or enqueue the same terminal event twice.
    mutating func finishRehearsal(owner: String?, at end: Date) -> Bool {
        guard let attempt = rehearsal, attempt.owner == owner,
              let data = try? JSONEncoder().encode(attempt.result(at: end)),
              let event = String(data: data, encoding: .utf8) else { return false }
        if !outbox.contains(where: { Self.eventID($0) == attempt.id }) { outbox.append(event) }
        finishActionSlot("rehearsal:" + attempt.course.id, day: attempt.course.date)
        rehearsal = nil
        return true
    }

    static func eventID(_ raw: String) -> String? {
        (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])?["id"] as? String
    }

    mutating func acknowledge(_ ids: Set<String>) {
        guard !ids.isEmpty else { return }
        outbox.removeAll { Self.eventID($0).map(ids.contains) == true }
        pending.removeAll { ids.contains($0.id) }
    }

    mutating func receive(_ week: WatchWeek, calendarDay: String) {
        let seen = Set(week.seen ?? [])
        acknowledge(seen)
        guard let finished = lastFinish else { return }
        // A phone relaunch can send a fresh plan after the durable receipt
        // has arrived but no longer include the short recent-ID list.
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let newPlan = week.sentAt.flatMap(formatter.date(from:))
        let refreshed = outbox.isEmpty && newPlan.map { $0 > (finishedAt ?? .distantFuture) } == true
        if finished.plan.date != calendarDay || seen.contains(finished.id) || refreshed {
            lastFinish = nil
            finishedAt = nil
        }
    }
}
