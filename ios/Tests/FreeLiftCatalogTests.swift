import Foundation

@main
struct FreeLiftCatalogTests {
    static func main() throws {
        let url = URL(fileURLWithPath: CommandLine.arguments[1])
        let catalog = try JSONDecoder().decode(FreeLiftCatalog.self, from: Data(contentsOf: url))
        precondition(catalog.version == 1 && !catalog.workouts.isEmpty)
        let byName = Dictionary(uniqueKeysWithValues: catalog.movements.map { ($0.name, $0) })
        for old in RepMotionExercise.allCases {
            precondition(byName[old.displayName]?.motionFamily != nil, "Missing motion family for " + old.displayName)
        }
        // A catalog lift opens its own counter or none: Free lifting looks the
        // counter up by this name. A search alias may open no counter, but never
        // another lift's calibration.
        for movement in catalog.movements {
            let counter = RepMotionExercise(name: movement.name)
            precondition(counter == nil || counter?.rawValue == movement.name, "Opens another lift's counter: " + movement.name)
            for alias in movement.aliases {
                let match = RepMotionExercise(name: alias)
                precondition(match == nil || match == counter, "Alias opens another lift's counter: " + alias)
            }
        }
        for workout in catalog.workouts {
            precondition(!workout.steps.isEmpty && workout.movementIDs.count == Set(workout.movementIDs).count)
            for step in workout.steps {
                precondition(catalog.movement(id: step.movementID) != nil && step.sets > 0 && !step.target.isEmpty)
            }
        }
        for (query, id) in [("DB floor", "db-floor-press"), ("FaRmEr’S WALK", "farmer-carry"), ("RDL", "romanian-deadlift"),
                             ("unilateral KB", "suitcase-carry"), ("cable chest", "cable-fly"), ("dumbbells curls", "dumbbell-curl")] {
            precondition(catalog.search(query).contains { $0.id == id }, "Search did not resolve " + query)
        }
        precondition(catalog.search("  ") == catalog.movements && catalog.search("orthogonal").isEmpty)
        print("Watch free lifting catalog fixtures passed")
    }
}
