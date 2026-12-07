import SwiftUI

struct FreeLiftStartView: View {
    @EnvironmentObject private var store: SessionStore
    let onStart: () -> Void
    @State private var problem: String?
    private let catalog = FreeLiftCatalog.bundled

    var body: some View {
        List {
            if !store.queuedFreeWorkouts.isEmpty {
                Section("Queued from iPhone") {
                    ForEach(store.queuedFreeWorkouts) { item in
                        if let workout = catalog.workouts.first(where: { $0.id == item.templateID }) {
                            Button { begin(workout, queuedID: item.id) } label: {
                                Label { Text(workout.name).fontDesign(.serif) } icon: { Image(systemName: "play.fill") }
                            }.accessibilityLabel("Start " + workout.name)
                        }
                    }
                }
            }
            if let last = store.lastFreeWorkout {
                Section("Repeat last workout") {
                    Button { begin(last) } label: {
                        Label { Text(last.name).fontDesign(.serif) } icon: { Image(systemName: "arrow.counterclockwise") }
                    }
                }
            }
            // Words alone on the one filled button, so it fits one line.
            Button("Start empty") { begin(nil) }
                .buttonStyle(PrimaryButtonStyle())
                .listRowBackground(Color.clear)
            if let problem { Text(problem).foregroundStyle(Ledger.ink2) }
            Section("Workout templates") {
                ForEach(catalog.workouts) { workout in
                    NavigationLink {
                        List {
                            Button("Start workout") { begin(workout) }
                                .buttonStyle(PrimaryButtonStyle())
                                .listRowBackground(Color.clear)
                            Text(workout.description).font(.footnote)
                            if let problem { Text(problem).foregroundStyle(Ledger.ink2) }
                            ForEach(workout.steps, id: \.movementID) { step in
                                if let movement = catalog.movement(id: step.movementID) {
                                    VStack(alignment: .leading) {
                                        Text(movement.name).fontDesign(.serif)
                                        Text("\(step.sets) sets · \(step.target)").font(.footnote).foregroundStyle(Ledger.ink2)
                                    }
                                }
                            }
                        }.navigationTitle(workout.name)
                    } label: {
                        VStack(alignment: .leading) {
                            Text(workout.name).fontDesign(.serif)
                            Text("\(workout.steps.count) movements").font(.footnote).foregroundStyle(Ledger.ink2)
                        }
                    }
                }
            }
        }
        .navigationTitle("Free lifting")
    }

    private func begin(_ template: FreeLiftWorkout?, queuedID: UUID? = nil) {
        if store.beginFreeLift(template, queuedID: queuedID) { onStart() }
        else { problem = "Can't start free lifting. Check that your movement library is available and other workouts are closed." }
    }
}

private struct FreeLiftDraft: Identifiable {
    var id: UUID
    var candidate: FreeLiftMotionCandidate?
    var choices: [FreeLiftMotionSuggestion]
    var initial: FreeLiftMovement?
    var focusedField: String?
    var chooseMovement = false
    var workoutID: String
}

struct FreeLiftLiveView: View {
    let session: LiftJournal.Session
    let free: FreeLiftSession
    @ObservedObject var motion: FreeLiftMotionSession
    @EnvironmentObject private var store: SessionStore
    @EnvironmentObject private var workout: WorkoutManager
    @State private var draft: FreeLiftDraft?
    @State private var confirmingEnd = false
    @State private var rankedCandidateID: UUID?
    @State private var suggestions: [FreeLiftMotionSuggestion] = []
    @State private var saveProblem: String?
    private let catalog = FreeLiftCatalog.bundled

    private var template: FreeLiftWorkout? { store.freeTemplate(for: session) }
    private var canConfirmFromWrist: Bool { draft == nil && !confirmingEnd && workout.phase == .running }
    private var nextStep: FreeLiftWorkoutStep? {
        template?.steps.first { step in free.sets.filter { $0.movementID == step.movementID }.count < step.sets }
    }

