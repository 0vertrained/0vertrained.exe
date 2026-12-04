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
            // The longest cue that has shipped is 85 characters.
            precondition(exercise.startCue.count <= 85, "Start cue is longer than any released one: " + exercise.displayName)
            if exercise.verticalStart == nil { precondition((30...90).contains(exercise.riseAngle)) }
        }
        // A later alias replaces an earlier one with the same normalized name
        // without a trap, so every listed alias must still open its own lift.
        for (exercise, names) in RepMotionExercise.aliases {
            for name in names { precondition(match(name) == exercise, "Alias opens another lift's counter: " + name) }
        }
        // Saved calibration is keyed by a lift's raw name. A swapped or changed
        // one would hand an athlete's saved profile to another lift or lose it,
        // so each is written out once: the 31 released lifts, then the 23 added.
        let released: [(RepMotionExercise, String)] = [
            (.curl, "Dumbbell Curl"), (.alternatingCurl, "Alternating Dumbbell Curl"), (.hammerCurl, "Hammer Curl"),
            (.inclineCurl, "Incline DB Curl"), (.ezBarCurl, "EZ Bar Curl"), (.cableCurl, "Cable Curl"),
            (.preacherCurl, "Preacher Curl"), (.machinePreacherCurl, "Machine Preacher Curl"),
            (.lateralRaise, "Lateral Raise"), (.cableLateralRaise, "Cable Lateral Raise"),
            (.cableYRaise, "Cable Y-Raise"), (.rearDeltFly, "Rear Delt Fly"), (.dumbbellFly, "DB Fly"),
            (.straightArmPulldown, "Straight-Arm Pulldown"), (.tricepsPushdown, "Triceps Pushdown"),
            (.ropePushdown, "Rope Pushdown"), (.straightBarPushdown, "Straight-Bar Pushdown"),
            (.skullCrusher, "Skull Crusher"), (.ezBarSkullCrusher, "EZ Bar Skull Crushers"),
            (.dumbbellSkullCrusher, "DB Skullcrusher"), (.overheadDumbbellExtension, "Overhead Triceps Extension"),
            (.overheadCableExtension, "Overhead Cable Triceps Extension"), (.backSquat, "Back Squat"),
            (.frontSquat, "Front Squat"), (.gobletSquat, "Goblet Squat"), (.benchPress, "Barbell Bench Press"),
            (.dumbbellBenchPress, "Dumbbell Bench Press"), (.floorPress, "DB Floor Press"),
            (.overheadPress, "Overhead Press"), (.standingDumbbellPress, "Standing DB Press"),
            (.seatedDumbbellPress, "Seated DB Press")
        ]
        let added: [(RepMotionExercise, String)] = [
            (.barbellCurl, "Barbell Curl"), (.reverseEzBarCurl, "Reverse EZ Bar Curl"),
            (.ropeHammerCurl, "Rope Hammer Curl"), (.spiderCurl, "Spider Curl"),
            (.dumbbellFrontRaise, "Dumbbell Front Raise"), (.plateFrontRaise, "Plate Front Raise"),
            (.lowBarBackSquat, "Low-Bar Back Squat"), (.safetyBarSquat, "Safety Bar Squat"),
            (.smithMachineSquat, "Smith Machine Squat"), (.plateSquat, "Plate Squat"),
            (.inclineDumbbellPress, "Incline DB Press"), (.inclineBenchPress, "Incline Barbell Bench Press"),
            (.closeGripBenchPress, "Close-Grip Bench Press"), (.declineBenchPress, "Decline Bench Press"),
            (.neutralGripDumbbellBenchPress, "Neutral-Grip DB Bench Press"),
            (.barbellFloorPress, "Barbell Floor Press"), (.smithMachineBenchPress, "Smith Machine Bench Press"),
            (.inclineSmithMachinePress, "Incline Smith Machine Press"), (.seatedBarbellPress, "Seated Barbell Press"),
            (.arnoldPress, "Arnold Press"), (.machineShoulderPress, "Machine Shoulder Press"),
            (.smithMachineShoulderPress, "Smith Machine Shoulder Press"), (.zPress, "Z Press")
        ]
        precondition(released.count == 31 && added.count == 23)
        for (exercise, name) in released + added {
            precondition(exercise.rawValue == name, "Saved calibration is keyed by this raw name: " + name)
        }
        precondition(Set((released + added).map(\.0)) == Set(RepMotionExercise.allCases), "Every lift's raw name is pinned")

        let synonyms: [(String, RepMotionExercise)] = [
            ("  DB CURL  ", .curl), ("Hammer Curls", .hammerCurl), ("Incline Dumbbell Curl", .inclineCurl),
            ("DB alternating curl", .alternatingCurl), ("DB Lateral Raise", .lateralRaise),
            ("Cable Lateral Raises", .cableLateralRaise), ("EZ-Bar Curl", .ezBarCurl),
            ("Dumbbell Fly", .dumbbellFly), ("Overhead DB Tricep Extension", .overheadDumbbellExtension),
            ("Overhead Cable Extension", .overheadCableExtension), ("Skullcrusher", .skullCrusher),
            ("Rope Tricep Pushdown", .ropePushdown), ("DB skullcrusher", .dumbbellSkullCrusher),
            ("bench press", .benchPress), ("Seated DB Shoulder Press", .seatedDumbbellPress),
            // Spellings used by plans, the exercise library and the free lifting catalog.
            ("Incline Bench Press", .inclineBenchPress), ("Incline bench", .inclineBenchPress),
            ("Incline Dumbbell Press", .inclineDumbbellPress), ("Incline dumbbell bench press", .inclineDumbbellPress),
            ("Close-Grip Bench", .closeGripBenchPress), ("Close grip bench", .closeGripBenchPress),
            ("CGBP", .closeGripBenchPress), ("Decline barbell bench", .declineBenchPress),
            ("Smith bench", .smithMachineBenchPress),
            ("Incline Smith Press", .inclineSmithMachinePress), ("Smith incline bench", .inclineSmithMachinePress),
            ("Low bar squat", .lowBarBackSquat), ("SSB squat", .safetyBarSquat), ("Safety squat bar", .safetyBarSquat),
            ("Smith squat", .smithMachineSquat), ("plate squat", .plateSquat),
            ("Seated barbell shoulder press", .seatedBarbellPress), ("Rotating dumbbell press", .arnoldPress),
            ("Machine shoulder press", .machineShoulderPress), ("Smith overhead press", .smithMachineShoulderPress),
            ("Seated floor overhead press", .zPress), ("Straight bar curl", .barbellCurl),
            ("Reverse EZ-Bar Curl", .reverseEzBarCurl), ("Overhand curl", .reverseEzBarCurl),
            ("Cable hammer curl", .ropeHammerCurl), ("Prone incline curl", .spiderCurl),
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
        // The cue is the only thing that tells the athlete which way to move
        // first, and the vertical counter needs that direction.
        let squats: Set<RepMotionExercise> = [
            .backSquat, .frontSquat, .gobletSquat, .lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat
        ]
        let squatCue = "Stand still with the weight in position. Start each rep by squatting down."
        let lowerCue = "Hold the weight steady above your chest with both arms extended. Lower it first."
        precondition(squats.isSubset(of: downFirst))
        for lift in downFirst {
            let cue = squats.contains(lift) ? squatCue : lowerCue
            precondition(lift.startCue == cue, "Cue must say to lower first: " + lift.displayName)
        }
        for lift in upFirst {
            precondition(lift.startCue.contains("Press up"), "Cue must say to press up: " + lift.displayName)
        }
        // An added lift shows the cue of the lift it copies, or its own text.
        let copied: [(RepMotionExercise, RepMotionExercise)] = [
            (.barbellCurl, .ezBarCurl), (.reverseEzBarCurl, .ezBarCurl), (.ropeHammerCurl, .ezBarCurl),
            (.dumbbellFrontRaise, .lateralRaise), (.plateFrontRaise, .lateralRaise),
            (.lowBarBackSquat, .backSquat), (.safetyBarSquat, .backSquat), (.smithMachineSquat, .backSquat),
            (.plateSquat, .gobletSquat), (.inclineDumbbellPress, .dumbbellBenchPress),
            (.neutralGripDumbbellBenchPress, .dumbbellBenchPress), (.inclineBenchPress, .benchPress),
            (.closeGripBenchPress, .benchPress), (.declineBenchPress, .benchPress), (.barbellFloorPress, .floorPress),
            (.smithMachineBenchPress, .benchPress), (.inclineSmithMachinePress, .benchPress),
            (.seatedBarbellPress, .overheadPress), (.smithMachineShoulderPress, .overheadPress), (.zPress, .overheadPress)
        ]
        let ownCue: [(RepMotionExercise, String)] = [
            (.spiderCurl, "Rest your chest on the incline bench and hold your arms hanging still."),
            (.arnoldPress, "Hold the dumbbells at your shoulders, palms facing you. Press up with both arms."),
            (.machineShoulderPress, "Hold the handles steady at shoulder height. Press up with both arms.")
        ]
        let addedCues = copied.map { ($0.0, $0.1.startCue) } + ownCue
        precondition(addedCues.count == 23 && Set(addedCues.map(\.0)) == Set(added.map(\.0)))
        precondition(Set(copied.map(\.1)).isSubset(of: Set(released.map(\.0))), "A copied lift must be a released one")
        for (lift, cue) in addedCues { precondition(lift.startCue == cue, "Wrong start cue for " + lift.displayName) }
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
        // A deliberate hold at the bottom ends the vertical stroke before the
        // return. The names after the box squats don't say which lift was done:
        // Neutral-Grip Dumbbell Press is a bench press to some and an overhead
        // press, which starts the other way, to others.
        for name in ["Pause Squat", "Paused Squat", "Paused back squat", "Paused Bench Press", "Paused Bench",
                     "Pause bench press", "Box Squat", "Barbell box squat", "Seated Shoulder Press", "Floor Press",
                     "Neutral-Grip Dumbbell Press", "Seated Press", "Shoulder Press"] {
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
