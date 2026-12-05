import Foundation

/// Today's lifting and runs as the phone sends them (src/watch/watchPlan.js
/// builds the plan). The phone works out every number: what each open set is
/// filled from, how long to rest, how far the crown moves each field. The
/// watch shows the plan and logs sets against it; runs open in the Workout
/// app.
struct WatchPlan: Codable, Equatable {
    var v: Int
    var owner: String?
    var date: String
    var sentAt: String?
    var title: String?
    var adaptationReason: String?
    var sessions: [PlanSession]
    /// Ids of watch events the phone has dealt with.
    var seen: [String]?
    /// Dated eligible sessions in the program’s order, supplied by the iPhone.
    var actionOrder: [String]?
    /// Today's planned runs. Missing from plans sent before runs existed.
    var runs: [RunSpec]?
    var cardio: [RunSpec]?
    var rehearsal: RehearsalCourse?
    var barbellRules: BarbellRules?
    var weightUnit: String?
    var freeLiftLastValues: [String: [String: Double]]?
    var freeLiftLastAt: [String: String]?
    var metricBarbellRules: BarbellRules?
    var liftingUnit: LiftingUnit { weightUnit == "kg" ? .kg : .lb }
    var loadingRules: BarbellRules? { liftingUnit == .kg ? metricBarbellRules : barbellRules }
    var cardioWorkouts: [RunSpec] { cardio ?? runs ?? [] }

    func exercise(_ key: ExerciseKey) -> PlanExercise? {
        sessions.first { $0.id == key.session }?.exercises.first { $0.name == key.name }
    }

    mutating func mutateExercise(_ key: ExerciseKey, _ change: (inout PlanExercise) -> Void) {
        guard let s = sessions.firstIndex(where: { $0.id == key.session }),
              let e = sessions[s].exercises.firstIndex(where: { $0.name == key.name }) else { return }
        change(&sessions[s].exercises[e])
    }

    func adjacent(to key: ExerciseKey, offset: Int) -> ExerciseKey? {
        guard let session = sessions.first(where: { $0.id == key.session }),
              let index = session.exercises.firstIndex(where: { $0.name == key.name }),
              session.exercises.indices.contains(index + offset) else { return nil }
        return ExerciseKey(session: key.session, name: session.exercises[index + offset].name)
    }

    func pairLeader(for key: ExerciseKey) -> ExerciseKey? {
        if let previous = adjacent(to: key, offset: -1), exercise(previous)?.pairNext == true { return previous }
        return exercise(key)?.pairNext == true ? key : nil
    }

    var keys: [ExerciseKey] {
        sessions.flatMap { session in session.exercises.map { ExerciseKey(session: session.id, name: $0.name) } }
    }
}

/// What the phone sends: today's plan and the next six days', so the watch
/// has the day's lifts and runs even when the iPhone app isn't opened. (The
/// same JSON also carries today's plan at the top level, for watch apps
/// built before weeks.)
struct WatchWeek: Codable, Equatable {
    /// Which version of the week this is.
    var week: Int?
    var owner: String?
    var sentAt: String?
    /// Ids of watch events the phone has dealt with.
    var seen: [String]?
    var days: [WatchPlan]
}

struct PlanSession: Codable, Equatable, Identifiable {
    var id: String
    var title: String
    var exercises: [PlanExercise]
}


/// The stable ID of a draggable block is the original first exercise name.
struct GymExerciseBlock: Identifiable {
    let exercises: [PlanExercise]
    var id: String { exercises[0].name }
    var locked: Bool { exercises.contains { $0.skipped == true || $0.sets.contains(where: \.done) } }
}

extension PlanSession {
    var blocks: [GymExerciseBlock] {
        var result = [GymExerciseBlock]()
        var index = 0
        while index < exercises.count {
            let length = exercises[index].pairNext == true && index + 1 < exercises.count ? 2 : 1
            result.append(GymExerciseBlock(exercises: Array(exercises[index..<(index + length)])))
            index += length
        }
        return result
    }

    /// A logged or skipped block anchors its position. Only move whole blocks
    /// within the untouched stretch that contained the dragged block.
    func moving(_ id: String, before successor: String?, within original: [String]) -> [PlanExercise]? {
        let groups = blocks
        guard let index = groups.firstIndex(where: { $0.id == id }), !groups[index].locked else { return nil }
        let lo = groups[..<index].lastIndex(where: \.locked).map { $0 + 1 } ?? 0
        let hi = groups[index...].firstIndex(where: \.locked) ?? groups.endIndex
        var stretch = Array(groups[lo..<hi])
        guard stretch.map(\.id) == original, id != successor else { return nil }
        let block = stretch.remove(at: index - lo)
        if let successor {
            guard let before = stretch.firstIndex(where: { $0.id == successor }) else { return nil }
            stretch.insert(block, at: before)
        } else { stretch.append(block) }
        guard stretch.map(\.id) != original else { return nil }
        return (Array(groups[..<lo]) + stretch + Array(groups[hi...])).flatMap(\.exercises)
    }

