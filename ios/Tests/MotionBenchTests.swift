import Foundation

/// The replay bench, on recordings made here: no real wrist data is in the
/// repository.
@main
struct MotionBenchTests {
    static let rate = 50.0
    /// The Watch's uptime at a recording's first sample, and that moment's date.
    static let boot = 5000.0
    static let wall = 1_800_000_000.0
    /// The report's times are the Mac's. Here that is six hours ahead of
    /// UTC, so a time left in UTC would show, and so would an afternoon
    /// time printed on a 12-hour clock.
    static let zone = TimeZone(secondsFromGMT: 6 * 3600) ?? .current

    /// A wrist's angle from hanging down for each 50 Hz sample, and any
    /// straight up-and-down acceleration in g.
    struct Motion {
        var angle: [Double] = []
        var push: [Double] = []
        var seconds: Double { Double(angle.count) / MotionBenchTests.rate }

        private mutating func add(_ degrees: Double, push force: Double = 0) {
            angle.append(degrees * .pi / 180)
            push.append(force)
        }

        mutating func still(until end: Double) {
            while seconds < end { add(0) }
        }

        /// Curls with a pause at the bottom, the shape RepMotionTests times.
        mutating func curls(_ peaks: [Double], lift: Double = 1.0, lower: Double = 1.4) {
            let rise = Int((lift * MotionBenchTests.rate).rounded()), fall = Int((lower * MotionBenchTests.rate).rounded())
            for peak in peaks {
                for i in 0..<rise { add(peak / 2 * (1 - cos(.pi * Double(i) / Double(rise)))) }
                for i in 0..<fall { add(peak / 2 * (1 + cos(.pi * Double(i) / Double(fall)))) }
                for _ in 0..<18 { add(0) }
            }
        }

        /// An even swing with no pause, the shape FreeLiftMotionTests uses.
        mutating func swings(_ reps: Int, period: Double) {
            let step = 2 * .pi / (period * MotionBenchTests.rate)
            for i in 0..<Int((Double(reps) * period * MotionBenchTests.rate).rounded()) {
                add(0.72 * (1 - cos(step * Double(i))) * 180 / .pi)
            }
        }

        /// A press: the wrist travels without turning.
        mutating func presses(_ reps: Int, period: Double) {
            let step = 2 * .pi / (period * MotionBenchTests.rate)
            for i in 0..<Int((Double(reps) * period * MotionBenchTests.rate).rounded()) {
                add(0, push: 0.22 * cos(step * Double(i)))
            }
        }

        func samples() -> [MotionRecordingSample] {
            var samples: [MotionRecordingSample] = []
            for i in 0..<angle.count {
                let turning = (angle[min(i + 1, angle.count - 1)] - angle[max(i - 1, 0)]) * MotionBenchTests.rate / 2
                let gravity = SIMD3<Double>(sin(angle[i]), 0, -cos(angle[i]))
                let acceleration = gravity * push[i] + SIMD3<Double>(0.04 * turning, 0, 0)
                samples.append(MotionRecordingSample(time: MotionBenchTests.boot + Double(i) / MotionBenchTests.rate,
                                                     gravity: SIMD3<Float>(gravity), acceleration: SIMD3<Float>(acceleration),
                                                     rotation: SIMD3<Float>(0, Float(turning), 0)))
            }
            return samples
        }
    }

    /// A label as the Watch stamps it: its own clock, the date, and the
    /// newest sample's time. `late` is how far the Watch's clock runs ahead
    /// of the samples' clock, which should be nothing.
    static func label(_ type: String, at seconds: Double, late: Double = 0, _ details: [String: Any] = [:]) -> [String: Any] {
        var event = details
        event["type"] = type
        event["t"] = boot + seconds + 0.012 + late
        event["wall"] = wall + seconds
        event["s"] = boot + (seconds * rate).rounded(.down) / rate
        return event
    }

    /// Writes a recording the way the Watch does: a second of samples at a
    /// time, and each label as soon as it happens.
    static func write(_ url: URL, _ samples: [MotionRecordingSample], _ labels: [[String: Any]], late: Double = 0) throws {
        let writer = try MotionRecordingWriter(url: url)
        var waiting = labels.sorted { ($0["t"] as? Double ?? 0) < ($1["t"] as? Double ?? 0) }[...]
        for start in stride(from: 0, to: samples.count, by: 50) {
            let batch = Array(samples[start..<min(start + 50, samples.count)])
            while let next = waiting.first, (next["t"] as? Double ?? 0) - late <= batch[batch.count - 1].time {
                try writer.append(event: next)
                waiting.removeFirst()
            }
            try writer.append(samples: batch)
        }
        for label in waiting { try writer.append(event: label) }
        writer.close()
    }

