import Foundation

/// Replays the personal build's wrist-motion recordings through the detectors
/// the Watch runs, and compares them with what the athlete confirmed
/// (docs/personal-motion-recorder.md). It runs on the Mac, outside the Xcode
/// project: scripts/motion-bench.sh.
enum MotionBench {
    static let defaultFolder = "motion-recordings"
    /// How long FreeLiftSetDetector waits after the last movement before it
    /// proposes a set. Its own constant is private.
    private static let restGap = 3.1
    /// A proposal belongs to a logged set when its movement ended within
    /// this long before the set was logged.
    private static let matchWindow = 120.0
    /// The end of a movement is the detector's estimate, so it may fall this
    /// long after the set was logged.
    private static let grace = 2.0
    /// Sets logged less than this long after the one before them were logged
    /// back to back: no set was done in between.
    private static let backToBack = 20.0
    /// A set logged this long after the one before, or longer, was not
    /// logged late: there was time for it between the two logs.
    private static let lateLog = 60.0

    struct RepSet {
        let exercise: RepMotionExercise
        /// When Start was tapped, to find a set noted by hand.
        let started: Date?
        let confirmed: Int
        /// What the Watch showed at Finish.
        let live: Int?
        let replayed: Int
        let tempo: Bool
        /// The replay was given exactly the samples the Watch's detector was.
        let sameSamples: Bool
    }

    struct LoggedSet {
        let id: String
        /// When the set was logged, on the samples' clock. A Free lifting set
        /// confirmed from an offer has the offer's time, as it does on the Watch.
        let time: Double
        let lift: String
        let reps: Int?
        var named: Bool { RepMotionExercise(name: lift) != nil }
    }

    struct Bout: Equatable {
        /// When the movement ended, on the samples' clock.
        let end: Double
        let reps: Int
    }

    /// A back-to-back run with fewer proposals than sets and more than one
    /// way to pair them, so there is no telling which set was missed.
    struct Unsure {
        let sets: [LoggedSet]
        let bouts: [Bout]
    }

    struct Matching {
        var pairs: [(set: LoggedSet, bout: Bout)] = []
        var unsure: [Unsure] = []
    }

    struct Workout {
        let file: String
        /// The header's workout. An app restart splits one over two recordings.
        var workoutID: String?
        var summary: [String] = []
        var repSets: [RepSet] = []
        var logged: [LoggedSet] = []
        var bouts: [Bout] = []
        var matches: [(set: LoggedSet, bout: Bout)] = []
        var unsure: [Unsure] = []
        /// Sets logged a little too long after the one before to be back to
        /// back, with no proposal between the two logs.
        var lateLogs = 0
        var walkingRecorded = false
        var offered = 0
        /// Offers confirmed, and those of them that waited while the replay
        /// proposed another set.
        var confirmed = 0
        var waited = 0
        var discarded = 0
        /// Free lifting sets logged with no offer.
        var byHand = 0
        var narrowed = 0
    }

    // MARK: - One recording