    var movableStretches: [[GymExerciseBlock]] {
        blocks.split(whereSeparator: \.locked).map(Array.init).filter { $0.count > 1 }
    }
}

struct WorkoutOrderEvent: Encodable {
    let v = 1
    let type = "reorder"
    let id = UUID().uuidString
    let date: String
    let session: String
    let names: [String]
    let at: String
}

struct PlanExercise: Codable, Equatable {
    /// The name in the program, which the log is keyed by.
    var name: String
    /// What was actually done, if it was swapped on the phone.
    var display: String
    var targetRir: String?
    var skipped: Bool?
    var restSeconds: Int
    var fields: [PlanField]
    var sets: [PlanSet]
    var swaps: [PlanVariation]?
    var pairNext: Bool?
    var barbell: Bool?
    var warmupSets: [WarmupSet]?
}

struct PlanVariation: Codable, Equatable {
    var name: String
    var fields: [PlanField]
    var sets: [PlanSet]
    var barbell: Bool?
}

struct WarmupSet: Codable, Equatable {
    var weight: Double
    var reps: Int
    var done: Bool
    var at: String?
    var workingWeight: Double?

    func matches(_ other: WarmupSet) -> Bool { weight == other.weight && reps == other.reps }
}

/// The phone supplies the same rules its plate and ramp calculators use.
struct BarbellRules: Codable, Equatable {
    struct Step: Codable, Equatable { var fraction: Double; var reps: Int }
    var bar: Double
    var plates: [Double]
    var rampMinimum: Double
    var increment: Double
    var emptyReps: Int
    var steps: [Step]

    func ramp(to work: Double) -> [WarmupSet] {
        guard work.isFinite, work >= rampMinimum, increment > 0, bar > 0, bar < work else { return [] }
        var result = [WarmupSet(weight: bar, reps: emptyReps, done: false)]
        for step in steps {
            let weight = (work * step.fraction / increment).rounded() * increment
            if weight > bar && weight < work && !result.contains(where: { $0.weight == weight }) {
                result.append(WarmupSet(weight: weight, reps: step.reps, done: false))
            }
        }
        return result
    }

    func perSide(for total: Double, unit: LiftingUnit = .lb) -> String? {
        guard total.isFinite, total >= bar, total <= 1500, bar > 0 else { return nil }
        var remaining = (total - bar) / 2
        var parts: [String] = []
        for plate in plates where plate >= 0.25 {
            let count = Int((remaining / plate).rounded(.down))
            guard count > 0 else { continue }
            parts.append(count == 1 ? Format.number(plate) : "\(count) × \(Format.number(plate))")
            remaining -= Double(count) * plate
        }
        var label = parts.isEmpty ? "Empty bar" : parts.joined(separator: " + ") + " / side"
        if remaining >= 0.005 { label += " · \(Format.number(remaining)) \(unit.rawValue) short per side" }
        return label
    }
}

/// All plans, pending edits, workout history and transfer events use pounds.
enum LiftingUnit: String {
    case lb, kg

    func display(_ pounds: Double) -> Double {
        self == .kg ? (pounds * 0.45359237 * 100).rounded() / 100 : pounds
    }

    func pounds(_ value: Double) -> Double {
        self == .kg ? (value / 0.45359237 * 1_000_000).rounded() / 1_000_000 : value
    }

    func field(_ field: PlanField) -> PlanField {
        guard self == .kg, field.isLoad else { return field }
        var result = field
        result.label = field.label.replacingOccurrences(of: "pounds", with: "kilograms")
        result.unit = field.unit.replacingOccurrences(of: "lb", with: "kg")
        result.max = (field.max * 0.45359237 * 100).rounded(.down) / 100
        result.step = max(0.25, (field.step * 0.5 * 4).rounded() / 4)
        return result
    }

    // The bench display returns all visible fields, including untouched targets.
    // Preserve their original precision when only reps or another field changed.
    func storedValues(_ edited: [String: Double], preserving original: [String: Double]) -> [String: Double] {
        var result = edited
        for key in ["weight", "assistance"] {
            guard let value = edited[key] else { continue }
            if let previous = original[key], display(previous) == value {
                result[key] = previous
            } else {
                result[key] = pounds(value)
            }
        }
        return result
    }

