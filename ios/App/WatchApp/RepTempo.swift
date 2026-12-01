import Foundation

/// Estimated moving time in each direction from the wrist, in seconds.
struct RepTempo: Codable, Equatable {
    let lift: Double
    let lower: Double

    var total: Double { lift + lower }
    var plausible: Bool { (0.18...6).contains(lift) && (0.18...6).contains(lower) }
    static let unchanged = RepTempo(lift: 1, lower: 1)

    func scaled(by scale: RepTempo) -> RepTempo {
        RepTempo(lift: lift * scale.lift, lower: lower * scale.lower)
    }

    static func median(_ values: [Double]) -> Double {
        let sorted = values.sorted()
        guard !sorted.isEmpty else { return 0 }
        let middle = sorted.count / 2
        return sorted.count.isMultiple(of: 2) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
    }

    static func typical(_ reps: [RepTempo]) -> RepTempo {
        RepTempo(lift: median(reps.map(\.lift)), lower: median(reps.map(\.lower)))
    }
}

struct RepTempoSummary: Equatable {
    let typical: RepTempo
    let opening: Double?
    let closing: Double?

    init?(reps: [RepTempo], confirmedCount: Int, scale: RepTempo = .unchanged) {
        guard (3...100).contains(confirmedCount), reps.count == confirmedCount,
              reps.allSatisfy(\.plausible) else { return nil }
        let times = reps.map { $0.scaled(by: scale) }
        typical = .typical(times)
        // Groups don't overlap. Compare the actual total for each rep.
        let group = min(3, times.count / 2)
        opening = group >= 2 ? RepTempo.median(times.prefix(group).map(\.total)) : nil
        closing = group >= 2 ? RepTempo.median(times.suffix(group).map(\.total)) : nil
    }
}