    /// The Watch's rep counter between Start and Finish: a detector given
    /// every other sample of the recorder's stream.
    static func counted(_ samples: [MotionRecordingSample], from start: Double, to finish: Double,
                        profile: RepCalibrationProfile = .init()) -> (detector: RepMotionDetector, feed: [String: Any]) {
        var detector = RepMotionDetector(exercise: .curl, calibration: profile, asOf: Date(timeIntervalSince1970: wall + start))
        var decimator = MotionRecordingDecimator(interval: 0.04)
        var first: Double?
        var last = 0.0
        var given = 0
        for sample in samples where sample.time >= boot + start && sample.time <= boot + finish {
            guard decimator.passes(sample.time) else { continue }
            detector.sample(time: sample.time, gravity: SIMD3<Double>(sample.gravity), acceleration: SIMD3<Double>(sample.acceleration))
            first = first ?? sample.time
            last = sample.time
            given += 1
        }
        return (detector, ["reader": "rep", "interval": 0.04, "first": first ?? 0, "last": last, "count": given])
    }

    static func json<Value: Encodable>(_ value: Value) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    static func set(_ id: String, _ lift: String, reps: Double) -> [String: Any] {
        ["event": ["v": 1, "type": "set", "id": id, "exercise": lift, "performedName": lift, "setIndex": 0,
                   "values": ["reps": reps, "weight": 12.5]] as [String: Any]]
    }
    /// A planned workout: two sets with the rep counter (one of them learned
    /// and one rep short, on which the Watch showed one rep fewer than the
    /// replay counts), a set logged with no movement, a lift with no
    /// counter, a set undone, movement nobody logged, and a walk.
    static func planned(late: Double = 0, feeds: Bool = true) throws -> (samples: [MotionRecordingSample], labels: [[String: Any]], clean: RepMotionDetector, learned: RepMotionDetector) {
        var motion = Motion()
        motion.still(until: 8.6)
        motion.curls(Array(repeating: 104, count: 6))
        motion.still(until: 40)
        motion.swings(8, period: 1.85)
        motion.still(until: 70)
        motion.presses(6, period: 2.45)
        motion.still(until: 100.5)
        motion.swings(30, period: 0.97)
        motion.still(until: 143.6)
        motion.curls([95, 95, 53, 95, 95, 53])
        motion.still(until: 170)
        let samples = motion.samples()

        // Three earlier sets taught this lift's counter to accept shallower reps.
        var teaching = Motion()
        teaching.still(until: 3.6)
        teaching.curls(Array(repeating: 95, count: 8) + [53, 53])
        teaching.still(until: teaching.seconds + 1.2)
        let example = counted(teaching.samples(), from: 0, to: teaching.seconds).detector.evidence
        precondition(example.detected == 8 && example.counts[1] == 10)
        var profile = RepCalibrationProfile()
        for i in 0..<3 {
            precondition(profile.review(example, confirmed: 10, setID: "earlier-\(i)", on: Date(timeIntervalSince1970: wall - 86_400)))
        }
        precondition(profile.setting(asOf: Date(timeIntervalSince1970: wall + 140)) == -1)

        let clean = counted(samples, from: 5, to: 26.4)
        let learned = counted(samples, from: 140, to: 161.4, profile: profile)
        precondition(clean.detector.count == 6 && learned.detector.count == 6)
        precondition(counted(samples, from: 140, to: 161.4).detector.count == 4, "the factory setting misses the shallow reps")

        func finish(_ detector: RepMotionDetector, shown: Int? = nil) -> [String: Any] {
            ["detected": shown ?? detector.count, "counts": detector.evidence.counts, "interrupted": false, "consistent": detector.consistent]
        }
        var labels: [[String: Any]] = [
            ["type": "recording_start", "t": boot - 0.5 + late, "wall": wall - 0.5, "v": 1, "rate": rate, "workout": "FIXTURE-PLANNED",
             "free": false, "title": "Arms", "battery": 0.9, "charging": false],
            label("exercise_open", at: 2, late: late, ["session": "a", "exercise": "Dumbbell Curl", "lift": "Dumbbell Curl"]),
            label("rep_start", at: 5, late: late, ["exercise": "Dumbbell Curl", "setting": 0, "profile": try json(RepCalibrationProfile())]),
            label("rep_counting", at: 7.7, late: late),
            label("rep_finish", at: 26.4, late: late, finish(clean.detector)),
            label("rep_confirmed", at: 27.5, late: late, ["exercise": "Dumbbell Curl", "count": 6, "detected": 6, "tempo": true]),
            label("log_set", at: 28.5, late: late, set("set-1", "Dumbbell Curl", reps: 6)),
            label("rest_start", at: 28.6, late: late, ["seconds": 90]),
            label("log_set", at: 49, late: late, set("set-2", "Seated Cable Row", reps: 5)),
            label("log_set", at: 69.5, late: late, set("set-3", "Seated Cable Row", reps: 8)),
            label("log_set", at: 90, late: late, set("set-4", "Seated Cable Row", reps: 9)),
            label("undo", at: 92, late: late, ["target": "set-4", "event": ["type": "undo", "targetID": "set-4"]]),
            label("activity", at: 100, late: late, ["locomotion": true, "confidence": 2, "state": "walking"]),
            label("activity", at: 131, late: late, ["locomotion": false, "confidence": 2, "state": "stationary"]),
            label("rep_start", at: 140, late: late, ["exercise": "Dumbbell Curl", "setting": -1, "profile": try json(profile)]),
            label("rep_finish", at: 161.4, late: late, finish(learned.detector, shown: 5)),
            label("rep_confirmed", at: 162.5, late: late, ["exercise": "Dumbbell Curl", "count": 7, "detected": 5, "tempo": false]),
            label("log_set", at: 163.5, late: late, set("set-5", "Dumbbell Curl", reps: 7)),
            label("recording_end", at: 169.9, late: late, ["battery": 0.88, "charging": false, "samples": samples.count, "narrowed": 0]),
        ]
        if feeds {
            labels.append(label("feed", at: 26.39, late: late, clean.feed))
            labels.append(label("feed", at: 161.39, late: late, learned.feed))
        }
        return (samples, labels, clean.detector, learned.detector)
    }

