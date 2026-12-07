import SwiftUI

/// Today's lifts from the phone, the workout's clock and heart rate while it
/// runs, and the way into each exercise. A planned run opens in the Workout
/// app, which runs it with its own screens and alerts.
///
/// What comes next in the day leads the list, with the screen's one filled
/// button: Start, then Continue once the workout runs. Each exercise is a
/// row of two lines. A run that isn't next is a row too, whose start
/// buttons are a tap away, so they don't fill the first screen.
struct TodayView: View {
    @EnvironmentObject private var store: SessionStore
    @EnvironmentObject private var workout: WorkoutManager
    @ObservedObject private var cardioWorkout = CardioWorkoutManager.shared
    @ObservedObject private var climb = ClimbWrist.shared
    @State private var confirmingEnd = false
    @State private var startingFreeLift = false

    var body: some View {
        Group {
            if let attempt = store.rehearsalAttempt {
                RehearsalWorkoutView(attempt: attempt)
            } else if cardioWorkout.isActive {
                CardioWorkoutView()
            } else if let active = store.activeLift, let free = active.free {
                FreeLiftLiveView(session: active, free: free, motion: store.freeMotion)
                    .id(active.id)
            } else if let invite = climb.invite, invite.owner == store.athleteOwner {
                ClimbWristInvite(invite: invite)
            } else if let plan = store.today {
                list(plan)
            } else if store.athleteOwner != nil {
                List {
                    Text("No scheduled workout on this Watch today.").foregroundStyle(Ledger.ink2)
                    freeLiftEntry
                    syncNote
                    #if MOTION_RECORDER && DEBUG
                    MotionRecorderLink()
                    #endif
                }
            } else {
                EmptyStateView(
                    symbol: "iphone",
                    title: "No session yet",
                    detail: "Open 0VERTRAINED on your iPhone to send today's lifts here."
                )
            }
        }
        .navigationTitle(navigationTitle)
        .alert("Couldn’t save on Watch", isPresented: $store.saveFailed) {
            Button("OK") {}
        } message: {
            Text("Check available storage and try the workout edit again.")
        }
        .navigationDestination(item: $store.actionExercise) { key in SetLoggerView(key: key) }
        .sheet(isPresented: $startingFreeLift) {
            NavigationStack { FreeLiftStartView { startingFreeLift = false }.sheetCloseButton() }
        }
        .navigationDestination(for: ExerciseKey.self) { key in
            SetLoggerView(key: key)
        }
        .confirmationDialog("End this workout?", isPresented: $confirmingEnd, titleVisibility: .visible) {
            Button("End workout", role: .destructive) { endWorkout() }
            Button("Keep going", role: .cancel) {}
        } message: {
            Text("Your iPhone receives the sets you logged. Any remaining sets stay open.")
        }
    }

    /// The title of whichever screen the body shows, in the same order, so
    /// a live run, rehearsal or free lift never carries the day's title.
    private var navigationTitle: String {
        if store.rehearsalAttempt != nil { return "Rehearsal" }
        if cardioWorkout.isActive { return cardioWorkout.record?.spec.name ?? "Cardio" }
        if store.activeLift?.free != nil { return "Free lifting" }
        if let invite = climb.invite, invite.owner == store.athleteOwner { return "Race the Climb" }
        guard let plan = store.today else { return "0VERTRAINED" }
        return plan.sessions.count == 1 ? Self.split(plan.sessions[0].title).name : (plan.title ?? "Today")
    }

    /// A session title such as "Upper B — Pull + Biceps" in two parts: the
    /// name, which fits the title on one line, and the focus, which heads
    /// the session's exercises.
    static func split(_ title: String) -> (name: String, focus: String?) {
        guard let dash = title.range(of: " — ") else { return (title, nil) }
        let name = title[..<dash.lowerBound].trimmingCharacters(in: .whitespaces)
        let focus = title[dash.upperBound...].trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? (title, nil) : (name, focus.isEmpty ? nil : focus)
    }

