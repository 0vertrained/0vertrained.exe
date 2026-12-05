#if MOTION_RECORDER && DEBUG
import Foundation

/// The personal build's wrist-motion recordings (docs/personal-motion-recorder.md).
/// The public app never stores raw motion; nothing here compiles into it.
///
/// One file per lifting workout, and a new file if the app restarts in the
/// middle of one. A file is the 8-byte signature followed by records, and it
/// only ever grows. Each record is, in little-endian order:
///
///     kind (1 byte) · payload length (UInt32) · payload · CRC-32 of all three
///
/// Kind 1 holds one JSON object: the header, a tap, an activity change.
/// Kind 2 holds samples of 44 bytes each: the Core Motion timestamp as a
/// Double, then gravity, userAcceleration and rotationRate as three Floats
/// each. The floats keep a 50 Hz hour under 8 MB; the Watch counts the values
/// 32 bits could not hold exactly, so a recording says whether it lost any.
///
/// A crash can only cut the last record short. The reader stops at the first
/// record that is incomplete or fails its checksum, so all the records before
/// it still read.
enum MotionRecordingFormat {
    static let signature = Data([0x4F, 0x54, 0x4D, 0x52, 0x01, 0x0A, 0x00, 0x00])
    static let fileExtension = "otmr"
    /// What the recorder asks Core Motion for. The detectors still get 25 Hz.
    static let sampleRate = 50.0
    static let sampleBytes = 44
    static let eventKind: UInt8 = 1
    static let samplesKind: UInt8 = 2
    /// No real record comes near this, so a larger length means a damaged file.
    static let longestPayload = 1 << 20

    static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        data.withUnsafeBytes { bytes in
            for byte in bytes { crc = crcTable[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8) }
        }
        return ~crc
    }

    private static let crcTable: [UInt32] = (0..<256).map { index in
        var value = UInt32(index)
        for _ in 0..<8 { value = value & 1 == 1 ? 0xEDB8_8320 ^ (value >> 1) : value >> 1 }
        return value
    }

    fileprivate static func record(_ kind: UInt8, _ payload: Data) -> Data {
        var record = Data([kind])
        record.appendLittleEndian(UInt32(payload.count))
        record.append(payload)
        record.appendLittleEndian(crc32(record))
        return record
    }
}

private extension Data {
    mutating func appendLittleEndian<Value: FixedWidthInteger>(_ value: Value) {
        Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
    }

    func littleEndian<Value: FixedWidthInteger>(_ type: Value.Type, at offset: Int) -> Value {
        withUnsafeBytes { Value(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: type)) }
    }
}

struct MotionRecordingSample: Equatable {
    /// Seconds since the Watch booted, as Core Motion stamps it.
    var time: Double
    var gravity: SIMD3<Float>
    var acceleration: SIMD3<Float>
    var rotation: SIMD3<Float>
}

final class MotionRecordingWriter {
    let url: URL
    private let handle: FileHandle
    private(set) var bytes: Int
    private(set) var samples = 0
    /// True once a write has failed. The file may end in half a record, and
    /// a reader stops at one, so nothing more is added to this file.
    private(set) var failed = false

    /// Starts a new file. A recording is never reopened: appending after a
    /// record a crash cut short would hide everything written after it.
    init(url: URL) throws {
        let existed = FileManager.default.fileExists(atPath: url.path)
        do {
            try MotionRecordingFormat.signature.write(to: url, options: .withoutOverwriting)
            handle = try FileHandle(forWritingTo: url)
            try handle.seekToEnd()
        } catch {
            // Part of a signature is not a recording. A file that was
            // already there is somebody else's and stays.
            if !existed { try? FileManager.default.removeItem(at: url) }
            throw error
        }
        self.url = url
        bytes = MotionRecordingFormat.signature.count
    }

    private func append(_ kind: UInt8, _ payload: Data) throws {
        guard !failed else { throw CocoaError(.fileWriteUnknown) }
        let record = MotionRecordingFormat.record(kind, payload)
        do { try handle.write(contentsOf: record) } catch {
            failed = true
            throw error
        }
        bytes += record.count
    }

    /// A label that isn't JSON is refused before anything is written, so
    /// the recording can go on without it.
    func append(event: [String: Any]) throws {
        guard JSONSerialization.isValidJSONObject(event) else { throw CocoaError(.propertyListWriteInvalid) }
        try append(MotionRecordingFormat.eventKind, JSONSerialization.data(withJSONObject: event, options: [.sortedKeys]))
    }