    static func bench(in folder: URL) throws {
        let empty = folder.appendingPathComponent("none")
        precondition(MotionBench.report(folder: empty).contains("No recordings here."), "a folder that isn't there yet")
        try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
        precondition(MotionBench.report(folder: empty).contains("npm run bench:motion"))
        var printed: [String] = []
        precondition(MotionBench.run(arguments: [empty.path]) { printed.append($0) } == 0, "no recordings is not a failure")
        precondition(MotionBench.run(arguments: ["--help"]) { printed.append($0) } == 0)
        precondition(printed.count == 2 && printed[0].contains("No recordings here.") && printed[1].hasPrefix("usage:"))

        // A downloaded iPhone container keeps recordings several folders down.
        let nested = folder.appendingPathComponent("recordings/AppData/Library/Application Support/MotionRecordings")
        try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
        let workout = try planned()
        let plannedURL = nested.appendingPathComponent("20270115T080000Z-FIXTUREP.otmr")
        try write(plannedURL, workout.samples, workout.labels)

        let first = MotionBench.analyze(try MotionRecording(contentsOf: plannedURL), file: "planned", timeZone: zone)
        precondition(first.repSets.count == 2 && first.repSets.allSatisfy(\.sameSamples))
        precondition(first.repSets.map(\.replayed) == [6, 6] && first.repSets.map(\.confirmed) == [6, 7] && first.repSets.map(\.live) == [6, 5])
        // The Watch shows a tempo only when the count it made is the count confirmed.
        precondition(first.repSets.map(\.tempo) == [workout.clean.evidence.summary(confirmed: 6) != nil, false])
        precondition(first.repSets[0].tempo, "six clean timed curls give a tempo summary")
        precondition(first.logged.map(\.id) == ["set-1", "set-2", "set-3", "set-5"], "the undone set is gone")
        precondition(first.logged.map(\.named) == [true, false, false, true] && first.walkingRecorded)
        // Curls, rows, presses and the learned curls: four proposals, and none for the walk.
        precondition(first.bouts.count == 4, "\(first.bouts)")
        precondition(first.matches.map(\.set.id) == ["set-1", "set-3", "set-5"], "set-2 had no movement and the presses no set")
        precondition(first.matches[1].bout.reps == 8 && first.unsure.isEmpty)
        precondition(first.lateLogs == 1, "set-2 came 20.5 s after set-1 with no proposal between them")
        precondition(first.summary.contains { $0.contains("logged sets 4 · proposals 4, 3 matched") }, "\(first.summary)")
        precondition(!first.summary.joined().contains("no end label") && first.workoutID == "FIXTURE-PLANNED")
        let unguarded = MotionBench.bouts(in: workout.samples, activity: [])
        precondition(unguarded.count == 5, "without the walking signal the walk looks like a set: \(unguarded)")

        // A Watch clock three seconds off the samples' clock is put right.
        let skewed = try planned(late: 3)
        let skewedURL = folder.appendingPathComponent("skewed.otmr")
        try write(skewedURL, skewed.samples, skewed.labels, late: 3)
        let moved = MotionBench.analyze(try MotionRecording(contentsOf: skewedURL), file: "skewed")
        precondition(moved.repSets.map(\.replayed) == [6, 6] && moved.repSets.allSatisfy(\.sameSamples))
        precondition(moved.matches.map(\.set.id) == first.matches.map(\.set.id) && moved.summary.joined().contains("WARNING"))
        precondition(!first.summary.joined().contains("WARNING"))
        precondition(zip(moved.logged, first.logged).allSatisfy { abs($0.time - $1.time) < 0.05 }, "every tap is moved back onto the samples' clock")

        // With no feed label the replay goes by the taps, and says so.
        let bare = try planned(feeds: false)
        let bareURL = folder.appendingPathComponent("bare.otmr")
        try write(bareURL, bare.samples, bare.labels)
        let approximate = MotionBench.analyze(try MotionRecording(contentsOf: bareURL), file: "bare")
        precondition(approximate.repSets.map(\.replayed) == [6, 6] && approximate.repSets.allSatisfy { !$0.sameSamples })
        // Then the taps alone say where a set's samples start, so taps left
        // three seconds late would start the replay in the middle of a rep.
        let adrift = try planned(late: 3, feeds: false)
        let adriftURL = folder.appendingPathComponent("adrift.otmr")
        try write(adriftURL, adrift.samples, adrift.labels, late: 3)
        let steadied = MotionBench.analyze(try MotionRecording(contentsOf: adriftURL), file: "adrift")
        precondition(steadied.repSets.map(\.replayed) == [6, 6] && steadied.repSets.allSatisfy { !$0.sameSamples }, "\(steadied.repSets)")

        // Free lifting: one set confirmed, one proposal discarded and two
        // sets then logged by hand one straight after the other, no walking
        // signal, and the app stopped before the recording was closed.
        var motion = Motion()
        motion.still(until: 3)
        motion.swings(8, period: 1.85)
        motion.still(until: 30)
        motion.presses(6, period: 2.45)
        motion.still(until: 60)
        let freeURL = nested.appendingPathComponent("20270116T080000Z-FIXTUREF.otmr")
        // The Watch opens the workout and only then makes it Free lifting, so
        // the header says it isn't and a label straight after says it is.
        try write(freeURL, motion.samples(), [
            ["type": "recording_start", "t": boot - 0.5, "wall": wall + 86_400, "v": 1, "rate": rate, "workout": "FIXTURE-FREE",
             "free": false, "title": "Free lifting", "battery": 0.5, "charging": false],
            ["type": "free_lifting", "t": boot - 0.4, "wall": wall + 86_400.1],
            label("free_candidate", at: 21, ["candidate": "C1", "reps": 8, "seconds": 14.8, "rhythm": 0.9]),
            label("free_confirmed", at: 23, ["set": "free-1", "movement": "dumbbell-curl", "name": "Dumbbell Curl",
                                             "values": ["reps": 9.0, "weight": 10.0], "candidate": "C1", "detected": 8, "counter": false]),
            label("free_candidate", at: 48, ["candidate": "C2", "reps": 6, "seconds": 14.7, "rhythm": 0.9]),
            label("free_discarded", at: 50, ["candidate": "C2"]),
            label("free_confirmed", at: 52, ["set": "free-2", "movement": "chest-press", "name": "Chest Press",
                                             "values": ["reps": 6.0, "weight": 30.0], "counter": false]),
            label("free_confirmed", at: 55, ["set": "free-3", "movement": "dumbbell-curl", "name": "Dumbbell Curl",
                                             "values": ["reps": 10.0, "weight": 10.0], "counter": false]),
        ])
        let free = MotionBench.analyze(try MotionRecording(contentsOf: freeURL), file: "free")
        precondition(abs(free.logged[0].time - (boot + 21)) < 0.05, "an offer confirmed two seconds later still counts from the offer")
        precondition(abs(free.logged[1].time - (boot + 52)) < 0.05, "a set logged by hand counts from when it was logged")
        // One movement and two sets logged after it: either could be the one missed.
        precondition(free.matches.map(\.set.id) == ["free-1"] && free.unsure.map { $0.sets.map(\.id) } == [["free-2", "free-3"]], "\(free.matches) \(free.unsure)")
        precondition(free.unsure[0].bouts == [free.bouts[1]] && free.lateLogs == 0)
        precondition(free.offered == 2 && free.confirmed == 1 && free.discarded == 1 && free.byHand == 2 && free.waited == 0)
        var torn = try Data(contentsOf: freeURL)
        torn.append(contentsOf: [2, 44, 0, 0, 0, 1, 2, 3])
        try torn.write(to: freeURL)
        try Data("junk".utf8).write(to: nested.appendingPathComponent("junk.otmr"))

        try late(motion.samples(), in: folder)
        try oneSet(in: folder)
        try parts(in: folder)

        let report = MotionBench.report(folder: folder.appendingPathComponent("recordings"), timeZone: zone)
        /// The first line that starts this way, or the last: both tables have a row for all.
        func line(_ start: String, last: Bool = false) -> [String] {
            let lines = report.split(separator: "\n").filter { $0.hasPrefix(start) }
            return ((last ? lines.last : lines.first) ?? "").dropFirst(start.count).split(separator: " ").map(String.init)
        }
        precondition(report.contains("Workouts (2)") && report.contains("Arms · planned · 2027-01-15 13:59:59 +06:00"), report)
        precondition(report.contains("Free lifting · Free lifting · 2027-01-16 14:00:00 +06:00"), report)
        precondition(!report.contains(" of one workout"), "two workouts, each in one recording")
        // Each rep counter set has its own line, at the time Start was tapped.
        // On the second the Watch showed 5 and the replay counts 6.
        precondition(report.contains("    14:00:05  Dumbbell Curl  confirmed 6  Watch 6  replayed 6  tempo yes"), report)
        precondition(report.contains("    14:02:20  Dumbbell Curl  confirmed 7  Watch 5  replayed 6   tempo no"), report)
        // And each workout its own false proposals and missed sets.
        precondition(report.contains("reps error on matched sets -1 ×1  0 ×2 · false proposals 1 · missed sets 1 (0 with a named counter, 1 without)"), report)
        precondition(report.contains("  missed or logged late: 1 set logged 20 to 60 seconds after the one before, with no proposal between the two logs"), report)
        precondition(report.contains("reps error on matched sets -1 ×1 · false proposals 0 · missed sets 0 (0 with a named counter, 0 without)"), report)
        precondition(report.contains("  not attributed: 2 sets logged back to back with 1 proposal among them, so there is no telling which were missed"), report)
        precondition(report.contains("battery 90% to 88%") && report.contains("battery not recorded") && report.contains("0.0% missing"), report)
        precondition(report.contains("cut-short or damaged record") && report.contains("junk.otmr"), report)
        precondition(report.components(separatedBy: "no end label: the app stopped before this recording was closed").count == 2, report)
        // Lift: sets, exact, within one, tempo, same as the Watch, then the
        // errors, which are the replay's and not the Watch's.
        precondition(Array(line("Dumbbell Curl").prefix(5)) == ["2", "1", "2", "1", "1"] && report.contains("-1 ×1  0 ×1"), report)
        precondition(report.contains("Every set was replayed on exactly the samples") && report.contains("say 0 values did not fit"), report)
        precondition(report.contains("Walking signal: recorded in 1 of 2 workouts"), report)
        // Logged, matched, missed, not attributed, exact, within one.
        precondition(Array(line("Lifts with a named counter").prefix(6)) == ["4", "3", "0", "1", "1", "3"], report)
        precondition(Array(line("Lifts without one").prefix(6)) == ["3", "1", "1", "1", "1", "1"], report)
        precondition(Array(line("All", last: true).prefix(6)) == ["7", "4", "1", "2", "2", "4"], report)
        precondition(report.contains("Proposals: 6 · matched to a logged set: 4 · in runs not attributed: 1 · false proposals: 1"), report)
        precondition(report.contains("a spare proposal can stand in for a set the detector missed. Sets here in such runs: 2."), report)
        precondition(report.contains("which were either missed or logged late: 1.") && report.contains("up to 2 seconds after the log"), report)
        precondition(report.contains("On the Watch during Free lifting: 2 offered · 1 confirmed · 1 discarded · 2 sets logged by hand, with no offer"), report)
        precondition(report.contains("Confirmed offers that waited while the replay proposed another set: 0."), report)
        precondition(!report.contains("WARNING"), "a folder outside any repository needs no warning")
    }