    /// The clock and heart rate lead, as on Today while a workout runs. Then
    /// the one job: confirm the set the Watch found, or log the next one,
    /// with the template's next movement above Log set. The last saved set
    /// follows, and its undo is the corner button.
    var body: some View {
        ScrollViewReader { scroll in
            List {
                HStack {
                    Text(session.startedAt, style: .timer).monospacedDigit()
                    Spacer()
                    if let hr = workout.heartRate {
                        Label("\(Int(hr.rounded()))", systemImage: "heart.fill").foregroundStyle(Ledger.stop)
                            .accessibilityLabel("\(Int(hr.rounded())) beats per minute")
                    }
                }
                .listRowBackground(Color.clear)
                if let pending = free.pending {
                    detectedSet(pending)
                } else if free.sets.count < FreeLiftSession.limit {
                    if let step = nextStep, let movement = catalog.movement(id: step.movementID) {
                        let remaining = step.sets - free.sets.filter { $0.movementID == step.movementID }.count
                        VStack(alignment: .leading, spacing: 1) {
                            Text(movement.name).font(.headline).fontDesign(.serif)
                            Text("\(remaining) of \(step.sets) sets left · \(step.target)").font(.footnote).foregroundStyle(Ledger.ink2)
                        }
                        .listRowBackground(Color.clear)
                        .accessibilityElement(children: .combine)
                    }
                    Button("Log set") { edit(candidate: nil) }
                        .buttonStyle(PrimaryButtonStyle())
                        .listRowBackground(Color.clear)
                    Section {
                        if motion.isListening {
                            Button("Check for completed set") { motion.finishCurrentSet() }
                        } else {
                            Button("Retry detection") { store.listenForFreeSet() }
                        }
                    } footer: { Text(motion.status) }
                } else {
                    Text("120 sets logged. Finish this workout to start another.").font(.footnote)
                }
                if let last = free.sets.last, let movement = catalog.movement(id: last.movementID) {
                    Section("Saved on Watch · set \(free.sets.count)") {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(movement.name).fontDesign(.serif)
                            Text(Format.summary(last.values, fields: FreeLiftSession.fields(for: movement.trackingMode), unit: store.freeUnit))
                                .font(.footnote).foregroundStyle(Ledger.ink2)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                if workout.phase == .idle {
                    if let problem = workout.problem { Text(problem).font(.footnote).foregroundStyle(Ledger.ink2) }
                    Button("Start Health tracking") { workout.start() }
                }
                Button("Finish workout", role: .destructive) { confirmingEnd = true }
                    .disabled(workout.phase == .starting || workout.phase == .ending)
            }
            .onChange(of: free.revision) { _, _ in
                if let candidate = free.pending { suggestions = rankedSuggestions(for: candidate) }
            }
            .onChange(of: free.pending?.id, initial: true) { _, id in
                saveProblem = nil
                guard let pending = free.pending, let id else { return }
                suggestions = rankedSuggestions(for: pending)
                rankedCandidateID = id
                scroll.scrollTo(id, anchor: .top)
            }
        }
        .toolbar {
            if let last = free.sets.last {
                ToolbarItem(placement: .topBarTrailing) {
                    CornerButton(symbol: "arrow.uturn.backward", label: "Undo last set") {
                        store.undoFreeSet(last.id, workoutID: session.id)
                    }
                }
            }
        }
        .onAppear { if draft == nil { store.listenForFreeSet() } }
        .sheet(item: $draft, onDismiss: { store.listenForFreeSet() }) { item in
            NavigationStack { FreeLiftReview(draft: item, template: template, onDone: { draft = nil }).sheetCloseButton() }
        }
        .confirmationDialog("Finish free lifting?", isPresented: $confirmingEnd, titleVisibility: .visible) {
            Button("Finish workout", role: .destructive) {
                workout.finishFreeLift(id: session.id)
            }
            Button("Keep going", role: .cancel) {}
        } message: {
            Text(free.pending == nil ? "\(free.sets.count) confirmed sets." : "Only your \(free.sets.count) confirmed sets will be saved.")
        }
    }

    @ViewBuilder
    private func detectedSet(_ candidate: FreeLiftMotionCandidate) -> some View {
        let choices = rankedCandidateID == candidate.id ? suggestions : []
        if let best = choices.first, let movement = catalog.movement(id: best.id),
           let values = FreeLiftSession.quickLogValues(for: best, mode: movement.trackingMode,
                                                        lastValues: store.lastFreeValues(for: movement.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(movement.name).font(.headline).fontDesign(.serif)
                HStack(spacing: 4) {
                    quickField(Format.number(Double(best.reps)), label: movement.perSide ? "Est. / side" : "Est. reps",
                               accessibility: "Edit estimated repetitions", prop: "reps", candidate: candidate)
                    let assistance = movement.trackingMode == "assisted_reps"
                    let prop = assistance ? "assistance" : "weight"
                    let pounds = values[prop] ?? 0
                    let weight = !assistance && pounds == 0 ? "BW" : "\(Format.number(store.freeUnit.display(pounds))) \(store.freeUnit.rawValue)"
                    quickField(weight, label: assistance ? "Last assist" : "Last load",
                               accessibility: assistance ? "Edit last assistance" : "Edit last weight", prop: prop, candidate: candidate)
                }
                let confirm = {
                    guard store.confirmFreeSet(movement, workoutID: session.id, setID: candidate.id, values: values,
                                               candidateID: candidate.id) else {
                        saveProblem = "Set changed. Review the current set."
                        return
                    }
                    store.listenForFreeSet()
                }
                Button(movement.perSide ? "Log both sides" : "Log set", action: confirm)
                    .buttonStyle(PrimaryButtonStyle())
                    .wristWorkoutAction(canConfirmFromWrist ? session.id + ":" + candidate.id.uuidString : nil) {
                        guard canConfirmFromWrist else { return }
                        confirm()
                    }
            }
            .listRowInsets(EdgeInsets(top: 2, leading: 2, bottom: 2, trailing: 2))
            .id(candidate.id)
            if let saveProblem { Text(saveProblem).font(.footnote) }
            Button("Change movement") { edit(candidate: candidate, chooseMovement: true) }
        } else {
            Button { edit(candidate: candidate) } label: {
                VStack {
                    Text("Review set")
                    Text("About \(candidate.reps) reps").font(.footnote)
                }
            }.buttonStyle(PrimaryButtonStyle()).id(candidate.id)
        }
        Button("Discard detection") { store.discardCandidate(candidate.id, workoutID: session.id) }
    }

    private func quickField(_ value: String, label: String, accessibility: String,
                            prop: String, candidate: FreeLiftMotionCandidate) -> some View {
        Button { edit(candidate: candidate, focusedField: prop) } label: {
            VStack(spacing: 0) {
                Text(value).font(.headline.monospacedDigit())
                Text(label).font(.caption2).foregroundStyle(Ledger.ink2)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Ledger.surface, in: RoundedRectangle(cornerRadius: Ledger.corner))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibility)
        .accessibilityValue(value == "BW" ? "Bodyweight" : value)
        .accessibilityHint("Adjust with the Digital Crown")
    }

    private func rankedSuggestions(for candidate: FreeLiftMotionCandidate) -> [FreeLiftMotionSuggestion] {
        guard let owner = store.athleteOwner, owner == session.plan.owner, candidate.sourceOwner == owner else { return [] }
        let last = free.sets.last?.movementID
        let next = nextStep?.movementID
        let recent = Set(store.recentFreeMovementIDs.prefix(8))
        let context = catalog.movements.compactMap { movement -> FreeLiftMotionChoice? in
            guard let family = movement.motionFamily else { return nil }
            let priority: Int
            if movement.id == next { priority = 3 }
            else if movement.id == last { priority = 2 }
            else if recent.contains(movement.id) || template?.movementIDs.contains(movement.id) == true { priority = 1 }
            else { priority = 0 }
            return FreeLiftMotionChoice(id: movement.id, family: family, priority: priority)
        }
        return motion.rank(candidate, choices: context, owner: owner)
    }

    private func edit(candidate: FreeLiftMotionCandidate?, focusedField: String? = nil, chooseMovement: Bool = false) {
        let choices = candidate.map { $0.id == rankedCandidateID ? suggestions : rankedSuggestions(for: $0) } ?? []
        motion.stop()
        let initialID = candidate == nil ? (nextStep?.movementID ?? free.sets.last?.movementID) :
            choices.first.flatMap { $0.confident ? $0.id : nil }
        draft = FreeLiftDraft(id: candidate?.id ?? UUID(), candidate: candidate, choices: choices,
                              initial: initialID.flatMap(catalog.movement(id:)), focusedField: focusedField,
                              chooseMovement: chooseMovement, workoutID: session.id)
    }
}

private struct FreeLiftReview: View {
    let draft: FreeLiftDraft
    let template: FreeLiftWorkout?
    let onDone: () -> Void
    @EnvironmentObject private var store: SessionStore
    @FocusState private var focus: String?
    @State private var selected: FreeLiftMovement?
    @State private var edited: [String: Double] = [:]
    @State private var originals: [String: Double] = [:]
    @State private var showingLibrary = false
    @State private var motionReview: RepMotionEvidence?
    @State private var initialized = false
    @State private var problem: String?
    private let catalog = FreeLiftCatalog.bundled

    var body: some View {
        List {
            if let selected {
                let fields = FreeLiftSession.fields(for: selected.trackingMode).map(store.freeUnit.field)
                Section {
                    if let prop = draft.focusedField, let chosen = fields.first(where: { $0.prop == prop }) {
                        tile(chosen)
                            .onAppear { focus = chosen.prop }
                    }
                    ForEach(fields.filter { $0.prop != draft.focusedField }, id: \.prop) { field in
                        tile(field)
                    }
                } header: { Text(selected.name).fontDesign(.serif).textCase(nil) }
                  footer: { Text("Tap a value and turn the Crown.") }
                if draft.candidate == nil, let exercise = RepMotionExercise(name: selected.name),
                   exercise.supportsTempo, let reps = fields.first(where: { $0.prop == "reps" }) {
                    RepCounterButton(exercise: exercise, name: selected.name, owner: store.athleteOwner,
                                     limit: Int(reps.max), onOpen: { motionReview = nil }) { count, evidence in
                        edited["reps"] = Double(count)
                        motionReview = evidence
                    }
                }
                if selected.perSide {
                    Text("Confirm after both sides. Enter the reps, time or distance and load for one side.")
                        .font(.footnote).foregroundStyle(Ledger.ink2)
                }
                if let load = fields.first(where: \.isLoad) {
                    HStack {
                        Button("−10") { adjust(load, by: -10) }
                        Button("+10") { adjust(load, by: 10) }
                    }
                    .accessibilityElement(children: .contain)
                    if load.prop == "assistance", edited["assistance"] == nil {
                        Button("Set assistance to zero") { edited["assistance"] = 0 }
                    }
                }
                if let problem { Text(problem).font(.footnote) }
                if !FreeLiftSession.valid(stored, mode: selected.trackingMode) {
                    Text("Enter the required values to confirm.").font(.footnote).foregroundStyle(Ledger.ink2)
                }
                Button("Change movement") { showingLibrary = true }
            } else {
                Button("Choose movement") { showingLibrary = true }
            }
        }
        // Confirm set stays put while the values above it scroll, like Log
        // set on a planned lift.
        .safeAreaInset(edge: .bottom, spacing: 4) {
            if let selected {
                Button("Confirm set") { confirm(selected) }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!FreeLiftSession.valid(stored, mode: selected.trackingMode))
                    .background(alignment: .top) { BottomBarFade() }
            }
        }
        .navigationTitle(draft.candidate == nil ? "Log set" : "Review set")
        .navigationDestination(isPresented: $showingLibrary) {
            FreeLiftMovementPicker(template: template, choices: draft.choices) { movement in
                select(movement)
                showingLibrary = false
            }
        }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            if let initial = draft.initial { select(initial) }
            showingLibrary = draft.chooseMovement || draft.initial == nil
        }
    }