    /// Sets saved here that the iPhone hasn't taken yet, at the end of the
    /// list, where it doesn't cover a row.
    @ViewBuilder
    private var syncNote: some View {
        if store.unsyncedCount > 0 {
            Text("Saved on Watch · \(store.unsyncedCount) awaiting iPhone")
                .font(.caption2)
                .foregroundStyle(Ledger.ink2)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder
    private var freeLiftEntry: some View {
        if store.athleteOwner != nil, store.activeLift == nil, workout.phase == .idle {
            Button { startingFreeLift = true } label: {
                Label("Free lifting", systemImage: "dumbbell")
            }
        }
    }

    private func list(_ plan: WatchPlan) -> some View {
        let lifting = workout.phase != .idle || store.activeLift != nil
        // The program's next item, unless a lift is under way.
        let next = lifting ? nil : store.actionSlot(in: plan, matching: nil)
        let runFirst = next.flatMap { slot in plan.cardioWorkouts.first { "cardio:" + $0.id == slot } }
        let course = plan.rehearsal.flatMap { $0.valid ? $0 : nil }
        let courseFirst = course != nil && next?.hasPrefix("rehearsal:") == true
        return List {
            if plan.sessions.isEmpty && plan.cardioWorkouts.isEmpty && course == nil {
                Label("Nothing planned today", systemImage: "moon.zzz").foregroundStyle(Ledger.ink2)
            }
            if let run = runFirst {
                Section("Next") {
                    RunRow(run: run, lifting: lifting)
                }
            } else if courseFirst, let course {
                rehearsalSection(course)
            }
            let reason = plan.adaptationReason.flatMap { $0.isEmpty ? nil : $0 }
            if !plan.sessions.isEmpty {
                Section {
                    workoutRow(plan, prominent: runFirst == nil && !courseFirst)
                } footer: {
                    // Why today's numbers changed, under the button that starts them.
                    if let reason { Text(reason) }
                }
            } else if let reason {
                Text(reason)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
                    .listRowBackground(Color.clear)
            }
            ForEach(plan.sessions) { session in
                Section {
                    ForEach(session.exercises, id: \.name) { exercise in
                        let key = ExerciseKey(session: session.id, name: exercise.name)
                        NavigationLink(value: key) {
                            ExerciseRow(exercise: exercise, sets: store.sets(for: key), unit: plan.liftingUnit, pair: pairLabel(key, in: plan))
                        }
                    }
                    if store.activeLift != nil && !session.movableStretches.isEmpty {
                        NavigationLink {
                            WorkoutOrderView(section: session.id)
                        } label: {
                            Label("Reorder", systemImage: "arrow.up.arrow.down")
                                .foregroundStyle(Ledger.ink2)
                        }
                    }
                } header: {
                    if let header = plan.sessions.count > 1 ? session.title : Self.split(session.title).focus {
                        Text(header)
                    }
                }
            }
            let laterRuns = plan.cardioWorkouts.filter { $0.id != runFirst?.id }
            if !laterRuns.isEmpty {
                Section("Cardio") {
                    ForEach(laterRuns) { run in
                        NavigationLink {
                            List { RunRow(run: run, lifting: lifting) }
                                .navigationTitle("Cardio")
                        } label: {
                            RunSummaryRow(run: run)
                        }
                    }
                }
            }
            if !courseFirst, let course {
                rehearsalSection(course)
            }
            freeLiftEntry
            if workout.phase == .running || (store.activeLift != nil && workout.phase == .idle) {
                Section {
                    Button("End workout", role: .destructive) { confirmingEnd = true }
                }
            }
            syncNote
            #if MOTION_RECORDER && DEBUG
            MotionRecorderLink()
            #endif
        }
    }

    private func rehearsalSection(_ course: RehearsalCourse) -> some View {
        Section("Race rehearsal") {
            NavigationLink {
                RehearsalPreview(course: course)
            } label: {
                Label { Text(course.name).fontDesign(.serif) } icon: { Image(systemName: "map") }
            }
        }
    }

    /// "A1" or "A2" for an exercise in a superset.
    private func pairLabel(_ key: ExerciseKey, in plan: WatchPlan) -> String? {
        guard let leader = plan.pairLeader(for: key) else { return nil }
        return leader == key ? "A1" : "A2"
    }

    /// Where Continue goes: the exercise in hand (its rest, if one is
    /// running), the next with a set left once it's done, or, before any,
    /// the first.
    private func continueKey(_ plan: WatchPlan) -> ExerciseKey? {
        if let key = store.activeLift?.exercise, plan.exercise(key) != nil {
            if store.rest != nil || store.nextOpenSet(for: key) != nil { return key }
            return store.nextExercise(after: key) ?? key
        }
        return plan.keys.first { plan.exercise($0)?.skipped != true && store.nextOpenSet(for: $0) != nil }
    }

    /// The lifting workout's place in the list. Before it starts, Start is
    /// the filled button, unless a run or rehearsal comes first today.
    /// While it runs, its clock and heart rate, and Continue.
    @ViewBuilder
    private func workoutRow(_ plan: WatchPlan, prominent: Bool) -> some View {
        switch workout.phase {
        case .idle:
            VStack(spacing: 6) {
                if store.activeLift != nil, let key = continueKey(plan) {
                    continueButton(key, in: plan)
                }
                // Words alone, so the label fits one line on the smallest Watch.
                let start = Button(store.activeLift == nil ? "Start workout" : "Start Health tracking") { workout.start() }
                if prominent && store.activeLift == nil {
                    start.buttonStyle(PrimaryButtonStyle())
                } else {
                    start.buttonStyle(SecondaryButtonStyle())
                }
                if let problem = workout.problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(Ledger.ink2)
                        .multilineTextAlignment(.center)
                }
            }
            .listRowBackground(Color.clear)
        case .starting:
            ProgressView()
                .frame(maxWidth: .infinity)
                .accessibilityLabel("Starting the workout")
                .listRowBackground(Color.clear)
        case .running, .ending:
            VStack(spacing: 6) {
                HStack {
                    if let start = workout.startDate {
                        Text(start, style: .timer)
                            .fontDesign(.monospaced)
                            .accessibilityLabel("Workout time")
                    }
                    Spacer(minLength: 4)
                    if let heartRate = workout.heartRate {
                        Label {
                            Text("\(Int(heartRate.rounded()))")
                                .fontDesign(.monospaced)
                        } icon: {
                            Image(systemName: "heart.fill")
                                .foregroundStyle(Ledger.stop)
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Heart rate \(Int(heartRate.rounded())) beats per minute")
                    }
                }
                .font(.headline)
                .foregroundStyle(Ledger.ink)
                .padding(.horizontal, 4)
                if let key = continueKey(plan) {
                    continueButton(key, in: plan)
                }
            }
            .listRowBackground(Color.clear)
        }
    }

    /// The filled button while a lift is under way: back to the set in hand,
    /// or its rest, with the time left.
    private func continueButton(_ key: ExerciseKey, in plan: WatchPlan) -> some View {
        Button { store.actionExercise = key } label: {
            VStack(spacing: 0) {
                if let rest = store.rest {
                    HStack(spacing: 4) {
                        Text("Rest")
                        Text(timerInterval: min(Date(), rest.endsAt)...rest.endsAt, countsDown: true)
                            .fontDesign(.monospaced)
                    }
                } else {
                    Text("Continue")
                }
                Text(plan.exercise(key)?.display ?? "")
                    .font(.footnote)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .buttonStyle(PrimaryButtonStyle())
        .accessibilityLabel(store.rest == nil ? "Continue \(plan.exercise(key)?.display ?? "")" : "Back to the rest")
    }

    private func endWorkout() {
        if workout.phase == .idle {
            store.finishWithoutHealth()
            return
        }
        if workout.finishPlannedLift() { store.endRest() }
    }
}

/// An exercise in the list: its name, then one line on where it stands,
/// such as "2/4 · 185 × 6". A finished one steps back in grey with a tick.
struct ExerciseRow: View {
    let exercise: PlanExercise
    let sets: [SetState]
    let unit: LiftingUnit
    /// "A1" or "A2" in a superset.
    var pair: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    private var doneCount: Int { sets.filter(\.done).count }
    private var complete: Bool { !sets.isEmpty && doneCount == sets.count }
    private var skipped: Bool { exercise.skipped == true && doneCount == 0 }
    private var nextSummary: String {
        sets.first { !$0.done }.map { Format.summary($0.values, fields: exercise.fields, unit: unit) } ?? ""
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            VStack(alignment: .leading, spacing: 1) {
                Text(exercise.display)
                    .font(.headline)
                    .fontDesign(.serif)
                    .foregroundStyle(complete || skipped ? Ledger.ink2 : Ledger.ink)
                    .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                Text(status)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    .minimumScaleFactor(0.8)
            }
            Spacer(minLength: 0)
            if complete {
                Image(systemName: "checkmark")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Ledger.good)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(exercise.display)
        .accessibilityValue(spokenStatus)
    }

    private var status: String {
        let lead = pair.map { "\($0) · " } ?? ""
        if skipped { return lead + "Skipped" }
        if complete { return lead + "\(sets.count) sets done" }
        let progress = doneCount == 0 ? "\(sets.count) sets" : "\(doneCount)/\(sets.count)"
        return lead + (nextSummary.isEmpty ? progress : "\(progress) · \(nextSummary)")
    }

    private var spokenStatus: String {
        let lead = pair.map { "\($0), " } ?? ""
        if skipped { return lead + "skipped" }
        if complete { return lead + "done, \(sets.count) sets" }
        let progress = "\(doneCount) of \(sets.count) sets done"
        return lead + (nextSummary.isEmpty ? progress : "\(progress), next \(nextSummary)")
    }
}

/// A planned run in the list when it isn't next: what it is, in two lines.
/// Its start buttons are on the screen it opens.
struct RunSummaryRow: View {
    let run: RunSpec

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(run.name)
                .font(.headline)
                .fontDesign(.serif)
                .foregroundStyle(Ledger.ink)
                .lineLimit(2)
            if let summary = run.summary, !summary.isEmpty {
                Text(summary)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .padding(.vertical, 1)
    }
}

/// Use Apple Workout when it supports the activity and its goals. The in-app
/// recorder can run the same steps for other equipment.
struct RunRow: View {
    let run: RunSpec
    /// A lifting workout is going here; one workout at a time.
    let lifting: Bool
    @ObservedObject private var cardio = CardioWorkoutManager.shared
    @State private var opening = false
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(run.name)
                .font(.headline)
                .fontDesign(.serif)
                .foregroundStyle(Ledger.ink)
            if let summary = run.summary, !summary.isEmpty {
                Text(summary)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
            }
            // Words alone, like Start workout, so the label fits one line.
            Button(RunWorkout.plan(for: run) == nil ? "Start cardio" : "Start in Workout") { open() }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(opening || lifting || cardio.isActive)
            if #available(watchOS 27.0, *), RunWorkout.plan(for: run) != nil {
                Button("Track with live zones") {
                    problem = nil
                    cardio.start(run)
                }
                .disabled(opening || lifting || cardio.isActive)
            }
            if lifting {
                Text("End the lifting workout first.")
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
            } else if let message = problem ?? cardio.problem {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
                if problem != nil {
                    Button("Track in 0VERTRAINED") {
                        problem = nil
                        cardio.start(run)
                    }
                }
            }
        }
        .listRowBackground(Color.clear)
    }

    private func open() {
        guard let plan = RunWorkout.plan(for: run) else {
            cardio.start(run)
            return
        }
        opening = true
        problem = nil
        Task {
            do {
                try await plan.openInWorkoutApp()
            } catch {
                problem = "Apple Workout didn’t open."
            }
            opening = false
        }
    }
}

struct EmptyStateView: View {
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                Image(systemName: symbol)
                    .font(.title2)
                    .foregroundStyle(Ledger.ink2)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.headline)
                    .fontDesign(.serif)
                    .multilineTextAlignment(.center)
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Ledger.ink2)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 8)
        }
    }
}