    /// Which proposal a logged set is given, on proposals named by the
    /// second their movement ended.
    static func matching() {
        func logged(_ id: String, at time: Double) -> MotionBench.LoggedSet {
            MotionBench.LoggedSet(id: id, time: time, lift: "Dumbbell Curl", reps: nil)
        }
        func bouts(_ ends: [Double]) -> [MotionBench.Bout] { ends.map { MotionBench.Bout(end: $0, reps: Int($0)) } }
        func pairs(_ sets: [MotionBench.LoggedSet], _ ends: [Double]) -> [String] {
            MotionBench.match(sets, bouts(ends)).pairs.map { "\($0.set.id) \($0.bout.reps)" }
        }
        /// The runs left unpaired: each one's sets, then its proposals.
        func unsure(_ sets: [MotionBench.LoggedSet], _ ends: [Double]) -> [String] {
            MotionBench.match(sets, bouts(ends)).unsure.map { $0.sets.map(\.id).joined() + " " + $0.bouts.map { "\($0.reps)" }.joined(separator: ",") }
        }
        // Each set logged after its own movement.
        precondition(pairs([logged("A", at: 70), logged("B", at: 105)], [60, 90]) == ["A 60", "B 90"])
        // Both logged after both movements: the first logged is the first done.
        precondition(pairs([logged("A", at: 100), logged("B", at: 105)], [60, 90]) == ["A 60", "B 90"])
        precondition(pairs([logged("B", at: 110), logged("C", at: 119), logged("A", at: 100)], [20, 40, 60, 80]) == ["A 40", "B 60", "C 80"])
        // The second set done between the two logs keeps its own movement.
        precondition(pairs([logged("A", at: 62), logged("B", at: 80)], [60, 76]) == ["A 60", "B 76"])
        // A set takes the latest of the proposals before it, and a set logged
        // well after it does not reach back past it for the one left over.
        precondition(pairs([logged("A", at: 70)], [50, 60]) == ["A 60"])
        precondition(pairs([logged("A", at: 70), logged("B", at: 105)], [50, 60]) == ["A 60"])
        // Nor back past the last set of a run for one the run left over.
        precondition(pairs([logged("A", at: 100), logged("B", at: 110), logged("C", at: 140)], [50, 103, 107]) == ["A 50", "B 107"])
        // A proposal is given once, even one that ended inside the next set's reach.
        precondition(pairs([logged("A", at: 100), logged("B", at: 130)], [101]) == ["A 101"])
        // Just under twenty seconds apart is back to back. Twenty is not.
        precondition(pairs([logged("A", at: 100), logged("B", at: 119.5)], [60, 90]) == ["A 60", "B 90"])
        precondition(pairs([logged("A", at: 100), logged("B", at: 120)], [60, 90]) == ["A 90"])
        // The twenty seconds run from the set before, so a chain is one run.
        precondition(pairs([logged("A", at: 100), logged("B", at: 115), logged("C", at: 130)], [40, 60, 80]) == ["A 40", "B 60", "C 80"])
        // The window, and the two seconds of grace.
        precondition(pairs([logged("A", at: 200)], [80, 81, 203]) == ["A 81"])
        precondition(pairs([logged("A", at: 200)], [202]) == ["A 202"])
        // Each set of a run has its own window.
        precondition(pairs([logged("A", at: 200), logged("B", at: 215)], [90, 150]) == ["A 90", "B 150"])
        precondition(pairs([logged("A", at: 200), logged("B", at: 215)], [90]) == ["A 90"])

        // A run with fewer proposals than sets. One movement and two sets
        // that could each be its own: neither is paired, and the run says so.
        precondition(pairs([logged("A", at: 100), logged("B", at: 105)], [90]) == [])
        precondition(unsure([logged("A", at: 100), logged("B", at: 105)], [90]) == ["AB 90"])
        precondition(unsure([logged("A", at: 111), logged("B", at: 112)], [110]) == ["AB 110"])
        // Two movements for three sets.
        precondition(unsure([logged("A", at: 100), logged("B", at: 105), logged("C", at: 110)], [60, 90]) == ["ABC 60,90"])
        precondition(pairs([logged("A", at: 100), logged("B", at: 105), logged("C", at: 110)], [60, 90]) == [])
        // The first movement was too long before its log to count.
        precondition(unsure([logged("A", at: 225), logged("B", at: 230), logged("C", at: 235)], [100, 150, 200]) == ["ABC 150,200"])
        // Only that run is left unpaired, and its proposal is not passed on.
        let mixed = [logged("A", at: 70), logged("B", at: 200), logged("C", at: 205), logged("D", at: 260)]
        precondition(pairs(mixed, [60, 190, 250]) == ["A 60", "D 250"] && unsure(mixed, [60, 190, 250]) == ["BC 190"])
        // When only one pairing fits there is nothing to guess: the movement
        // ended after the first set was logged, so it is the second's.
        precondition(pairs([logged("A", at: 100), logged("B", at: 106)], [104]) == ["B 104"])
        precondition(unsure([logged("A", at: 100), logged("B", at: 106)], [104]) == [])
        precondition(pairs([logged("A", at: 100), logged("B", at: 105), logged("C", at: 110)], [108]) == ["C 108"])
        // A run with no proposal at all was missed whole, and a full run is paired.
        precondition(unsure([logged("A", at: 100), logged("B", at: 105)], []) == [] && unsure([logged("A", at: 100), logged("B", at: 105)], [60, 90]) == [])

        // A set logged a little too long after the one before, with no
        // movement between the two logs, was missed or logged late.
        func late(_ times: [Double], _ ends: [Double]) -> Int {
            MotionBench.lateLogs(times.map { logged("\($0)", at: $0) }, bouts(ends))
        }
        precondition(late([100, 120], [60, 90]) == 1 && late([120, 100, 159.5], [60, 90]) == 2)
        precondition(late([100, 119.5], [60, 90]) == 0 && late([100, 160], [60, 90]) == 0, "back to back, and long enough after")
        precondition(late([100, 120], [60, 110]) == 0 && late([100, 120], [60, 121.5]) == 0 && late([100, 120], [100, 123]) == 1)
    }

