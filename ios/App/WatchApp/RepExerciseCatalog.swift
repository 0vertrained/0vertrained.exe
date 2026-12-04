import Foundation

/// Exact movements for which the watch has a counting strategy. The raw
/// values also identify saved calibration; aliases share that one profile.
enum RepMotionExercise: String, CaseIterable, Codable {
    case curl = "Dumbbell Curl"
    case alternatingCurl = "Alternating Dumbbell Curl"
    case hammerCurl = "Hammer Curl"
    case inclineCurl = "Incline DB Curl"
    case ezBarCurl = "EZ Bar Curl"
    case cableCurl = "Cable Curl"
    case preacherCurl = "Preacher Curl"
    case machinePreacherCurl = "Machine Preacher Curl"
    case lateralRaise = "Lateral Raise"
    case cableLateralRaise = "Cable Lateral Raise"
    case cableYRaise = "Cable Y-Raise"
    case rearDeltFly = "Rear Delt Fly"
    case dumbbellFly = "DB Fly"
    case straightArmPulldown = "Straight-Arm Pulldown"
    case tricepsPushdown = "Triceps Pushdown"
    case ropePushdown = "Rope Pushdown"
    case straightBarPushdown = "Straight-Bar Pushdown"
    case skullCrusher = "Skull Crusher"
    case ezBarSkullCrusher = "EZ Bar Skull Crushers"
    case dumbbellSkullCrusher = "DB Skullcrusher"
    case overheadDumbbellExtension = "Overhead Triceps Extension"
    case overheadCableExtension = "Overhead Cable Triceps Extension"
    case barbellCurl = "Barbell Curl"
    case reverseEzBarCurl = "Reverse EZ Bar Curl"
    case ropeHammerCurl = "Rope Hammer Curl"
    case spiderCurl = "Spider Curl"
    case dumbbellFrontRaise = "Dumbbell Front Raise"
    case plateFrontRaise = "Plate Front Raise"

    case backSquat = "Back Squat"
    case frontSquat = "Front Squat"
    case gobletSquat = "Goblet Squat"
    case benchPress = "Barbell Bench Press"
    case dumbbellBenchPress = "Dumbbell Bench Press"
    case floorPress = "DB Floor Press"
    case overheadPress = "Overhead Press"
    case standingDumbbellPress = "Standing DB Press"
    case seatedDumbbellPress = "Seated DB Press"
    case lowBarBackSquat = "Low-Bar Back Squat"
    case safetyBarSquat = "Safety Bar Squat"
    case smithMachineSquat = "Smith Machine Squat"
    case plateSquat = "Plate Squat"
    case inclineDumbbellPress = "Incline DB Press"
    case inclineBenchPress = "Incline Barbell Bench Press"
    case closeGripBenchPress = "Close-Grip Bench Press"
    case declineBenchPress = "Decline Bench Press"
    case neutralGripDumbbellBenchPress = "Neutral-Grip DB Bench Press"
    case barbellFloorPress = "Barbell Floor Press"
    case smithMachineBenchPress = "Smith Machine Bench Press"
    case inclineSmithMachinePress = "Incline Smith Machine Press"
    case seatedBarbellPress = "Seated Barbell Press"
    case arnoldPress = "Arnold Press"
    case machineShoulderPress = "Machine Shoulder Press"
    case smithMachineShoulderPress = "Smith Machine Shoulder Press"
    case zPress = "Z Press"

    var displayName: String { rawValue }

    var supportsTempo: Bool {
        switch self {
        case .curl, .alternatingCurl, .hammerCurl, .inclineCurl, .ezBarCurl, .cableCurl,
             .preacherCurl, .machinePreacherCurl, .overheadPress, .standingDumbbellPress, .seatedDumbbellPress,
             .barbellCurl, .reverseEzBarCurl, .ropeHammerCurl, .spiderCurl,
             .seatedBarbellPress, .arnoldPress, .machineShoulderPress, .smithMachineShoulderPress, .zPress:
            return true
        default:
            return false
        }
    }

