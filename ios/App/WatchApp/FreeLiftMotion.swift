import Foundation

struct FreeLiftMotionChoice {
    let id: String
    let family: String
    var priority: Int = 0
}

struct FreeLiftMotionSuggestion: Equatable {
    let id: String
    let reps: Int
    let personalized: Bool
    let confident: Bool
}

/// Unitless summaries of a bout survive a Watch restart. Raw wrist samples
/// live only in the detector's rolling window and are never logged or sent.
struct FreeLiftMotionSignature: Codable, Equatable {
    var arc: Double
    var rotation: Double
    var verticalShare: Double
    var period: Double
    var orientation: Double

    var valid: Bool {
        [arc, rotation, verticalShare, orientation].allSatisfy { (0...1).contains($0) } && (0.6...9).contains(period)
    }

    func distance(to other: Self) -> Double {
        let tempo = min(1, abs(log(period / other.period)))
        return 0.30 * abs(arc - other.arc) + 0.19 * abs(rotation - other.rotation)
            + 0.22 * abs(verticalShare - other.verticalShare) + 0.13 * tempo
            + 0.16 * abs(orientation - other.orientation)
    }
}

struct FreeLiftMotionCandidate: Identifiable, Codable, Equatable {
    var id = UUID()
    var sourceOwner: String?
    var reps: Int
    var durationSeconds: Double
    var rhythm: Double
    var signature: FreeLiftMotionSignature
}

private func dot(_ a: SIMD3<Double>, _ b: SIMD3<Double>) -> Double {
    a.x * b.x + a.y * b.y + a.z * b.z
}

private struct FreeLiftSample {
    let time: Double
    let gravity: SIMD3<Double>
    let gyro: SIMD3<Double>
    let acceleration: SIMD3<Double>
    var activity: Double {
        max(sqrt(dot(gyro, gyro)) / 0.40, sqrt(dot(acceleration, acceleration)) / 0.085)
    }
}

struct FreeLiftSetDetector {
    private var frames: [FreeLiftSample] = []
    private var activeEnd: Int?
    private var lastTime: Double?
    private var overflow = false

    // 12.5 Hz is ample for controlled lifting. Actual monotonic timestamps
    // establish cadence, independent of the Watch's callback frequency.
    private static let minimumSpacing = 0.065
    private static let restGap = 3.1
    private static let maxDuration = 150.0

    mutating func reset() { self = Self() }

    mutating func sample(time: Double, gravity: SIMD3<Double>, acceleration: SIMD3<Double>, gyro: SIMD3<Double>, locomotion: Bool = false) -> FreeLiftMotionCandidate? {
        if locomotion { reset(); return nil }
        guard time.isFinite, time > (lastTime ?? -.infinity) else { return nil }
        let norm = sqrt(dot(gravity, gravity))
        guard (0.65...1.35).contains(norm), dot(acceleration, acceleration) <= 25,
              dot(gyro, gyro) <= 900 else { reset(); return nil }
        if let previous = lastTime {
            if time - previous > 0.85 { reset() }
            else if time - previous < Self.minimumSpacing { return nil }
        }
        lastTime = time
        let frame = FreeLiftSample(time: time, gravity: gravity / norm, gyro: gyro, acceleration: acceleration)
        if overflow {
            // A long continuous bout (including walking between stations)
            // needs a real rest before a fresh candidate may begin.
            if frame.activity >= 1 { frames = [frame] }
            else if let last = frames.last, time - last.time >= Self.restGap { reset() }
            return nil
        }
        if let first = frames.first, activeEnd != nil, time - first.time > Self.maxDuration {
            frames = [frame]; activeEnd = nil; overflow = true
            return nil
        }
        frames.append(frame)
        if frame.activity >= 1 {
            activeEnd = frames.count - 1
        } else if let end = activeEnd {
            if time - frames[end].time >= Self.restGap { return finish() }
        } else if frames.count > 4 {
            frames.removeFirst()
        }
        return nil
    }