    /// Sets logged late. Planned: a superset, both sets logged after both
    /// were done. Free lifting: an offer left waiting while the next set was
    /// done, then confirmed, and the next set logged by hand.
    static func late(_ samples: [MotionRecordingSample], in folder: URL) throws {
        let supersetURL = folder.appendingPathComponent("superset.otmr")
        try write(supersetURL, samples, [
            ["type": "recording_start", "t": boot - 0.5, "wall": wall, "v": 1, "rate": rate, "workout": "FIXTURE-SUPERSET",
             "free": false, "title": "Back", "battery": 0.5, "charging": false],
            // No planned set is ever dated by an offer, should one be here.
            label("free_candidate", at: 21, ["candidate": "C1", "reps": 8, "seconds": 14.8, "rhythm": 0.9]),
            label("log_set", at: 50, set("late-1", "Seated Cable Row", reps: 8)),
            label("log_set", at: 56, set("late-2", "Chest Press", reps: 6)),
        ])
        let superset = MotionBench.analyze(try MotionRecording(contentsOf: supersetURL), file: "superset")
        precondition(superset.bouts.count == 2 && superset.bouts[0].reps == 8, "\(superset.bouts)")
        precondition(zip(superset.logged, [50.0, 56.0]).allSatisfy { abs($0.time - (boot + $1)) < 0.05 }, "a planned set counts from its own log")
        precondition(superset.matches.map(\.set.id) == ["late-1", "late-2"] && superset.matches.map(\.bout) == superset.bouts,
                     "each set has its own movement: \(superset.matches)")

        // This recording began when the app restarted, so its header knows.
        let waitingURL = folder.appendingPathComponent("waiting.otmr")
        try write(waitingURL, samples, [
            ["type": "recording_start", "t": boot - 0.5, "wall": wall, "v": 1, "rate": rate, "workout": "FIXTURE-WAITING",
             "free": true, "title": "Free lifting", "battery": 0.5, "charging": false],
            label("free_candidate", at: 21, ["candidate": "C1", "reps": 8, "seconds": 14.8, "rhythm": 0.9]),
            label("free_confirmed", at: 50, ["set": "free-a", "movement": "seated-cable-row", "name": "Seated Cable Row",
                                             "values": ["reps": 8.0, "weight": 40.0], "candidate": "C1", "detected": 8, "counter": false]),
            label("free_confirmed", at: 75, ["set": "free-b", "movement": "chest-press", "name": "Chest Press",
                                             "values": ["reps": 6.0, "weight": 30.0], "counter": false]),
        ])
        let waiting = MotionBench.analyze(try MotionRecording(contentsOf: waitingURL), file: "waiting")
        precondition(waiting.summary[0].contains("Free lifting · Free lifting"), waiting.summary[0])
        precondition(abs(waiting.logged[0].time - (boot + 21)) < 0.05, "a set confirmed from an offer was done when it was offered")
        precondition(waiting.matches.map(\.set.id) == ["free-a", "free-b"] && waiting.matches.map(\.bout) == waiting.bouts,
                     "each set has its own movement: \(waiting.matches)")
        // The bench cannot see which set the waiting offer was confirmed
        // for, so it counts the offers that waited through another proposal.
        precondition(waiting.offered == 1 && waiting.confirmed == 1 && waiting.byHand == 1 && waiting.waited == 1)
        // The report says "1 set" for the one logged by hand.
        let alone = folder.appendingPathComponent("waiting-alone")
        try FileManager.default.createDirectory(at: alone, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: waitingURL, to: alone.appendingPathComponent("waiting.otmr"))
        let report = MotionBench.report(folder: alone, timeZone: zone)
        precondition(report.contains("1 offered · 1 confirmed · 0 discarded · 1 set logged by hand, with no offer"), report)
    }

