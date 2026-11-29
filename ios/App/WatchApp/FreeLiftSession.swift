import Foundation

struct FreeLiftSet: Codable, Equatable, Identifiable {
    let id: String
    let movementID: String
    let values: [String: Double]
    let at: String
}

/// Only confirmed sets enter snapshots. The pending estimate survives a restart
/// in the same owner-scoped journal but is never sent to the phone.
struct FreeLiftSession: Codable {
    static let limit = 120
    var templateID: String?
    var sets: [FreeLiftSet] = []
    var pending: FreeLiftMotionCandidate?
    var pendingAt: String?
    var revision = 0

    static func fields(for mode: String) -> [PlanField] {
        let reps = PlanField(prop: "reps", label: "Repetitions", unit: "reps", step: 1, max: 1000, required: true)
        let weight = PlanField(prop: "weight", label: "Weight in pounds", unit: "lb", step: 1, max: 2000, required: mode == "loaded_reps")
        switch mode {
        case "loaded_reps", "bodyweight_reps": return [reps, weight]
        case "assisted_reps":
            return [reps, PlanField(prop: "assistance", label: "Assistance in pounds", unit: "lb assist", step: 1, max: 2000, required: true)]
        case "timed_hold":
            return [PlanField(prop: "duration", label: "Duration in seconds", unit: "sec", step: 1, max: 86400, required: true), weight]
        case "carry":
            return [PlanField(prop: "distance", label: "Distance in meters", unit: "m", step: 1, max: 100000, required: true), weight]
        default: return []
        }
    }

    static func valid(_ values: [String: Double], mode: String) -> Bool {
        let fields = fields(for: mode)
        guard !fields.isEmpty, Set(values.keys).isSubset(of: Set(fields.map(\.prop))) else { return false }
        return fields.allSatisfy { field in
            guard let value = values[field.prop] else { return !field.required }
            guard value.isFinite, value >= 0, value <= field.max else { return false }
            if field.prop == "reps", value.rounded() != value { return false }
            return !field.required || value > 0 || field.prop == "assistance"
        }
    }

    /// Reuse only a prior confirmed performance in the same tracking mode.
    /// Motion supplies the estimate; the strap cannot measure the external load.
    static func quickLogValues(for suggestion: FreeLiftMotionSuggestion, mode: String,
                               lastValues: [String: Double]) -> [String: Double]? {
        guard suggestion.confident, suggestion.personalized,
              ["loaded_reps", "assisted_reps", "bodyweight_reps"].contains(mode),
              valid(lastValues, mode: mode) else { return nil }
        var values = lastValues
        values["reps"] = Double(suggestion.reps)
        return valid(values, mode: mode) ? values : nil
    }

    mutating func confirm(_ set: FreeLiftSet, mode: String, candidateID: UUID?) -> Bool {
        guard sets.count < Self.limit, pending?.id == candidateID,
              candidateID.map({ $0.uuidString == set.id }) != false,
              !sets.contains(where: { $0.id == set.id }), Self.valid(set.values, mode: mode) else { return false }
        sets.append(set)
        pending = nil
        pendingAt = nil
        revision += 1
        return true
    }

    mutating func undo(id: String) -> Bool {
        guard sets.last?.id == id else { return false }
        sets.removeLast()
        revision += 1
        return true
    }
}

struct FreeLiftSnapshot: Encodable {
    let v = 1
    let type = "freeLift"
    let id: String
    let owner: String
    let date: String
    let workoutID: String
    let revision: Int
    let startedAt: String
    let at: String
    let finished: Bool
    let title: String?
    let templateID: String?
    let sets: [FreeLiftSet]
    var endedAt: String?
    var durationSeconds: Int?
    var averageHeartRate: Double?
    var activeEnergy: Double?
}