    init?(name: String) {
        guard let match = Self.byName[Self.normalize(name)] else { return nil }
        self = match
    }

    /// Only these bilateral lifts use vertical acceleration. The sign is the
    /// direction of travel on the first half of a rep from its given start.
    /// A hold at the far end can close the stroke before the return, so lifts
    /// defined by one (pause squat, paused bench press, box squat) stay out.
    /// Floor presses are counted even so; the dumbbell one had already shipped
    /// when the barbell one was added. The upper arms come to rest on the floor
    /// each rep, and a held stop there can drop the rep as it does for those
    /// lifts. They are the first lifts to check on a wrist.
    var verticalStart: Int? {
        switch self {
        case .backSquat, .frontSquat, .gobletSquat, .benchPress, .dumbbellBenchPress, .floorPress,
             .lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat,
             .inclineDumbbellPress, .inclineBenchPress, .closeGripBenchPress, .declineBenchPress,
             .neutralGripDumbbellBenchPress, .barbellFloorPress, .smithMachineBenchPress, .inclineSmithMachinePress:
            return -1
        case .overheadPress, .standingDumbbellPress, .seatedDumbbellPress,
             .seatedBarbellPress, .arnoldPress, .machineShoulderPress, .smithMachineShoulderPress, .zPress:
            return 1
        default: return nil
        }
    }

    /// Angle from the still starting pose for the gravity-arc detector.
    var riseAngle: Double {
        switch self {
        case .curl, .alternatingCurl, .hammerCurl, .inclineCurl, .ezBarCurl, .cableCurl,
             .barbellCurl, .reverseEzBarCurl, .ropeHammerCurl:
            return 55
        case .preacherCurl, .machinePreacherCurl, .spiderCurl: return 48
        case .lateralRaise, .cableLateralRaise, .rearDeltFly, .dumbbellFrontRaise, .plateFrontRaise: return 43
        case .cableYRaise, .dumbbellFly: return 45
        default: return 50
        }
    }

    var startCue: String {
        switch self {
        case .curl, .inclineCurl, .hammerCurl, .ezBarCurl, .cableCurl, .barbellCurl, .reverseEzBarCurl, .ropeHammerCurl:
            return "Hold still with your watch arm lowered in the starting position."
        case .alternatingCurl:
            return "Hold both arms lowered. Count only reps by the arm wearing the watch."
        case .preacherCurl, .machinePreacherCurl:
            return "Rest your upper arms on the pad and hold the lowered position still."
        case .spiderCurl:
            return "Rest your chest on the incline bench and hold your arms hanging still."
        case .lateralRaise, .cableLateralRaise, .cableYRaise, .dumbbellFrontRaise, .plateFrontRaise:
            return "Hold your watch arm still at the bottom of the raise."
        case .rearDeltFly:
            return "Set up for the fly and hold still with both arms hanging down."
        case .dumbbellFly, .dumbbellSkullCrusher, .skullCrusher, .ezBarSkullCrusher:
            return "Lie on the bench and hold your arms steady above your chest."
        case .straightArmPulldown:
            return "Hold the cable still in the arms-forward starting position."
        case .tricepsPushdown, .ropePushdown, .straightBarPushdown:
            return "Stand with elbows by your sides. Hold the bent-elbow starting position still."
        case .overheadDumbbellExtension, .overheadCableExtension:
            return "Set up for the extension and hold your arms steady in the extended overhead position."
        case .backSquat, .frontSquat, .gobletSquat, .lowBarBackSquat, .safetyBarSquat, .smithMachineSquat, .plateSquat:
            return "Stand still with the weight in position. Start each rep by squatting down."
        case .benchPress, .dumbbellBenchPress, .floorPress, .inclineDumbbellPress, .inclineBenchPress,
             .closeGripBenchPress, .declineBenchPress, .neutralGripDumbbellBenchPress, .barbellFloorPress,
             .smithMachineBenchPress, .inclineSmithMachinePress:
            return "Hold the weight steady above your chest with both arms extended. Lower it first."
        case .overheadPress, .standingDumbbellPress, .seatedDumbbellPress, .seatedBarbellPress,
             .smithMachineShoulderPress, .zPress:
            return "Hold the weight steady at shoulder height. Press up with both arms."
        case .arnoldPress:
            return "Hold the dumbbells at your shoulders, palms facing you. Press up with both arms."
        case .machineShoulderPress:
            return "Hold the handles steady at shoulder height. Press up with both arms."
        }
    }

