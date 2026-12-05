import Foundation
import SwiftUI

// The Watch's recorder and the iPhone's inbox, as the personal build compiles
// them but for three imports. scripts/test-watch-workouts.sh takes out Core
// Motion, WatchKit and WatchConnectivity, and the stand-ins below take their
// place. This shows what the two files do with what they are handed. It
// does not show that either works on a Watch or an iPhone.

// MARK: - Core Motion

struct CMAxes {
    var x = 0.0, y = 0.0, z = 0.0
}

final class CMDeviceMotion {
    let timestamp: TimeInterval
    let gravity = CMAxes(z: -1), userAcceleration = CMAxes(), rotationRate = CMAxes()
    init(timestamp: TimeInterval) { self.timestamp = timestamp }
}

typealias CMDeviceMotionHandler = (CMDeviceMotion?, Error?) -> Void

final class CMMotionManager {
    static var made: [CMMotionManager] = []
    /// The queue the recorder has its samples delivered on, which runs on
    /// the recorder's own serial queue.
    static var delivery: OperationQueue?
    var deviceMotionUpdateInterval: TimeInterval = 0
    let isDeviceMotionAvailable = true
    private(set) var queue: OperationQueue?
    private(set) var handler: CMDeviceMotionHandler?

    init() { CMMotionManager.made.append(self) }

    func startDeviceMotionUpdates(to queue: OperationQueue, withHandler handler: @escaping CMDeviceMotionHandler) {
        CMMotionManager.delivery = queue
        self.queue = queue
        self.handler = handler
    }

    func stopDeviceMotionUpdates() {
        queue = nil
        handler = nil
    }
}

enum CMMotionActivityConfidence: Int {
    case low, medium, high
}

final class CMMotionActivity {
    let confidence = CMMotionActivityConfidence.high
    let stationary = true, walking = false, running = false, cycling = false, automotive = false, unknown = false
}

typealias CMMotionActivityHandler = (CMMotionActivity?) -> Void

final class CMMotionActivityManager {
    static func isActivityAvailable() -> Bool { true }
    func startActivityUpdates(to queue: OperationQueue, withHandler handler: @escaping CMMotionActivityHandler) {}
    func stopActivityUpdates() {}
}

// MARK: - Motion & Fitness

/// A Watch reads the athlete's answer from Core Motion, so only the Watch
/// build has `current`. Here the fixture gives the answer.
extension MotionAccess {
    static var current = MotionAccess.allowed
}

// MARK: - WatchKit

final class WKInterfaceDevice {
    enum BatteryState {
        case unknown, unplugged, charging, full
    }
    private static let device = WKInterfaceDevice()
    static func current() -> WKInterfaceDevice { device }
    var isBatteryMonitoringEnabled = false
    let batteryLevel: Float = 0.8
    let batteryState = BatteryState.unplugged
    let model = "Fixture"
    let systemVersion = "0"
}

enum Ledger {
    static let ink2 = Color.gray
}

// MARK: - The Watch link

final class WCSessionFile {
    let fileURL: URL
    let metadata: [String: Any]?
    init(fileURL: URL, metadata: [String: Any]?) {
        self.fileURL = fileURL
        self.metadata = metadata
    }
}

final class WCSessionFileTransfer {
    let file: WCSessionFile
    /// The bytes as they were when the transfer was asked for.
    let carried: Data
    private(set) var cancelled = false

    init(file: WCSessionFile) {
        self.file = file
        carried = (try? Data(contentsOf: file.fileURL)) ?? Data()
    }

    func cancel() {
        cancelled = true
        WCSession.default.outstandingFileTransfers.removeAll { $0 === self }
    }
}

enum WCSessionActivationState {
    case notActivated, inactive, activated
}

/// One object plays both ends. The fixture carries each file and message
/// across by hand, in the order it wants to try.
final class WCSession {
    static let `default` = WCSession()
    static func isSupported() -> Bool { true }
    let activationState = WCSessionActivationState.activated
    var outstandingFileTransfers: [WCSessionFileTransfer] = []
    var files: [WCSessionFileTransfer] = []
    var messages: [[String: Any]] = []