    static func analyze(_ recording: MotionRecording, file: String, timeZone: TimeZone = .current) -> Workout {
        var workout = Workout(file: file)
        let samples = recording.samples.sorted { $0.time < $1.time }
        // A tap is stamped with the Watch's uptime and a sample by Core
        // Motion. Each tap also carries the newest sample's own time, which
        // shows whether the two clocks agree. If they don't, the taps move.
        let lags = recording.events.compactMap { event in event.number("s").map { event.time - $0 } }.sorted()
        let lag = lags.isEmpty ? 0 : lags[lags.count / 2]
        let shift = abs(lag) > 0.25 ? lag : 0
        var ordered: [(order: Int, event: MotionRecording.Event)] = []
        for (order, event) in recording.events.enumerated() {
            ordered.append((order, MotionRecording.Event(type: event.type, time: event.time - shift, fields: event.fields)))
        }
        // Labels written in the same instant keep the order they were written in.
        ordered.sort { $0.event.time == $1.event.time ? $0.order < $1.order : $0.event.time < $1.event.time }
        let events = ordered.map(\.event)

        var attempt: (start: MotionRecording.Event, feed: MotionRecording.Event?, finish: MotionRecording.Event?)?
        var activity: [(time: Double, locomotion: Bool)] = []
        var offers: [String: Double] = [:]
        var waits: [(offered: Double, confirmed: Double)] = []
        for event in events {
            switch event.type {
            case "rep_start":
                attempt = (event, nil, nil)
            case "feed":
                if event.text("reader") == "rep", attempt != nil, attempt?.feed == nil { attempt?.feed = event }
            case "rep_finish":
                attempt?.finish = event
            case "rep_failed":
                attempt = nil
            case "rep_confirmed":
                if let current = attempt, let finish = current.finish, let confirmed = event.whole("count"),
                   let exercise = current.start.text("exercise").flatMap(RepMotionExercise.init(rawValue:)) {
                    workout.repSets.append(replay(exercise, start: current.start, feed: current.feed, finish: finish,
                                                  confirmed: confirmed, samples: samples))
                }
                attempt = nil
            case "log_set":
                if let sent = event.object("event"), let id = sent["id"] as? String {
                    let lift = sent["performedName"] as? String ?? sent["exercise"] as? String ?? "Unnamed lift"
                    workout.logged.append(LoggedSet(id: id, time: event.time, lift: lift, reps: reps(sent["values"])))
                }
            case "free_confirmed":
                // A set logged by hand has no offer behind it.
                let offer = event.text("candidate")
                if offer == nil { workout.byHand += 1 } else { workout.confirmed += 1 }
                if let id = event.text("set") {
                    // An offer can wait while the next set is done. Its set was
                    // over when the Watch offered it, not when it was confirmed.
                    let offered = offer.flatMap { offers[$0] }
                    if let offered { waits.append((offered, event.time)) }
                    workout.logged.append(LoggedSet(id: id, time: offered ?? event.time, lift: event.text("name") ?? "Unnamed lift",
                                                    reps: reps(event.fields["values"])))
                }
            case "undo":
                if let target = event.text("target") { workout.logged.removeAll { $0.id == target } }
            case "free_candidate":
                workout.offered += 1
                if let id = event.text("candidate") { offers[id] = event.time }
            case "free_discarded":
                workout.discarded += 1
            case "activity":
                activity.append((event.time, event.flag("locomotion")))
            default:
                break
            }
        }
        workout.walkingRecorded = !activity.isEmpty
        workout.bouts = bouts(in: samples, activity: activity)
        let matching = match(workout.logged, workout.bouts)
        workout.matches = matching.pairs
        workout.unsure = matching.unsure
        workout.lateLogs = lateLogs(workout.logged, workout.bouts)
        // The Watch does not listen while an offer waits, but the replay does.
        workout.waited = waits.filter { wait in workout.bouts.contains { $0.end > wait.offered && $0.end <= wait.confirmed } }.count

        let start = events.first { $0.type == "recording_start" }
        let end = events.last { $0.type == "recording_end" }
        workout.workoutID = start?.text("workout")
        workout.narrowed = end?.whole("narrowed") ?? 0
        // A workout becomes Free lifting a moment after it opens, so the Watch
        // says so in a label. The header knows only after the app restarted.
        let free = start?.flag("free") == true || events.contains { $0.type == "free_lifting" }
        let clock = DateFormatter()
        clock.calendar = Calendar(identifier: .gregorian)
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.timeZone = timeZone
        var heading = file + "  " + (start?.text("title") ?? "Lifting") + (free ? " · Free lifting" : " · planned")
        if let wall = start?.number("wall") {
            clock.dateFormat = "yyyy-MM-dd HH:mm:ss xxx"
            heading += " · " + clock.string(from: Date(timeIntervalSince1970: wall))
        }
        workout.summary.append(heading)
        workout.summary.append("  " + signal(samples, start: start, end: end) +
                               (end == nil ? " · no end label: the app stopped before this recording was closed" : "") +
                               (recording.complete ? "" : " · ends in a cut-short or damaged record; everything before it was read"))
        if !lags.isEmpty {
            workout.summary.append("  taps land \(Int((lag * 1000).rounded())) ms after the newest sample (median of \(lags.count))" +
                                   (shift == 0 ? "" : ". WARNING: the two clocks disagree, so every tap was moved by that much"))
        }
        workout.summary.append("  rep counter sets \(workout.repSets.count) · logged sets \(workout.logged.count) · " +
                               "proposals \(workout.bouts.count), \(workout.matches.count) matched · walking signal " +
                               (workout.walkingRecorded ? "recorded" : "not recorded"))
        let unsure = (sets: workout.unsure.flatMap(\.sets), bouts: workout.unsure.reduce(0) { $0 + $1.bouts.count })
        // Counted, as the totals are, so each line adds up to its sets.
        func missed(_ include: (LoggedSet) -> Bool) -> Int {
            workout.logged.filter(include).count - workout.matches.filter { include($0.set) }.count - unsure.sets.filter(include).count
        }
        workout.summary.append("  free-lift detector: reps error on matched sets \(spread(errors(workout.matches))) · " +
                               "false proposals \(workout.bouts.count - workout.matches.count - unsure.bouts) · missed sets \(missed { _ in true }) " +
                               "(\(missed(\.named)) with a named counter, \(missed { !$0.named }) without)")
        if !unsure.sets.isEmpty {
            workout.summary.append("  not attributed: \(unsure.sets.count) sets logged back to back with \(unsure.bouts) " +
                                   "\(unsure.bouts == 1 ? "proposal" : "proposals") among them, so there is no telling which were missed")
        }
        if workout.lateLogs > 0 {
            workout.summary.append("  missed or logged late: \(workout.lateLogs) \(workout.lateLogs == 1 ? "set" : "sets") logged \(Int(backToBack)) to " +
                                   "\(Int(lateLog)) seconds after the one before, with no proposal between the two logs")
        }
        // One line for each rep counter set, to find the ones noted by hand.
        clock.dateFormat = "HH:mm:ss"
        workout.summary += table(workout.repSets.map { set in
            ["    " + (set.started.map(clock.string(from:)) ?? "--:--:--") + "  " + set.exercise.rawValue, "confirmed \(set.confirmed)",
             "Watch " + (set.live.map(String.init) ?? "-"), "replayed \(set.replayed)",
             "tempo " + (set.exercise.supportsTempo ? (set.tempo ? "yes" : "no") : "-")]
        })
        return workout
    }

