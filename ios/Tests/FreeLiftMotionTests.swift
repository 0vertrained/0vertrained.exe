import Foundation

@main
struct FreeLiftMotionTests {
    /// Curls rotate the wrist through an arc. A press can translate the
    /// wrist with almost no rotation. Both movement types must segment.
    static func bout(reps: Int, period: Double, vertical: Bool = false, walking: Bool = false,
                     rest: Double = 4, varying: Bool = false) -> (FreeLiftSetDetector, [FreeLiftMotionCandidate]) {
        var detector = FreeLiftSetDetector()
        var found: [FreeLiftMotionCandidate] = []
        var phase = 0.0
        let liftFrames = Int((Double(reps) * period * 25).rounded())
        for index in 0..<(25 + liftFrames + Int(rest * 25)) {
            let lifting = index >= 25 && index < (25 + liftFrames)
            let elapsed = Double(index - 25) / 25
            let variation = varying ? 1 + 0.07 * sin(elapsed / 3) : 1.0
            if lifting { phase += (2 * .pi / (25 * period)) * variation }
            let angle = !vertical && lifting ? 0.72 * (1 - cos(phase)) : 0
            let g = SIMD3<Double>(sin(angle), 0, -cos(angle))
            let a: SIMD3<Double> = lifting ? (vertical ? g * (0.22 * cos(phase)) : SIMD3(0.12 * sin(phase), 0.10 * cos(phase), 0)) : .zero
            let gyro = SIMD3<Double>(0, lifting && !vertical ? (0.72 * 2 * .pi / period * sin(phase)) : 0, 0)
            if let event = detector.sample(time: Double(index) / 25, gravity: g, acceleration: a, gyro: gyro, locomotion: walking) { found.append(event) }
        }
        return (detector, found)
    }