    mutating func finish() -> FreeLiftMotionCandidate? {
        defer { reset() }
        guard !overflow, let end = activeEnd, end > 0 else { return nil }
        // Picking up a dumbbell or racking it after a pause can extend the
        // apparent set by several rep periods. Count from the first sustained
        // movement through the last, preserving pauses inside that interval.
        var blockStart: Int?
        var previous: Int?
        var firstSustained: Int?
        var lastSustained: Int?
        for index in 0...end where frames[index].activity >= 1 {
            if let prior = previous, frames[index].time - frames[prior].time > 0.75 {
                blockStart = index
            }
            let start = blockStart ?? index
            blockStart = start
            if frames[index].time - frames[start].time >= 0.48 {
                firstSustained = firstSustained ?? start
                lastSustained = index
            }
            previous = index
        }
        guard let first = firstSustained, let last = lastSustained else { return nil }
        return Self.analyze(Array(frames[first...last]))
    }

    private static func analyze(_ frames: [FreeLiftSample]) -> FreeLiftMotionCandidate? {
        guard let first = frames.first, let last = frames.last, frames.count >= 20 else { return nil }
        let span = last.time - first.time
        guard span >= 2.2, span <= maxDuration else { return nil }
        let interval = span / Double(frames.count - 1)
        // Keep signed signals. Magnitudes alone turn the lift and the return
        // into two peaks and routinely double a set's rep count.
        var gravityAxes = Array(repeating: [Double](), count: 3)
        var gyroAxes = Array(repeating: [Double](), count: 3)
        var accelerationAxes = Array(repeating: [Double](), count: 3)
        var axisSpan = 0.0
        var angularPower = 0.0, accelerationPower = 0.0, verticalPower = 0.0, orientation = 0.0
        for frame in frames {
            for axis in 0..<3 {
                gravityAxes[axis].append(frame.gravity[axis])
                gyroAxes[axis].append(frame.gyro[axis])
                accelerationAxes[axis].append(frame.acceleration[axis])
            }
            angularPower += dot(frame.gyro, frame.gyro)
            accelerationPower += dot(frame.acceleration, frame.acceleration)
            let vertical = dot(frame.acceleration, frame.gravity)
            verticalPower += vertical * vertical
            orientation += abs(frame.gravity.z)
        }
        let count = Double(frames.count)
        var channels: [[Double]] = []
        // Center the signals so a stationary wrist orientation cannot mask
        // weak or irregular motion. Include only axes above sensor noise.
        for (axes, floor, scale) in [(gravityAxes, 0.055, 1.0), (gyroAxes, 0.14, 0.72), (accelerationAxes, 0.035, 0.45)] {
            for axis in axes {
                let mean = axis.reduce(0, +) / count
                let energy = sqrt(axis.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / count)
                if energy >= floor { channels.append(axis.map { ($0 - mean) / energy * scale }) }
            }
        }
        guard !channels.isEmpty else { return nil }
        for axis in gravityAxes {
            let sorted = axis.sorted()
            // Robust to the athlete racking the weight at the end.
            let delta = sorted[Int(0.95 * (count - 1))] - sorted[Int(0.05 * (count - 1))]
            axisSpan += delta * delta
        }
        let minLag = max(3, Int(ceil(0.6 / interval)))
        let maxLag = min(Int(9 / interval), Int(Double(frames.count) / 2.65))
        guard maxLag > minLag else { return nil }
        // An unbiased normalized autocorrelation. The strongest *early*
        // local peak close to the global maximum selects the fundamental
        // rather than a later multiple in an otherwise regular set.
        var scores = Array(repeating: 0.0, count: maxLag + 2)
        for lag in (minLag-1)...(maxLag+1) {
            var cross = 0.0, pre = 0.0, post = 0.0
            for series in channels {
                for i in lag..<series.count {
                    let a = series[i-lag], b = series[i]
                    cross += a * b
                    pre += a * a
                    post += b * b
                }
            }
            scores[lag] = cross / max(1e-8, sqrt(pre * post))
        }
        let peaks = (minLag...maxLag).filter {
            scores[$0] >= scores[$0-1] && scores[$0] > scores[$0+1] && scores[$0] >= 0.56
        }
        guard let best = peaks.map({ scores[$0] }).max(),
              let lag = peaks.first(where: { scores[$0] >= best - 0.09 }) else { return nil }
        let period = interval * Double(lag)
        let reps = Int((span / period).rounded())
        guard (3...80).contains(reps), (0.6...9).contains(period) else { return nil }
        // An early transient followed by motionless holding isn't a set.
        // Require movement within each third of the detected bout.
        let bin = frames.count / 3
        for i in 0..<3 {
            let slice = frames[(i*bin)..<(i == 2 ? frames.count : (i+1)*bin)]
            guard Double(slice.filter { $0.activity >= 1 }.count) / Double(slice.count) >= 0.16 else { return nil }
        }
        let signature = FreeLiftMotionSignature(arc: min(1, sqrt(axisSpan) / 1.8),
            rotation: min(1, sqrt(angularPower / count) / 3.5),
            verticalShare: min(1, verticalPower / max(0.00001, accelerationPower)),
            period: period, orientation: min(1, orientation / count))
        return FreeLiftMotionCandidate(reps: reps, durationSeconds: span, rhythm: scores[lag], signature: signature)
    }
}

