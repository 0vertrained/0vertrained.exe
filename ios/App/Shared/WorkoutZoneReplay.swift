import Foundation

/// Half-open intervals of measured effort, relative to the workout start in seconds.
/// A missing interval represents missing evidence. Target zero means unprescribed effort.
struct WorkoutZoneReplay: Codable, Equatable {
    private(set) var version = 1
    private(set) var spans: [[Int]] = []
    private static let limit = 2048

    init() {}

    // The enclosing workout is still usable if its optional replay was damaged
    // or was produced by a newer version. Start measuring a fresh trace.
    init(from decoder: Decoder) throws {
        guard let fields = try? decoder.container(keyedBy: CodingKeys.self),
              (try? fields.decode(Int.self, forKey: .version)) == version,
              var rows = try? fields.nestedUnkeyedContainer(forKey: .spans) else { return }
        var decoded: [[Int]] = []
        var end = 0
        while !rows.isAtEnd {
            guard decoded.count < Self.limit, let row = try? rows.decode([Int].self), row.count == 4,
                  row[0] >= end, row[1] > row[0], row[1] <= Int(Int32.max),
                  (1...9).contains(row[2]), (0...9).contains(row[3]) else { return }
            decoded.append(row)
            end = row[1]
        }
        spans = decoded
    }

    mutating func append(from: Int, to: Int, zone: Int, target: Int) {
        guard from >= 0, to > from, (1...9).contains(zone), (0...9).contains(target) else { return }
        if let last = spans.last {
            guard from >= last[1] else { return }
            if from == last[1], zone == last[2], target == last[3] {
                spans[spans.count - 1][1] = to
                return
            }
        }
        // Bound the size of the offline queue and its HealthKit metadata counterpart.
        if spans.count < Self.limit { spans.append([from, to, zone, target]) }
    }
}

/// Transient observations deliberately restart after a pause, relaunch or sensor dropout.
struct WorkoutZoneCoach {
    static let freshness = 15.0
    private(set) var currentZone: Int?
    private(set) var sampledAt: Double?
    private var target = 0
    private var aboveSince: Double?
    private var cued = false

    func isFresh(at seconds: Double) -> Bool {
        guard let sampledAt else { return false }
        return seconds >= sampledAt && seconds - sampledAt <= Self.freshness
    }

    /// Return true once per sustained excursion. Record only intervals bracketed by sensor readings.
    mutating func observe(zone: Int, target nextTarget: Int, at seconds: Double, replay: inout WorkoutZoneReplay) -> Bool {
        guard seconds.isFinite, seconds >= 0, seconds <= Double(Int32.max), (1...9).contains(zone),
              sampledAt.map({ seconds >= $0 }) ?? true else { return false }
        if let previous = sampledAt, let previousZone = currentZone, isFresh(at: seconds) {
            // Targets can change at a step boundary between readings. Exclude that interval
            // from target scoring rather than credit it entirely to either prescription.
            replay.append(from: Int(previous), to: Int(seconds), zone: previousZone, target: target == nextTarget ? target : 0)
        } else {
            aboveSince = nil
            cued = false
        }
        if nextTarget != target || nextTarget == 0 || zone <= nextTarget {
            aboveSince = nil
            cued = false
        }
        currentZone = zone
        sampledAt = seconds
        target = nextTarget
        guard target > 0, zone > target else { return false }
        if aboveSince == nil { aboveSince = seconds }
        guard !cued, let since = aboveSince, seconds - since >= 20 else { return false }
        cued = true
        return true
    }
}
