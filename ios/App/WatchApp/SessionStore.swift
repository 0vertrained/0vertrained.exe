import Foundation
import Combine
import WatchConnectivity
import WatchKit
import WidgetKit

/// The week's plans from the phone, the sets logged here that the phone
/// hasn't confirmed yet, and the rest timer. Today's plan is the one for the
/// watch's date, so a new day starts at midnight without the phone.
///
/// Sets go to the phone with transferUserInfo, which the system queues and
/// delivers when it can, so logging works with the phone out of reach or the
/// phone app closed. The phone writes them into the log and sends the plan
/// back with them done; until then they show here from `pending`.
final class SessionStore: NSObject, ObservableObject {
    static let shared = SessionStore()

    @Published private(set) var week: WatchWeek?
    /// The date today's plan is for; moves on at midnight.
    @Published private(set) var dayKey = SessionStore.dateKey(Date())
    #if MOTION_RECORDER && DEBUG
    // The personal build's recorder keeps one recording per open workout.
    @Published private var journal = LiftJournal() {
        didSet { MotionRecorder.shared.follow(journal.active) }
    }
    #else
    @Published private var journal = LiftJournal()
    #endif
    typealias Rest = LiftJournal.Rest
    var rest: Rest? { journal.rest }
    var pending: [PendingSet] { journal.pending }
    var athleteOwner: String? { week?.owner }
    func isCurrentOwner(_ owner: String?) -> Bool {
        owner == athleteOwner || (owner == nil && athleteOwner == defaults.string(forKey: Key.legacyOwner))
    }
    @Published var saveFailed = false
    @Published var actionExercise: ExerciseKey?
    var actionPlan: WatchPlan? { week?.days.first { $0.date == Self.dateKey(Date()) } ?? today }
    func actionSlot(in plan: WatchPlan, matching kind: String?) -> String? {
        let liftIDs = plan.sessions.filter { $0.exercises.contains { ex in ex.skipped != true && ex.sets.contains { !$0.done } } }.map { "lift:" + $0.id }
        let cardioIDs = plan.cardioWorkouts.filter { !$0.orderedSteps.isEmpty }.map { "cardio:" + $0.id }
        let courseIDs = plan.rehearsal.flatMap { $0.valid ? ["rehearsal:" + $0.id] : nil } ?? []
        return WristActionSelection.next(order: plan.actionOrder, eligible: liftIDs + cardioIDs + courseIDs,
                                        finished: journal.completedActionSlots?[plan.date] ?? [], kind: kind)
    }
    func beginActionLift(_ section: String, plan: WatchPlan) {
        guard let owner = athleteOwner, plan.owner == nil || plan.owner == owner, journal.active == nil,
              let first = plan.sessions.first(where: { $0.id == section })?.exercises.first(where: {
                  $0.skipped != true && $0.sets.contains { !$0.done }
              }) else { return }
        let before = journal
        journal.begin(plan, at: Date())
        let key = ExerciseKey(session: section, name: first.name)
        journal.active?.exercise = key
        journal.active?.actionSection = section
        guard persist() else { journal = before; return }
        actionExercise = key
        WorkoutManager.shared.start()
    }
    func finishedActionCardio(_ spec: RunSpec, owner: String?) {
        guard isCurrentOwner(owner) else { return }
        journal.finishActionSlot("cardio:" + spec.id, day: spec.date)
        persist()
    }
    var activeLift: LiftJournal.Session? { journal.active }
    let freeMotion = FreeLiftMotionSession()
    private var motionObservation: AnyCancellable?
    var rehearsalAttempt: RehearsalAttempt? { journal.rehearsal }

    func startRehearsal(_ course: RehearsalCourse, owner: String, at now: Date) {
        guard athleteOwner == owner, journal.active == nil, journal.rehearsal == nil, course.valid else { return }
        journal.rehearsal = RehearsalAttempt(owner: owner, course: course, start: now)
        persist()
    }

    func editRehearsal(_ edit: (inout RehearsalAttempt) -> Void) {
        guard var attempt = journal.rehearsal, attempt.owner == athleteOwner else { return }
        let original = attempt
        edit(&attempt)
        guard original != attempt else { return }
        journal.rehearsal = attempt
        persist()
    }

    /// Clearing the attempt and queueing its terminal event are one journal write.
    func finishRehearsal(at end: Date) {
        guard journal.finishRehearsal(owner: athleteOwner, at: end) else { return }
        persist()
        flush()
    }
    var unsyncedCount: Int { journal.outbox.count }