    private static func reps(_ values: Any?) -> Int? {
        ((values as? [String: Any])?["reps"] as? Double).map { Int($0.rounded()) }
    }

    private static func signal(_ samples: [MotionRecordingSample], start: MotionRecording.Event?, end: MotionRecording.Event?) -> String {
        guard let first = samples.first, let last = samples.last, samples.count > 1 else { return "no samples" }
        let span = last.time - first.time
        let rate = start?.number("rate") ?? MotionRecordingFormat.sampleRate
        let expected = Int((span * rate).rounded()) + 1
        var gap = 0.0
        for (earlier, later) in zip(samples, samples.dropFirst()) { gap = max(gap, later.time - earlier.time) }
        var text = String(format: "%.1f min · %d samples · %.1f%% missing · longest gap %.2f s", span / 60, samples.count,
                          100 * Double(max(0, expected - samples.count)) / Double(expected), gap)
        if let before = start?.number("battery"), let after = end?.number("battery"), before >= 0, after >= 0 {
            text += String(format: " · battery %.0f%% to %.0f%%", before * 100, after * 100)
            if span > 600 { text += String(format: " (%.1f points an hour)", (before - after) * 100 / (span / 3600)) }
        } else {
            text += " · battery not recorded"
        }
        return text
    }

    // MARK: - Rep counter

