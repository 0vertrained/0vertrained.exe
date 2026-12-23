import Foundation

extension SessionStore {
    func moveExerciseBlock(_ block: String, before successor: String?, in section: String, stretch: [String]) {
        guard athleteOwner != nil, activeLift != nil, let plan = today, let session = plan.sessions.first(where: { $0.id == section }),
              let exercises = session.moving(block, before: successor, within: stretch) else { return }
        let event = WorkoutOrderEvent(date: plan.date, session: section, names: exercises.map(\.name),
            at: Date().ISO8601Format(.iso8601(timeZone: .gmt, includingFractionalSeconds: true)))
        commitGymEdit(event) { day in
            guard let index = day.sessions.firstIndex(where: { $0.id == section }) else { return }
            day.sessions[index].exercises = exercises
        }
    }

    /// A swap changes the performed movement inside its original log slot.
    /// Keep the old option so it can be restored while no sets are logged.
    func swapExercise(_ key: ExerciseKey, to name: String) {
        guard let plan = today, let exercise = plan.exercise(key),
              let choice = exercise.swaps?.first(where: { $0.name == name }),
              !sets(for: key).contains(where: { $0.done }) else { return }
        let event = GymEditEvent(type: "swap", date: plan.date, session: key.session, exercise: key.name, performedName: name)
        commitGymEdit(event) { day in
            day.mutateExercise(key) { current in
                var alternatives = (current.swaps ?? []).filter { $0.name != name && $0.name != current.display }
                // The phone drops the lift's sets on a swap, and any reps left
                // with them, so the sets kept here for swapping back let go
                // of theirs too.
                let kept = current.sets.map { set in
                    var set = set
                    set.values["rir"] = nil
                    return set
                }
                alternatives.append(PlanVariation(name: current.display, fields: current.fields, sets: kept, barbell: current.barbell))
                current.display = choice.name
                current.barbell = choice.barbell
                current.warmupSets = nil
                current.fields = choice.fields
                current.sets = choice.sets
                current.swaps = alternatives
            }
        }
    }

    func toggleWarmup(_ key: ExerciseKey, workingWeight: Double, index: Int) {
        guard let plan = today, let rules = plan.loadingRules, let ex = plan.exercise(key),
              ex.barbell == true, plan.liftingUnit.pounds(workingWeight) <= 1500 else { return }
        let ramp = rules.ramp(to: workingWeight)
        guard ramp.indices.contains(index) else { return }
        var step = ramp[index]
        step.weight = plan.liftingUnit.pounds(step.weight)
        let canonicalWork = plan.liftingUnit.pounds(workingWeight)
        step.done = !(ex.warmupSets?.first(where: { $0.matches(step) })?.done ?? false)
        let event = GymEditEvent(type: "warmup", date: plan.date, session: key.session,
                                 exercise: key.name, performedName: ex.display, setIndex: index,
                                 enabled: step.done, workingWeight: canonicalWork, weightUnit: plan.weightUnit)
        step.workingWeight = canonicalWork
        step.at = event.at
        commitGymEdit(event) { day in
            day.mutateExercise(key) { current in
                let other = (current.warmupSets ?? []).filter { !$0.matches(step) }
                current.warmupSets = Array(other.suffix(63)) + [step]
            }
        }
    }

    func pairExercise(_ key: ExerciseKey, enabled: Bool) {
        guard let plan = today,
              let next = plan.adjacent(to: key, offset: 1),
              !enabled || (plan.pairLeader(for: key) == nil && plan.pairLeader(for: next) == nil) else { return }
        let event = GymEditEvent(type: "pair", date: plan.date, session: key.session, exercise: key.name,
                                 partner: next.name, enabled: enabled)
        commitGymEdit(event) { day in day.mutateExercise(key) { $0.pairNext = enabled } }
    }

