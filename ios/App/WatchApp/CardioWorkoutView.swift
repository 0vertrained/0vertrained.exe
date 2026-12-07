import Foundation
import SwiftUI
import WatchKit
import HealthKit

/// The in-app route for equipment or goals the system Workout app cannot run.
final class CardioWorkoutManager: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
    static let shared = CardioWorkoutManager()
    private let health = HKHealthStore()
    private let key = "ot.cardio.active.v1"
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var timer: Timer?
    private var generation = 0
    @Published private(set) var starting = false
    @Published private(set) var finishing = false
    @Published private(set) var record: Record?
    @Published private(set) var heartRate: Int?
    private var measuredMeters: Double?
    private var zoneCoach = WorkoutZoneCoach()
    private var zoneMinimums: [Double] = []
    private var lastZoneSave = Date.distantPast
    private var acceptZonesSince = Date.distantPast
    @Published private(set) var liveZone: Int?
    @Published var zoneCues: Bool = UserDefaults.standard.object(forKey: "ot.watch.zoneCues") as? Bool ?? true {
        didSet { UserDefaults.standard.set(zoneCues, forKey: "ot.watch.zoneCues") }
    }
    @Published var problem: String?

    typealias Record = CardioProgress

    var isActive: Bool { starting || record != nil }
    var startDate: Date? { record?.start }
    var hasSavedRecord: Bool { recoveryIdentity != nil }

    var recoveryIdentity: CardioRecoveryIdentity? {
        let store = SessionStore.shared
        guard !isActive, let data = try? PrivateWorkoutStorage.local.read(key, migrating: .standard),
              let saved = try? JSONDecoder().decode(Record.self, from: data), store.isCurrentOwner(saved.owner) else { return nil }
        return CardioRecoveryIdentity(saved, generation: generation, account: store.athleteOwner)
    }

    func reconcileRecovery(_ requested: CardioRecoveryIdentity?, recovered: HKWorkoutSession?, error: Error?) {
        guard let requested,
              requested.canClear(recoveredSession: recovered != nil, error: error, current: recoveryIdentity) else { return }
        // The rehearsal journal, including its checkpoints and replay, is separate.
        try? PrivateWorkoutStorage.local.remove(key, from: .standard)
    }

    func start(_ spec: RunSpec, rehearsal: RehearsalCourse? = nil, targetZone: Int? = nil) {
        let store = SessionStore.shared
        guard !isActive, !WorkoutManager.shared.blocksCardioStart, store.activeLift == nil, store.rehearsalAttempt == nil else { return }
        if let rehearsal, !rehearsal.valid || rehearsal.date != store.today?.date || store.athleteOwner == nil { return }
        guard !spec.orderedSteps.isEmpty, HKHealthStore.isHealthDataAvailable() else {
            problem = "Health or workout steps are unavailable."
            return
        }
        let token = generation
        let owner = SessionStore.shared.athleteOwner
        starting = true
        problem = nil
        var read: Set<HKObjectType> = [HKQuantityType(.heartRate), HKQuantityType(.activeEnergyBurned)]
        if #available(watchOS 27.0, *) { read.insert(HKObjectType.workoutType()) }
        if let type = Self.distanceType(spec.healthActivity) { read.insert(type) }
        health.requestAuthorization(toShare: [HKObjectType.workoutType()], read: read) { _, _ in
            DispatchQueue.main.async {
                guard token == self.generation else { return }
                defer { self.starting = false }
                guard owner == store.athleteOwner else { return }
                guard store.activeLift == nil, store.rehearsalAttempt == nil, !WorkoutManager.shared.blocksCardioStart else { return }
                guard self.health.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized else {
                    self.problem = "Allow workout access in Health, then try again."
                    return
                }
                let config = HKWorkoutConfiguration()
                config.activityType = spec.healthActivity
                config.locationType = spec.healthLocation
                do {
                    let session = try HKWorkoutSession(healthStore: self.health, configuration: config)
                    let builder = session.associatedWorkoutBuilder()
                    builder.dataSource = HKLiveWorkoutDataSource(healthStore: self.health, workoutConfiguration: config)
                    self.attach(session)
                    let now = Date()
                    self.record = Record(spec: spec, start: now, index: 0, beganStep: now, owner: owner, fallbackTargetZone: targetZone)
                    if let rehearsal, let owner {
                        store.startRehearsal(rehearsal, owner: owner, at: now)
                        RehearsalTracker.shared.start()
                    }
                    if spec.sessionId == "climb:" + spec.id, UUID(uuidString: spec.id) != nil, spec.location == "indoor" {
                        self.record?.workoutID = spec.id
                        ClimbWrist.shared.invite = nil
                    } else {
                        self.record?.workoutID = rehearsal == nil ? UUID().uuidString : store.rehearsalAttempt?.id
                    }
                    self.persist()
                    session.startActivity(with: now)
                    builder.beginCollection(withStart: now) { _, error in
                        if error != nil { DispatchQueue.main.async { if self.session === session { self.problem = "Health could not start collecting workout measurements." } } }
                    }
                    var metadata: [String: Any] = ["OTPlanID": spec.id]
                    if let owner { metadata["OTAthleteOwner"] = owner }
                    metadata["OTCardioID"] = self.record?.workoutID
                    if spec.sessionId == "climb:" + spec.id, spec.location == "indoor" { metadata["OTClimbStartDay"] = spec.date }
                    if let id = spec.sessionId { metadata["OTSessionID"] = id }
                    builder.addMetadata(metadata) { _, _ in }
                    WatchLiftMirror.shared.start(session, cardio: true)
                } catch {
                    self.problem = "The workout could not start. Try again."
                }
            }
        }
    }

    func closeForAccountChange() {
        WatchLiftMirror.shared.stop(session: session)
        generation += 1
        starting = false
        problem = nil
        if let session, let builder {
            // Save the original athlete's Health workout. Its metadata captured
            // that athlete at start, and no callback can present it to the next.
            session.delegate = nil
            builder.delegate = nil
            if session.state != .ended {
                session.end()
                builder.endCollection(withEnd: Date()) { _, _ in builder.finishWorkout { _, _ in } }
            }
        }
        clear(nil)
    }

    @discardableResult
    func restore(_ session: HKWorkoutSession) -> Bool {
        if self.session === session { return true }
        guard self.session == nil, session.state != .ended, let actualStart = session.startDate else { return false }
        let store = SessionStore.shared
        let metadata = session.associatedWorkoutBuilder().metadata
        let taggedOwner = metadata["OTAthleteOwner"] as? String
        let taggedID = metadata["OTCardioID"] as? String
        guard taggedOwner == nil || taggedOwner == store.athleteOwner else { return false }
        var saved: Record
        if let data = try? PrivateWorkoutStorage.local.read(key, migrating: .standard),
           let existing = try? JSONDecoder().decode(Record.self, from: data),
           store.isCurrentOwner(existing.owner), taggedID == nil || taggedID == existing.workoutID,
           existing.spec.healthActivity == session.workoutConfiguration.activityType,
           abs(actualStart.timeIntervalSince(existing.start)) < 2 {
            saved = existing
        } else if let attempt = store.rehearsalAttempt, attempt.owner == store.athleteOwner,
                  taggedID == nil || taggedID == attempt.id, session.workoutConfiguration.activityType == .running,
                  abs(actualStart.timeIntervalSince(attempt.start)) < 2 {
            saved = Record(spec: attempt.course.run, start: attempt.start, index: 0, beganStep: attempt.start,
                           owner: attempt.owner, workoutID: attempt.id, zoneReplay: attempt.zoneReplay)
        } else {
            return false
        }
        if saved.workoutID == nil { saved.workoutID = UUID().uuidString }
        if let attempt = store.rehearsalAttempt, attempt.id == saved.workoutID, attempt.owner == saved.owner,
           let journalReplay = attempt.zoneReplay,
           (journalReplay.spans.last?[1] ?? 0) > (saved.zoneReplay?.spans.last?[1] ?? 0) {
            saved.zoneReplay = journalReplay
        }
        record = saved
        persist()
        attach(session)
        if matchesRehearsal {
            RehearsalTracker.shared.start()
        } else if saved.spec.sessionId?.hasPrefix("rehearsal:") == true {
            finish()
            return true
        }
        if let builder {
            updateMetrics(builder, types: Set([HKQuantityType(.heartRate), Self.distanceType(saved.spec.healthActivity)].compactMap { $0 }))
        }
        WatchLiftMirror.shared.start(session, cardio: true)
        tick()
        return true
    }

    private func attach(_ session: HKWorkoutSession) {
        self.session = session
        builder = session.associatedWorkoutBuilder()
        session.delegate = self
        builder?.delegate = self
        zoneCoach = WorkoutZoneCoach()
        zoneMinimums = []
        liveZone = nil
        acceptZonesSince = Date()
        if #available(watchOS 27.0, *) {
            Task { @MainActor in
                guard let configuration = try? await health.preferredWorkoutZoneConfiguration(for: HKQuantityType(.heartRate)),
                      self.session === session, self.zoneMinimums.isEmpty else { return }
                self.applyZoneConfiguration(configuration)
                if let builder = self.builder { self.updateMetrics(builder, types: [HKQuantityType(.heartRate)]) }
            }
        }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
    }

    private func persist() {
        if matchesRehearsal, let replay = record?.zoneReplay, !replay.spans.isEmpty {
            SessionStore.shared.editRehearsal { $0.zoneReplay = replay }
        }
        if let record, let data = try? JSONEncoder().encode(record) { try? PrivateWorkoutStorage.local.write(data, for: key, replacing: .standard) }
        else { try? PrivateWorkoutStorage.local.remove(key, from: .standard) }
    }

    var matchesRehearsal: Bool {
        guard let attempt = SessionStore.shared.rehearsalAttempt, let record else { return false }
        return attempt.owner == record.owner && record.spec.sessionId == "rehearsal:" + attempt.course.id && record.start == attempt.start
    }

    var targetZone: Int? {
        guard let record else { return nil }
        let target: Int?
        if matchesRehearsal, let attempt = SessionStore.shared.rehearsalAttempt {
            guard !attempt.atStop, let next = attempt.next else { return nil }
            target = next.targetZone ?? record.fallbackTargetZone
        } else {
            let steps = record.spec.orderedSteps
            guard steps.indices.contains(record.index) else { return nil }
            let alert = steps[record.index].step.alert
            target = alert?.kind == "hrZone" ? alert?.zone : record.fallbackTargetZone
        }
        guard let target, (1...5).contains(target) else { return nil }
        return target
    }

    func setFallbackZone(_ zone: Int) {
        guard #available(watchOS 27.0, *), !finishing, (0...5).contains(zone) else { return }
        record?.fallbackTargetZone = zone == 0 ? nil : zone
        persist()
    }

    var canMirror: Bool { record != nil && !finishing }

    private static func distanceType(_ activity: HKWorkoutActivityType) -> HKQuantityType? {
        switch activity {
        case .running, .walking, .hiking: return HKQuantityType(.distanceWalkingRunning)
        case .cycling: return HKQuantityType(.distanceCycling)
        case .swimming: return HKQuantityType(.distanceSwimming)
        case .rowing:
            if #available(watchOS 11, *) { return HKQuantityType(.distanceRowing) }
            return nil
        case .crossCountrySkiing:
            if #available(watchOS 11, *) { return HKQuantityType(.distanceCrossCountrySkiing) }
            return nil
        default: return nil
        }
    }

    func mirrorSnapshot() -> LiftMirrorSnapshot? {
        guard canMirror, let record, let id = record.workoutID, let owner = SessionStore.shared.athleteOwner,
              record.owner == owner else { return nil }
        let attempt = matchesRehearsal ? SessionStore.shared.rehearsalAttempt : nil
        var cardio = CardioMirrorSnapshot(activity: record.spec.activity ?? "run",
            kind: attempt == nil ? "cardio" : "rehearsal", name: record.spec.name,
            distanceMeters: attempt?.distanceMeters ?? measuredMeters)
        if let attempt {
            let cp = attempt.atStop && !attempt.marks.isEmpty ? attempt.course.checkpoints[attempt.marks.count - 1] : attempt.next
            cardio.checkpointName = cp?.name
            cardio.checkpointMeters = cp?.meters
            cardio.checkpointTargetSeconds = cp?.targetSeconds
            cardio.checkpointInstruction = cp?.instruction
            cardio.atStation = attempt.atStop
        } else {
            let steps = record.spec.orderedSteps
            if steps.indices.contains(record.index) {
                let item = steps[record.index]
                cardio.stepLabel = item.label
                cardio.stepIndex = record.index + 1
                cardio.stepCount = steps.count
                cardio.stepStartedAt = record.beganStep.timeIntervalSince1970 * 1000
                cardio.stepTargetSeconds = item.step.goal.seconds
                cardio.stepTargetMeters = item.step.goal.meters
            }
        }
        let cursor = LiftMirrorCursor(owner: owner, workoutID: id, revision: id)
        return LiftMirrorSnapshot(cursor: cursor, title: record.spec.name, total: 0, fields: [], values: [:],
            heartRate: heartRate.map(Double.init), startedAt: record.start.timeIntervalSince1970 * 1000, cardio: cardio)
    }

    private func tick() {
        if matchesRehearsal { RehearsalTracker.shared.tick() }
        if let start = record?.start, liveZone != nil, !zoneCoach.isFresh(at: Date().timeIntervalSince(start)) {
            liveZone = nil
        }
        guard !finishing, var active = record, active.catchUp(at: Date()) else { return }
        record = active
        persist()
        WKInterfaceDevice.current().play(.notification)
    }

    func advance() {
        guard !finishing, var active = record, active.next(at: Date()) else { return }
        record = active
        persist()
    }

    func finish() {
        guard let session, !finishing else { return }
        tick()
        finishing = true
        persist()
        WatchLiftMirror.shared.stop(session: session)
        if matchesRehearsal {
            SessionStore.shared.finishRehearsal(at: Date())
            RehearsalTracker.shared.stop()
        }
        if let record, let builder {
            let segments = record.segments(until: Date())
            if let data = try? JSONSerialization.data(withJSONObject: segments), let json = String(data: data, encoding: .utf8) {
                var metadata = ["OTCardioSteps": json]
                if let replay = record.zoneReplay, !replay.spans.isEmpty,
                   let bytes = try? JSONEncoder().encode(replay) {
                    metadata["OTZoneReplay"] = String(data: bytes, encoding: .utf8)
                }
                builder.addMetadata(metadata) { _, _ in session.end() }
                return
            }
        }
        session.end()
    }

    private func clear(_ error: Error?) {
        WatchLiftMirror.shared.stop(session: session)
        persist()
        measuredMeters = nil
        liveZone = nil
        zoneMinimums = []
        zoneCoach = WorkoutZoneCoach()
        lastZoneSave = .distantPast
        if matchesRehearsal {
            SessionStore.shared.finishRehearsal(at: Date())
            RehearsalTracker.shared.stop()
        }
        timer?.invalidate()
        timer = nil
        session = nil
        builder = nil
        record = nil
        finishing = false
        heartRate = nil
        persist()
        if error != nil { problem = "The workout ended, but Health could not confirm the save." }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState, from oldState: HKWorkoutSessionState, date: Date) {
        // HealthKit calls this on its own queue. session and builder belong
        // to the main queue, where clear() resets them.
        DispatchQueue.main.async {
            guard self.session === workoutSession else { return }
            if toState == .paused || (oldState == .paused && toState == .running) {
                self.acceptZonesSince = max(date, self.acceptZonesSince)
                self.zoneCoach = WorkoutZoneCoach()
                self.liveZone = nil
                self.persist()
            }
            guard toState == .ended, let builder = self.builder else { return }
            builder.endCollection(withEnd: date) { _, error in
                guard error == nil else { DispatchQueue.main.async { if self.session === workoutSession { self.clear(error) } }; return }
                builder.finishWorkout { _, error in
                    DispatchQueue.main.async {
                        guard self.session === workoutSession else { return }
                        if error == nil, let record = self.record, record.spec.sessionId?.hasPrefix("rehearsal:") != true {
                            SessionStore.shared.finishedActionCardio(record.spec, owner: record.owner)
                        }
                        self.clear(error)
                    }
                }
            }
        }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
        DispatchQueue.main.async { if self.session === workoutSession { self.clear(error) } }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didReceiveDataFromRemoteWorkoutSession data: [Data]) {
        DispatchQueue.main.async { WatchLiftMirror.shared.receive(data, from: workoutSession) }
    }

    func workoutSession(_ workoutSession: HKWorkoutSession, didDisconnectFromRemoteDeviceWithError error: Error?) {
        DispatchQueue.main.async { WatchLiftMirror.shared.disconnected(workoutSession) }
    }

    func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}
    func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        DispatchQueue.main.async {
            guard self.builder === workoutBuilder else { return }
            self.updateMetrics(workoutBuilder, types: types)
        }
    }

    @available(watchOS 27.0, *)
    private func applyZoneConfiguration(_ configuration: HKWorkoutZoneConfiguration) {
        let unit = HKUnit.count().unitDivided(by: .minute())
        zoneMinimums = configuration.zones.map { $0.minimum?.doubleValue(for: unit) ?? 0 }
    }

    @available(watchOS 27.0, *)
    func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didUpdateWorkoutZone update: HKLiveWorkoutZoneUpdate) {
        DispatchQueue.main.async {
            guard self.builder === workoutBuilder, let group = update.zoneGroup,
                  group.configuration.quantityType == HKQuantityType(.heartRate) else { return }
            self.applyZoneConfiguration(group.configuration)
            if let current = update.currentZoneDuration, let date = update.lastSampleProcessedDate {
                self.observeZone(current.zone.index + 1, at: date)
            }
        }
    }

    private func observeZone(_ zone: Int, at date: Date) {
        guard !finishing, session?.state == .running, let start = record?.start, date >= acceptZonesSince,
              date <= Date(), (1...9).contains(zone) else { return }
        let elapsed = date.timeIntervalSince(start)
        guard elapsed >= 0, zoneCoach.sampledAt.map({ elapsed >= $0 }) ?? true else { return }
        var replay = record?.zoneReplay ?? WorkoutZoneReplay()
        let cue = zoneCoach.observe(zone: zone, target: targetZone ?? 0, at: elapsed, replay: &replay)
        record?.zoneReplay = replay
        let fresh = abs(date.timeIntervalSinceNow) <= WorkoutZoneCoach.freshness
        liveZone = fresh ? zone : nil
        if cue, fresh, zoneCues { WKInterfaceDevice.current().play(.directionDown) }
        if date.timeIntervalSince(lastZoneSave) >= 15 {
            persist()
            lastZoneSave = date
        }
    }

    private func updateMetrics(_ builder: HKLiveWorkoutBuilder, types: Set<HKSampleType>) {
        let hr = HKQuantityType(.heartRate)
        if types.contains(hr), let stats = builder.statistics(for: hr),
           let bpm = stats.mostRecentQuantity()?.doubleValue(for: HKUnit.count().unitDivided(by: .minute())), bpm.isFinite {
            heartRate = Int(bpm.rounded())
            if #available(watchOS 27.0, *), let date = stats.mostRecentQuantityDateInterval()?.end,
               let index = zoneMinimums.lastIndex(where: { bpm >= $0 }) {
                observeZone(index + 1, at: date)
            }
        }
        if let activity = record?.spec.healthActivity, let distance = Self.distanceType(activity), types.contains(distance) {
            measuredMeters = builder.statistics(for: distance)?.sumQuantity()?.doubleValue(for: .meter())
        }
    }
}