    /// Runs RepMotionDetector as the Watch did: built from the calibration
    /// saved at Start, as of that moment, and given the same 25 Hz samples.
    static func replay(_ exercise: RepMotionExercise, start: MotionRecording.Event, feed: MotionRecording.Event?,
                       finish: MotionRecording.Event, confirmed: Int, samples: [MotionRecordingSample]) -> RepSet {
        let profile = start.object("profile").flatMap { try? JSONSerialization.data(withJSONObject: $0) }
            .flatMap { try? JSONDecoder().decode(RepCalibrationProfile.self, from: $0) } ?? RepCalibrationProfile()
        let started = start.number("wall").map { Date(timeIntervalSince1970: $0) }
        var detector = RepMotionDetector(exercise: exercise, calibration: profile, asOf: started ?? Date())
        // The feed label names the first and last sample the Watch's detector
        // was given. Without one (the app stopped first), go by the taps: a
        // vertical lift's counter waits five seconds after Start.
        var from = start.time + (exercise.verticalStart == nil ? 0 : 5), to = finish.time
        var expected: Int?
        if let feed, let first = feed.number("first"), let last = feed.number("last") {
            from = first - 1e-6
            to = last + 1e-6
            expected = feed.whole("count")
        }
        var decimator = MotionRecordingDecimator(interval: feed?.number("interval") ?? 0.04)
        var given = 0
        var low = 0, high = samples.count
        while low < high {
            let middle = (low + high) / 2
            if samples[middle].time < from { low = middle + 1 } else { high = middle }
        }
        for sample in samples[low...] {
            if sample.time > to { break }
            guard decimator.passes(sample.time) else { continue }
            detector.sample(time: sample.time, gravity: SIMD3<Double>(sample.gravity), acceleration: SIMD3<Double>(sample.acceleration))
            given += 1
        }
        // The Watch shows no tempo after an interruption, its own or the detector's.
        let interrupted = detector.interrupted || finish.flag("interrupted")
        return RepSet(exercise: exercise, started: started, confirmed: confirmed, live: finish.whole("detected"), replayed: detector.count,
                      tempo: !interrupted && detector.evidence.summary(confirmed: confirmed) != nil, sameSamples: expected == given)
    }

    // MARK: - Free-lift detector

    /// Runs FreeLiftSetDetector over the whole workout at 25 Hz, with the
    /// walking signal the Watch recorded, and lists every set it proposes.
    static func bouts(in samples: [MotionRecordingSample], activity: [(time: Double, locomotion: Bool)]) -> [Bout] {
        var detector = FreeLiftSetDetector()
        var decimator = MotionRecordingDecimator(interval: 0.04)
        var locomotion = false
        var next = 0
        var found: [Bout] = []
        for sample in samples {
            while next < activity.count, activity[next].time <= sample.time {
                // As the Watch's listener does when an activity update arrives.
                locomotion = activity[next].locomotion
                if locomotion { detector.reset() }
                next += 1
            }
            guard decimator.passes(sample.time) else { continue }
            if let candidate = detector.sample(time: sample.time, gravity: SIMD3<Double>(sample.gravity),
                                               acceleration: SIMD3<Double>(sample.acceleration),
                                               gyro: SIMD3<Double>(sample.rotation), locomotion: locomotion) {
                found.append(Bout(end: sample.time - restGap, reps: candidate.reps))
            }
        }
        return found
    }

    /// The sets in the order they were logged, split wherever one was logged
    /// long enough after the one before it to have been done in between.
    static func runs(_ sets: [LoggedSet]) -> [[LoggedSet]] {
        var runs: [[LoggedSet]] = []
        for set in sets.sorted(by: { $0.time < $1.time }) {
            if let last = runs.last?.last, set.time - last.time < backToBack {
                runs[runs.count - 1].append(set)
            } else {
                runs.append([set])
            }
        }
        return runs
    }

    /// Each logged set takes the latest unclaimed proposal whose movement
    /// ended after the set before it was logged, and inside the window.
    /// Sets logged back to back are given proposals in the order they were
    /// logged, so the first one logged does not take the last movement.
    /// When such a run is short of a proposal and more than one pairing
    /// fits, none of its sets is paired: any choice would be a guess.
    static func match(_ sets: [LoggedSet], _ bouts: [Bout]) -> Matching {
        var free = bouts.sorted { $0.end < $1.end }
        var result = Matching()
        var previous = -Double.infinity
        for run in runs(sets) {
            let after = previous
            func fits(_ bout: Bout, _ set: LoggedSet) -> Bool {
                bout.end > max(after, set.time - matchWindow) && bout.end <= set.time + grace
            }
            // From the last set back, each takes the latest proposal that
            // ended before the one the set after it took. That pairs as
            // many of the run's sets as can be, with its latest proposals,
            // and keeps the sets and their proposals in the same order.
            var taken: [(set: Int, bout: Int)] = []
            for (position, set) in run.enumerated().reversed() {
                if let index = free[..<(taken.last?.bout ?? free.count)].lastIndex(where: { fits($0, set) }) { taken.append((position, index)) }
            }
            if taken.count == run.count || pairings(taken.reversed().map { free[$0.bout] }, run, fits) == 1 {
                for pair in taken.reversed() { result.pairs.append((run[pair.set], free[pair.bout])) }
            } else {
                result.unsure.append(Unsure(sets: run, bouts: taken.reversed().map { free[$0.bout] }))
            }
            // Latest first, so the places of the earlier ones do not move.
            for pair in taken { free.remove(at: pair.bout) }
            previous = run[run.count - 1].time
        }
        return result
    }