    /// Other names that open a lift's counter. The fixture reads this list,
    /// because a name given to two lifts would silently open the later one.
    static let aliases: [(Self, [String])] = [
        (.alternatingCurl, ["DB Alternating Curl", "Alternating DB Biceps Curl"]),
        (.hammerCurl, ["Dumbbell Hammer Curl"]),
        (.lateralRaise, ["Dumbbell Lateral Raise"]),
        (.ezBarCurl, ["EZ Curl"]),
        (.rearDeltFly, ["Bent-Over DB Reverse Fly", "DB Rear Delt Fly"]),
        (.tricepsPushdown, ["Cable Triceps Pushdown", "Cable Pushdown (Any Handle)"]),
        (.ropePushdown, ["Rope Triceps Pushdown"]),
        (.overheadDumbbellExtension, ["Overhead DB Triceps Extension", "DB Overhead Triceps Extension"]),
        (.overheadCableExtension, ["Overhead Cable Extension", "Cable Overhead Triceps Extension"]),
        (.backSquat, ["Barbell Back Squat"]),
        (.frontSquat, ["Barbell Front Squat"]),
        (.benchPress, ["Bench Press"]),
        (.overheadPress, ["Barbell Overhead Press", "Standing Overhead Press"]),
        (.standingDumbbellPress, ["Standing DB Shoulder Press"]),
        (.seatedDumbbellPress, ["Seated DB Shoulder Press"]),
        (.barbellCurl, ["Straight Bar Curl"]),
        (.reverseEzBarCurl, ["Overhand Curl"]),
        (.ropeHammerCurl, ["Cable Hammer Curl"]),
        (.spiderCurl, ["Prone Incline Curl"]),
        (.lowBarBackSquat, ["Low Bar Squat"]),
        (.safetyBarSquat, ["SSB Squat", "Safety Squat Bar"]),
        (.smithMachineSquat, ["Smith Squat"]),
        (.inclineDumbbellPress, ["Incline Dumbbell Bench Press"]),
        (.inclineBenchPress, ["Incline Bench Press", "Incline Bench"]),
        (.closeGripBenchPress, ["Close-Grip Bench", "CGBP"]),
        (.declineBenchPress, ["Decline Barbell Bench"]),
        (.smithMachineBenchPress, ["Smith Bench"]),
        (.inclineSmithMachinePress, ["Incline Smith Press", "Smith Incline Bench"]),
        (.seatedBarbellPress, ["Seated Barbell Shoulder Press"]),
        (.arnoldPress, ["Rotating Dumbbell Press"]),
        (.smithMachineShoulderPress, ["Smith Overhead Press"]),
        (.zPress, ["Seated Floor Overhead Press"])
    ]

    private static let byName: [String: Self] = {
        var matches = Dictionary(uniqueKeysWithValues: allCases.map { (normalize($0.rawValue), $0) })
        for (exercise, names) in aliases {
            for name in names { matches[normalize(name)] = exercise }
        }
        return matches
    }()

    private static func normalize(_ name: String) -> String {
        let words = name.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted)
        return words.filter { !$0.isEmpty }.map { word in
            switch word {
            case "db": return "dumbbell"
            case "curls": return "curl"
            case "raises": return "raise"
            case "tricep": return "triceps"
            case "crushers": return "crusher"
            case "skullcrusher", "skullcrushers": return "skull crusher"
            default: return word
            }
        }.joined(separator: " ")
    }
}