    /// A workout with one rep counter set still lists it. Its Start label
    /// has no date, which the Watch always writes, so the line has no time.
    static func oneSet(in folder: URL) throws {
        var motion = Motion()
        motion.still(until: 8.6)
        motion.curls(Array(repeating: 104, count: 6))
        motion.still(until: 30)
        let samples = motion.samples()
        let counter = counted(samples, from: 5, to: 26.4)
        precondition(counter.detector.count == 6)
        var start = label("rep_start", at: 5, ["exercise": "Dumbbell Curl", "setting": 0, "profile": try json(RepCalibrationProfile())])
        start["wall"] = nil
        let url = folder.appendingPathComponent("one-set.otmr")
        try write(url, samples, [
            ["type": "recording_start", "t": boot - 0.5, "wall": wall, "v": 1, "rate": rate, "workout": "FIXTURE-ONE",
             "free": false, "title": "Arms", "battery": 0.5, "charging": false],
            start,
            label("feed", at: 26.39, counter.feed),
            label("rep_finish", at: 26.4, ["detected": 6, "counts": counter.detector.evidence.counts, "interrupted": false, "consistent": true]),
            label("rep_confirmed", at: 27.5, ["exercise": "Dumbbell Curl", "count": 6, "detected": 6, "tempo": true]),
        ])
        let workout = MotionBench.analyze(try MotionRecording(contentsOf: url), file: "one-set", timeZone: zone)
        precondition(workout.repSets.count == 1 && workout.repSets[0].started == nil && workout.repSets[0].sameSamples)
        precondition(workout.summary.contains { $0.hasPrefix("    --:--:--  Dumbbell Curl  confirmed 6  Watch 6  replayed 6") }, "\(workout.summary)")
        precondition(workout.summary.contains { $0.contains("no end label: the app stopped before this recording was closed") }, "\(workout.summary)")
    }