private struct WorkoutOrderView: View {
    let section: String
    @EnvironmentObject private var store: SessionStore
    var body: some View {
        let stretches = store.today?.sessions.first(where: { $0.id == section })?.movableStretches ?? []
        List {
            ForEach(stretches, id: \.first?.id) { stretch in
                Section {
                    if #available(watchOS 27, *) {
                        VStack(alignment: .leading) {
                            ForEach(stretch) { block in
                                Label(block.exercises.map(\.display).joined(separator: " + "), systemImage: "line.3.horizontal")
                                    .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                            }.reorderable()
                        }
                        .reorderContainer(for: GymExerciseBlock.self) { difference in
                            guard let id = difference.sources.first, difference.sources.count == 1 else { return }
                            let before: String?
                            switch difference.destination.position {
                            case .end: before = nil
                            case .before(let successor): before = successor
                            }
                            store.moveExerciseBlock(id, before: before, in: section, stretch: stretch.map(\.id))
                        }
                    } else {
                        ForEach(Array(stretch.enumerated()), id: \.element.id) { index, block in
                            Button {
                                guard index > 0 else { return }
                                store.moveExerciseBlock(block.id, before: stretch[index - 1].id, in: section, stretch: stretch.map(\.id))
                            } label: {
                                Label(block.exercises.map(\.display).joined(separator: " + "), systemImage: "arrow.up")
                            }.disabled(index == 0).accessibilityHint("Move earlier")
                        }
                    }
                }
            }
        }.navigationTitle("Reorder exercises")
    }
}