    func append(samples batch: [MotionRecordingSample]) throws {
        guard !batch.isEmpty else { return }
        var payload = Data(capacity: batch.count * MotionRecordingFormat.sampleBytes)
        for sample in batch {
            payload.appendLittleEndian(sample.time.bitPattern)
            for vector in [sample.gravity, sample.acceleration, sample.rotation] {
                for axis in 0..<3 { payload.appendLittleEndian(vector[axis].bitPattern) }
            }
        }
        try append(MotionRecordingFormat.samplesKind, payload)
        samples += batch.count
    }

    func close() { try? handle.close() }
}

struct MotionRecording {
    struct Event {
        let type: String
        /// Seconds since boot, the samples' clock.
        let time: Double
        let fields: [String: Any]

        func text(_ key: String) -> String? { fields[key] as? String }
        func number(_ key: String) -> Double? { fields[key] as? Double }
        func whole(_ key: String) -> Int? { fields[key] as? Int }
        func flag(_ key: String) -> Bool { fields[key] as? Bool ?? false }
        func object(_ key: String) -> [String: Any]? { fields[key] as? [String: Any] }
    }

    /// In the order they were written. The Watch writes samples a second at a
    /// time, so sort by time before lining events up with samples.
    private(set) var events: [Event] = []
    private(set) var samples: [MotionRecordingSample] = []
    /// False when the file ends in a record that is cut short or damaged.
    private(set) var complete = true

    init(contentsOf url: URL) throws {
        try self.init(data: Data(contentsOf: url))
    }

    init(data: Data) throws {
        // Offsets below count from zero, which a slice's indices don't.
        let data = data.startIndex == 0 ? data : Data(data)
        let signature = MotionRecordingFormat.signature
        guard data.count >= signature.count, data.prefix(signature.count) == signature else {
            throw CocoaError(.fileReadCorruptFile)
        }
        var offset = signature.count
        while offset < data.count {
            guard data.count - offset >= 9 else { complete = false; break }
            let kind = data[offset]
            let length = Int(data.littleEndian(UInt32.self, at: offset + 1))
            guard length <= MotionRecordingFormat.longestPayload, data.count - offset >= length + 9 else { complete = false; break }
            let body = offset + 5, end = body + length
            guard MotionRecordingFormat.crc32(data.subdata(in: offset..<end)) == data.littleEndian(UInt32.self, at: end) else {
                complete = false
                break
            }
            if kind == MotionRecordingFormat.eventKind {
                if let fields = try? JSONSerialization.jsonObject(with: data.subdata(in: body..<end)) as? [String: Any],
                   let type = fields["type"] as? String, let time = fields["t"] as? Double {
                    events.append(Event(type: type, time: time, fields: fields))
                }
            } else if kind == MotionRecordingFormat.samplesKind, length % MotionRecordingFormat.sampleBytes == 0 {
                samples.reserveCapacity(samples.count + length / MotionRecordingFormat.sampleBytes)
                for start in stride(from: body, to: end, by: MotionRecordingFormat.sampleBytes) {
                    func vector(_ index: Int) -> SIMD3<Float> {
                        let at = start + 8 + index * 12
                        return SIMD3(Float(bitPattern: data.littleEndian(UInt32.self, at: at)),
                                     Float(bitPattern: data.littleEndian(UInt32.self, at: at + 4)),
                                     Float(bitPattern: data.littleEndian(UInt32.self, at: at + 8)))
                    }
                    samples.append(MotionRecordingSample(time: Double(bitPattern: data.littleEndian(UInt64.self, at: start)),
                                                         gravity: vector(0), acceleration: vector(1), rotation: vector(2)))
                }
            }
            // A kind this reader doesn't know is skipped: its checksum was good.
            offset = end + 4
        }
    }
}

/// Thins the recorder's 50 Hz down to what a detector asked for. It goes by
/// the samples' own timestamps, so after a dropped sample it falls back into
/// step. The Watch and the replay bench both use it, on the same samples.
struct MotionRecordingDecimator {
    let interval: Double
    private var last: Double?

    init(interval: Double) { self.interval = interval }

    mutating func passes(_ time: Double) -> Bool {
        if let last, time >= last, time - last < interval - 0.5 / MotionRecordingFormat.sampleRate { return false }
        last = time
        return true
    }
}

/// A request to delete every recording that began before a moment. It is
/// written as a recording's name would be, so names compare with it.
struct MotionRecordingDeletion: Equatable {
    let before: String
    /// The one earlier recording to leave alone: the workout it belongs to
    /// was still open when the request was made.
    var keep: String?