    private var stored: [String: Double] { store.freeUnit.storedValues(edited, preserving: originals) }

    private func select(_ movement: FreeLiftMovement) {
        motionReview = nil
        selected = movement
        let keys = Set(FreeLiftSession.fields(for: movement.trackingMode).map(\.prop))
        originals = store.lastFreeValues(for: movement.id).filter { keys.contains($0.key) }
        edited = store.freeUnit.displayedValues(originals)
        if let estimate = draft.candidate, keys.contains("reps") {
            edited["reps"] = Double(draft.choices.first { $0.id == movement.id }?.reps ?? estimate.reps)
        }
        problem = nil
    }

    private func adjust(_ field: PlanField, by delta: Double) {
        edited[field.prop] = min(field.max, max(0, (edited[field.prop] ?? 0) + delta))
        focus = field.prop
    }

    private func tile(_ field: PlanField) -> some View {
        let binding = Binding<Double>(get: { edited[field.prop] ?? 0 }, set: { edited[field.prop] = min(field.max, max(0, $0)) })
        return ValueTile(field: field, value: binding.wrappedValue, focused: focus == field.prop)
            .focusable(true)
            .focused($focus, equals: field.prop)
            .digitalCrownRotation(binding, from: 0, through: field.max, by: field.isLoad ? 0.25 : field.step,
                                  sensitivity: .medium, isContinuous: false, isHapticFeedbackEnabled: true)
            .onTapGesture { focus = field.prop }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(field.label)
            .accessibilityValue("\(Format.number(binding.wrappedValue)) \(field.unit)")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: adjust(field, by: field.step)
                case .decrement: adjust(field, by: -field.step)
                @unknown default: break
                }
            }
    }

    private func confirm(_ movement: FreeLiftMovement) {
        guard store.confirmFreeSet(movement, workoutID: draft.workoutID, setID: draft.id, values: stored,
                                   candidateID: draft.candidate?.id, motionReview: motionReview) else {
            problem = "Couldn't confirm this set. Reopen it from the workout."
            return
        }
        onDone()
    }
}