    /// The app restarted in the middle of a workout, so it is in two
    /// recordings. The bench reads each alone and says they are one workout.
    static func parts(in folder: URL) throws {
        let split = folder.appendingPathComponent("split")
        try FileManager.default.createDirectory(at: split, withIntermediateDirectories: true)
        var motion = Motion()
        motion.still(until: 2)
        func header(_ workout: String, at seconds: Double) -> [String: Any] {
            ["type": "recording_start", "t": boot - 0.5, "wall": wall + seconds, "v": 1, "rate": rate, "workout": workout,
             "free": false, "title": "Legs", "battery": 0.5, "charging": false]
        }
        try write(split.appendingPathComponent("20270115T080000Z-FIXTURES.otmr"), motion.samples(), [header("FIXTURE-SPLIT", at: 0)])
        try write(split.appendingPathComponent("20270115T083000Z-FIXTURES.otmr"), motion.samples(), [header("FIXTURE-SPLIT", at: 1800)])
        try write(split.appendingPathComponent("20270115T100000Z-FIXTUREW.otmr"), motion.samples(), [header("FIXTURE-WHOLE", at: 7200)])
        let lines = MotionBench.report(folder: split, timeZone: zone).components(separatedBy: "\n")
        precondition(lines.contains { $0.hasSuffix("14:00:00 +06:00 · part 1 of 2 of one workout") }, "\(lines)")
        precondition(lines.contains { $0.hasSuffix("14:30:00 +06:00 · part 2 of 2 of one workout") }, "\(lines)")
        precondition(lines.filter { $0.contains(" of one workout") }.count == 2 && lines.filter { $0.contains("each part is read alone") }.count == 2, "\(lines)")
    }

