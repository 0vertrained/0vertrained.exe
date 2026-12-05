#if os(watchOS)
import CoreMotion
#endif

/// The athlete's Motion & Fitness choice for this app. The rep counter and
/// free lifting read wrist motion only while it isn't off.
enum MotionAccess: Equatable {
    case allowed, notAsked, off

    /// One answer the system holds: for activity updates, or for the motion
    /// sensors on a watchOS that answers for them separately.
    enum Answer: Equatable, CaseIterable { case notAsked, restricted, refused, allowed }

    /// What a reader does next. `wait` leaves the sensor off until the
    /// athlete has answered the system's question.
    enum Step: Equatable { case stop, read, wait }

    static let offText = "Motion & Fitness is off for this app, so wrist motion isn’t read. Turn it on in privacy settings to count reps and find sets."
    static let waitingText = "Allow Motion & Fitness to find sets, or log sets manually."

    /// One refusal or system-wide restriction is enough to turn reading off.
    /// `sensors` is nil on a watchOS with no separate answer for the sensors.
    static func decide(activity: Answer, sensors: Answer?) -> MotionAccess {
        let answers = [activity, sensors]
        if answers.contains(.refused) || answers.contains(.restricted) { return .off }
        return answers.contains(.allowed) ? .allowed : .notAsked
    }

    /// `canAsk`: starting activity updates here can put the system's question
    /// to the athlete. A reader that can't ask reads until the answer is no.
    func step(canAsk: Bool) -> Step {
        switch self {
        case .off: return .stop
        case .allowed: return .read
        case .notAsked: return canAsk ? .wait : .read
        }
    }
}

#if os(watchOS)
extension MotionAccess {
    /// Reads the system's answers and nothing else: no manager is made and no
    /// sensor is touched, so checking can't itself ask or read.
    static var current: MotionAccess {
        var sensors: Answer?
        if #available(watchOS 27.2, *) { sensors = answer(CMMotionManager.authorizationStatus) }
        return decide(activity: answer(CMMotionActivityManager.authorizationStatus()), sensors: sensors)
    }

    private static func answer(_ status: CMAuthorizationStatus) -> Answer {
        switch status {
        case .notDetermined: return .notAsked
        case .restricted: return .restricted
        case .denied: return .refused
        case .authorized: return .allowed
        @unknown default: return .notAsked
        }
    }
}
#endif
