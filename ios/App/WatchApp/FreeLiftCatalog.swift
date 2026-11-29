import Foundation

struct FreeLiftMovement: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let group: String
    let equipment: String
    let trackingMode: String
    let aliases: [String]
    let perSide: Bool
    /// Absent for movements whose wrist motion is unreliable for recognition.
    let motionFamily: String?
}

struct FreeLiftWorkoutStep: Decodable, Equatable {
    let movementID: String
    let sets: Int
    let target: String
}

struct FreeLiftWorkout: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let description: String
    let steps: [FreeLiftWorkoutStep]
    var movementIDs: [String] { steps.map(\.movementID) }
}

struct FreeLiftCatalog: Decodable {
    let version: Int
    let movements: [FreeLiftMovement]
    let workouts: [FreeLiftWorkout]
    private let searchText: [String]

    private enum CodingKeys: String, CodingKey { case version, movements, workouts }

    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        self.init(version: try data.decode(Int.self, forKey: .version),
                  movements: try data.decode([FreeLiftMovement].self, forKey: .movements),
                  workouts: try data.decode([FreeLiftWorkout].self, forKey: .workouts))
    }

    private init(version: Int, movements: [FreeLiftMovement], workouts: [FreeLiftWorkout]) {
        self.version = version
        self.movements = movements
        self.workouts = workouts
        searchText = movements.map { move in
            let labels = [move.name, move.equipment, move.group] + move.aliases + (move.perSide ? ["unilateral per side"] : [])
            return Self.normalized(labels.joined(separator: " "))
        }
    }

    // The Watch needs to start a gym session before the iPhone is reachable.
    static let bundled: FreeLiftCatalog = {
        guard let url = Bundle.main.url(forResource: "FreeLiftCatalog", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let catalog = try? JSONDecoder().decode(FreeLiftCatalog.self, from: data),
              catalog.version == 1 else { return FreeLiftCatalog(version: 1, movements: [], workouts: []) }
        return catalog
    }()

    func movement(id: String) -> FreeLiftMovement? {
        movements.first { $0.id == id }
    }

    func search(_ query: String) -> [FreeLiftMovement] {
        let terms = Self.normalized(query).split(separator: " ").map(String.init)
        guard !terms.isEmpty else { return movements }
        return zip(movements, searchText).compactMap { movement, text in
            terms.allSatisfy { text.contains($0) } ? movement : nil
        }
    }

    private static let pluralTerms: Set<String> = [
        "barbells", "dumbbells", "kettlebells", "cables", "machines", "bands", "squats", "rows", "curls",
        "raises", "deadlifts", "pullups", "pushups", "chinups", "pulldowns", "extensions", "lunges", "holds", "ups"
    ]

    private static func normalized(_ text: String) -> String {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
            .map { term in
                switch term {
                case "db": return "dumbbell"
                case "kb": return "kettlebell"
                case "bb": return "barbell"
                case "presses": return "press"
                case "carries": return "carry"
                default: return Self.pluralTerms.contains(term) ? String(term.dropLast()) : term
                }
            }.joined(separator: " ")
    }
}