/// A run in progress, read at a glance: the step, one big clock, heart rate
/// and zone. The run's name is the screen's title. Settings that rarely
/// change mid-run are a tap away at the end.
struct CardioWorkoutView: View {
    @ObservedObject private var manager = CardioWorkoutManager.shared
    @State private var confirmEnd = false
    var body: some View {
        ScrollView {
            if let record = manager.record {
                let steps = record.spec.orderedSteps
                VStack(spacing: 6) {
                    if let id = record.workoutID, record.spec.sessionId == "climb:" + id {
                        ClimbWristMetrics(recording: id)
                    } else if steps.indices.contains(record.index) {
                        let item = steps[record.index]
                        Text(steps.count > 1 ? "\(item.label) · \(record.index + 1) of \(steps.count)" : item.label)
                            .font(.footnote)
                            .foregroundStyle(Ledger.ink2)
                        // One clock in large type: time left in a timed step,
                        // time in the step otherwise.
                        Group {
                            if item.step.goal.kind == "time", let seconds = item.step.goal.seconds {
                                let end = record.beganStep.addingTimeInterval(seconds)
                                Text(timerInterval: min(Date(), end)...end, countsDown: true)
                            } else {
                                Text(record.beganStep, style: .timer)
                            }
                        }
                        .font(.system(size: 40, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Ledger.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        if let meters = item.step.goal.meters {
                            Text("Goal \(Self.distance(meters))")
                                .font(.footnote)
                                .foregroundStyle(Ledger.ink2)
                        }
                        if #unavailable(watchOS 27.0), let zone = item.step.alert?.zone {
                            Text("Aim for heart rate zone \(zone)").font(.footnote)
                        }
                    } else {
                        Text("Planned steps complete").foregroundStyle(Ledger.good)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let bpm = manager.heartRate {
                            Label {
                                Text("\(bpm)").fontDesign(.monospaced)
                            } icon: {
                                Image(systemName: "heart.fill").foregroundStyle(Ledger.stop)
                            }
                            .font(.headline)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("Heart rate \(bpm) beats per minute")
                        }
                        Spacer(minLength: 4)
                        if #available(watchOS 27.0, *) { WorkoutZoneReadout(manager: manager) }
                    }
                    if steps.indices.contains(record.index) {
                        Button("Next step") { manager.advance() }
                            .buttonStyle(SecondaryButtonStyle())
                    }
                    Button(manager.finishing ? "Saving…" : "Finish cardio") { confirmEnd = true }
                        .buttonStyle(SecondaryButtonStyle())
                        .disabled(manager.finishing)
                    // With one step, the step's clock is the whole run's.
                    if steps.count > 1 {
                        HStack(spacing: 4) {
                            Text("Total")
                            Text(record.start, style: .timer).fontDesign(.monospaced)
                        }
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                    }
                    if #available(watchOS 27.0, *) { ZoneSettingsLink(manager: manager) }
                }
            } else if manager.starting { ProgressView("Starting workout") }
        }
        .confirmationDialog("Finish and save this workout?", isPresented: $confirmEnd) {
            Button("Finish workout") { manager.finish() }
        }
    }

    /// A goal distance in the Watch's own units: "3 mi" where miles are
    /// used, rather than "4828 m".
    static func distance(_ meters: Double) -> String {
        Measurement(value: meters, unit: UnitLength.meters)
            .formatted(.measurement(width: .abbreviated, usage: .road, numberFormatStyle: .number.precision(.fractionLength(0...1))))
    }
}

/// The live heart rate zone, and the target when there is one: "Zone 2 ·
/// target 3".
@available(watchOS 27.0, *)
struct WorkoutZoneReadout: View {
    @ObservedObject var manager: CardioWorkoutManager

