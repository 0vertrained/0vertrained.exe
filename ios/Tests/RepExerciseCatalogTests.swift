import Foundation

@main
struct RepExerciseCatalogTests {
    static func main() {
        func match(_ input: String) -> RepMotionExercise? { RepMotionExercise(name: input) }
        // The first lookup builds the name table, which traps if two cases
        // normalize to one name. The loop then catches an alias taking one.
        for exercise in RepMotionExercise.allCases {
            precondition(match(exercise.displayName) == exercise, "Catalog name must reopen the same calibration")
            precondition(!exercise.startCue.isEmpty)
            if exercise.verticalStart == nil { precondition((30...90).contains(exercise.riseAngle)) }
        }

        let synonyms: [(String, RepMotionExercise)] = [
            ("  DB CURL  ", .curl), ("Hammer Curls", .hammerCurl), ("Incline Dumbbell Curl", .inclineCurl),
            ("DB alternating curl", .alternatingCurl), ("DB Lateral Raise", .lateralRaise),
            ("Cable Lateral Raises", .cableLateralRaise), ("EZ-Bar Curl", .ezBarCurl),
            ("Dumbbell Fly", .dumbbellFly), ("Overhead DB Tricep Extension", .overheadDumbbellExtension),
            ("Overhead Cable Extension", .overheadCableExtension), ("Skullcrusher", .skullCrusher),
            ("Rope Tricep Pushdown", .ropePushdown), ("DB skullcrusher", .dumbbellSkullCrusher),
            ("bench press", .benchPress), ("Seated DB Shoulder Press", .seatedDumbbellPress),
            ("Incline Dumbbell Press", .inclineDumbbellPress), ("plate squat", .plateSquat),
            ("Machine shoulder press", .machineShoulderPress), ("Reverse EZ-Bar Curl", .reverseEzBarCurl),
            ("DB front raise", .dumbbellFrontRaise), ("Plate Front Raises", .plateFrontRaise)
        ]
        for (input, expected) in synonyms { precondition(match(input) == expected, input) }

        let downFirst: Set<RepMotionExercise> = [
            .backSquat, .frontSquat, .gobletSquat, .benchPress, .dumbbellBenchPress, .floorPress,
            .lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat,
            .inclineDumbbellPress, .inclineBenchPress, .closeGripBenchPress, .declineBenchPress,
            .neutralGripDumbbellBenchPress, .barbellFloorPress, .smithMachineBenchPress, .inclineSmithMachinePress
        ]
        let upFirst: Set<RepMotionExercise> = [
            .overheadPress, .seatedDumbbellPress, .standingDumbbellPress,
            .seatedBarbellPress, .arnoldPress, .machineShoulderPress, .smithMachineShoulderPress, .zPress
        ]
        precondition(Set(RepMotionExercise.allCases.filter { $0.verticalStart == -1 }) == downFirst)
        precondition(Set(RepMotionExercise.allCases.filter { $0.verticalStart == 1 }) == upFirst)
        // A new lift takes tempo only where the lift it copies has it.
        let timed = Set(RepMotionExercise.allCases.filter(\.supportsTempo))
        precondition(timed.isDisjoint(with: downFirst) && upFirst.isSubset(of: timed))
        for curl in [RepMotionExercise.barbellCurl, .reverseEzBarCurl, .ropeHammerCurl] {
            precondition(curl.riseAngle == RepMotionExercise.ezBarCurl.riseAngle && curl.supportsTempo)
        }
        precondition(RepMotionExercise.spiderCurl.riseAngle == RepMotionExercise.preacherCurl.riseAngle)
        precondition(RepMotionExercise.spiderCurl.supportsTempo)
        for raise in [RepMotionExercise.dumbbellFrontRaise, .plateFrontRaise] {
            precondition(raise.riseAngle == RepMotionExercise.lateralRaise.riseAngle && !raise.supportsTempo)
        }
        for name in ["Leg Press", "Lying Leg Curl", "Push-Up", "Assisted Pull-Up", "Machine Lateral Raise",
                     "Pec Deck / Cable Fly", "Cable Fly", "Reverse Pec Deck", "Pallof Press", "Single-Arm DB Press"] {
            precondition(match(name) == nil, "Incorrect counting strategy for " + name)
        }
        // A deliberate hold at the bottom ends the vertical stroke before the return.
        for name in ["Pause Squat", "Paused back squat", "Paused Bench Press", "Pause bench press", "Box Squat",
                     "Barbell box squat"] {
            precondition(match(name) == nil, "No counter may open for " + name)
        }
        precondition(match("Preacher Curl") != match("Machine Preacher Curl"))
        precondition(match("DB Fly") != match("Rear Delt Fly"))
        precondition(match("Triceps Pushdown") != match("Rope Tricep Pushdown"))
        precondition(match("Barbell Bench Press") != match("DB Bench Press"))
        precondition(match("Barbell Floor Press") != match("DB Floor Press"))
        precondition(match("Incline DB Press") != match("Incline Barbell Bench Press"))
        precondition(match("Seated Barbell Press") != match("Seated DB Press"))
        precondition(RepMotionExercise.allCases.count == 54)
        print("Watch rep exercise catalog fixtures passed (\(RepMotionExercise.allCases.count) movements)")
    }
}
