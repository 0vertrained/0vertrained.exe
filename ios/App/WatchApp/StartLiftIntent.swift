import AppIntents
import SwiftUI

enum LiftWorkoutStyle: String, AppEnum {
    // Keep the stored "today" choice working after upgrading the watch.
    case today, lift, cardio, rehearsal
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Workout"
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .today: "Next queued workout", .lift: "Planned lift", .cardio: "Planned cardio", .rehearsal: "Race rehearsal"
    ]
}

struct StartLiftIntent: StartWorkoutIntent {
    static var title: LocalizedStringResource = "Start a 0VERTRAINED workout"
    static var suggestedWorkouts: [Self] { [.init(), .init(.lift), .init(.cardio), .init(.rehearsal)] }
    static var openAppWhenRun: Bool { true }
    @Parameter(title: "Workout") var workoutStyle: LiftWorkoutStyle
    init() { workoutStyle = .today }
    init(_ style: LiftWorkoutStyle) { workoutStyle = style }
    var displayRepresentation: DisplayRepresentation { LiftWorkoutStyle.caseDisplayRepresentations[workoutStyle] ?? "Next queued workout" }

    @MainActor
    func perform() async throws -> some IntentResult {
        let store = SessionStore.shared, cardio = CardioWorkoutManager.shared, lifting = WorkoutManager.shared
        // A restored Health session takes precedence over any new request.
        guard store.athleteOwner != nil, !cardio.isActive, !lifting.blocksCardioStart,
              store.rehearsalAttempt == nil, !cardio.hasSavedRecord else { return .result() }
        if let active = store.activeLift {
            if active.healthStartedAt != nil { lifting.recover(); return .result() }
            guard workoutStyle == .today || workoutStyle == .lift else { return .result() }
            if active.free == nil {
                store.actionExercise = active.exercise ?? active.plan.keys.first { key in
                    active.plan.exercise(key)?.skipped != true && store.nextOpenSet(for: key) != nil
                }
            }
            lifting.start()
            return .result()
        }
        if workoutStyle == .today, let queued = store.queuedFreeWorkouts.first,
           let template = FreeLiftCatalog.bundled.workouts.first(where: { $0.id == queued.templateID }) {
            _ = store.beginFreeLift(template, queuedID: queued.id)
        } else if let plan = store.actionPlan, plan.date == SessionStore.dateKey(Date()),
                  let slot = store.actionSlot(in: plan, matching: workoutStyle == .today ? nil : workoutStyle.rawValue) {
            if let section = plan.sessions.first(where: { "lift:" + $0.id == slot }) {
                store.beginActionLift(section.id, plan: plan)
            } else if let run = plan.cardioWorkouts.first(where: { "cardio:" + $0.id == slot }) {
                cardio.start(run)
            } else if let course = plan.rehearsal, "rehearsal:" + course.id == slot {
                cardio.start(course.run, rehearsal: course)
            }
        }
        return .result()
    }
}

struct ConfirmWorkoutActionIntent: AppIntent {
    static var title: LocalizedStringResource = "Confirm set or checkpoint"
    @Parameter(title: "Current action") var token: String
    init() {}
    init(_ id: UUID) { token = id.uuidString }
    @MainActor
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: token) { WristActionDispatcher.shared.perform(id) }
        return .result()
    }
}

@MainActor
private final class WristActionDispatcher {
    static let shared = WristActionDispatcher()
    static let pressed = Notification.Name("OTWorkoutActionPressed")
    private var gate = WristActionGate()
    func arm(_ key: String) {
        let id = gate.arm(key)
        // Using the synchronous donation keeps rapid changes in presentation order.
        _ = StartLiftIntent().donate(result: .result(actionButtonIntent: ConfirmWorkoutActionIntent(id)))
    }
    func disarm(_ key: String) { gate.disarm(key) }
    func perform(_ id: UUID) {
        if let key = gate.consume(id, uptime: ProcessInfo.processInfo.systemUptime) {
            NotificationCenter.default.post(name: Self.pressed, object: key)
        }
    }
}

/// Link the current on-screen action to the hardware button. Its handler is
/// the very same logger or checkpoint operation that the touch control uses.
extension View {
    func wristWorkoutAction(_ key: String?, perform: @escaping () -> Void) -> some View {
        onChange(of: key, initial: true) { old, new in
            if let old { WristActionDispatcher.shared.disarm(old) }
            if let new { WristActionDispatcher.shared.arm(new) }
        }
        .onDisappear { if let key { WristActionDispatcher.shared.disarm(key) } }
        .onReceive(NotificationCenter.default.publisher(for: WristActionDispatcher.pressed)) { notification in
            guard let key, notification.object as? String == key else { return }
            perform()
        }
    }
}
