import SwiftUI

struct FreeLiftStartView: View {
    @EnvironmentObject private var store: SessionStore
    let onStart: () -> Void
    @State private var problem: String?
    private let catalog = FreeLiftCatalog.bundled

    var body: some View {
        List {
            Button { begin(nil) } label: { Label("Start empty", systemImage: "plus") }
                .buttonStyle(PrimaryButtonStyle())
            if let problem { Text(problem).foregroundStyle(Ledger.ink2) }
            Section("Workout templates") {
                ForEach(catalog.workouts) { workout in
                    NavigationLink {
                        List {
                            Button { begin(workout) } label: { Label("Start workout", systemImage: "play.fill") }
                                .buttonStyle(PrimaryButtonStyle())
                            Text(workout.description).font(.footnote)
                            if let problem { Text(problem).foregroundStyle(Ledger.ink2) }
                            ForEach(workout.steps, id: \.movementID) { step in
                                if let movement = catalog.movement(id: step.movementID) {
                                    VStack(alignment: .leading) {
                                        Text(movement.name)
                                        Text("\(step.sets) sets · \(step.target)").font(.footnote).foregroundStyle(Ledger.ink2)
                                    }
                                }
                            }
                        }.navigationTitle(workout.name)
                    } label: {
                        VStack(alignment: .leading) {
                            Text(workout.name)
                            Text("\(workout.steps.count) movements").font(.footnote).foregroundStyle(Ledger.ink2)
                        }
                    }
                }
            }
        }
        .navigationTitle("Free lifting")
    }

    private func begin(_ template: FreeLiftWorkout?) {
        if store.beginFreeLift(template) { onStart() }
        else { problem = "Can't start free lifting. Check that your movement library is available and other workouts are closed." }
    }
}

private struct FreeLiftDraft: Identifiable {
    var id: UUID
    var candidate: FreeLiftMotionCandidate?
    var choices: [FreeLiftMotionSuggestion]
    var initial: FreeLiftMovement?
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
    private let catalog = FreeLiftCatalog.bundled

    private var template: FreeLiftWorkout? { catalog.workouts.first { $0.id == free.templateID } }
    private var nextStep: FreeLiftWorkoutStep? {
        template?.steps.first { step in free.sets.filter { $0.movementID == step.movementID }.count < step.sets }
    }

