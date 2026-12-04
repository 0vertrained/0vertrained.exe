import Foundation

@main
struct RepExerciseCatalogTests {
    static func main() {
        func match(_ input: String) -> RepMotionExercise? { RepMotionExercise(name: input) }
        func names(_ lifts: Set<RepMotionExercise>) -> String { lifts.map(\.displayName).sorted().joined(separator: ", ") }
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
        let countedDownFirst = Set(RepMotionExercise.allCases.filter { $0.verticalStart == -1 })
        let countedUpFirst = Set(RepMotionExercise.allCases.filter { $0.verticalStart == 1 })
        precondition(countedDownFirst == downFirst, "Counted lower-first in the catalog or in the list above, not in both: "
                     + names(countedDownFirst.symmetricDifference(downFirst)))
        precondition(countedUpFirst == upFirst, "Counted press-first in the catalog or in the list above, not in both: "
                     + names(countedUpFirst.symmetricDifference(upFirst)))
        // The cue is the only thing that tells the athlete how to hold still and
        // which way to move first. Each of the 15 texts is written out once, with
        // the released lifts that show it and then the added ones. The 31
        // released lifts' texts are the ones on main, so a failure on one of them
        // means the catalog changed a released cue, not that the table needs
        // editing.
        let squatCue = "Stand still with the weight in position. Start each rep by squatting down."
        let lowerCue = "Hold the weight steady above your chest with both arms extended. Lower it first."
        let cues: [(text: String, released: [RepMotionExercise], added: [RepMotionExercise])] = [
            ("Hold still with your watch arm lowered in the starting position.",
             [.curl, .hammerCurl, .inclineCurl, .ezBarCurl, .cableCurl], [.barbellCurl, .reverseEzBarCurl, .ropeHammerCurl]),
            ("Hold both arms lowered. Count only reps by the arm wearing the watch.", [.alternatingCurl], []),
            ("Rest your upper arms on the pad and hold the lowered position still.", [.preacherCurl, .machinePreacherCurl], []),
            ("Rest your chest on the incline bench and hold your arms hanging still.", [], [.spiderCurl]),
            ("Hold your watch arm still at the bottom of the raise.",
             [.lateralRaise, .cableLateralRaise, .cableYRaise], [.dumbbellFrontRaise, .plateFrontRaise]),
            ("Set up for the fly and hold still with both arms hanging down.", [.rearDeltFly], []),
            ("Lie on the bench and hold your arms steady above your chest.",
             [.dumbbellFly, .skullCrusher, .ezBarSkullCrusher, .dumbbellSkullCrusher], []),
            ("Hold the cable still in the arms-forward starting position.", [.straightArmPulldown], []),
            ("Stand with elbows by your sides. Hold the bent-elbow starting position still.",
             [.tricepsPushdown, .ropePushdown, .straightBarPushdown], []),
            ("Set up for the extension and hold your arms steady in the extended overhead position.",
             [.overheadDumbbellExtension, .overheadCableExtension], []),
            (squatCue, [.backSquat, .frontSquat, .gobletSquat],
             [.lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat]),
            (lowerCue, [.benchPress, .dumbbellBenchPress, .floorPress],
             [.inclineDumbbellPress, .inclineBenchPress, .closeGripBenchPress, .declineBenchPress,
              .neutralGripDumbbellBenchPress, .barbellFloorPress, .smithMachineBenchPress, .inclineSmithMachinePress]),
            ("Hold the weight steady at shoulder height. Press up with both arms.",
             [.overheadPress, .standingDumbbellPress, .seatedDumbbellPress],
             [.seatedBarbellPress, .smithMachineShoulderPress, .zPress]),
            ("Hold the dumbbells at your shoulders, palms facing you. Press up with both arms.", [], [.arnoldPress]),
            ("Hold the handles steady at shoulder height. Press up with both arms.", [], [.machineShoulderPress])
        ]
        precondition(cues.count == 15 && Set(cues.map(\.text)).count == 15, "Each cue text is written out once")
        let cued = cues.flatMap { $0.released + $0.added }
        precondition(cued.count == RepMotionExercise.allCases.count && Set(cued) == Set(RepMotionExercise.allCases),
                     "Every lift's start cue is written out exactly once")
        precondition(cues.flatMap(\.released).count == 31 && Set(cues.flatMap(\.released)) == Set(released.map(\.0)),
                     "The released lifts in the cue table are the 31 released lifts")
        for row in cues {
            for lift in row.released + row.added {
                precondition(lift.startCue == row.text, "Wrong start cue for " + lift.displayName)
            }
        }
        // The vertical counter needs the first direction the cue gives. These
        // read the first direction and the cue from the lift, so they still
        // fail when the table above and the catalog are changed together and
        // the squat cue loses "squatting down", the other lower-first cue loses
        // "Lower it first", a lower-first lift shows any other text, a
        // press-first cue loses "Press up" or gains "lower" or "Lower", or an
        // arc lift's cue gains "Press up", "Lower it first" or "squatting down".
        // A cue that sends the athlete the wrong way in other words passes.
        precondition(squatCue.contains("squatting down") && lowerCue.contains("Lower it first"),
                     "A lower-first cue must name the first move")
        for lift in downFirst {
            let cue = lift.startCue
            precondition(cue == squatCue || cue == lowerCue, "Cue must say to lower first: " + lift.displayName)
        }
        for lift in upFirst {
            let cue = lift.startCue
            precondition(cue.contains("Press up") && !cue.contains("Lower") && !cue.contains("lower"),
                         "Cue must say to press up and not to lower: " + lift.displayName)
        }
        for lift in RepMotionExercise.allCases where lift.verticalStart == nil {
            let cue = lift.startCue
            precondition(!cue.contains("Press up") && !cue.contains("Lower it first") && !cue.contains("squatting down"),
                         "Cue gives a first move to a lift counted by its arc: " + lift.displayName)
        }
        // The rise angle sets how far the arm must swing from the start pose
        // before the arc counter takes a rep, and only a lift that takes tempo
        // has its tempo read. Both are written out for every lift, the released
        // lifts and then the added ones. The released lifts have the values
        // they have on main, so a failure on one means the catalog changed how
        // a lift athletes already count is counted, or whether its tempo is
        // read. The squats and presses are counted by vertical travel, not by
        // this angle; the value the catalog returns for them is written out
        // all the same.
        let counting: [(riseAngle: Double, tempo: Bool, released: [RepMotionExercise], added: [RepMotionExercise])] = [
            (55, true, [.curl, .alternatingCurl, .hammerCurl, .inclineCurl, .ezBarCurl, .cableCurl],
             [.barbellCurl, .reverseEzBarCurl, .ropeHammerCurl]),
            (48, true, [.preacherCurl, .machinePreacherCurl], [.spiderCurl]),
            (43, false, [.lateralRaise, .cableLateralRaise, .rearDeltFly], [.dumbbellFrontRaise, .plateFrontRaise]),
            (45, false, [.cableYRaise, .dumbbellFly], []),
            (50, false,
             [.straightArmPulldown, .tricepsPushdown, .ropePushdown, .straightBarPushdown, .skullCrusher,
              .ezBarSkullCrusher, .dumbbellSkullCrusher, .overheadDumbbellExtension, .overheadCableExtension], []),
            // Counted by vertical travel, lowering first.
            (50, false, [.backSquat, .frontSquat, .gobletSquat, .benchPress, .dumbbellBenchPress, .floorPress],
             [.lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat,
              .inclineDumbbellPress, .inclineBenchPress, .closeGripBenchPress, .declineBenchPress,
              .neutralGripDumbbellBenchPress, .barbellFloorPress, .smithMachineBenchPress, .inclineSmithMachinePress]),
            // Counted by vertical travel, pressing up first.
            (50, true, [.overheadPress, .standingDumbbellPress, .seatedDumbbellPress],
             [.seatedBarbellPress, .arnoldPress, .machineShoulderPress, .smithMachineShoulderPress, .zPress])
        ]
        let counted = counting.flatMap { $0.released + $0.added }
        precondition(counted.count == RepMotionExercise.allCases.count && Set(counted) == Set(RepMotionExercise.allCases),
                     "Every lift's rise angle and tempo are written out exactly once")
        precondition(counting.flatMap(\.released).count == 31
                     && Set(counting.flatMap(\.released)) == Set(released.map(\.0)),
                     "The released lifts in the rise angle table are the 31 released lifts")
        for row in counting {
            for lift in row.released + row.added {
                precondition(lift.riseAngle == row.riseAngle, "Wrong rise angle for " + lift.displayName)
                precondition(lift.supportsTempo == row.tempo,
                             (row.tempo ? "Must take tempo: " : "Must not take tempo: ") + lift.displayName)
            }
        }
        // No lower-first lift takes tempo and every press-first lift does.
        let timed = Set(RepMotionExercise.allCases.filter(\.supportsTempo))
        precondition(timed.isDisjoint(with: downFirst) && upFirst.isSubset(of: timed),
                     "A lower-first lift takes tempo or a press-first lift does not: "
                     + names(timed.intersection(downFirst).union(upFirst.subtracting(timed))))
        // An added curl or raise uses the rise angle of the released lift it
        // copies. These compare the two lifts, so they still fail when one of
        // the pair is given another angle in the table above and in the catalog.
        for curl in [RepMotionExercise.barbellCurl, .reverseEzBarCurl, .ropeHammerCurl] {
            precondition(curl.riseAngle == RepMotionExercise.ezBarCurl.riseAngle,
                         "Rise angle differs from EZ Bar Curl's: " + curl.displayName)
        }
        precondition(RepMotionExercise.spiderCurl.riseAngle == RepMotionExercise.preacherCurl.riseAngle,
                     "Rise angle differs from Preacher Curl's: Spider Curl")
        for raise in [RepMotionExercise.dumbbellFrontRaise, .plateFrontRaise] {
            precondition(raise.riseAngle == RepMotionExercise.lateralRaise.riseAngle,
                         "Rise angle differs from Lateral Raise's: " + raise.displayName)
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