    var body: some View {
        Group {
            if let zone = manager.liveZone {
                // On one line where it fits, the target under the zone where it doesn't.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) { zoneParts(zone) }
                    VStack(alignment: .trailing, spacing: 0) { zoneParts(zone) }
                }
            } else {
                Text(manager.targetZone.map { "Target zone \($0)" } ?? "Waiting for zone")
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
            }
        }
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }

    @ViewBuilder
    private func zoneParts(_ zone: Int) -> some View {
        Text("Zone \(zone)")
            .font(.headline)
            .foregroundStyle(Ledger.ink)
        if let target = manager.targetZone {
            Text("target \(target)")
                .font(.footnote)
                .foregroundStyle(Ledger.ink2)
        }
    }
}

/// Zone settings, off the live screen: whether to tap above the target, and
/// the target for steps that don't set one.
@available(watchOS 27.0, *)
struct ZoneSettingsLink: View {
    @ObservedObject var manager: CardioWorkoutManager

    var body: some View {
        NavigationLink {
            List {
                Section {
                    Toggle("Tap above target", isOn: $manager.zoneCues)
                        .tint(Ledger.switchOn)
                    Picker("Default target", selection: Binding(get: { manager.record?.fallbackTargetZone ?? 0 },
                                                                set: manager.setFallbackZone)) {
                        Text("None").tag(0)
                        ForEach(1...5, id: \.self) { Text("Zone \($0)").tag($0) }
                    }
                } footer: {
                    Text("The default is the target for steps that don't set their own.")
                }
            }
            .navigationTitle("Zones")
        } label: {
            Label("Zone settings", systemImage: "heart.text.square")
                .font(.footnote)
                .foregroundStyle(Ledger.ink2)
        }
    }
}