    static func git(_ arguments: [String], in folder: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git", "-C", folder.path] + arguments
        process.standardOutput = Pipe()
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
        precondition(process.terminationStatus == 0, "git \(arguments)")
    }

    /// Recordings must never be committed: the bench says so when a folder is
    /// somewhere git would pick them up.
    static func ignoring(in folder: URL) throws {
        let repository = folder.appendingPathComponent("repository")
        let ignored = repository.appendingPathComponent("motion-recordings/2027-01"), tracked = repository.appendingPathComponent("exports")
        for url in [ignored, tracked] { try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
        precondition(MotionBench.ignoreWarning(for: tracked) == nil, "not a repository yet")
        try git(["init", "--quiet"], in: repository)
        try Data("motion-recordings/\n".utf8).write(to: repository.appendingPathComponent(".gitignore"))
        precondition(MotionBench.ignoreWarning(for: ignored) == nil)
        precondition(MotionBench.ignoreWarning(for: repository.appendingPathComponent("missing")) == nil)
        precondition(MotionBench.ignoreWarning(for: tracked)?.hasPrefix("WARNING") == true)
        precondition(MotionBench.report(folder: tracked).contains("git does not ignore it"))
    }
    static func main() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("motion-bench-tests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        matching()
        try bench(in: folder)
        try ignoring(in: folder)
        print("Motion bench rep replay, learned calibration, free-lift matching, sets logged late, runs short of a proposal, split workouts, walking signal, clock repair and repository warning fixtures passed")
    }
}