    /// How many ways the proposals can each go to a set of their own with
    /// both kept in order, counted no further than two.
    private static func pairings(_ bouts: [Bout], _ sets: [LoggedSet], _ fits: (Bout, LoggedSet) -> Bool) -> Int {
        // ways[n]: the ways to place the first n proposals among the sets so far.
        var ways = [1] + Array(repeating: 0, count: bouts.count)
        for set in sets {
            for placed in stride(from: bouts.count, to: 0, by: -1) where fits(bouts[placed - 1], set) {
                ways[placed] = min(2, ways[placed] + ways[placed - 1])
            }
        }
        return ways[bouts.count]
    }

    /// Sets logged too long after the one before to count as back to back,
    /// but not long after, with no proposal between the two logs. Either
    /// the detector missed the set or it was logged late.
    static func lateLogs(_ sets: [LoggedSet], _ bouts: [Bout]) -> Int {
        let ordered = sets.sorted { $0.time < $1.time }
        return zip(ordered, ordered.dropFirst()).filter { earlier, later in
            let wait = later.time - earlier.time
            return wait >= backToBack && wait < lateLog && !bouts.contains { $0.end > earlier.time && $0.end <= later.time + grace }
        }.count
    }

    // MARK: - The report

    static func recordings(in folder: URL) -> [URL] {
        var found: [String: URL] = [:]
        // A container downloaded from the iPhone keeps them several folders down.
        let walker = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
        while let url = walker?.nextObject() as? URL {
            if url.pathExtension == MotionRecordingFormat.fileExtension, found[url.lastPathComponent] == nil { found[url.lastPathComponent] = url }
        }
        return found.keys.sorted().compactMap { found[$0] }
    }

