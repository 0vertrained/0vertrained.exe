import Foundation

/// The personal build's motion recordings: the file format, and the folder
/// that keeps them out of backups and under a size cap.
@main
struct MotionRecordingTests {
    static let rate = 50.0
    /// The Watch's uptime at a recording's first sample, and that moment's date.
    static let boot = 5000.0
    static let wall = 1_800_000_000.0

    static func format(in folder: URL) throws {
        let url = folder.appendingPathComponent("format.otmr")
        let samples = (0..<120).map { i in
            MotionRecordingSample(time: boot + Double(i) / rate, gravity: SIMD3(0.25, -0.5, Float(i)),
                                  acceleration: SIMD3(Float(i) / 7, 0, -1), rotation: SIMD3(1, 2, 3))
        }
        let writer = try MotionRecordingWriter(url: url)
        try writer.append(event: ["type": "recording_start", "t": boot, "title": "Arms", "free": false])
        try writer.append(samples: Array(samples[..<50]))
        // A label that isn't JSON is refused whole, and the recording goes on.
        precondition((try? writer.append(event: ["type": "bad", "t": Double.nan])) == nil && !writer.failed, "labels must be valid JSON")
        try writer.append(event: ["type": "log_set", "t": boot + 1.5, "event": ["id": "one", "values": ["reps": 6.0]]])
        try writer.append(samples: Array(samples[50...]))
        writer.close()
        precondition(writer.samples == 120)
        precondition((try? MotionRecordingWriter(url: url)) == nil, "a recording is never reopened")

        let whole = try Data(contentsOf: url)
        precondition(whole.count == writer.bytes && whole.prefix(4) == Data("OTMR".utf8))
        let read = try MotionRecording(contentsOf: url)
        precondition(read.complete && read.samples == samples && read.events.map(\.type) == ["recording_start", "log_set"])
        precondition(read.events[0].text("title") == "Arms" && !read.events[0].flag("free") && read.events[1].time == boot + 1.5)
        precondition((read.events[1].object("event")?["values"] as? [String: Any])?["reps"] as? Double == 6)

        // The app stopping in the middle of a write costs the last record only.
        for cut in [1, 5, 300] {
            let torn = try MotionRecording(data: whole.dropLast(cut))
            precondition(!torn.complete && torn.samples == Array(samples[..<50]) && torn.events.count == 2)
        }
        // So does damage: nothing after a failed checksum is trusted.
        var damaged = whole
        damaged[whole.count - 100] ^= 0xFF
        let stopped = try MotionRecording(data: damaged)
        precondition(!stopped.complete && stopped.samples.count == 50 && stopped.events.count == 2)
        // A reader meets a kind of record it doesn't know and carries on.
        var later = Data([9, 3, 0, 0, 0, 1, 2, 3])
        withUnsafeBytes(of: MotionRecordingFormat.crc32(later).littleEndian) { later.append(contentsOf: $0) }
        var extended = whole
        extended.append(later)
        // Reading a slice of a larger buffer must not shift the offsets.
        let padded = Data([0xAA, 0xBB]) + extended
        let skipped = try MotionRecording(data: padded[2...])
        precondition(skipped.complete && skipped.samples == samples && skipped.events.count == 2)
        precondition((try? MotionRecording(data: Data("not a recording".utf8))) == nil)
        precondition(MotionRecordingFormat.crc32(Data("123456789".utf8)) == 0xCBF4_3926)

        // 50 Hz thinned to 25 Hz, back in step after a dropped sample.
        var decimator = MotionRecordingDecimator(interval: 0.04)
        let times = [0, 1, 2, 3, 5, 6, 7, 8, 9].map { boot + Double($0) / rate }
        precondition(times.filter { decimator.passes($0) }.map { Int((($0 - boot) * rate).rounded()) } == [0, 2, 5, 7, 9])
    }

