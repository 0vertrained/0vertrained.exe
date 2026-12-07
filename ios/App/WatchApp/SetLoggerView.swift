import SwiftUI
import WatchKit

/// One exercise, one set at a time. The set arrives filled the way the phone
/// would fill it and says from what, so a set done as planned is one tap on
/// Log set, or a double tap of thumb and finger. The crown changes the
/// number with the outline; tap the other number to move it there. Logging
/// starts the rest, which taps the wrist when it's over.
///
/// The screen holds what every set needs: where the set stands, its numbers,
/// reps left when the program asks, and Log set, which stays at the bottom
/// so it never scrolls away. Tools used now and then (warm-up and plates,
/// swaps, supersets, undo) are behind the options button at the top.
struct SetLoggerView: View {
    @EnvironmentObject private var store: SessionStore
    @EnvironmentObject private var workout: WorkoutManager
    @State private var key: ExerciseKey
    /// Numbers changed with the crown, for the set named by `editsFor`.
    @State private var edits: [String: Double] = [:]
    @State private var editsFor = ""
    @State private var motionReview: (owner: String, slot: String, exerciseID: String, evidence: RepMotionEvidence)?
    @State private var motionSheetOpen = false
    @State private var showingOptions = false
    @FocusState private var focus: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    init(key: ExerciseKey) {
        _key = State(initialValue: key)
    }

    private var unit: LiftingUnit { store.today?.liftingUnit ?? .lb }
    private var exercise: PlanExercise? { store.today?.exercise(key) }
    private var canConfirmFromWrist: Bool {
        !motionSheetOpen && !showingOptions && !store.saveFailed && workout.phase == .running
    }

    /// The bar beside the buttons holds what fits there: the set while one is
    /// open, Rest while resting. The exercise's name, usually too long for
    /// the bar, heads the screen instead, where it reads at a glance.
    private var title: Text {
        if store.rest != nil { return Text("Rest") }
        let sets = store.sets(for: key)
        if let current = sets.first(where: { !$0.done }) {
            return Text("Set \(current.index + 1)/\(sets.count)")
                .accessibilityLabel("Set \(current.index + 1) of \(sets.count)")
        }
        return Text(exercise?.display ?? "")
    }

    var body: some View {
        Group {
            if let exercise {
                if let rest = store.rest {
                    RestView(rest: rest, undo: store.lastWatchSet == nil ? nil : undoSet)
                } else {
                    let sets = store.sets(for: key)
                    if let current = sets.first(where: { !$0.done }) {
                        logger(exercise, current: current)
                    } else {
                        finished(exercise)
                    }
                }
            } else {
                Text("This exercise isn't in today's session anymore.")
                    .font(.body)
                    .foregroundStyle(Ledger.ink2)
                    .multilineTextAlignment(.center)
            }
        }
        .navigationTitle(title)
        .onAppear {
            store.rememberExercise(key)
            publishDraft()
        }
        .onChange(of: edits) { _, _ in publishDraft() }
        .onDisappear { WatchLiftMirror.shared.clearDraft(for: key) }
        .onChange(of: key) { _, next in store.rememberExercise(next) }
        .onReceive(NotificationCenter.default.publisher(for: WatchLiftMirror.editApplied)) { note in
            if let next = note.object as? ExerciseKey { move(to: next) }
        }
        .sheet(isPresented: $showingOptions) { options }
    }

    // MARK: - The set