    var body: some View {
        List {
            HStack {
                Text(session.startedAt, style: .timer).monospacedDigit()
                Spacer()
                if let hr = workout.heartRate {
                    Label("\(Int(hr.rounded()))", systemImage: "heart.fill").foregroundStyle(Ledger.stop)
                        .accessibilityLabel("\(Int(hr.rounded())) beats per minute")
                }
            }
            if let pending = free.pending {
                Section("Detected · about \(pending.reps) reps") {
                    Button { edit(candidate: pending) } label: { Label("Review set", systemImage: "checklist") }
                        .buttonStyle(PrimaryButtonStyle())
                    Button("Discard detection") { store.discardCandidate(pending.id, workoutID: session.id) }
                }
            } else if free.sets.count < FreeLiftSession.limit {
                Section {
                    Button { edit(candidate: nil) } label: { Label("Log a set", systemImage: "plus") }
                    if motion.isListening {
                        Button("Check for completed set") { motion.finishCurrentSet() }
                    } else {
                        Button("Retry detection") { store.listenForFreeSet() }
                    }
                } footer: { Text(motion.status) }
            } else {
                Text("120 sets logged. Finish this workout to start another.").font(.footnote)
            }
            if let step = nextStep, let movement = catalog.movement(id: step.movementID) {
                Section("Next in template") {
                    VStack(alignment: .leading) {
                        Text(movement.name)
                        let remaining = step.sets - free.sets.filter { $0.movementID == step.movementID }.count
                        Text("\(remaining) of \(step.sets) sets left · \(step.target)").font(.footnote).foregroundStyle(Ledger.ink2)
                    }
                }
            }
            if let last = free.sets.last {
                Section("\(free.sets.count) confirmed · last set") {
                    if let movement = catalog.movement(id: last.movementID) {
                        Text(movement.name)
                        Text(Format.summary(last.values, fields: FreeLiftSession.fields(for: movement.trackingMode), unit: store.freeUnit))
                    }
                    Button("Undo last set") { store.undoFreeSet(last.id, workoutID: session.id) }
                }
            }
            if workout.phase == .idle {
                if let problem = workout.problem { Text(problem).font(.footnote).foregroundStyle(Ledger.ink2) }
                Button("Start Health tracking") { workout.start() }
            }
            Button("Finish workout", role: .destructive) { confirmingEnd = true }
                .disabled(workout.phase == .starting || workout.phase == .ending)
        }
        .onAppear { if draft == nil { store.listenForFreeSet() } }
        .sheet(item: $draft, onDismiss: { store.listenForFreeSet() }) { item in
            NavigationStack { FreeLiftReview(draft: item, template: template, onDone: { draft = nil }) }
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

    private func edit(candidate: FreeLiftMotionCandidate?) {
        let last = free.sets.last?.movementID
        let next = nextStep?.movementID
        let recent = Set(store.recentFreeMovementIDs.prefix(8))
        let choices: [FreeLiftMotionSuggestion]
        if let candidate, let owner = store.athleteOwner {
            let context = catalog.movements.compactMap { movement -> FreeLiftMotionChoice? in
                guard let family = movement.motionFamily else { return nil }
                let priority: Int
                if movement.id == next { priority = 3 }
                else if movement.id == last { priority = 2 }
                else if recent.contains(movement.id) || template?.movementIDs.contains(movement.id) == true { priority = 1 }
                else { priority = 0 }
                return FreeLiftMotionChoice(id: movement.id, family: family, priority: priority)
            }
            choices = motion.rank(candidate, choices: context, owner: owner)
        } else { choices = [] }
        motion.stop()
        let initialID = candidate == nil ? (next ?? last) : choices.first.flatMap { $0.confident ? $0.id : nil }
        let initial = initialID.flatMap(catalog.movement(id:))
        draft = FreeLiftDraft(id: candidate?.id ?? UUID(), candidate: candidate, choices: choices, initial: initial, workoutID: session.id)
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
    @State private var initialized = false
    @State private var problem: String?
    private let catalog = FreeLiftCatalog.bundled

    var body: some View {
        List {
            if let selected {
                Section {
                    Text(selected.name).font(.headline)
                    if let guess = draft.choices.first(where: { $0.id == selected.id }) {
                        Text(guess.personalized ? "Based on your confirmed sets" : "Movement estimate")
                            .font(.footnote).foregroundStyle(Ledger.ink2)
                    }
                    if selected.perSide {
                        Text("Confirm once after both sides. Enter the reps, time or distance and load for one side. The Watch counts its own side.")
                            .font(.footnote).foregroundStyle(Ledger.ink2)
                    }
                    if FreeLiftSession.valid(stored, mode: selected.trackingMode) {
                        Button { confirm(selected) } label: {
                            VStack {
                                Text("Confirm set")
                                Text(Format.summary(stored, fields: FreeLiftSession.fields(for: selected.trackingMode), unit: store.freeUnit))
                                    .font(.footnote)
                            }
                        }.buttonStyle(PrimaryButtonStyle())
                    }
                    Button("Change movement") { showingLibrary = true }
                }
                let fields = FreeLiftSession.fields(for: selected.trackingMode).map(store.freeUnit.field)
                Section {
                    ForEach(fields, id: \.prop) { field in
                        tile(field)
                    }
                } footer: { Text("Tap a value and turn the Crown. Enter the load you used.") }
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
                } else {
                    Button("Save edited set") { confirm(selected) }.buttonStyle(PrimaryButtonStyle())
                }
            } else {
                Button("Choose movement") { showingLibrary = true }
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
            if let initial = draft.initial { select(initial) } else { showingLibrary = true }
        }
    }

    private var stored: [String: Double] { store.freeUnit.storedValues(edited, preserving: originals) }

    private func select(_ movement: FreeLiftMovement) {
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
                                   candidateID: draft.candidate?.id) else {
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
                Text(movement.name)
                Text(movement.equipment).font(.footnote).foregroundStyle(Ledger.ink2)
            }
        }
    }
}