    /// A full disk can cut a record short. Whatever is appended after that
    /// would be hidden behind it, so the writer takes nothing more.
    static func shortWrite(in folder: URL) throws {
        let url = folder.appendingPathComponent("short.otmr")
        let samples = (0..<50).map { i in
            MotionRecordingSample(time: boot + Double(i) / rate, gravity: SIMD3(0, 0, -1), acceleration: SIMD3(0, 0, 0), rotation: SIMD3(0, 0, 0))
        }
        let writer = try MotionRecordingWriter(url: url)
        try writer.append(event: ["type": "recording_start", "t": boot])
        try writer.append(samples: samples)
        let whole = writer.bytes
        // A limit on file size stands in for the full disk: the next record
        // gets twenty bytes in and stops.
        signal(SIGXFSZ, SIG_IGN)
        var limit = rlimit()
        precondition(getrlimit(RLIMIT_FSIZE, &limit) == 0)
        let unlimited = limit
        limit.rlim_cur = rlim_t(whole + 20)
        precondition(setrlimit(RLIMIT_FSIZE, &limit) == 0)
        let cut = (try? writer.append(event: ["type": "log_set", "t": boot + 1, "note": String(repeating: "x", count: 200)])) == nil
        limit = unlimited
        precondition(setrlimit(RLIMIT_FSIZE, &limit) == 0)
        precondition(cut && writer.failed && writer.bytes == whole, "the label did not fit")
        let half = try Data(contentsOf: url)
        precondition(half.count == whole + 20, "half a record is in the file")
        // The disk has room again, and still nothing goes in after the half record.
        precondition((try? writer.append(samples: samples)) == nil && (try? writer.append(event: ["type": "rest_start", "t": boot + 2])) == nil)
        writer.close()
        let kept = try Data(contentsOf: url)
        let read = try MotionRecording(data: kept)
        precondition(kept.count == whole + 20 && writer.samples == 50)
        precondition(!read.complete && read.samples == samples && read.events.map(\.type) == ["recording_start"])

        // A recording that cannot even be started leaves no file behind: four
        // bytes of signature would be listed, counted and sent as a recording.
        let unstarted = folder.appendingPathComponent("unstarted.otmr")
        limit.rlim_cur = 4
        precondition(setrlimit(RLIMIT_FSIZE, &limit) == 0)
        let refused = (try? MotionRecordingWriter(url: unstarted)) == nil
        limit = unlimited
        precondition(setrlimit(RLIMIT_FSIZE, &limit) == 0)
        precondition(refused && !FileManager.default.fileExists(atPath: unstarted.path), "nothing is left of a recording that could not start")
        // But a recording that is already there is not this writer's to remove.
        precondition((try? MotionRecordingWriter(url: url)) == nil && (try? Data(contentsOf: url)) == kept)
    }

    static func excluded(_ url: URL) -> Bool {
        (try? URL(fileURLWithPath: url.path).resourceValues(forKeys: [.isExcludedFromBackupKey]))?.isExcludedFromBackup == true
    }

    /// On a Mac a file in an excluded folder reads as excluded whether or
    /// not it was marked itself. This reads the mark the file carries.
    static func marked(_ url: URL) -> Bool {
        getxattr(url.path, "com.apple.metadata:com_apple_backup_excludeItem", nil, 0, 0, 0) > 0
    }