    private func logger(_ exercise: PlanExercise, current: SetState) -> some View {
        ScrollView {
            VStack(spacing: 4) {
                heading(exercise)

                HStack(spacing: 6) {
                    ForEach(exercise.fields, id: \.prop) { field in
                        tile(field, current: current)
                    }
                }

                // Reps left is often the only thing entered here, so it
                // comes straight under the numbers: the first thing a
                // swipe up brings into view. The lines about the numbers
                // follow it.
                if let target = exercise.targetRir {
                    reserveRow(exercise.repsLeft(at: current.index, tapped: isEdited(current) ? edits["rir"] : nil),
                               target: target, current: current)
                }

                if let label = current.sourceLabel, !numbersEdited(current),
                   label != "Target" || exercise.sets[current.index].target == nil {
                    Text("From \(label.lowercased())")
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                if let target = offTarget(exercise, current: current) {
                    Text("Target " + target)
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        // Log set stays put while the numbers above it scroll, so it is
        // always one tap away, even on the smallest Watch.
        .safeAreaInset(edge: .bottom, spacing: 4) {
            HStack(spacing: 6) {
                repCounter(exercise, current: current)
                Button("Log set") { log(exercise, current: current) }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!isValid(exercise, current: current))
                    .doubleTapPresses()
                    .wristWorkoutAction(canConfirmFromWrist &&
                        isValid(exercise, current: current) ? store.activeLift.map { $0.id + ":" + setKey(current) } : nil) {
                        guard canConfirmFromWrist, store.rest == nil, store.nextOpenSet(for: key)?.index == current.index,
                              store.today?.exercise(key)?.display == exercise.display else { return }
                        log(exercise, current: current)
                    }
            }
            .background(alignment: .top) { BottomBarFade() }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                CornerButton(symbol: "ellipsis", label: "Options",
                             hint: exercise.barbell == true ? "Warm-up, plates, swaps and undo" : "Swaps, supersets and undo") {
                    showingOptions = true
                }
            }
        }
        .onAppear {
            if focus == nil { focus = exercise.fields.first?.prop }
        }
    }

    /// The exercise heads the screen in the voice face, on one line that
    /// shrinks before it cuts the name short. In a superset its place in
    /// the pair leads it.
    private func heading(_ exercise: PlanExercise) -> some View {
        Text("\(Text(pairLabel).foregroundStyle(Ledger.ink2))\(exercise.display)")
            .font(.headline)
            .fontDesign(.serif)
            .foregroundStyle(Ledger.ink)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }

    /// The program's target for this set, only when the numbers shown aren't
    /// it, so the line under the tiles never repeats them.
    private func offTarget(_ exercise: PlanExercise, current: SetState) -> String? {
        guard let target = exercise.sets[current.index].target, !target.isEmpty,
              exercise.fields.contains(where: { abs(value($0, current: current) - (target[$0.prop] ?? 0)) > 0.000_001 })
        else { return nil }
        return Format.summary(target, fields: exercise.fields, unit: unit)
    }

    /// The rep counter, for the lifts it knows, sits beside Log set: count
    /// the set, then log it.
    @ViewBuilder
    private func repCounter(_ exercise: PlanExercise, current: SetState) -> some View {
        if let motionExercise = RepMotionExercise(name: exercise.display),
           let reps = exercise.fields.first(where: { $0.prop == "reps" }) {
            let slot = setKey(current)
            let owner = store.athleteOwner
            RepCounterButton(exercise: motionExercise, name: exercise.display, owner: owner, limit: Int(reps.max), compact: true,
                             onOpen: { motionReview = nil; motionSheetOpen = true }, onClose: { motionSheetOpen = false }) { count, evidence in
                guard owner == store.athleteOwner, slot == setKey(current),
                      store.nextOpenSet(for: key)?.index == current.index,
                      store.today?.exercise(key)?.display == exercise.display else { return }
                binding(reps, current: current).wrappedValue = Double(count)
                focus = reps.prop
                if let owner, let evidence {
                    motionReview = (owner, slot, motionExercise.rawValue, evidence)
                }
            }
            .id(slot + exercise.display)
        }
    }

    /// Reps left in one tap, as on the phone. These are plain buttons with
    /// their own style and no shortcut, so Double Tap and the Action button
    /// stay with Log set below, and a choice never logs the set.
    private func reserveRow(_ reserve: RepsLeft, target: String, current: SetState) -> some View {
        // Five across fit the 40 mm screen at the standard text sizes; the
        // accessibility sizes get two rows so the numbers stay readable.
        let rows = typeSize.isAccessibilitySize ? [[0, 1, 2], [3, 4]] : [RepsLeft.choices]
        return VStack(spacing: 4) {
            Text("Reps left · aim for \(target)")
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel("Reps in reserve")
                .accessibilityValue(reserve.spokenValue(target: target))
            ForEach(rows, id: \.self) { row in
                HStack(spacing: 4) {
                    ForEach(row, id: \.self) { choice in
                        Button(RepsLeft.label(choice)) {
                            var next = reserve
                            next.tap(choice)
                            guard next != reserve else { return }
                            editReserve(next.tapped, current: current)
                            WKInterfaceDevice.current().play(.click)
                        }
                        .buttonStyle(ChoiceButtonStyle(selected: reserve.selected == choice))
                        .accessibilityLabel(RepsLeft.spokenLabel(choice))
                        .accessibilityAddTraits(reserve.selected == choice ? .isSelected : [])
                    }
                }
            }
        }
    }

    private func barbellSheet(_ exercise: PlanExercise, rules: BarbellRules, weight: Double) -> some View {
        List {
            Section("Working load · \(Format.number(rules.bar)) \(unit.rawValue) bar") {
                if let plates = rules.perSide(for: weight, unit: unit) {
                    Text("\(Format.number(weight)) \(unit.rawValue)")
                    Text(plates)
                        .font(.footnote)
                } else {
                    Text("Set the working weight to at least \(Format.number(rules.bar)) \(unit.rawValue) in the set logger.")
                        .font(.footnote)
                }
            }
            let ramp = rules.ramp(to: weight)
            if !ramp.isEmpty {
                Section("Warm-up sets") {
                    ForEach(ramp.indices, id: \.self) { index in
                        let step = ramp[index]
                        let done = exercise.warmupSets?.first(where: { $0.weight == unit.pounds(step.weight) && $0.reps == step.reps })?.done == true
                        Button {
                            store.toggleWarmup(key, workingWeight: weight, index: index)
                        } label: {
                            HStack {
                                Image(systemName: done ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(done ? Ledger.good : Ledger.ink2)
                                VStack(alignment: .leading) {
                                    Text("\(Format.number(step.weight)) \(unit.rawValue) × \(step.reps)")
                                    if let plates = rules.perSide(for: step.weight, unit: unit) {
                                        Text(plates)
                                            .font(.caption2).foregroundStyle(Ledger.ink2)
                                    }
                                }
                            }
                        }
                        .accessibilityValue(done ? "Complete" : "Open")
                    }
                }
            }
            Button("Back to set") { showingOptions = false }
        }
        .navigationTitle("Plates")
    }

    /// Warm-up and plates for the weight in the tiles, crown edits included.
    @ViewBuilder
    private var barbellDestination: some View {
        if let exercise, let rules = store.today?.loadingRules,
           let field = exercise.fields.first(where: { $0.prop == "weight" }),
           let current = store.nextOpenSet(for: key) {
            let entered = value(field, current: current)
            let lastWarmup = exercise.warmupSets?.max { ($0.at ?? "") < ($1.at ?? "") }?.workingWeight
            barbellSheet(exercise, rules: rules, weight: unit.display(entered > 0 ? entered : lastWarmup ?? 0))
        }
    }

    private var pairLabel: String {
        guard let first = store.today?.pairLeader(for: key) else { return "" }
        return first == key ? "A1 · " : "A2 · "
    }

    private func publishDraft() {
        guard let current = store.nextOpenSet(for: key) else { return }
        WatchLiftMirror.shared.updateDraft(for: key, index: current.index, edits: isEdited(current) ? edits : [:])
    }

    private func move(to next: ExerciseKey) {
        WatchLiftMirror.shared.clearDraft(for: key)
        edits = [:]
        editsFor = ""
        motionReview = nil
        focus = store.today?.exercise(next)?.fields.first?.prop
        key = next
    }

    private func undoSet() {
        if let next = store.undoLastWatchSet() { move(to: next) }
        showingOptions = false
    }

    private var options: some View {
        NavigationStack {
            List {
                if let exercise, exercise.barbell == true, store.today?.loadingRules != nil {
                    NavigationLink { barbellDestination } label: {
                        Label("Warm-up & plates", systemImage: "scalemass")
                    }
                }
                if let plan = store.today {
                    if let leader = plan.pairLeader(for: key) {
                        Button {
                            store.pairExercise(leader, enabled: false)
                            showingOptions = false
                        } label: {
                            Label("Unpair superset", systemImage: "link")
                        }
                    } else if let next = plan.adjacent(to: key, offset: 1),
                              let other = plan.exercise(next), other.skipped != true, plan.pairLeader(for: next) == nil {
                        Button {
                            store.pairExercise(key, enabled: true)
                            showingOptions = false
                        } label: {
                            Label("Superset with \(other.display)", systemImage: "link")
                        }
                    }
                }
                if let exercise, !store.sets(for: key).contains(where: { $0.done }),
                   let swaps = exercise.swaps, !swaps.isEmpty {
                    Section("Swap exercise") {
                        ForEach(swaps, id: \.name) { choice in
                            Button(choice.name) {
                                store.swapExercise(key, to: choice.name)
                                move(to: key)
                                showingOptions = false
                            }
                        }
                    }
                }
                if let last = store.lastWatchSet {
                    Section("Last Watch set") {
                        Button(action: undoSet) {
                            Label("Undo \(store.today?.exercise(last.key)?.display ?? last.key.name) · set \(last.slot + 1)",
                                  systemImage: "arrow.uturn.backward")
                        }
                    }
                }
            }
            .navigationTitle("Options")
            .sheetCloseButton()
        }
    }

    private func tile(_ field: PlanField, current: SetState) -> some View {
        let stored = value(field, current: current)
        let shown = field.isLoad ? unit.display(stored) : stored
        let field = unit.field(field)
        return ValueTile(field: field, value: shown, focused: focus == field.prop)
            .focusable(true)
            .focused($focus, equals: field.prop)
            .digitalCrownRotation(
                binding(field, current: current),
                from: 0,
                through: field.max,
                by: field.step,
                sensitivity: .medium,
                isContinuous: false,
                isHapticFeedbackEnabled: true
            )
            .onTapGesture { focus = field.prop }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(field.label)
            .accessibilityValue("\(Format.number(shown)) \(field.unit)")
            .accessibilityAdjustableAction { direction in
                let number = binding(field, current: current)
                switch direction {
                case .increment: number.wrappedValue = shown + field.step
                case .decrement: number.wrappedValue = shown - field.step
                @unknown default: break
                }
            }
    }

    private func setKey(_ current: SetState) -> String {
        "\(store.today?.date ?? "")/\(key.session)/\(key.name)#\(current.index)"
    }

    private func isEdited(_ current: SetState) -> Bool {
        editsFor == setKey(current) && !edits.isEmpty
    }

    /// A reps-left choice alone leaves the numbers as they came.
    private func numbersEdited(_ current: SetState) -> Bool {
        editsFor == setKey(current) && RepsLeft.changesNumbers(edits)
    }

    private func value(_ field: PlanField, current: SetState) -> Double {
        if editsFor == setKey(current), let edited = edits[field.prop] { return edited }
        return current.values[field.prop] ?? 0
    }

    private func binding(_ field: PlanField, current: SetState) -> Binding<Double> {
        let forSet = setKey(current)
        return Binding(
            get: { field.isLoad ? unit.display(value(field, current: current)) : value(field, current: current) },
            set: { newValue in
                if editsFor != forSet {
                    edits = [:]
                    editsFor = forSet
                }
                let input = min(max(0, newValue), field.max)
                edits[field.prop] = field.isLoad ? unit.pounds(input) : input
            }
        )
    }

    private func editReserve(_ value: Int?, current: SetState) {
        if editsFor != setKey(current) {
            edits = [:]
            editsFor = setKey(current)
        }
        edits["rir"] = value.map { Double($0) }
    }

    private func isValid(_ exercise: PlanExercise, current: SetState) -> Bool {
        exercise.fields.allSatisfy { !$0.required || value($0, current: current) > 0 }
    }

    private func log(_ exercise: PlanExercise, current: SetState) {
        guard isValid(exercise, current: current) else {
            WKInterfaceDevice.current().play(.failure)
            return
        }
        var logged: [String: Double] = [:]
        for field in exercise.fields {
            let number = value(field, current: current)
            if field.required || number > 0 || field.prop == "assistance" { logged[field.prop] = number }
        }
        if exercise.targetRir != nil, isEdited(current), let reserve = edits["rir"] {
            logged["rir"] = reserve
        }
        guard let setID = store.logSet(key, setIndex: current.index, values: logged) else { return }
        if let review = motionReview, review.slot == setKey(current), review.owner == store.athleteOwner,
           RepMotionExercise(name: exercise.display)?.rawValue == review.exerciseID,
           let reps = logged["reps"], let confirmed = Int(exactly: reps) {
            let calibration = RepCalibrationStore(defaults: .standard)
            if calibration.isLearningEnabled(owner: review.owner, exerciseID: review.exerciseID) {
                var profile = calibration.profile(owner: review.owner, exerciseID: review.exerciseID)
                if profile.review(review.evidence, confirmed: confirmed, setID: setID) {
                    calibration.save(profile, owner: review.owner, exerciseID: review.exerciseID)
                }
            }
        }
        motionReview = nil
        WKInterfaceDevice.current().play(.success)
        edits = [:]
        editsFor = ""
        workout.startIfAllowed()

        // Nothing follows the session's last set, so nothing to rest for.
        guard !store.allLogged else { return }
        if let change = store.supersetTransition(after: key), let next = store.today?.exercise(change.next) {
            move(to: change.next)
            if change.rest {
                store.startRest(seconds: exercise.restSeconds, next: "Next: \(next.display)")
            }
            return
        }
        store.startRest(seconds: exercise.restSeconds, next: nextUp(exercise))
    }

    /// What the rest screen says comes next.
    private func nextUp(_ exercise: PlanExercise) -> String? {
        if let next = store.nextOpenSet(for: key) {
            let summary = Format.summary(next.values, fields: exercise.fields, unit: unit)
            return summary.isEmpty ? "Next: set \(next.index + 1)" : "Next: set \(next.index + 1) · \(summary)"
        }
        if let following = store.nextExercise(after: key), let nextExercise = store.today?.exercise(following) {
            return "Next: \(nextExercise.display)"
        }
        return nil
    }

    // MARK: - Exercise done

    private func finished(_ exercise: PlanExercise) -> some View {
        ScrollView {
            VStack(spacing: 10) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(store.allLogged ? Ledger.earned : Ledger.good)
                    .accessibilityHidden(true)
                Text(store.allLogged ? "Every set is logged" : "\(exercise.display) is done")
                    .font(.headline)
                    .fontDesign(.serif)
                    .multilineTextAlignment(.center)
                if let next = store.nextExercise(after: key), let nextExercise = store.today?.exercise(next) {
                    Button("Next: \(nextExercise.display)") {
                        edits = [:]
                        editsFor = ""
                        focus = nil
                        key = next
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .doubleTapPresses()
                } else if workout.phase == .running {
                    Text("End the workout from the list when you're done.")
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                        .multilineTextAlignment(.center)
                }
                if store.lastWatchSet != nil {
                    Button("Undo last Watch set", action: undoSet)
                        .buttonStyle(SecondaryButtonStyle())
                }
            }
            .frame(maxWidth: .infinity)
        }
    }
}

/// The rest between sets. It ends by itself with a tap on the wrist; +30s
/// and Skip change it. Undo for a set logged by mistake waits in the corner.
struct RestView: View {
    @EnvironmentObject private var store: SessionStore
    let rest: SessionStore.Rest
    var undo: (() -> Void)?

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                Text(timerInterval: min(Date(), rest.endsAt)...rest.endsAt, countsDown: true)
                    .font(.system(size: 44, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Ledger.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .accessibilityLabel("Rest time left")
                if let next = rest.next {
                    Text(next)
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.85)
                }
                HStack(spacing: 6) {
                    Button { store.addRest(30) } label: { Text("+30s") }
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityLabel("Add 30 seconds")
                    Button("Skip") { store.endRest() }
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityLabel("Skip the rest")
                        .doubleTapPresses()
                }
            }
            .frame(maxWidth: .infinity)
        }
        .toolbar {
            if let undo {
                ToolbarItem(placement: .topBarTrailing) {
                    CornerButton(symbol: "arrow.uturn.backward", label: "Undo last Watch set", action: undo)
                }
            }
        }
    }
}

extension View {
    /// Double tap, pinching thumb and finger twice, presses this button:
    /// the screen's main action, on watches and watchOS versions that have
    /// it (watchOS 11 and later). Only one button on a screen has it.
    @ViewBuilder
    func doubleTapPresses() -> some View {
        if #available(watchOS 11.0, *) {
            self.handGestureShortcut(.primaryAction)
        } else {
            self
        }
    }
}
