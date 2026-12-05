import Combine
import CoreMotion
import Foundation

// Owned by one motion session. Only the serial input queue touches the
// detector; the main queue owns presentation, sensor lifecycle and receipt.
private final class FreeLiftCapture {
    var detector = FreeLiftSetDetector()
    var received = false
    var offered = false
    var locomotion = false
}

final class FreeLiftMotionSession: ObservableObject {
    @Published private(set) var candidate: FreeLiftMotionCandidate?
    @Published private(set) var status = "Ready"
    @Published private(set) var isListening = false
    #if MOTION_RECORDER && DEBUG
    // The personal build's recorder owns the one motion manager. It hands
    // this listener the 25 Hz asked for below, and the activity updates.
    private let motion = MotionRecorderFeed("free")
    private let activity = MotionRecorderActivityFeed()
    #else
    private let motion = CMMotionManager()
    private let activity = CMMotionActivityManager()
    #endif
    private let input: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "0vertrained.free-lift.motion"
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .userInitiated
        return queue
    }()
    private var capture: FreeLiftCapture?
    private var owner: String?
    private var startupTimeout: DispatchWorkItem?
    private var accessCheck: DispatchWorkItem?
    private var reading = false

    deinit {
        startupTimeout?.cancel()
        accessCheck?.cancel()
        motion.stopDeviceMotionUpdates()
        activity.stopActivityUpdates()
    }

    func start(owner: String) {
        if isListening && self.owner == owner { return }
        stop()
        guard !owner.isEmpty else { status = "Open the iPhone app to load your account."; return }
        guard motion.isDeviceMotionAvailable else { status = "Motion unavailable. Log sets manually."; return }
        // With Motion & Fitness off for the app, no sensor of either kind starts.
        let step = MotionAccess.current.step(canAsk: CMMotionActivityManager.isActivityAvailable())
        if step == .stop { status = MotionAccess.offText; return }
        self.owner = owner
        let capture = FreeLiftCapture()
        self.capture = capture
        isListening = true
        // On a Watch that was never asked, this is what shows the system's question.
        if CMMotionActivityManager.isActivityAvailable() {
            activity.startActivityUpdates(to: input) { state in
                guard let state else { return }
                capture.locomotion = state.confidence == .high && (state.walking || state.running || state.cycling || state.automotive)
                if capture.locomotion { capture.detector.reset() }
            }
        }
        // Until the athlete has answered, wrist motion isn't read.
        if step == .read { read(for: capture) } else { status = MotionAccess.waitingText }
        checkAccess(for: capture)
    }

    // The only place device motion starts.
    private func read(for capture: FreeLiftCapture) {
        reading = true
        status = "Listening for 3 or more rhythmic reps."
        let timeout = DispatchWorkItem { [weak self, weak capture] in
            guard let self, let capture, self.capture === capture else { return }
            self.stop()
            self.status = "No motion samples. Retry or log manually."
        }
        startupTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timeout)
        motion.deviceMotionUpdateInterval = 1.0 / 25
        motion.startDeviceMotionUpdates(to: input) { [weak self] sample, error in
            guard let sample, error == nil else {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.capture === capture else { return }
                    self.stop()
                    self.status = "Motion interrupted. Retry or log manually."
                }
                return
            }
            if !capture.received {
                capture.received = true
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.capture === capture else { return }
                    self.startupTimeout?.cancel()
                    self.startupTimeout = nil
                }
            }
            guard !capture.offered else { return }
            let gravity = sample.gravity, acceleration = sample.userAcceleration, rotation = sample.rotationRate
            if let found = capture.detector.sample(time: sample.timestamp, gravity: SIMD3(gravity.x, gravity.y, gravity.z),
                acceleration: SIMD3(acceleration.x, acceleration.y, acceleration.z), gyro: SIMD3(rotation.x, rotation.y, rotation.z),
                locomotion: capture.locomotion) {
                capture.offered = true
                DispatchQueue.main.async { [weak self] in self?.offer(found, for: capture) }
            }
        }
    }

    // Looks at the athlete's Motion & Fitness choice again every 2 seconds
    // for as long as this capture is the current one.
    private func checkAccess(for capture: FreeLiftCapture) {
        let check = DispatchWorkItem { [weak self, weak capture] in
            guard let self, let capture, self.capture === capture else { return }
            switch MotionAccess.current.step(canAsk: CMMotionActivityManager.isActivityAvailable()) {
            case .stop:
                self.stop()
                self.status = MotionAccess.offText
                return
            case .read:
                if !self.reading { self.read(for: capture) }
            case .wait:
                break
            }
            self.checkAccess(for: capture)
        }
        accessCheck = check
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: check)
    }

    private func offer(_ found: FreeLiftMotionCandidate, for capture: FreeLiftCapture) {
        guard self.capture === capture, let owner else { return }
        var owned = found
        owned.sourceOwner = owner
        stop()
        status = "Set ready to review"
        candidate = owned
    }

    func stop() {
        startupTimeout?.cancel()
        startupTimeout = nil
        accessCheck?.cancel()
        accessCheck = nil
        reading = false
        capture = nil
        owner = nil
        motion.stopDeviceMotionUpdates()
        activity.stopActivityUpdates()
        isListening = false
        candidate = nil
        status = "Ready"
    }

    func finishCurrentSet() {
        guard let capture else { return }
        input.addOperation { [weak self] in
            guard !capture.offered else { return }
            if let found = capture.detector.finish() {
                capture.offered = true
                DispatchQueue.main.async { [weak self] in self?.offer(found, for: capture) }
            } else {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.capture === capture else { return }
                    self.status = "No clear rep pattern. Log manually or keep lifting."
                }
            }
        }
    }

    func rank(_ candidate: FreeLiftMotionCandidate, choices: [FreeLiftMotionChoice], owner: String) -> [FreeLiftMotionSuggestion] {
        FreeLiftMotionMemory.rank(candidate, choices: choices, owner: owner)
    }

    func learn(_ candidate: FreeLiftMotionCandidate, movementID: String, confirmedReps: Int, owner: String) {
        FreeLiftMotionMemory.learn(candidate, movementID: movementID, confirmedReps: confirmedReps, owner: owner)
    }
}