    func covers(_ name: String) -> Bool { name < before && name != keep }
}

/// A folder of recordings: kept out of backups, and held under a size cap by
/// removing the oldest. A name starts with the recording's UTC start time, so
/// name order is age order and no file dates are read.
struct MotionRecordingStore {
    let directory: URL
    let capBytes: Int

    static func local(capBytes: Int) -> MotionRecordingStore {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return MotionRecordingStore(directory: support.appendingPathComponent("MotionRecordings", isDirectory: true), capBytes: capBytes)
    }

    static func name(start: Date, workoutID: String) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        let id = String(workoutID.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(8))
        return formatter.string(from: start) + "-" + id + "." + MotionRecordingFormat.fileExtension
    }

    func prepare() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try exclude(directory)
    }

    func exclude(_ url: URL) throws {
        #if canImport(Darwin)
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try target.setResourceValues(values)
        let verified = try URL(fileURLWithPath: target.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
        guard verified.isExcludedFromBackup == true else { throw CocoaError(.fileWriteUnknown) }
        #endif
    }

    /// Moves a file into the folder as `destination`, in place of one already
    /// there. Nothing is kept that could not be kept out of backups.
    func adopt(_ file: URL, as destination: URL) throws {
        try prepare()
        if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
        try FileManager.default.moveItem(at: file, to: destination)
        do { try exclude(destination) } catch {
            try? FileManager.default.removeItem(at: destination)
            throw error
        }
    }

    /// Where a recording with this name belongs, or nil for a name that
    /// `name(start:workoutID:)` could not have made. The name can come from
    /// the Watch, and a delete request is compared with it.
    func destination(named name: String) -> URL? {
        let ending = "." + MotionRecordingFormat.fileExtension
        let parts = name.dropLast(ending.count).split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        let shape = Array("00000000T000000Z".utf8)
        guard name.hasSuffix(ending), parts.count == 2, parts[0].utf8.count == shape.count,
              zip(parts[0].utf8, shape).allSatisfy({ $1 == 0x30 ? (0x30...0x39).contains($0) : $0 == $1 }),
              parts[1].count <= 8, parts[1].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        return directory.appendingPathComponent(name)
    }

    func bytes(of url: URL) -> Int {
        (try? URL(fileURLWithPath: url.path).resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    }

    /// The recordings in the folder, oldest first.
    func recordings() -> [URL] {
        let found = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return found.filter { $0.pathExtension == MotionRecordingFormat.fileExtension }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    var totalBytes: Int { recordings().reduce(0) { $0 + bytes(of: $1) } }

    /// Removes the oldest recordings until the folder is under the cap. The
    /// one being written is never removed.
    @discardableResult
    func prune(keeping open: URL? = nil) -> [URL] {
        var removed: [URL] = []
        var total = totalBytes
        for url in recordings() where total > capBytes && url.lastPathComponent != open?.lastPathComponent {
            let size = bytes(of: url)
            guard (try? FileManager.default.removeItem(at: url)) != nil else { continue }
            total -= size
            removed.append(url)
        }
        return removed
    }

    func removeAll(keeping open: URL? = nil) {
        for url in recordings() where url.lastPathComponent != open?.lastPathComponent {
            try? FileManager.default.removeItem(at: url)
        }
    }

    /// Not a recording, so nothing lists it, sends it or counts it.
    private var deletionFile: URL { directory.appendingPathComponent("deleted-before.json") }

    /// The newest delete request this folder has acted on.
    var deletion: MotionRecordingDeletion? {
        guard let data = try? Data(contentsOf: deletionFile),
              let saved = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let before = saved["before"] else { return nil }
        return MotionRecordingDeletion(before: before, keep: saved["keep"])
    }

    /// Removes the recordings a delete request covers and remembers the
    /// request, because a recording it covers can still be on its way here.
    func delete(_ request: MotionRecordingDeletion) {
        if request.before > (deletion?.before ?? ""), (try? prepare()) != nil {
            var saved = ["before": request.before]
            saved["keep"] = request.keep
            try? JSONSerialization.data(withJSONObject: saved).write(to: deletionFile, options: .atomic)
        }
        for url in recordings() where request.covers(url.lastPathComponent) {
            try? FileManager.default.removeItem(at: url)
        }
    }
}
#elseif MOTION_RECORDER
#error("MOTION_RECORDER is for the personal debug build only. Take it out of this build configuration.")
#endif