    /// Only Watch-origin sets have an operation ID. Undo refers to that
    /// exact write so a later iPhone correction or replacement is preserved.
    var lastWatchSet: (key: ExerciseKey, slot: Int, id: String)? {
        guard let plan = today else { return nil }
        var latest: (key: ExerciseKey, slot: Int, id: String, time: String)?
        for key in plan.keys {
            for (slot, set) in (plan.exercise(key)?.sets ?? []).enumerated() {
                guard set.done, let id = set.watchEventID else { continue }
                let stamp = set.completedAt ?? ""
                if latest.map({ stamp > $0.time }) ?? true {
                    latest = (key, slot, id, stamp)
                }
            }
        }
        return latest.map { ($0.key, $0.slot, $0.id) }
    }

    /// The set to ask reps left for: the one just logged here, or both halves
    /// of a superset, since only the second is followed by a rest. The first
    /// without an answer comes first, and the last one stays up once they all
    /// have one, so a wrong tap can be put right.
    var repsLeftQuestion: (key: ExerciseKey, slot: Int, id: String)? {
        guard let plan = today, let last = lastWatchSet else { return nil }
        var asked = [last]
        if let leader = plan.pairLeader(for: last.key), leader != last.key, let sets = plan.exercise(leader)?.sets,
           sets.indices.contains(last.slot), sets[last.slot].done, let id = sets[last.slot].watchEventID {
            asked.insert((leader, last.slot, id), at: 0)
        }
        asked.removeAll { plan.exercise($0.key)?.targetRir == nil }
        return asked.first { plan.exercise($0.key)?.repsLeft(at: $0.slot).stored == nil } ?? asked.last
    }

    /// Reps left for a set that is already logged. It names the exact write it
    /// belongs to, as undo does, so it can't land on a set that was undone or
    /// replaced in the meantime.
    @discardableResult
    func answerRepsLeft(_ choice: Int, for set: (key: ExerciseKey, slot: Int, id: String)) -> Bool {
        guard let plan = today, let exercise = plan.exercise(set.key), exercise.sets.indices.contains(set.slot),
              exercise.sets[set.slot].done, exercise.sets[set.slot].watchEventID == set.id,
              let answer = exercise.repsLeft(at: set.slot).answer(choice) else { return false }
        let event = GymEditEvent(type: "reserve", date: plan.date, session: set.key.session, exercise: set.key.name,
                                 setIndex: set.slot, targetID: set.id, repsLeft: answer)
        return commitGymEdit(event) { day in
            day.mutateExercise(set.key) { $0.sets[set.slot].values["rir"] = Double(answer) }
        }
    }

    @discardableResult
    func undoLastWatchSet() -> ExerciseKey? {
        guard let date = today?.date, let last = lastWatchSet else { return nil }
        let event = GymEditEvent(type: "undo", date: date, session: last.key.session, exercise: last.key.name,
                                 setIndex: last.slot, targetID: last.id)
        let performed = today?.exercise(last.key)?.display
        let saved = commitGymEdit(event, undoing: last.id) { day in
            day.mutateExercise(last.key) { exercise in
                guard exercise.sets.indices.contains(last.slot), exercise.sets[last.slot].watchEventID == last.id else { return }
                exercise.sets[last.slot].done = false
                exercise.sets[last.slot].watchEventID = nil
                exercise.sets[last.slot].completedAt = nil
                exercise.sets[last.slot].source = nil
                exercise.sets[last.slot].sourceLabel = nil
            }
        }
        guard saved else { return nil }
        if let performed {
            RepCalibrationStore(defaults: .standard).undo(setID: last.id, owner: athleteOwner, exerciseName: performed)
        }
        endRest()
        return last.key
    }

    /// After A1, switch directly to A2. After A2 rest, then return to A1.
    /// If the partner has fewer sets, finish remaining work normally.
    func supersetTransition(after key: ExerciseKey) -> (next: ExerciseKey, rest: Bool)? {
        guard let plan = today, let first = plan.pairLeader(for: key), let second = plan.adjacent(to: first, offset: 1) else { return nil }
        let next = key == first ? second : first
        guard plan.exercise(next)?.skipped != true, nextOpenSet(for: next) != nil else { return nil }
        return (next, key == second)
    }
}