    @discardableResult
    func transferFile(_ url: URL, metadata: [String: Any]?) -> WCSessionFileTransfer {
        let transfer = WCSessionFileTransfer(file: WCSessionFile(fileURL: url, metadata: metadata))
        outstandingFileTransfers.append(transfer)
        files.append(transfer)
        return transfer
    }

    func transferUserInfo(_ userInfo: [String: Any]) {
        messages.append(userInfo)
    }
}

// MARK: - The fixture

@main
struct MotionRecorderTests {
    static var root = URL(fileURLWithPath: "/")
    static var recorder: MotionRecorder { MotionRecorder.shared }
    static var watch: URL { root.appendingPathComponent("watch/Library/Application Support/MotionRecordings") }
    static var phone: URL { MotionRecordingInbox.store.directory }
    static var clock = 1000.0
    /// What SessionStore does: each change of the journal is shown to the recorder.
    static var journal = LiftJournal() {
        didSet { recorder.follow(journal.active) }
    }

    /// The recorder works on its own serial queue and reports on the main
    /// one, and one piece of work can ask for the next. This waits for
    /// both queues to empty, in turn, several times over, and then for a
    /// fresh status.
    static func settle() {
        func drain(_ turns: Int) {
            for _ in 0..<turns {
                // An operation added now runs behind all the recorder's queue holds.
                CMMotionManager.delivery?.addOperation {}
                CMMotionManager.delivery?.waitUntilAllOperationsAreFinished()
                var landed = false
                DispatchQueue.main.async { landed = true }
                let deadline = Date().addingTimeInterval(20)
                while !landed {
                    precondition(Date() < deadline, "the main queue never ran")
                    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.001))
                }
            }
        }
        drain(4)
        recorder.refreshStatus()
        drain(2)
    }

    static func begin(free: Bool = false) {
        journal.begin(WatchPlan(v: 1, owner: "owner", date: "2027-01-15", title: free ? "Free lifting" : "Arms", sessions: []), at: Date())
        // The store opens a workout and only then makes it Free lifting.
        if free { journal.active?.free = FreeLiftSession(templateID: nil) }
        settle()
    }

    static func finish() {
        journal.close(at: Date())
        settle()
    }

    /// Samples as Core Motion would deliver them, 50 a second.
    static func feed(_ count: Int) {
        guard let manager = CMMotionManager.made.first, let queue = manager.queue, let handler = manager.handler else {
            preconditionFailure("the motion manager is not running")
        }
        for _ in 0..<count {
            clock += 0.02
            let motion = CMDeviceMotion(timestamp: clock)
            queue.addOperation { handler(motion, nil) }
        }
        settle()
    }

    static func names(_ directory: URL) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasSuffix(".otmr") }.sorted()
    }

    static func bytes(_ url: URL) -> Int {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int) ?? -1
    }

    /// A limit on file size stands in for a full disk, as in the recording fixture.
    static var unlimited = rlimit()
    static func limit(_ bytes: Int?) {
        var value = unlimited
        if let bytes { value.rlim_cur = rlim_t(bytes) }
        precondition(setrlimit(RLIMIT_FSIZE, &value) == 0)
    }

    // The two delegate calls SessionStore passes to the recorder, and the
    // two WatchLink passes to the inbox.

    /// The system has carried the file across. The iPhone app has not been given it yet.
    static func carried(_ transfer: WCSessionFileTransfer) {
        WCSession.default.outstandingFileTransfers.removeAll { $0 === transfer }
        precondition(recorder.finished(transfer, error: nil))
        settle()
    }

    static func phoneReceives(_ transfer: WCSessionFileTransfer) {
        let arrived = root.appendingPathComponent("arrived-" + UUID().uuidString)
        try? transfer.carried.write(to: arrived)
        precondition(MotionRecordingInbox.receive(WCSessionFile(fileURL: arrived, metadata: transfer.file.metadata)))
        // The system removes a received file the app did not move.
        try? FileManager.default.removeItem(at: arrived)
    }

    /// Takes the waiting messages of one kind out of the link.
    static func waiting(_ key: String) -> [[String: Any]] {
        let found = WCSession.default.messages.filter { $0[key] != nil }
        WCSession.default.messages.removeAll { $0[key] != nil }
        return found
    }

    static func phoneHandlesDeleteRequests() {
        for request in waiting("motionRecordingsDelete") { precondition(MotionRecordingInbox.handle(request)) }
    }

    static func watchTakesReceipts() {
        for receipt in waiting("motionRecordingStored") { precondition(recorder.stored(receipt)) }
        settle()
    }

    static func reset() {
        precondition(journal.active == nil && names(watch).isEmpty, "\(names(watch))")
        try? FileManager.default.removeItem(at: phone)
        WCSession.default.files.removeAll()
        WCSession.default.outstandingFileTransfers.removeAll()
        WCSession.default.messages.removeAll()
    }

    // MARK: - A workout, start to end

    static func records() throws {
        precondition(!recorder.status.recording && CMMotionManager.made.count == 1 && CMMotionManager.made[0].handler == nil)
        begin(free: true)
        precondition(recorder.status.recording && !recorder.status.stopped && recorder.status.count == 1 && recorder.status.problem == nil)
        precondition(CMMotionManager.made[0].deviceMotionUpdateInterval == 0.02)
        feed(120)
        recorder.stamp("rest_start", ["seconds": 60, "next": nil])
        // Another change to the journal while the workout is still Free lifting.
        journal.active?.free?.revision += 1
        let open = names(watch), id = journal.active?.id ?? ""
        precondition(open.count == 1 && MotionRecordingStore(directory: watch, capBytes: 1).destination(named: open[0]) != nil, "\(open)")
        precondition(open[0].hasSuffix("-" + id.filter { $0.isLetter || $0.isNumber }.prefix(8) + ".otmr"))
        // While the workout is open its recording is not sent, and no
        // receipt can remove it.
        recorder.export()
        precondition(recorder.stored(["motionRecordingStored": open[0], "bytes": bytes(watch.appendingPathComponent(open[0]))]))
        settle()
        precondition(WCSession.default.files.isEmpty && names(watch) == open)
        finish()
        precondition(!recorder.status.recording && !recorder.status.stopped && CMMotionManager.made[0].handler == nil)

        let recording = try MotionRecording(contentsOf: watch.appendingPathComponent(open[0]))
        precondition(recording.complete && recording.samples.count == 120 && recording.samples.last?.time == clock)
        precondition(recording.events.map(\.type) == ["recording_start", "free_lifting", "rest_start", "recording_end"], "\(recording.events.map(\.type))")
        let header = recording.events[0]
        // The workout became Free lifting after the header was written.
        precondition(!header.flag("free") && header.text("title") == "Free lifting" && header.text("workout") == id && !id.isEmpty)
        precondition(header.number("rate") == 50 && header.text("watch") == "Fixture 0" && header.fields["s"] == nil, "no sample had arrived")
        // A label carries the newest sample's time, and a detail with no value is left out.
        precondition(abs((recording.events[2].number("s") ?? 0) - clock) < 1e-6 && recording.events[2].fields["next"] == nil)
        precondition(recording.events[2].whole("seconds") == 60 && recording.events[3].whole("samples") == 120)

        // The finished recording is handed to the iPhone, and stays on the
        // Watch until the iPhone answers that it has all of it.
        precondition(WCSession.default.files.count == 1 && recorder.status.sending == 1)
        let transfer = WCSession.default.files[0]
        let size = bytes(watch.appendingPathComponent(open[0]))
        precondition(transfer.file.metadata?["motionRecording"] as? String == open[0] && transfer.file.metadata?["bytes"] as? Int == size)
        carried(transfer)
        precondition(names(watch) == open && recorder.status.sending == 0 && recorder.status.count == 1)
        precondition(!recorder.stored(["event": "something else"]))
        precondition(recorder.stored(["motionRecordingStored": open[0], "bytes": size - 1]))
        settle()
        precondition(names(watch) == open, "the iPhone stored less than the Watch holds")
        phoneReceives(transfer)
        precondition(names(phone) == open && bytes(phone.appendingPathComponent(open[0])) == size)
        watchTakesReceipts()
        precondition(names(watch).isEmpty && recorder.status.count == 0)
        reset()

        // A workout that never produced a sample leaves nothing to keep or send.
        begin()
        precondition(names(watch).count == 1 && recorder.status.recording)
        finish()
        precondition(names(watch).isEmpty && WCSession.default.files.isEmpty && recorder.status.count == 0)
        reset()
    }

    // MARK: - Writes that fail

    static func stopsWhenAWriteFails() throws {
        // A label is cut short. The recording stops there, and the row says so.
        begin()
        feed(100)
        let name = names(watch)[0], url = watch.appendingPathComponent(name)
        let whole = bytes(url)
        limit(whole + 20)
        recorder.stamp("rest_start", ["seconds": 90, "next": String(repeating: "x", count: 200)])
        settle()
        limit(nil)
        precondition(bytes(url) == whole + 20, "half a label is in the file")
        precondition(!recorder.status.recording && recorder.status.stopped && recorder.status.problem?.hasPrefix("Recording stopped") == true,
                     "\(recorder.status)")
        feed(100)
        recorder.stamp("log_set")
        settle()
        precondition(bytes(url) == whole + 20, "nothing goes in behind the half label")
        finish()
        precondition(!recorder.status.stopped && !recorder.status.recording)
        // What was written before it is still sent.
        precondition(WCSession.default.files.map { $0.file.metadata?["motionRecording"] as? String } == [name])
        let kept = try MotionRecording(contentsOf: url)
        precondition(!kept.complete && kept.samples.count == 100 && kept.events.map(\.type) == ["recording_start"])
        carried(WCSession.default.files[0])
        phoneReceives(WCSession.default.files[0])
        watchTakesReceipts()
        reset()

        // The first second of samples is cut short. A recording with no
        // samples has nothing to replay, so none is kept or sent.
        begin()
        precondition(recorder.status.recording && recorder.status.problem == nil, "a recording that starts cleanly clears the last problem")
        let header = bytes(watch.appendingPathComponent(names(watch)[0]))
        limit(header + 20)
        feed(50)
        limit(nil)
        precondition(names(watch).isEmpty && recorder.status.stopped && recorder.status.count == 0)
        feed(50)
        finish()
        precondition(names(watch).isEmpty && WCSession.default.files.isEmpty)
        reset()

        // The header itself does not fit: the recording never starts.
        limit(MotionRecordingFormat.signature.count + 20)
        begin()
        limit(nil)
        precondition(names(watch).isEmpty && !recorder.status.recording && recorder.status.stopped, "\(recorder.status)")
        precondition(recorder.status.problem?.hasPrefix("Couldn't start a recording") == true)
        feed(50)
        finish()
        precondition(names(watch).isEmpty && WCSession.default.files.isEmpty && !recorder.status.stopped)
        reset()
    }

    // MARK: - Motion & Fitness

    static func staysOffWithoutMotionAccess() throws {
        // Off when the workout opens: nothing is recorded, the sensors stay
        // off, and the row says why.
        MotionAccess.current = .off
        begin()
        precondition(names(watch).isEmpty && !recorder.status.recording && recorder.status.stopped, "\(recorder.status)")
        precondition(recorder.status.problem == MotionAccess.offText && CMMotionManager.made[0].handler == nil)
        finish()
        precondition(names(watch).isEmpty && WCSession.default.files.isEmpty && !recorder.status.stopped)
        reset()

        // Turned off during a recording: the next change of readers stops the sensors.
        MotionAccess.current = .allowed
        begin()
        precondition(recorder.status.recording && recorder.status.problem == nil && CMMotionManager.made[0].handler != nil)
        MotionAccess.current = .off
        let feed = MotionRecorderFeed("fixture")
        feed.startDeviceMotionUpdates(to: OperationQueue()) { _, _ in }
        feed.stopDeviceMotionUpdates()
        settle()
        precondition(CMMotionManager.made[0].handler == nil, "the sensors stopped")
        finish()
        reset()

        // Before the athlete has answered it records: only a no stops it.
        MotionAccess.current = .notAsked
        begin()
        precondition(names(watch).count == 1 && recorder.status.recording && CMMotionManager.made[0].handler != nil)
        finish()
        reset()
        MotionAccess.current = .allowed
    }

    // MARK: - Delete recordings

    /// One finished recording whose transfer the system has already carried
    /// across, one workout still open, and then Delete recordings on the
    /// Watch. Returns the finished recording's transfer and the two names.
    static func deleteWithOneOnItsWayAndOneOpen() -> (sent: WCSessionFileTransfer, finished: String, open: String) {
        begin()
        feed(50)
        finish()
        let finished = names(watch)[0]
        let sent = WCSession.default.files[0]
        carried(sent)
        begin()
        feed(50)
        guard let open = names(watch).first(where: { $0 != finished }) else { preconditionFailure("the open workout's recording") }
        // The request names the second it was made in, and both recordings began before it.
        Thread.sleep(forTimeInterval: 1.1)
        recorder.deleteAll()
        settle()
        precondition(names(watch) == [open] && recorder.status.recording, "the open workout's recording stays")
        let requests = WCSession.default.messages.filter { $0["motionRecordingsDelete"] != nil }
        precondition(requests.count == 1 && requests[0]["motionRecordingsKeep"] as? String == open, "\(requests)")
        precondition((requests[0]["motionRecordingsDelete"] as? String).map { finished < $0 && open < $0 } == true)
        return (sent, finished, open)
    }

    static func deletes() throws {
        // The iPhone app hears the request first. The finished recording,
        // already deleted on the Watch, reaches it afterwards and is not kept.
        var state = deleteWithOneOnItsWayAndOneOpen()
        phoneHandlesDeleteRequests()
        phoneReceives(state.sent)
        precondition(names(phone).isEmpty && waiting("motionRecordingStored").isEmpty, "\(names(phone))")
        // The open workout ends and its recording follows. It is kept.
        feed(50)
        finish()
        var last = WCSession.default.files[1]
        precondition(last.file.metadata?["motionRecording"] as? String == state.open)
        carried(last)
        phoneReceives(last)
        precondition(names(phone) == [state.open])
        watchTakesReceipts()
        precondition(names(watch).isEmpty)
        // A second request, made with no workout open, takes it too.
        Thread.sleep(forTimeInterval: 1.1)
        recorder.deleteAll()
        settle()
        precondition(WCSession.default.messages.count == 1 && WCSession.default.messages[0]["motionRecordingsKeep"] == nil)
        phoneHandlesDeleteRequests()
        precondition(names(phone).isEmpty)
        reset()

        // The other order: both files reach the iPhone app before the request.
        state = deleteWithOneOnItsWayAndOneOpen()
        phoneReceives(state.sent)
        precondition(names(phone) == [state.finished])
        feed(50)
        finish()
        last = WCSession.default.files[1]
        carried(last)
        phoneReceives(last)
        watchTakesReceipts()
        // The two may have begun in the same second, so either name can sort first.
        precondition(names(watch).isEmpty && names(phone) == [state.finished, state.open].sorted(), "the Watch gave up its copy on the iPhone's receipt")
        phoneHandlesDeleteRequests()
        precondition(names(phone) == [state.open], "\(names(phone))")
        reset()

        // A transfer still outstanding when Delete recordings is tapped is cancelled.
        begin()
        feed(50)
        finish()
        precondition(recorder.status.sending == 1)
        recorder.deleteAll()
        settle()
        precondition(WCSession.default.files[0].cancelled && recorder.status.sending == 0 && names(watch).isEmpty)
        reset()
    }

    static func main() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("motion-recorder-tests-" + UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // Each end keeps its recordings in the Application Support folder of
        // its own app. Here each is given a home of its own, before it looks.
        setenv("CFFIXED_USER_HOME", root.appendingPathComponent("watch").path, 1)
        precondition(MotionRecordingStore.local(capBytes: 1).directory.path == watch.path, "never the real home folder")
        precondition(!recorder.status.recording)
        setenv("CFFIXED_USER_HOME", root.appendingPathComponent("phone").path, 1)
        precondition(phone.path == root.appendingPathComponent("phone/Library/Application Support/MotionRecordings").path, phone.path)
        unsetenv("CFFIXED_USER_HOME")
        signal(SIGXFSZ, SIG_IGN)
        precondition(getrlimit(RLIMIT_FSIZE, &unlimited) == 0)

        try records()
        precondition(FileManager.default.fileExists(atPath: watch.path), "the recorder wrote where this fixture looks")
        try stopsWhenAWriteFails()
        try staysOffWithoutMotionAccess()
        try deletes()
        print("Motion recorder workout recording, hand-over and receipt, failed writes, Motion & Fitness off, status and delete request fixtures passed")
    }
}