    static func storage(in folder: URL) throws {
        let store = MotionRecordingStore(directory: folder.appendingPathComponent("store"), capBytes: 2500)
        try store.prepare()
        let names = (0..<4).map { MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall + Double($0) * 3600), workoutID: "AB-12cd34-EF56") }
        precondition(names[0] == "20270115T080000Z-AB12cd34.otmr" && names == names.sorted())
        for name in names.reversed() {
            guard let url = store.destination(named: name) else { preconditionFailure("a recording's own name") }
            try Data(count: 1000).write(to: url)
            precondition(!marked(url), "not marked yet")
            try store.exclude(url)
            precondition(excluded(url) && marked(url))
        }
        try Data(count: 9000).write(to: store.directory.appendingPathComponent("notes.txt"))
        precondition(excluded(store.directory))
        precondition(store.recordings().map(\.lastPathComponent) == names && store.totalBytes == 4000)
        // The oldest go first, never the one being written, never other files.
        let removed = store.prune(keeping: store.destination(named: names[0]))
        precondition(removed.map(\.lastPathComponent) == [names[1], names[2]])
        precondition(store.recordings().map(\.lastPathComponent) == [names[0], names[3]] && store.prune().isEmpty)
        store.removeAll(keeping: store.destination(named: names[3]))
        precondition(store.recordings().map(\.lastPathComponent) == [names[3]])
        precondition(FileManager.default.fileExists(atPath: store.directory.appendingPathComponent("notes.txt").path))
        // A file handed over is moved in, in place of an older copy, and kept out of backups.
        let handed = folder.appendingPathComponent("handed.tmp")
        guard let home = store.destination(named: names[3]) else { preconditionFailure("a recording's own name") }
        try Data(count: 700).write(to: handed)
        precondition(!marked(handed))
        try store.adopt(handed, as: home)
        precondition(excluded(home) && marked(home) && store.totalBytes == 700 && !FileManager.default.fileExists(atPath: handed.path))
        // One that can't be kept out of backups is not kept at all. A file
        // nobody may write to can't be marked, but can be removed.
        try Data(count: 300).write(to: handed)
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: handed.path)
        precondition((try? store.adopt(handed, as: home)) == nil, "a read-only file can't be excluded")
        precondition(store.recordings().isEmpty && !FileManager.default.fileExists(atPath: handed.path))
        // A name arrives from the Watch. It must stay inside the folder, and
        // be one the Watch's own naming makes, because a delete request
        // goes by the order of the names.
        for name in ["../escape.otmr", "nested/file.otmr", ".hidden.otmr", "recording.txt", "", "~.otmr", ".otmr", "x.otmr",
                     "20270115T080000Z-AB12cd34.txt", "20270115T080000Z-AB12cd34", "\n20270115T080000Z-AB12cd34.otmr",
                     "20270115T080000Z-AB12cd34.otmr\n", "20270115T080000Z-AB12cd345.otmr", "20270115T080000Z-AB/2cd34.otmr",
                     "20270115T080000Z-AB..cd34.otmr", "2027011ST080000Z-AB12cd34.otmr", "20270115 080000Z-AB12cd34.otmr",
                     "20270115T080000-AB12cd34.otmr", "20270115T080000ZAB12cd34.otmr", "20270115T080000Z-AB12cd3\u{E9}.otmr",
                     "\u{0662}0270115T080000Z-AB12cd34.otmr"] {
            precondition(store.destination(named: name) == nil, name)
        }
        precondition(store.destination(named: "20270115T080000Z-.otmr") != nil && store.destination(named: "20270115T080000Z-a.otmr") != nil)
        let odd = MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall), workoutID: "\u{E9}t\u{E9} \u{0663}/..-9z")
        precondition(odd == "20270115T080000Z-t9z.otmr" && store.destination(named: odd) != nil, odd)

        // The folder may not be there yet when the first recording is handed over.
        let fresh = MotionRecordingStore(directory: folder.appendingPathComponent("fresh/MotionRecordings"), capBytes: 2500)
        guard let first = fresh.destination(named: names[0]) else { preconditionFailure("a recording's own name") }
        try Data(count: 400).write(to: handed)
        try fresh.adopt(handed, as: first)
        precondition(marked(fresh.directory) && marked(first) && fresh.recordings().map(\.lastPathComponent) == [names[0]])
    }

    /// Delete recordings on the Watch reaches the iPhone as a request that
    /// names a moment. A recording from before it can still arrive after it.
    static func deleting(in folder: URL) throws {
        let store = MotionRecordingStore(directory: folder.appendingPathComponent("deleting/MotionRecordings"), capBytes: 1 << 20)
        precondition(store.deletion == nil)
        let names = (0..<5).map { MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall + Double($0) * 3600), workoutID: "AB-12cd34-EF56") }
        func hold(_ kept: [String]) throws {
            try store.prepare()
            for name in kept { try Data(count: 100).write(to: store.directory.appendingPathComponent(name)) }
        }
        func held() -> [String] { store.recordings().map(\.lastPathComponent) }
        // The request is made a second into the fourth hour, while the workout
        // that began in the second hour is still open.
        let before = MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall + 3 * 3600 + 1), workoutID: "")
        let request = MotionRecordingDeletion(before: before, keep: names[1])
        precondition(request.covers(names[0]) && !request.covers(names[1]) && request.covers(names[2]) && request.covers(names[3]) && !request.covers(names[4]))
        // A recording that began in the very second of the request is newer than it.
        precondition(!request.covers(before))
        precondition(!MotionRecordingDeletion(before: MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall), workoutID: ""), keep: nil).covers(names[0]))

        // With no folder yet, the request is still remembered.
        store.delete(request)
        precondition(store.deletion == request && held().isEmpty && MotionRecordingTests.marked(store.directory))
        try hold(names)
        try Data(count: 50).write(to: store.directory.appendingPathComponent("notes.txt"))
        store.delete(request)
        precondition(held() == [names[1], names[4]], "\(held())")
        precondition(FileManager.default.fileExists(atPath: store.directory.appendingPathComponent("notes.txt").path))
        // The remembered request is no recording, and the folder's own clearing leaves it.
        store.removeAll()
        store.prune()
        precondition(held().isEmpty && store.totalBytes == 0)
        precondition(MotionRecordingStore(directory: store.directory, capBytes: 1).deletion == request, "it outlives the app")

        // An older request that arrives after a newer one still deletes what
        // it covers, and does not take the newer one's place.
        try hold(names)
        let older = MotionRecordingDeletion(before: MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall + 1800), workoutID: ""), keep: nil)
        store.delete(older)
        precondition(held() == Array(names[1...]) && store.deletion == request, "\(held())")
        // A newer one does, and the recording the older one kept is now covered.
        let newer = MotionRecordingDeletion(before: MotionRecordingStore.name(start: Date(timeIntervalSince1970: wall + 5 * 3600), workoutID: ""), keep: nil)
        store.delete(newer)
        precondition(held().isEmpty && store.deletion == newer && newer.covers(names[1]) && store.deletion?.keep == nil)
    }
    static func main() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("motion-recording-tests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try format(in: folder)
        try shortWrite(in: folder)
        try storage(in: folder)
        try deleting(in: folder)
        print("Motion recording format, cut-short and damaged files, a write cut short, 25 Hz thinning, backup exclusion, storage cap and delete request fixtures passed")
    }
}