    func displayedValues(_ values: [String: Double]) -> [String: Double] {
        var result = values
        for key in ["weight", "assistance"] { result[key] = values[key].map(display) }
        return result
    }
}

struct PlanField: Codable, Equatable, Hashable {
    var prop: String
    /// Read by VoiceOver, e.g. "Weight in pounds".
    var label: String
    /// Shown under the number, e.g. "lb".
    var unit: String
    var step: Double
    var max: Double
    var required: Bool
    var isLoad: Bool { prop == "weight" || prop == "assistance" }

    /// The phone marks load on top of bodyweight with this unit, "lb added".
    static let addedSuffix = " added"
    var isAdded: Bool { prop == "weight" && unit.hasSuffix(PlanField.addedSuffix) }
}

struct PlanSet: Codable, Equatable {
    var done: Bool
    var values: [String: Double]
    /// "target", "previous" or "last" for an open set.
    var source: String?
    /// "Target", "Set 1" or "Last time".
    var sourceLabel: String?
    var watchEventID: String?
    var completedAt: String?
    var target: [String: Double]?
}

extension PlanSet {
    /// New numbers for the set keep the reps left it already carries unless
    /// they bring their own. The phone does the same with a set the Watch
    /// logs without reps left, so both go on holding the same value.
    mutating func replaceValues(_ next: [String: Double]) {
        let kept = values["rir"]
        values = next
        if values["rir"] == nil { values["rir"] = kept }
    }
}

/// Reps left on the set card: 0, 1, 2, 3 and 4+, the phone's five choices.
/// `stored` is what the set already carries, from the phone's plan or an
/// earlier log of this set here; `tapped` is what the athlete chose on this
/// card. Only a tap is sent with the set, and when nothing is sent the phone
/// keeps what it has. So the row lights what the set will hold once logged,
/// and a stored value above 4 stays what it is until the athlete taps.
struct RepsLeft: Equatable {
    /// 4 is the "4+" choice and what it records.
    static let choices = [0, 1, 2, 3, 4]

    var stored: Int?
    var tapped: Int?

    init(stored: Double?, tapped: Double?) {
        self.stored = RepsLeft.whole(stored)
        // A tap is one of the five choices. Anything else isn't one the
        // athlete could have made on this card, so it's dropped.
        self.tapped = tapped.flatMap { number in RepsLeft.choices.first { Double($0) == number } }
    }

    private static func whole(_ number: Double?) -> Int? {
        guard let number, number >= 0 else { return nil }
        return Int(exactly: number.rounded(.down))
    }

    /// What the set will hold once it's logged.
    var value: Int? { tapped ?? stored }

    /// The lit choice. 4+ stands for 4 and everything above it.
    var selected: Int? { value.map { min($0, 4) } }

    /// Another choice replaces the lit one. The lit one, tapped again, takes
    /// the athlete's choice back, and so does the choice the stored value
    /// lights: sending it would only rewrite, say, a stored 7 as 4. Taking a
    /// choice back is all the Watch can do. It has no way to erase a value
    /// the set already carries, so that one stays lit instead of showing a
    /// blank the phone wouldn't have.
    mutating func tap(_ choice: Int) {
        guard RepsLeft.choices.contains(choice) else { return }
        let kept = stored.map { min($0, 4) }
        tapped = choice == selected || choice == kept ? nil : choice
    }

    /// Whether the card's edits change the set's own numbers. A choice here
    /// is kept among those edits but isn't one of them: the numbers are still
    /// from where the card says, so that line stays, and the row and Log set
    /// below it don't move under the finger.
    static func changesNumbers(_ edits: [String: Double]) -> Bool {
        edits.keys.contains { $0 != "rir" }
    }

    static func label(_ choice: Int) -> String {
        choice >= 4 ? "4+" : String(choice)
    }

    /// How VoiceOver names a choice.
    static func spokenLabel(_ choice: Int) -> String {
        choice >= 4 ? "4 or more reps left" : choice == 1 ? "1 rep left" : "\(choice) reps left"
    }

    /// VoiceOver's value for the row: the number, or that none is recorded
    /// and what to aim for.
    func spokenValue(target: String) -> String {
        guard let value else { return "Unrecorded, target \(target)" }
        return value == 4 ? "4 or more" : String(value)
    }
}

extension PlanExercise {
    /// Reps left for the set at `index`, lit from that set's own value. The
    /// numbers the card shows for an open set follow the set before it, and
    /// that set's reps left must not come along with them.
    func repsLeft(at index: Int, tapped: Double?) -> RepsLeft {
        RepsLeft(stored: sets.indices.contains(index) ? sets[index].values["rir"] : nil, tapped: tapped)
    }