    private enum Key {
        static let week = "ovt.week"
        static let plan = "ovt.plan"
        static let pending = "ovt.pending"
        static let outbox = "ovt.outbox"
        static let journal = "ovt.liftJournal.v1"
        static let legacyOwner = "ovt.liftJournal.firstAthlete"
    }
    private let privateStorage = PrivateWorkoutStorage.local
    private let defaults = UserDefaults.standard
    private var inFlight: Set<String> = []
    private var retry: DispatchWorkItem?
    private var restWork: DispatchWorkItem?
    private let timestamp: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private override init() {
        super.init()
        motionObservation = freeMotion.$candidate.compactMap { $0 }.sink { [weak self] candidate in
            guard let self, let owner = self.athleteOwner, candidate.sourceOwner == owner,
                  self.journal.active?.plan.owner == owner, self.journal.active?.free != nil,
                  self.journal.active?.free?.pending == nil else { return }
            self.journal.active?.free?.pending = candidate
            self.journal.active?.free?.pendingAt = self.timestamp.string(from: Date())
            self.persist()
            #if MOTION_RECORDER && DEBUG
            MotionRecorder.shared.stamp("free_candidate", ["candidate": candidate.id.uuidString, "reps": candidate.reps,
                                                           "seconds": candidate.durationSeconds, "rhythm": candidate.rhythm])
            #endif
            WKInterfaceDevice.current().play(.click)
        }
        restore()
        if WCSession.isSupported() {
            WCSession.default.delegate = self
            WCSession.default.activate()
        }
        NotificationCenter.default.addObserver(self, selector: #selector(calendarDayChanged), name: .NSCalendarDayChanged, object: nil)
    }

    @objc private func calendarDayChanged() {
        DispatchQueue.main.async { self.refreshDay() }
    }

    /// Moves to the new day's plan once the date changes. Called at midnight
    /// and whenever the app comes to the front.
    func refreshDay() {
        let key = Self.dateKey(Date())
        if key != dayKey { dayKey = key }
        if let rest, rest.endsAt <= Date() { endRest() }
        flush()
    }

    var today: WatchPlan? { journal.day(Self.dateKey(Date()), week: week) }

    var freeUnit: LiftingUnit {
        today?.weightUnit.flatMap(LiftingUnit.init(rawValue:))
            ?? week?.days.first(where: { $0.weightUnit != nil })?.liftingUnit ?? .lb
    }

    var queuedFreeWorkouts: [FreeLiftQueueItem] { journal.freeQueue?.items ?? [] }
    var lastFreeWorkout: FreeLiftWorkout? {
        if let id = journal.lastFreeTemplateID { return FreeLiftCatalog.bundled.workouts.first { $0.id == id } }
        return journal.lastUnstructuredWorkout
    }

    func freeTemplate(for session: LiftJournal.Session) -> FreeLiftWorkout? {
        session.repeatedWorkout ?? FreeLiftCatalog.bundled.workouts.first { $0.id == session.free?.templateID }
    }

    private func acceptFreeQueue(_ data: Data) -> FreeLiftQueueReceipt? {
        guard let owner = athleteOwner, let packet = try? JSONDecoder().decode(FreeLiftQueuePacket.self, from: data) else { return nil }
        let previous = journal.freeQueue
        var next = previous ?? WristFreeLiftQueue()
        guard next.receive(packet, owner: owner, known: Set(FreeLiftCatalog.bundled.workouts.map(\.id))) else { return nil }
        if previous != next {
            journal.freeQueue = next
            guard persist() else { journal.freeQueue = previous; return nil }
        }
        return next.receipt(owner: owner)
    }

    private func transferQueueReceipt() {
        guard let owner = athleteOwner, let receipt = journal.freeQueue?.receipt(owner: owner),
              !receipt.ready.isEmpty || !receipt.started.isEmpty, WCSession.isSupported(),
              WCSession.default.activationState == .activated,
              let data = try? JSONEncoder().encode(receipt) else { return }
        let wc = WCSession.default
        guard !wc.outstandingUserInfoTransfers.contains(where: { transfer in
            guard let sent = transfer.userInfo["freeLiftQueueReceipt"] as? Data else { return false }
            return (try? JSONDecoder().decode(FreeLiftQueueReceipt.self, from: sent)) == receipt
        }) else { return }
        wc.transferUserInfo(["freeLiftQueueReceipt": data])
    }

    @discardableResult
    func beginFreeLift(_ template: FreeLiftWorkout?, queuedID: UUID? = nil) -> Bool {
        guard let owner = athleteOwner, journal.active == nil, journal.rehearsal == nil,
              !CardioWorkoutManager.shared.isActive, !WorkoutManager.shared.blocksCardioStart,
              !FreeLiftCatalog.bundled.movements.isEmpty else { return false }
        let now = Date()
        let before = journal
        let request = queuedID ?? journal.freeQueue?.items.first { $0.templateID == template?.id }?.id
        if let request {
            guard journal.freeQueue?.items.first(where: { $0.id == request })?.templateID == template?.id,
                  journal.freeQueue?.start(request) == true else { return false }
        }
        let repeatingFree = template?.id == "repeat-free-lift"
        let plan = WatchPlan(v: 1, owner: owner, date: Self.dateKey(now), title: template?.name ?? "Free lifting",
                             sessions: [], weightUnit: freeUnit.rawValue)
        journal.begin(plan, at: now)
        journal.active?.free = FreeLiftSession(templateID: repeatingFree ? nil : template?.id)
        if repeatingFree { journal.active?.repeatedWorkout = template }
        guard persist() else { journal = before; return false }
        if request != nil { transferQueueReceipt() }
        listenForFreeSet()
        WorkoutManager.shared.start()
        return true
    }

    func listenForFreeSet() {
        guard let owner = athleteOwner, let session = journal.active, session.plan.owner == owner,
              let free = session.free, free.pending == nil, free.sets.count < FreeLiftSession.limit,
              !freeMotion.isListening, WorkoutManager.shared.phase != .ending else { return }
        freeMotion.start(owner: owner)
    }

    private var freeHints: WatchPlan? { week?.days.first { $0.freeLiftLastValues != nil } }

    var recentFreeMovementIDs: [String] {
        var dates = freeHints?.freeLiftLastAt ?? [:]
        for (id, at) in dates where journal.freeUndoneDates?[id]?.contains(at) == true { dates.removeValue(forKey: id) }
        for set in Array(journal.freeLastSets?.values ?? [:].values) + (journal.active?.free?.sets ?? []) {
            dates[set.movementID] = max(dates[set.movementID] ?? "", set.at)
        }
        return dates.sorted { $0.value > $1.value }.map(\.key)
    }

    func lastFreeValues(for movementID: String) -> [String: Double] {
        journal.lastFreeValues(movementID, hints: freeHints)
    }

    func discardCandidate(_ id: UUID, workoutID: String) {
        guard journal.active?.id == workoutID, journal.active?.free?.pending?.id == id else { return }
        journal.active?.free?.pending = nil
        journal.active?.free?.pendingAt = nil
        persist()
        #if MOTION_RECORDER && DEBUG
        MotionRecorder.shared.stamp("free_discarded", ["candidate": id.uuidString])
        #endif
        listenForFreeSet()
    }

    func confirmFreeSet(_ movement: FreeLiftMovement, workoutID: String, setID: UUID,
                        values: [String: Double], candidateID: UUID?, motionReview: RepMotionEvidence? = nil) -> Bool {
        guard let session = journal.active, session.id == workoutID, let owner = athleteOwner,
              owner == session.plan.owner, var free = session.free else { return false }
        let now = Date()
        let candidate = free.pending
        let performedAt = candidateID.flatMap { _ in free.pendingAt } ?? timestamp.string(from: now)
        let set = FreeLiftSet(id: setID.uuidString, movementID: movement.id, values: values, at: performedAt)
        guard free.confirm(set, mode: movement.trackingMode, candidateID: candidateID) else { return false }
        let before = journal
        journal.active?.free = free
        queueFreeSnapshot(at: now)
        guard persist() else { journal = before; return false }
        #if MOTION_RECORDER && DEBUG
        MotionRecorder.shared.stamp("free_confirmed", [
            "set": set.id, "movement": movement.id, "name": movement.name, "values": values,
            "candidate": candidateID?.uuidString, "detected": candidateID == nil ? nil : candidate?.reps,
            "counter": motionReview != nil])
        #endif
        if let candidate, let reps = values["reps"], movement.motionFamily != nil {
            freeMotion.learn(candidate, movementID: movement.id, confirmedReps: Int(reps), owner: owner)
        } else if let motionReview, motionReview.exercise == RepMotionExercise(name: movement.name),
                  let reps = values["reps"] {
            let calibration = RepCalibrationStore(defaults: defaults)
            let exerciseID = motionReview.exercise.rawValue
            if calibration.isLearningEnabled(owner: owner, exerciseID: exerciseID) {
                var profile = calibration.profile(owner: owner, exerciseID: exerciseID)
                if profile.review(motionReview, confirmed: Int(reps), setID: set.id) {
                    calibration.save(profile, owner: owner, exerciseID: exerciseID)
                }
            }
        }
        flush()
        return true
    }

    func undoFreeSet(_ id: String, workoutID: String) {
        guard journal.active?.id == workoutID, let owner = athleteOwner, var free = journal.active?.free,
              let last = free.sets.last, free.undo(id: id) else { return }
        let before = journal
        journal.markFreeUndone(last)
        journal.active?.free = free
        queueFreeSnapshot(at: Date())
        guard persist() else { journal = before; return }
        #if MOTION_RECORDER && DEBUG
        MotionRecorder.shared.stamp("undo", ["target": id])
        #endif
        if let uuid = UUID(uuidString: id) { FreeLiftMotionMemory.forget(candidateID: uuid, owner: owner) }
        if let movement = FreeLiftCatalog.bundled.movement(id: last.movementID) {
            RepCalibrationStore(defaults: defaults).undo(setID: id, owner: owner, exerciseName: movement.name)
        }
        flush()
        listenForFreeSet()
    }

    private func queueFreeSnapshot(at now: Date, summary: WorkoutSummary? = nil) {
        guard let session = journal.active, let free = session.free, let owner = session.plan.owner,
              free.revision > 0 else { return }
        let event = FreeLiftSnapshot(id: UUID().uuidString, owner: owner, date: session.plan.date, workoutID: session.id,
            revision: free.revision + (summary == nil ? 0 : 1), startedAt: timestamp.string(from: session.startedAt),
            at: timestamp.string(from: now), finished: summary != nil, title: session.plan.title, templateID: free.templateID,
            sets: free.sets, endedAt: summary.map { timestamp.string(from: $0.endedAt) },
            durationSeconds: summary.map { max(0, Int($0.endedAt.timeIntervalSince(session.startedAt))) },
            averageHeartRate: summary?.averageHeartRate.flatMap { $0.isFinite ? $0 : nil },
            activeEnergy: summary?.activeEnergy.flatMap { $0.isFinite ? $0 : nil })
        journal.queueFree(event, inFlight: inFlight)
    }

    func beginLift(at now: Date = Date()) {
        guard journal.rehearsal == nil, journal.active == nil, WorkoutManager.shared.phase != .ending,
              let plan = today, !plan.sessions.isEmpty else { return }
        journal.begin(plan, at: now)
        persist()
    }

    func beginHealthLift(at start: Date) -> String? {
        beginLift(at: start)
        guard var active = journal.active else { return nil }
        active.healthStartedAt = start
        journal.active = active
        persist()
        return active.id
    }

    @discardableResult
    func commitGymEdit<Event: Encodable>(_ event: Event, undoing id: String? = nil, _ mutate: (inout WatchPlan) -> Void) -> Bool {
        beginLift()
        guard var session = journal.active, session.free == nil else { return false }
        let before = journal
        mutate(&session.plan)
        session.mirrorRevision = UUID().uuidString
        journal.active = session
        if let id { journal.pending.removeAll { $0.id == id } }
        return send(event, restoring: before)
    }

    /// The local calendar day, written as the phone writes it: 2026-11-26.
    static func dateKey(_ date: Date) -> String {
        dayFormatter.string(from: date)
    }

    private static let dayFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone.autoupdatingCurrent
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    func sets(for key: ExerciseKey) -> [SetState] {
        guard let exercise = today?.exercise(key) else { return [] }
        var states: [SetState] = []
        for (index, set) in exercise.sets.enumerated() {
            if set.done {
                states.append(SetState(index: index, done: true, values: set.values, sourceLabel: nil))
            } else if let local = journal.pendingSet(on: today?.date ?? dayKey, key: key, index: index) {
                states.append(SetState(index: index, done: true, values: local.values, sourceLabel: nil))
            } else if set.source != "target", let previous = states.last, previous.done, !previous.values.isEmpty {
                // Unless the target fills it, a set follows the one before
                // it, as on the phone, including a set logged here.
                states.append(SetState(index: index, done: false, values: previous.values, sourceLabel: "Set \(index)"))
            } else {
                states.append(SetState(index: index, done: false, values: set.values, sourceLabel: set.sourceLabel))
            }
        }
        return states
    }

    func nextOpenSet(for key: ExerciseKey) -> SetState? {
        sets(for: key).first { !$0.done }
    }

    func rememberExercise(_ key: ExerciseKey) {
        guard var active = journal.active, active.exercise != key, active.plan.exercise(key) != nil else { return }
        active.exercise = key
        journal.active = active
        persist()
    }

    /// The next exercise with a set left, in program order, after this one.
    func nextExercise(after key: ExerciseKey) -> ExerciseKey? {
        guard let plan = today else { return nil }
        let keys = plan.keys
        guard let start = keys.firstIndex(of: key) else { return nil }
        let ordered = Array(keys[(start + 1)...]) + Array(keys[..<start])
        return ordered.first { candidate in
            guard let exercise = plan.exercise(candidate), exercise.skipped != true else { return false }
            return nextOpenSet(for: candidate) != nil
        }
    }

    /// Every exercise is logged or skipped.
    var allLogged: Bool {
        guard let plan = today else { return false }
        return plan.keys.allSatisfy { key in
            plan.exercise(key)?.skipped == true || nextOpenSet(for: key) == nil
        }
    }

    // MARK: - Logging

    @discardableResult
    func logSet(_ key: ExerciseKey, setIndex: Int, values: [String: Double]) -> String? {
        beginLift()
        guard var session = journal.active,
              let section = session.plan.sessions.firstIndex(where: { $0.id == key.session }),
              let row = session.plan.sessions[section].exercises.firstIndex(where: { $0.name == key.name }) else { return nil }
        let before = journal
        var exercise = session.plan.sessions[section].exercises[row]
        guard exercise.sets.indices.contains(setIndex), !exercise.sets[setIndex].done else { return nil }
        let id = UUID().uuidString
        let now = Date()
        let at = timestamp.string(from: now)
        exercise.sets[setIndex].done = true
        exercise.sets[setIndex].replaceValues(values)
        exercise.sets[setIndex].watchEventID = id
        exercise.sets[setIndex].completedAt = at
        session.plan.sessions[section].exercises[row] = exercise
        session.exercise = key
        session.mirrorRevision = id
        journal.active = session
        journal.pending.append(PendingSet(id: id, date: session.plan.date, session: key.session, exercise: key.name,
                                         setIndex: setIndex, values: values, loggedAt: now))
        let event = SetEvent(id: id, date: session.plan.date, session: key.session, exercise: key.name,
                             setIndex: setIndex, values: values, at: at, performedName: exercise.display)
        return send(event, restoring: before) ? id : nil
    }

    /// A bench-display edit is a target until the athlete logs the set.
    func setNextMirrorTarget(_ key: ExerciseKey, index: Int, values: [String: Double]) -> Bool {
        guard var lift = journal.active, nextOpenSet(for: key)?.index == index else { return false }
        lift.plan.mutateExercise(key) { exercise in
            exercise.sets[index].replaceValues(values)
            exercise.sets[index].source = "target"
            exercise.sets[index].sourceLabel = "Bench display"
        }
        lift.mirrorRevision = UUID().uuidString
        lift.exercise = key
        journal.active = lift
        persist()
        return true
    }

    func finish(_ summary: WorkoutSummary) {
        guard let session = journal.active else { return }
        if session.free != nil {
            freeMotion.stop()
            queueFreeSnapshot(at: summary.endedAt, summary: summary)
            journal.close(at: summary.endedAt)
            persist()
            flush()
            return
        }
        let finish = FinishEvent(id: session.id, date: session.plan.date, at: timestamp.string(from: summary.endedAt),
            startedAt: timestamp.string(from: session.startedAt),
            durationSeconds: max(0, Int(summary.endedAt.timeIntervalSince(session.startedAt))),
            averageHeartRate: summary.averageHeartRate, activeEnergy: summary.activeEnergy)
        enqueue(finish)
        journal.close(at: summary.endedAt)
        restWork?.cancel()
        persist()
        flush()
    }

    func finishWithoutHealth() {
        guard let session = journal.active else { return }
        finish(WorkoutSummary(startedAt: session.startedAt, endedAt: Date(), averageHeartRate: nil, activeEnergy: nil))
    }

    private func enqueue<Event: Encodable>(_ event: Event) {
        guard let raw = try? JSONEncoder().encode(event),
              var object = try? JSONSerialization.jsonObject(with: raw) as? [String: Any] else { return }
        if let session = journal.active {
            object["owner"] = session.plan.owner ?? athleteOwner
            object["workoutID"] = session.id
            // Keep the exercise identity and input types, even when the athlete
            // edits their phone program before this workout reconnects.
            let sessions = session.plan.sessions.map { section -> [String: Any] in
                let exercises = section.exercises.map { ex -> [String: Any] in
                    ["name": ex.name, "display": ex.display, "count": ex.sets.count, "reps": ex.sets.first?.values["reps"] ?? 8, "fields": ex.fields.map(\.prop),
                     "swaps": (ex.swaps ?? []).map(\.name), "pairNext": ex.pairNext ?? false, "targetRir": ex.targetRir ?? ""]
                }
                return ["id": section.id, "title": section.title, "exercises": exercises]
            }
            object["offlinePlan"] = ["title": session.plan.title ?? "Lifting", "sessions": sessions] as [String: Any]
        }
        if let data = try? JSONSerialization.data(withJSONObject: object), let json = String(data: data, encoding: .utf8) {
            journal.outbox.append(json)
        }
    }

    private func send<Event: Encodable>(_ event: Event, restoring before: LiftJournal) -> Bool {
        enqueue(event)
        guard journal.outbox.count == before.outbox.count + 1, persist() else {
            journal = before
            saveFailed = true
            return false
        }
        #if MOTION_RECORDER && DEBUG
        MotionRecorder.shared.stamp(sent: event)
        #endif
        flush()
        return true
    }

    private func journalKey(for owner: String?) -> String { owner.map { Key.journal + ".athlete." + $0 } ?? Key.journal }

    private func storedJournal(for owner: String?) -> LiftJournal? {
        guard let data = try? privateStorage.read(journalKey(for: owner), migrating: defaults) else { return nil }
        return try? JSONDecoder().decode(LiftJournal.self, from: data)
    }

    @discardableResult
    private func persist() -> Bool {
        guard let data = try? JSONEncoder().encode(journal) else { return false }
        do {
            try privateStorage.write(data, for: journalKey(for: athleteOwner), replacing: defaults)
            return true
        } catch { return false }
    }

    private func flush() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated,
              !journal.outbox.isEmpty, inFlight.isEmpty else { return }
        let wc = WCSession.default
        if wc.receivedApplicationContext["journalVersion"] as? Int == 1 {
            // One ordered batch at a time. Never retire it on transport success:
            // the iPhone acknowledges after its workout log has accepted the edits.
            var bytes = 0
            let batch = journal.outbox.prefix { raw in
                bytes += raw.utf8.count
                return bytes <= 40_000
            }
            let events = batch.isEmpty ? [journal.outbox[0]] : Array(batch)
            inFlight = Set(events.compactMap(LiftJournal.eventID))
            if let first = events.first, first.utf8.count > 40_000, let id = LiftJournal.eventID(first) {
                if !wc.outstandingFileTransfers.contains(where: { $0.file.metadata?["batchID"] as? String == id }) {
                    let url = FileManager.default.temporaryDirectory.appendingPathComponent("lift-" + UUID().uuidString)
                    do {
                        try JSONEncoder().encode(events).write(to: url, options: .atomic)
                        wc.transferFile(url, metadata: ["batchID": id])
                    } catch { inFlight.removeAll() }
                }
            } else if !wc.outstandingUserInfoTransfers.contains(where: { ($0.userInfo["events"] as? [String]) == events }) {
                wc.transferUserInfo(["events": events])
            }
        } else {
            let existing = Set(wc.outstandingUserInfoTransfers.compactMap { $0.userInfo["event"] as? String })
            for raw in journal.outbox where !existing.contains(raw) { wc.transferUserInfo(["event": raw]) }
            inFlight = Set(journal.outbox.compactMap(LiftJournal.eventID))
        }
        retry?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.inFlight.removeAll()
            self?.flush()
        }
        retry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 90, execute: work)
    }

    private func confirmed(_ ids: Set<String>) {
        guard !ids.isEmpty else { return }
        journal.acknowledge(ids)
        inFlight.subtract(ids)
        persist()
        flush()
    }

    // MARK: - Rest

    func startRest(seconds: Int, next: String?) {
        journal.rest = Rest(endsAt: Date().addingTimeInterval(TimeInterval(seconds)), seconds: seconds, next: next)
        persist()
        #if MOTION_RECORDER && DEBUG
        MotionRecorder.shared.stamp("rest_start", ["seconds": seconds, "next": next])
        #endif
        scheduleRestEnd()
    }

    func addRest(_ seconds: Int) {
        guard var current = rest else { return }
        current.endsAt.addTimeInterval(TimeInterval(seconds))
        current.seconds += seconds
        journal.rest = current
        persist()
        scheduleRestEnd()
    }

    func endRest() {
        restWork?.cancel()
        restWork = nil
        journal.rest = nil
        persist()
    }

    /// While a workout is running the app keeps running with the wrist down,
    /// so this tap lands on time.
    private func scheduleRestEnd() {
        restWork?.cancel()
        guard let rest else { return }
        let work = DispatchWorkItem { [weak self] in
            WKInterfaceDevice.current().play(.notification)
            self?.endRest()
        }
        restWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, rest.endsAt.timeIntervalSinceNow), execute: work)
    }

    // MARK: - Storage

    private func eraseAccount(_ owner: String) {
        var erased = Set(defaults.stringArray(forKey: "ovt.watch.erasedAthletes") ?? [])
        erased.insert(owner)
        defaults.set(Array(erased), forKey: "ovt.watch.erasedAthletes")
        let legacy = defaults.string(forKey: Key.legacyOwner) == owner
        if athleteOwner == owner || (athleteOwner == nil && legacy) {
            RehearsalTracker.shared.stop()
            actionExercise = nil
            WorkoutManager.shared.endForAccountChange()
            CardioWorkoutManager.shared.closeForAccountChange()
            retry?.cancel()
            restWork?.cancel()
            inFlight.removeAll()
            journal = LiftJournal()
            week = nil
            try? privateStorage.remove(Key.week, from: defaults)
            if DayCards.save([]) { WidgetCenter.shared.reloadAllTimelines() }
        }
        FreeLiftMotionMemory.erase(owner: owner)
        RepCalibrationStore(defaults: defaults).erase(owner: owner)
        let repPrefix = "repCalibration.v1." + String(owner.utf8.count) + "." + owner + "."
        let legacyRepPrefix = "repMotion.v1." + owner + "."
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(repPrefix) || key.hasPrefix(legacyRepPrefix) {
            defaults.removeObject(forKey: key)
        }
        if let data = try? privateStorage.read("ot.cardio.active.v1", migrating: defaults),
           let saved = try? JSONDecoder().decode(CardioProgress.self, from: data),
           saved.owner == owner || (saved.owner == nil && legacy) {
            try? privateStorage.remove("ot.cardio.active.v1", from: defaults)
        }
        try? privateStorage.remove(journalKey(for: owner), from: defaults)
        if legacy {
            try? privateStorage.remove(Key.journal, from: defaults)
            for key in [Key.plan, Key.pending, Key.outbox] { try? privateStorage.remove(key, from: defaults) }
        }
        WCSession.default.transferUserInfo(["erasedOwner": owner])
    }

    private func receive(_ context: [String: Any]) {
        receiveWeek(context)
        // A large week arrives by file after its application context. Re-read
        // the queue once the file has established the correct athlete.
        let data = context["freeLiftQueue"] as? Data ?? WCSession.default.receivedApplicationContext["freeLiftQueue"] as? Data
        if let data { _ = acceptFreeQueue(data) }
        transferQueueReceipt()
    }

    private func receiveWeek(_ context: [String: Any]) {
        let incoming: WatchWeek
        if let packed = context["week"] as? Data,
           let json = Self.unpack(packed),
           let decoded = try? JSONDecoder().decode(WatchWeek.self, from: json) {
            incoming = decoded
        } else if let json = context["plan"] as? String, let data = json.data(using: .utf8) {
            // An iPhone app from before compression sends plain JSON: a week,
            // or from before weeks, one day.
            if let decoded = try? JSONDecoder().decode(WatchWeek.self, from: data), !decoded.days.isEmpty {
                incoming = decoded
            } else if let plan = try? JSONDecoder().decode(WatchPlan.self, from: data) {
                incoming = Self.singleDay(plan)
            } else {
                return
            }
        } else {
            return
        }
        if let target = incoming.owner ?? defaults.string(forKey: Key.legacyOwner),
           defaults.stringArray(forKey: "ovt.watch.erasedAthletes")?.contains(target) == true { return }
        if let had = week?.sentAt, let got = incoming.sentAt, got < had { return }
        // Once the phone sends scoped plans, an older unscoped transfer must
        // never replace an athlete's current week.
        if athleteOwner != nil && incoming.owner == nil { return }
        if let next = incoming.owner, next != athleteOwner {
            if defaults.string(forKey: Key.legacyOwner) == nil { defaults.set(next, forKey: Key.legacyOwner) }
            if athleteOwner != nil {
                RehearsalTracker.shared.stop()
                finishRehearsal(at: Date())
                actionExercise = nil
                WorkoutManager.shared.endForAccountChange()
                CardioWorkoutManager.shared.closeForAccountChange()
                persist()
                journal = storedJournal(for: next) ?? LiftJournal()
            } else if let saved = storedJournal(for: next) {
                journal = saved
            } else if next != defaults.string(forKey: Key.legacyOwner) {
                journal = LiftJournal()
            } else {
                journal.active?.plan.owner = next
                journal.lastFinish?.plan.owner = next
            }
            restWork?.cancel()
            retry?.cancel()
            inFlight.removeAll()
        }
        week = incoming
        if let data = try? JSONEncoder().encode(incoming) {
            try? privateStorage.write(data, for: Key.week, replacing: defaults)
        }
        journal.receive(incoming, calendarDay: dayKey)
        confirmed(Set(incoming.seen ?? []))
        persist()
        Self.saveCards(incoming)
        flush()
    }

    // MARK: - The watch face

    /// The week as day cards for the complication (WatchWidgets), which
    /// reloads when they change.
    private static func saveCards(_ week: WatchWeek) {
        let cards = week.days.map(card)
        if DayCards.save(cards) {
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    private static func card(_ day: WatchPlan) -> DayCard {
        let exercises = day.sessions.reduce(0) { $0 + $1.exercises.count }
        let runs = day.cardioWorkouts
        var parts: [String] = []
        if exercises > 0 { parts.append(exercises == 1 ? "1 exercise" : "\(exercises) exercises") }
        for run in runs {
            let length = run.summary?.components(separatedBy: " · ").first ?? ""
            parts.append(length.isEmpty ? run.name : "\(run.name), \(length)")
        }
        let kind = exercises > 0 ? (runs.isEmpty ? "lift" : "both") : runs.first.map { $0.activity ?? "run" } ?? "rest"
        let named = [day.title, day.sessions.first?.title, runs.first?.name].compactMap { $0 }.first { !$0.isEmpty }
        let title = kind == "rest" ? "Rest day" : named ?? "Training"
        return DayCard(date: day.date, title: title, detail: parts.joined(separator: " · "), kind: kind)
    }

    private static func singleDay(_ plan: WatchPlan) -> WatchWeek {
        WatchWeek(week: nil, owner: plan.owner, sentAt: plan.sentAt, seen: plan.seen, days: [plan])
    }

    /// The phone compresses the week (ios/App/App/WatchLink.swift).
    private static func unpack(_ data: Data) -> Data? {
        guard let raw = try? (data as NSData).decompressed(using: .zlib) else { return nil }
        return raw as Data
    }

    private func restore() {
        privateStorage.migrateData(in: defaults) { key in
            key.hasPrefix("repCalibration.v1.") || key.hasPrefix("ovt.freeLift.motion.v1.") ||
                key.hasPrefix(Key.journal + ".athlete.")
        }
        // Migrate counters from signed-in accounts even if the athlete never
        // reopens a previously reviewed exercise.
        let calibration = RepCalibrationStore(defaults: defaults)
        let counterPrefix = "repMotion.v1."
        let owners = Set(defaults.dictionaryRepresentation().keys.compactMap { key -> String? in
            guard key.hasPrefix(counterPrefix) else { return nil }
            let candidate = String(key.dropFirst(counterPrefix.count).prefix(36))
            return UUID(uuidString: candidate) == nil ? nil : candidate
        })
        for owner in owners { _ = calibration.legacyCounts(owner: owner, exerciseName: "") }
        let oldPlan = try? privateStorage.read(Key.plan, migrating: defaults) { prefs, key in
            prefs.string(forKey: key).map { Data($0.utf8) }
        }
        let oldPending = try? privateStorage.read(Key.pending, migrating: defaults)
        let oldOutbox = try? privateStorage.read(Key.outbox, migrating: defaults) { prefs, key in
            prefs.stringArray(forKey: key).flatMap { try? JSONEncoder().encode($0) }
        }
        if let data = try? privateStorage.read(Key.week, migrating: defaults) {
            week = try? JSONDecoder().decode(WatchWeek.self, from: data)
        } else if let data = oldPlan,
                  let plan = try? JSONDecoder().decode(WatchPlan.self, from: data) {
            week = Self.singleDay(plan)
            if let data = try? JSONEncoder().encode(week),
               (try? privateStorage.write(data, for: Key.week, replacing: defaults)) != nil { try? privateStorage.remove(Key.plan, from: defaults) }
        }
        if let saved = storedJournal(for: athleteOwner) {
            journal = saved
        } else if athleteOwner == nil {
            if let data = oldPending {
                journal.pending = (try? JSONDecoder().decode([PendingSet].self, from: data)) ?? []
            }
            journal.outbox = oldOutbox.flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
            // Older builds removed a set from the queue as soon as the OS
            // accepted it. Replay unconfirmed sets using the original event ID.
            let queued = Set(journal.outbox.compactMap(LiftJournal.eventID))
            for set in journal.pending where !queued.contains(set.id) {
                enqueue(SetEvent(id: set.id, date: set.date, session: set.session, exercise: set.exercise,
                                 setIndex: set.setIndex, values: set.values, at: timestamp.string(from: set.loggedAt)))
            }
            if persist() {
                try? privateStorage.remove(Key.pending, from: defaults)
                try? privateStorage.remove(Key.outbox, from: defaults)
            }
        }
        if let rest, rest.endsAt > Date() { scheduleRestEnd() } else if rest != nil { endRest() }
        if let week { Self.saveCards(week) }
    }

}

extension SessionStore: WCSessionDelegate {
    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard file.metadata?["week"] as? Bool == true, let packed = try? Data(contentsOf: file.fileURL) else { return }
        DispatchQueue.main.async { self.receive(["week": packed]) }
    }

    func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        #if MOTION_RECORDER && DEBUG
        // A recording stays until the iPhone says it has stored it.
        if MotionRecorder.shared.finished(fileTransfer, error: error) { return }
        #endif
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        guard activationState == .activated else { return }
        let context = session.receivedApplicationContext
        DispatchQueue.main.async {
            self.receive(context)
            self.flush()
        }
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        DispatchQueue.main.async {
            if let data = message["freeLiftQueue"] as? Data {
                guard let receipt = self.acceptFreeQueue(data), let ack = try? JSONEncoder().encode(receipt) else { replyHandler([:]); return }
                replyHandler(["freeLiftQueueReceipt": ack])
            } else { replyHandler(["accepted": ClimbWrist.shared.receive(message)]) }
        }
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        #if MOTION_RECORDER && DEBUG
        if MotionRecorder.shared.stored(userInfo) { return }
        #endif
        if let owner = userInfo["eraseOwner"] as? String, UUID(uuidString: owner) != nil {
            DispatchQueue.main.async { self.eraseAccount(owner) }
            return
        }
        guard let ids = userInfo["receipts"] as? [String] else { return }
        let owner = userInfo["owner"] as? String
        DispatchQueue.main.async {
            if self.isCurrentOwner(owner) {
                self.confirmed(Set(ids))
            }
        }
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        DispatchQueue.main.async {
            self.receive(applicationContext)
        }
    }
}