    private static func git(_ arguments: [String]) -> (status: Int32, output: String)? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git"] + arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        guard (try? process.run()) != nil else { return nil }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// Recordings are the athlete's own body data. They must never be
    /// committed, so say so when the folder is somewhere git would take them.
    static func ignoreWarning(for folder: URL) -> String? {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: folder.path, isDirectory: &isDirectory), isDirectory.boolValue,
              let top = git(["-C", folder.path, "rev-parse", "--show-toplevel"]), top.status == 0,
              git(["-C", folder.path, "check-ignore", "-q", "."])?.status != 0 else { return nil }
        return "WARNING: \(folder.path) is inside the git repository at \(top.output) and git does not ignore it. " +
            "Recordings must never be committed. Keep them in \(defaultFolder)/, which is ignored, or outside the repository."
    }

    private static func table(_ rows: [[String]]) -> [String] {
        let widths = (0..<(rows.map(\.count).max() ?? 0)).map { column in rows.map { $0.count > column ? $0[column].count : 0 }.max() ?? 0 }
        return rows.map { row in
            row.enumerated().map { column, cell in
                let padding = String(repeating: " ", count: widths[column] - cell.count)
                return column == 0 ? cell + padding : padding + cell
            }.joined(separator: "  ")
        }
    }

    /// The proposed reps minus the logged reps, for each match whose set has reps.
    private static func errors(_ matches: [(set: LoggedSet, bout: Bout)]) -> [Int] {
        matches.compactMap { match in match.set.reps.map { match.bout.reps - $0 } }
    }

    /// "-1 ×2  0 ×9  +1 ×3": how often each error came up.
    private static func spread(_ errors: [Int]) -> String {
        guard !errors.isEmpty else { return "none" }
        let counts = Dictionary(grouping: errors, by: { $0 }).mapValues(\.count)
        return counts.keys.sorted().map { ($0 > 0 ? "+\($0)" : "\($0)") + " ×\(counts[$0] ?? 0)" }.joined(separator: "  ")
    }

    static func report(folder: URL, timeZone: TimeZone = .current) -> String {
        var lines = ["Motion bench", "Folder: " + folder.path]
        if let warning = ignoreWarning(for: folder) { lines += ["", warning] }
        let files = recordings(in: folder)
        guard !files.isEmpty else {
            return (lines + ["", "No recordings here.", "",
                "To get some (docs/personal-motion-recorder-first-week.md has every step):",
                "  1. In Xcode, run the App Personal scheme on the iPhone and the WatchApp Personal scheme on the Watch.",
                "  2. Do a lifting workout on the Watch. It is recorded from start to end and handed to the iPhone when it ends.",
                "  3. In Xcode: Window > Devices and Simulators > the iPhone > 0VERTRAINED > Download Container.",
                "     Save it inside \(defaultFolder)/ in this repository, which git ignores.",
                "  4. npm run bench:motion"]).joined(separator: "\n")
        }
        var workouts: [Workout] = []
        var unreadable: [String] = []
        for url in files {
            if let recording = try? MotionRecording(contentsOf: url) {
                workouts.append(analyze(recording, file: url.lastPathComponent, timeZone: timeZone))
            } else {
                unreadable.append(url.lastPathComponent)
            }
        }
        // An app restart in the middle of a workout starts a new recording.
        for (id, parts) in Dictionary(grouping: workouts.indices, by: { workouts[$0].workoutID ?? "" }) where !id.isEmpty && parts.count > 1 {
            for (part, index) in parts.sorted().enumerated() {
                workouts[index].summary[0] += " · part \(part + 1) of \(parts.count) of one workout"
                workouts[index].summary.insert("  each part is read alone: a set done in one and logged in the next shows as a false proposal and a missed set", at: 1)
            }
        }
        lines += ["", "Workouts (\(workouts.count))",
                  "Times are this Mac's (\(timeZone.identifier)). Under each workout is one line for each rep counter set, at the time Start was tapped."]
            + workouts.flatMap(\.summary)
        if !unreadable.isEmpty { lines.append("Not recordings, or damaged from the first byte: " + unreadable.joined(separator: ", ")) }

        let repSets = workouts.flatMap(\.repSets)
        lines += ["", "Rep counter: \(repSets.count) confirmed sets replayed through RepMotionDetector",
                  "Each set gets the samples between Start and Finish, thinned to 25 Hz as on the Watch, and the calibration saved at Start.",
                  "Error is the replayed count minus the count the athlete confirmed."]
        if !repSets.isEmpty {
            func row(_ name: String, _ sets: [RepSet], tempo: Bool) -> [String] {
                let errors = sets.map { $0.replayed - $0.confirmed }
                return [name, "\(sets.count)", "\(errors.filter { $0 == 0 }.count)", "\(errors.filter { abs($0) <= 1 }.count)",
                        tempo ? "\(sets.filter(\.tempo).count)" : "-", "\(sets.filter { $0.live == $0.replayed }.count)", spread(errors)]
            }
            var rows = [["Lift", "Sets", "Exact", "Within 1", "Tempo", "Same as Watch", "Error"]]
            for exercise in RepMotionExercise.allCases {
                let sets = repSets.filter { $0.exercise == exercise }
                if !sets.isEmpty { rows.append(row(exercise.rawValue, sets, tempo: exercise.supportsTempo)) }
            }
            rows.append(row("All", repSets, tempo: true))
            lines += table(rows)
            lines.append("Tempo: sets for which the Watch would have shown a tempo summary. Same as Watch: the replay counted what the Watch showed at Finish.")
            let approximate = repSets.filter { !$0.sameSamples }.count
            let narrowed = workouts.reduce(0) { $0 + $1.narrowed }
            lines.append("Differences from the Watch: samples are stored as 32-bit floats, and these recordings say \(narrowed) values did not fit exactly. " +
                         (approximate == 0 ? "Every set was replayed on exactly the samples its detector was given." :
                            "\(approximate) sets were replayed from the tap times, because their recording does not say which samples the detector was given."))
        }

        let logged = workouts.flatMap(\.logged), matches = workouts.flatMap(\.matches)
        let unsure = workouts.flatMap(\.unsure).flatMap(\.sets)
        let unsureProposals = workouts.flatMap(\.unsure).reduce(0) { $0 + $1.bouts.count }
        let proposals = workouts.reduce(0) { $0 + $1.bouts.count }
        let walking = workouts.filter(\.walkingRecorded).count
        let together = workouts.reduce(0) { $0 + runs($1.logged).filter { $0.count > 1 }.reduce(0) { $0 + $1.count } }
        let late = workouts.reduce(0) { $0 + $1.lateLogs }
        lines += ["", "Free-lift detector: FreeLiftSetDetector run over each whole workout at 25 Hz",
                  "Walking signal: recorded in \(walking) of \(workouts.count) workouts. The recorder keeps Core Motion's activity updates for the " +
                  "whole workout so the replay can set walking aside as the Watch does." +
                  (walking == workouts.count ? "" : " The others have none (Motion & Fitness access off, or no update arrived), so nothing was set aside in them."),
                  "A logged set is compared with the latest proposal whose movement ended in the \(Int(matchWindow)) seconds before the set was logged, " +
                  "and after the set before it was logged. A movement's end is the detector's estimate, so it may fall up to \(Int(grace)) seconds after the log.",
                  "A set logged less than \(Int(backToBack)) seconds after the one before it was logged back to back with it, and a chain of such sets is one run. " +
                  "A run's sets are given proposals in the order they were logged, and inside a run a spare proposal can stand in for a set " +
                  "the detector missed. Sets here in such runs: \(together).",
                  "A set logged \(Int(backToBack)) seconds or more after the one before is taken to have been done between the two logs, so sets logged " +
                  "afterwards more slowly than that are compared with the wrong movements. Sets here logged \(Int(backToBack)) to \(Int(lateLog)) seconds " +
                  "after the one before with no proposal between the two logs, which were either missed or logged late: \(late).",
                  "Not attributed: when a run has fewer proposals than sets and more than one way to pair them, there is no telling which set was missed. " +
                  "Its sets are in neither Matched nor Missed, and its proposals are in no error.",
                  "A Free lifting set confirmed from an offer counts as logged when the Watch offered it: the offer is taken to be for the movement that raised it.",
                  "Error is the proposed reps minus the logged reps."]
        func row(_ name: String, _ include: (LoggedSet) -> Bool) -> [String] {
            let sets = logged.filter(include), matched = matches.filter { include($0.set) }, apart = unsure.filter(include)
            let errors = Self.errors(matched)
            return [name, "\(sets.count)", "\(matched.count)", "\(sets.count - matched.count - apart.count)", "\(apart.count)",
                    "\(errors.filter { $0 == 0 }.count)", "\(errors.filter { abs($0) <= 1 }.count)", spread(errors)]
        }
        lines += table([["", "Logged sets", "Matched", "Missed", "Not attributed", "Exact", "Within 1", "Error"],
                        row("Lifts with a named counter", { $0.named }), row("Lifts without one", { !$0.named }), row("All", { _ in true })])
        lines.append("Proposals: \(proposals) · matched to a logged set: \(matches.count) · in runs not attributed: \(unsureProposals) · " +
                     "false proposals: \(proposals - matches.count - unsureProposals)")
        let offered = workouts.reduce(0) { $0 + $1.offered }, confirmed = workouts.reduce(0) { $0 + $1.confirmed }
        let byHand = workouts.reduce(0) { $0 + $1.byHand }
        if offered + confirmed + byHand > 0 {
            lines.append("On the Watch during Free lifting: \(offered) offered · \(confirmed) confirmed · " +
                         "\(workouts.reduce(0) { $0 + $1.discarded }) discarded · \(byHand) \(byHand == 1 ? "set" : "sets") logged by hand, with no offer")
            lines.append("Confirmed offers that waited while the replay proposed another set: \(workouts.reduce(0) { $0 + $1.waited }). " +
                         "If such an offer was confirmed for the set done while it waited, that set is compared with the wrong movement.")
        }
        return lines.joined(separator: "\n")
    }

    /// A folder with no recordings is not a failure: the report says how to get some.
    static func run(arguments: [String], output: (String) -> Void = { print($0) }) -> Int32 {
        if arguments.contains("--help") || arguments.contains("-h") {
            output("usage: npm run bench:motion -- [folder]\nReads every .otmr recording under the folder (default: \(defaultFolder)) and prints a report.")
            return 0
        }
        output(report(folder: URL(fileURLWithPath: arguments.first ?? defaultFolder)))
        return 0
    }
}