enum FreeLiftMotionMemory {
    private struct Example: Codable {
        let id: UUID
        let movementID: String
        let signature: FreeLiftMotionSignature
        let detected: Int
        let confirmed: Int
    }
    private static let lock = NSLock()
    private static func key(_ owner: String) -> String { "ovt.freeLift.motion.v1." + owner }
    private static func examples(owner: String, defaults: UserDefaults, storage: PrivateWorkoutStorage) -> [Example] {
        guard !owner.isEmpty, let data = try? storage.read(key(owner), migrating: defaults), data.count < 180_000,
              let decoded = try? JSONDecoder().decode([Example].self, from: data) else { return [] }
        return decoded.suffix(160).filter { $0.signature.valid && (1...100).contains($0.detected) && (1...100).contains($0.confirmed) }
    }
    private static func save(_ examples: [Example], owner: String, defaults: UserDefaults, storage: PrivateWorkoutStorage) {
        if examples.isEmpty { try? storage.remove(key(owner), from: defaults) }
        else if let data = try? JSONEncoder().encode(examples) { try? storage.write(data, for: key(owner), replacing: defaults) }
    }

    static func learn(_ candidate: FreeLiftMotionCandidate, movementID: String, confirmedReps: Int, owner: String, defaults: UserDefaults = .standard, storage: PrivateWorkoutStorage = .local) {
        guard !owner.isEmpty, candidate.sourceOwner == nil || candidate.sourceOwner == owner,
              !movementID.isEmpty, movementID.utf8.count <= 100,
              candidate.signature.valid, (1...100).contains(candidate.reps), (1...100).contains(confirmedReps) else { return }
        lock.lock(); defer { lock.unlock() }
        var all = examples(owner: owner, defaults: defaults, storage: storage)
        all.removeAll { $0.id == candidate.id }
        // Bound both the owner footprint and influence of a single exercise.
        let mine = all.filter { $0.movementID == movementID }
        let expired = Set(mine.dropLast(9).map(\.id))
        all.removeAll { expired.contains($0.id) }
        all.append(Example(id: candidate.id, movementID: movementID, signature: candidate.signature,
                           detected: candidate.reps, confirmed: confirmedReps))
        save(Array(all.suffix(160)), owner: owner, defaults: defaults, storage: storage)
    }

    static func forget(candidateID: UUID, owner: String, defaults: UserDefaults = .standard, storage: PrivateWorkoutStorage = .local) {
        guard !owner.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        let all = examples(owner: owner, defaults: defaults, storage: storage)
        if all.contains(where: { $0.id == candidateID }) {
            save(all.filter { $0.id != candidateID }, owner: owner, defaults: defaults, storage: storage)
        }
    }