    /// A set's numbers for the lift's own fields, without what the set keeps
    /// beside them. The iPhone live view is sent these. Reps left isn't a
    /// field: it leaves the Watch only with a set the athlete logged after
    /// tapping a choice, and the numbers shown for an open set can be those
    /// of the set before it, whose reps left isn't this set's.
    func fieldValues(_ values: [String: Double]) -> [String: Double] {
        values.filter { value in fields.contains { $0.prop == value.key } }
    }
}

struct ExerciseKey: Codable, Hashable {
    var session: String
    var name: String
}

/// A set as the watch shows it: the phone's plan with the sets logged here
/// that the phone hasn't confirmed yet.
struct SetState: Equatable {
    var index: Int
    var done: Bool
    var values: [String: Double]
    var sourceLabel: String?
}

/// A set logged on the watch, kept until the phone's plan shows it.
struct PendingSet: Codable, Equatable {
    var id: String
    var date: String
    var session: String
    var exercise: String
    var setIndex: Int
    var values: [String: Double]
    var loggedAt: Date
}

/// What the watch sends. The phone reads these in src/watch/watchPlan.js.
struct SetEvent: Encodable {
    let v = 1
    let type = "set"
    var id: String
    var date: String
    var session: String
    var exercise: String
    var setIndex: Int
    var values: [String: Double]
    var at: String
    var performedName: String?
}

struct GymEditEvent: Encodable {
    let v = 1
    var type: String
    var id = UUID().uuidString
    var date: String
    var session: String
    var exercise: String
    var at = Date().ISO8601Format(.iso8601(timeZone: .gmt, includingFractionalSeconds: true))
    var performedName: String?
    var setIndex: Int?
    var targetID: String?
    var partner: String?
    var enabled: Bool?
    var workingWeight: Double?
    var weightUnit: String?
}

struct FinishEvent: Encodable {
    let v = 1
    let type = "finish"
    var id: String
    var date: String
    var at: String
    var startedAt: String
    var durationSeconds: Int
    var averageHeartRate: Double?
    var activeEnergy: Double?
}

enum Format {
    static func number(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)).grouping(.never))
    }

    /// "185 × 8" for weight and reps, the way the phone writes it, and
    /// "+25 × 8" for load added to bodyweight reps. Otherwise each number
    /// with its unit, added load as "+25 lb", short enough for a row on the
    /// smallest Watch.
    static func summary(_ storedValues: [String: Double], fields: [PlanField], unit: LiftingUnit = .lb) -> String {
        let values = unit.displayedValues(storedValues)
        let fields = fields.map(unit.field)
        let props = fields.map(\.prop)
        let kg = unit == .kg ? " kg" : ""
        if props == ["weight", "reps"], let weight = values["weight"], let reps = values["reps"] {
            return "\(number(weight))\(kg)\u{00A0}×\u{00A0}\(number(reps))"
        }
        if props == ["reps", "weight"], fields[1].isAdded, let added = values["weight"], added > 0, let reps = values["reps"] {
            return "+\(number(added))\(kg)\u{00A0}×\u{00A0}\(number(reps))"
        }
        return fields.compactMap { field -> String? in
            guard let value = values[field.prop], value > 0 else { return nil }
            if field.isAdded { return "+\(number(value))\u{00A0}\(field.unit.dropLast(PlanField.addedSuffix.count))" }
            return "\(number(value))\u{00A0}\(field.unit)"
        }.joined(separator: " · ")
    }
}

/// Preserve explicitly empty schedules, including after the iPhone skips a PM run.
enum WristActionSelection {
    static func next(order: [String]?, eligible: [String], finished: Set<String>, kind: String?) -> String? {
        (order ?? eligible).first { slot in
            eligible.contains(slot) && !finished.contains(slot) && (kind.map { slot.hasPrefix($0 + ":") } ?? true)
        }
    }
}

/// Intent donations may arrive late or twice. Only the currently presented
/// operation can consume its opaque token; never advance two sets on a bounce.
struct WristActionGate {
    private(set) var token: UUID?
    private var operation: String?
    private var lastPress = -Double.infinity
    mutating func arm(_ key: String) -> UUID {
        if operation == key, let token { return token }
        let next = UUID()
        token = next
        operation = key
        return next
    }
    mutating func disarm(_ key: String) {
        if operation == key { token = nil; operation = nil }
    }
    mutating func consume(_ input: UUID, uptime: TimeInterval) -> String? {
        guard input == token, uptime - lastPress >= 1, let key = operation else { return nil }
        lastPress = uptime
        disarm(key)
        return key
    }
}