    static func main() throws {
        let curl = bout(reps: 8, period: 1.85)
        precondition(curl.1.count == 1 && curl.1[0].reps == 8, "one completed rotating set")
        let press = bout(reps: 6, period: 2.45, vertical: true)
        precondition(press.1.count == 1 && press.1[0].reps == 6, "translation with a stationary wrist")
        let varied = bout(reps: 8, period: 2.3, varying: true)
        precondition(varied.1.count == 1 && abs(varied.1[0].reps - 8) <= 1)
        precondition(bout(reps: 1, period: 3).1.isEmpty && bout(reps: 2, period: 2).1.isEmpty)
        precondition(bout(reps: 30, period: 0.97, walking: true).1.isEmpty)
        var (inProgress, automatic) = bout(reps: 10, period: 1.45, rest: 0)
        precondition(automatic.isEmpty)
        precondition(inProgress.finish()?.reps == 10)
        precondition(inProgress.finish() == nil)
        var scanner = FreeLiftSetDetector()
        for i in 0..<200 {
            precondition(scanner.sample(time: Double(i) / 20, gravity: SIMD3(0, 0, -1), acceleration: .zero, gyro: .zero) == nil)
        }
        precondition(scanner.finish() == nil)
        var interrupted = bout(reps: 6, period: 2, rest: 0).0
        _ = interrupted.sample(time: 1200, gravity: SIMD3(0, 0, -1), acceleration: .zero, gyro: .zero)
        precondition(interrupted.finish() == nil, "sensor hiatus breaks the old bout")
        var invalid = bout(reps: 5, period: 2, rest: 0).0
        _ = invalid.sample(time: 12, gravity: SIMD3(.nan, 0, -1), acceleration: .zero, gyro: .zero)
        precondition(invalid.finish() == nil)
        // Sixteen seconds of lifting, a pause, then a 240 ms bump while
        // racking must not look like an extra one or two repetitions.
        var reracked = bout(reps: 8, period: 2, rest: 0).0
        var afterRack: FreeLiftMotionCandidate?
        for i in 0..<165 {
            let t = Double(i) / 25
            let racking = (2.4..<2.64).contains(t)
            if let result = reracked.sample(time: 17 + t, gravity: SIMD3(0, 0, -1),
                                            acceleration: racking ? SIMD3(0.33, 0.1, 0) : .zero,
                                            gyro: racking ? SIMD3(0, 0.6, 0) : .zero) {
                afterRack = result
            }
        }
        precondition(afterRack?.reps == 8)

        let owner = "fixture/one"
        let suite = "motion-test-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        let storage = PrivateWorkoutStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent(suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: storage.directory)
        }
        let choices = [FreeLiftMotionChoice(id: "dumbbell-curl", family: "curl"),
                       FreeLiftMotionChoice(id: "cable-curl", family: "curl"),
                       FreeLiftMotionChoice(id: "back-squat", family: "squat"),
                       FreeLiftMotionChoice(id: "dumbbell-curl", family: "curl"),
                       FreeLiftMotionChoice(id: "dead-hang", family: "")]
        let observed = try JSONDecoder().decode(FreeLiftMotionCandidate.self, from: JSONEncoder().encode(curl.1[0]))
        func rank(_ user: String) -> [FreeLiftMotionSuggestion] {
            FreeLiftMotionMemory.rank(observed, choices: choices, owner: user, defaults: defaults, storage: storage)
        }
        precondition(rank(owner).allSatisfy { !$0.personalized && !$0.confident })
        precondition(rank(owner).filter { $0.id == "dumbbell-curl" }.count == 1)
        precondition(!rank(owner).contains { $0.id == "dead-hang" })
        var confirmation = observed
        let first = confirmation.id
        // Replaying the same confirmation must not manufacture confidence.
        for _ in 0..<2 { FreeLiftMotionMemory.learn(confirmation, movementID: "cable-curl", confirmedReps: 10, owner: owner, defaults: defaults, storage: storage) }
        precondition(rank(owner).first?.personalized == false)
        confirmation.id = UUID()
        FreeLiftMotionMemory.learn(confirmation, movementID: "cable-curl", confirmedReps: 10, owner: owner, defaults: defaults, storage: storage)
        precondition(rank(owner).first == FreeLiftMotionSuggestion(id: "cable-curl", reps: 10, personalized: true, confident: true))
        precondition(rank("other").allSatisfy { !$0.personalized && $0.reps == 8 })
        var wrongOwner = observed
        wrongOwner.sourceOwner = owner
        FreeLiftMotionMemory.learn(wrongOwner, movementID: "cable-curl", confirmedReps: 14, owner: "other", defaults: defaults, storage: storage)
        wrongOwner.id = UUID()
        FreeLiftMotionMemory.learn(wrongOwner, movementID: "cable-curl", confirmedReps: 14, owner: "other", defaults: defaults, storage: storage)
        precondition(rank("other").allSatisfy { !$0.personalized })
        precondition(FreeLiftMotionMemory.rank(wrongOwner, choices: choices, owner: "other", defaults: defaults, storage: storage).isEmpty)
        // Similar motion labeled as a second exercise stays ambiguous.
        for _ in 0..<2 {
            var duplicate = confirmation; duplicate.id = UUID()
            FreeLiftMotionMemory.learn(duplicate, movementID: "dumbbell-curl", confirmedReps: 8, owner: owner, defaults: defaults, storage: storage)
        }
        precondition(rank(owner).allSatisfy { !$0.confident })
        var scheduled = choices
        scheduled[1].priority = 3
        let ambiguous = FreeLiftMotionMemory.rank(observed, choices: scheduled, owner: owner, defaults: defaults, storage: storage)
        precondition(ambiguous.first?.id == "cable-curl" && ambiguous.allSatisfy { !$0.confident },
                     "a template can reorder equivalent signatures but cannot identify the exercise")
        FreeLiftMotionMemory.forget(candidateID: first, owner: owner, defaults: defaults, storage: storage)
        precondition(rank(owner).first(where: { $0.id == "cable-curl" })?.personalized == false)
        FreeLiftMotionMemory.erase(owner: owner, defaults: defaults, storage: storage)
        precondition(rank(owner).allSatisfy { !$0.personalized })
        print("Free lift motion: segmentation, interruption, gait exclusion, ambiguity, learned corrections, deduplication, isolation and undo passed")
    }
}