    static func erase(owner: String, defaults: UserDefaults = .standard, storage: PrivateWorkoutStorage = .local) {
        guard !owner.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        try? storage.remove(key(owner), from: defaults)
    }

    /// Wrist signals have family-level specificity. A context preference can
    /// break a tie; only independent, close confirmations earn a personal match.
    static func rank(_ candidate: FreeLiftMotionCandidate, choices: [FreeLiftMotionChoice], owner: String,
                     defaults: UserDefaults = .standard, storage: PrivateWorkoutStorage = .local) -> [FreeLiftMotionSuggestion] {
        guard !owner.isEmpty, candidate.sourceOwner == nil || candidate.sourceOwner == owner,
              candidate.signature.valid, (1...100).contains(candidate.reps), candidate.rhythm.isFinite else { return [] }
        lock.lock()
        let samples = examples(owner: owner, defaults: defaults, storage: storage)
        lock.unlock()
        let grouped = Dictionary(grouping: samples, by: \.movementID)
        let templates: [String: (arc: Double, rotation: Double, vertical: Double)] = [
            "curl": (0.72, 0.45, 0.52), "raise": (0.66, 0.34, 0.36), "triceps": (0.55, 0.40, 0.58),
            "press": (0.20, 0.18, 0.80), "squat": (0.08, 0.10, 0.92), "row": (0.36, 0.31, 0.46),
            "hinge": (0.28, 0.15, 0.84), "pull": (0.19, 0.23, 0.77),
        ]
        let signal = candidate.signature
        var ranked: [(id: String, score: Double, repetitions: Int, matches: Int, closeness: Double, order: Int)] = []
        var seen = Set<String>()
        for (order, choice) in choices.enumerated() {
            guard let family = templates[choice.family], seen.insert(choice.id).inserted else { continue }
            let error = abs(signal.arc - family.arc) * 0.52 + abs(signal.rotation - family.rotation) * 0.18
                + abs(signal.verticalShare - family.vertical) * 0.30
            let prior = 0.35 * (1 - error) + Double(min(3, max(0, choice.priority))) * 0.045
            let close = (grouped[choice.id] ?? []).map { (example: $0, distance: signal.distance(to: $0.signature)) }
                .filter { $0.distance < 0.18 }.sorted { $0.distance < $1.distance }.prefix(3)
            let matches = close.count
            let closeness = close.reduce(0.0) { $0 + (1 - $1.distance / 0.18) } / Double(max(1, matches))
            let score = prior + closeness * (matches >= 2 ? 0.57 : 0.21)
            // Apply a rep-count correction only after repeated local examples
            // agree on a bias. Leave ambiguous corrections for manual review.
            var reps = candidate.reps
            if matches >= 2 {
                let ratios = close.map { Double($0.example.confirmed) / Double($0.example.detected) }.sorted()
                if let lo = ratios.first, let hi = ratios.last, hi - lo <= 0.23 {
                    reps = min(100, max(1, Int((Double(reps) * max(0.5, min(2, ratios[ratios.count / 2]))).rounded())))
                }
            }
            ranked.append((choice.id, score, reps, matches, closeness, order))
        }
        ranked.sort { $0.score == $1.score ? $0.order < $1.order : $0.score > $1.score }
        let closestAlternative = ranked.dropFirst().map(\.closeness).max() ?? 0
        return ranked.prefix(3).enumerated().map { index, item in
            let next = ranked.count > 1 ? ranked[1].score : 0
            // Workout order can break a tie for presentation. It cannot
            // distinguish two exercises with the same learned wrist pattern.
            let separated = item.closeness >= 0.50 && item.closeness - closestAlternative >= 0.15
            return FreeLiftMotionSuggestion(id: item.id, reps: item.repetitions, personalized: item.matches >= 2,
                confident: index == 0 && separated && item.matches >= 2 && candidate.rhythm >= 0.70 && item.score - next >= 0.12)
        }
    }
}