private struct FreeLiftMovementPicker: View {
    let template: FreeLiftWorkout?
    let choices: [FreeLiftMotionSuggestion]
    let select: (FreeLiftMovement) -> Void
    @EnvironmentObject private var store: SessionStore
    @State private var query = ""
    private let catalog = FreeLiftCatalog.bundled

    var body: some View {
        List {
            if query.isEmpty {
                if !choices.isEmpty {
                    Section("Motion suggestions") {
                        ForEach(choices.prefix(3), id: \.id) { choice in
                            if let movement = catalog.movement(id: choice.id) { row(movement) }
                        }
                    }
                }
                if let template {
                    Section(template.name) {
                        ForEach(template.steps, id: \.movementID) { step in
                            if let movement = catalog.movement(id: step.movementID) { row(movement) }
                        }
                    }
                }
                if !store.recentFreeMovementIDs.isEmpty {
                    Section("Recently logged") {
                        ForEach(Array(store.recentFreeMovementIDs.prefix(5)), id: \.self) { id in
                            if let movement = catalog.movement(id: id) { row(movement) }
                        }
                    }
                }
                Section("Browse by muscle group") {
                    ForEach(Set(catalog.movements.map(\.group)).sorted(), id: \.self) { group in
                        NavigationLink(group) {
                            List(catalog.movements.filter { $0.group == group }) { row($0) }.navigationTitle(group)
                        }
                    }
                }
            } else {
                let results = catalog.search(query)
                if results.isEmpty { Text("No matching movements").foregroundStyle(Ledger.ink2) }
                ForEach(results) { row($0) }
            }
        }
        .navigationTitle("Movements")
        .searchable(text: $query, prompt: "Name or equipment")
    }

    private func row(_ movement: FreeLiftMovement) -> some View {
        Button { select(movement) } label: {
            VStack(alignment: .leading) {
                Text(movement.name).fontDesign(.serif)
                Text(movement.equipment).font(.footnote).foregroundStyle(Ledger.ink2)
            }
        }
    }
}
