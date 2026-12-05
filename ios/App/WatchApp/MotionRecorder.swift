#if MOTION_RECORDER && DEBUG
import Combine
import CoreMotion
import Foundation
import SwiftUI
import WatchConnectivity
import WatchKit

/// Personal build only (docs/personal-motion-recorder.md). Records the wrist
/// motion of each whole lifting workout, with the athlete's own taps as
/// labels, so the rep detectors can be measured on real sets.
///
/// Core Motion wants one CMMotionManager per app, and in this build this is
/// it. It runs at 50 Hz for as long as a lifting workout is open or a reader
/// is listening. The rep counter and the free-lifting listener take their
/// samples from it through MotionRecorderFeed, thinned to the 25 Hz they are
/// tuned for. No reader hands over to another, so there is never a second
/// manager running. After a Core Motion error it asks again five seconds
/// later, and that stretch of the workout has no samples.
final class MotionRecorder: ObservableObject {
    static let shared = MotionRecorder()
    /// About 33 hours of samples: some 27 workouts of 75 minutes.
    static let capBytes = 256 << 20

    struct Status: Equatable {
        var recording = false
        /// A workout is open and nothing is being written for it: its
        /// recording could not start, or a failed write stopped it.
        var stopped = false
        var count = 0
        var bytes = 0
        var sending = 0
        var problem: String?
    }
    @Published private(set) var status = Status()

    // Main thread: what is wanted, and which sensors are on.
    private let manager = CMMotionManager()
    private let activityManager = CMMotionActivityManager()
    private var workoutID: String?
    private var freeLifting = false
    private var exercise: ExerciseKey?
    private var motionFeeds = 0
    private var activityFeeds = 0
    private var motionOn = false
    private var activityOn = false

    // The serial queue: the open file, the second of samples waiting for it,
    // and the readers taking samples. Core Motion delivers onto it, so a
    // slow write makes samples wait their turn. It never drops them.
    private let queue = DispatchQueue(label: "0vertrained.motion-recorder", qos: .userInitiated)
    private let delivery = OperationQueue()
    private let store = MotionRecordingStore.local(capBytes: MotionRecorder.capBytes)
    private var writer: MotionRecordingWriter?
    /// The recording being written, until its workout ends, even if writing
    /// had to stop early.
    private var file: URL?
    private var waiting: [MotionRecordingSample] = []
    private var batches = 0
    private var lastSample: Double?
    private var lastActivity: CMMotionActivity?
    private var narrowed = 0
    private var motionReaders: [MotionRecorderReader] = []
    private var activityReaders: [MotionRecorderActivityReader] = []

    private init() {
        delivery.name = "0vertrained.motion-recorder.delivery"
        delivery.maxConcurrentOperationCount = 1
        delivery.underlyingQueue = queue
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    private func report(_ problem: String?) {
        DispatchQueue.main.async { self.status.problem = problem }
    }

    // MARK: - The workout

    /// The store calls this each time its journal changes. An open lifting
    /// workout, planned or free, has one recording, from the moment the
    /// journal opens it to the moment it closes. Each move to another
    /// exercise is stamped from here too, whichever screen caused it.
    func follow(_ session: LiftJournal.Session?) {
        onMain {
            if session?.id != self.workoutID {
                if self.workoutID != nil { self.end() }
                self.exercise = nil
                if let session { self.begin(session) }
            }
            // The store opens a workout and only then makes it Free lifting,
            // which is after the header was written.
            if session?.free != nil, !self.freeLifting {
                self.freeLifting = true
                self.stamp("free_lifting")
            }
            guard let session, session.exercise != self.exercise else { return }
            self.exercise = session.exercise
            if let key = session.exercise {
                self.stamp("exercise_open", ["session": key.session, "exercise": key.name,
                                             "lift": session.plan.exercise(key)?.display ?? key.name])
            }
        }
    }

    private func begin(_ session: LiftJournal.Session) {
        workoutID = session.id
        freeLifting = session.free != nil
        // With Motion & Fitness off for the app no wrist motion is read, and
        // that includes this recorder: the workout gets no recording.
        guard recordingAllowed else {
            report(MotionAccess.offText)
            refreshStatus()
            return
        }
        let url = store.directory.appendingPathComponent(MotionRecordingStore.name(start: Date(), workoutID: session.id))
        var header = fields("recording_start")
        header.merge(battery()) { $1 }
        header["v"] = 1
        header["rate"] = MotionRecordingFormat.sampleRate
        header["workout"] = session.id
        header["free"] = session.free != nil
        header["title"] = session.plan.title
        header["date"] = session.plan.date
        header["workoutStarted"] = session.startedAt.timeIntervalSince1970
        header["watch"] = WKInterfaceDevice.current().model + " " + WKInterfaceDevice.current().systemVersion
        queue.async {
            do {
                try self.store.prepare()
                self.store.prune()
                let writer = try MotionRecordingWriter(url: url)
                do {
                    try self.store.exclude(url)
                    try writer.append(event: header)
                } catch {
                    // Nothing is kept that could not be kept out of backups.
                    writer.close()
                    try? FileManager.default.removeItem(at: url)
                    throw error
                }
                self.writer = writer
                self.file = url
                self.waiting.removeAll()
                self.batches = 0
                self.narrowed = 0
                self.lastSample = nil
                self.report(nil)
            } catch {
                self.report("Couldn't start a recording: \(error.localizedDescription)")
            }
        }
        switchSensors()
        refreshStatus()
    }

    private func end() {
        workoutID = nil
        var footer = fields("recording_end")
        footer.merge(battery()) { $1 }
        queue.async {
            var finished = self.file
            self.file = nil
            if let writer = self.writer {
                self.flush()
                footer["samples"] = writer.samples
                // How many stored values a 32-bit float could not hold exactly.
                footer["narrowed"] = self.narrowed
                self.write(footer)
                writer.close()
                self.writer = nil
                // A workout that never produced a sample has nothing to replay.
                if writer.samples == 0 {
                    try? FileManager.default.removeItem(at: writer.url)
                    finished = nil
                }
            }
            DispatchQueue.main.async {
                if let finished { self.export(finished) } else { self.refreshStatus() }
            }
        }
        switchSensors()
    }

    private func battery() -> [String: Any] {
        let device = WKInterfaceDevice.current()
        let monitoring = device.isBatteryMonitoringEnabled
        device.isBatteryMonitoringEnabled = true
        defer { device.isBatteryMonitoringEnabled = monitoring }
        return ["battery": Double(device.batteryLevel),
                "charging": device.batteryState == .charging || device.batteryState == .full]
    }

    // MARK: - Labels

    /// Core Motion stamps a sample with the seconds since the Watch booted,
    /// which is what systemUptime counts, so a tap lands on the samples'
    /// clock. The wall time goes in too, to turn either into a date.
    private func fields(_ type: String) -> [String: Any] {
        ["type": type, "t": ProcessInfo.processInfo.systemUptime, "wall": Date().timeIntervalSince1970]
    }

    /// Adds a tap or a change of state to the recording. Outside a recording
    /// it does nothing. A detail with no value is left out.
    func stamp(_ type: String, _ details: [String: Any?] = [:]) {
        var event = fields(type)
        event.merge(details.compactMapValues { $0 }) { stamped, _ in stamped }
        queue.async { self.write(event) }
    }

    /// A planned lift's set, undo or other edit, as the iPhone will receive it.
    func stamp<Event: Encodable>(sent event: Event) {
        guard let data = try? JSONEncoder().encode(event),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        let kind = object["type"] as? String
        let details: [String: Any?] = ["event": object, "target": object["targetID"]]
        stamp(kind == "set" ? "log_set" : kind == "undo" ? "undo" : "edit", details)
    }

    /// The rep counter's Start, with the calibration its detector was built
    /// from, so the bench can build the same detector.
    func stampRepStart(_ exercise: RepMotionExercise, calibration: RepCalibrationProfile) {
        let profile = (try? JSONEncoder().encode(calibration)).flatMap { try? JSONSerialization.jsonObject(with: $0) }
        stamp("rep_start", ["exercise": exercise.rawValue, "profile": profile,
                            "setting": calibration.exercise == exercise ? calibration.setting() : 0])
    }

    private func write(_ event: [String: Any]) {
        guard let writer else { return }
        var event = event
        // The newest sample's own timestamp, so the bench can check that the
        // two clocks agree.
        event["s"] = lastSample
        do { try writer.append(event: event) } catch {
            // A label the file refused is lost and the recording goes on. A
            // write that failed stops it, as it does for samples.
            if writer.failed { stop(error) } else { report("Couldn't write a label: \(error.localizedDescription)") }
        }
    }

    /// Ends writing early. What the file already holds stays, and is sent
    /// when the workout ends.
    private func stop(_ error: Error) {
        waiting.removeAll()
        if let writer {
            writer.close()
            // A recording that never got a sample has nothing to replay.
            if writer.samples == 0 {
                try? FileManager.default.removeItem(at: writer.url)
                file = nil
            }
        }
        writer = nil
        report("Recording stopped: \(error.localizedDescription)")
        refreshStatus()
    }

    // MARK: - Samples

    /// Only the athlete's no stops a recording, as it stops the rep counter:
    /// nothing is recorded while Motion & Fitness is off for the app.
    private var recordingAllowed: Bool { MotionAccess.current.step(canAsk: false) != .stop }

    private func switchSensors() {
        // Checked on every switch, not only when the workout began.
        let recording = workoutID != nil && recordingAllowed
        if (recording || motionFeeds > 0) != motionOn {
            motionOn.toggle()
            if motionOn {
                manager.deviceMotionUpdateInterval = 1 / MotionRecordingFormat.sampleRate
                manager.startDeviceMotionUpdates(to: delivery) { [weak self] motion, error in self?.receive(motion, error) }
            } else {
                manager.stopDeviceMotionUpdates()
            }
        }
        // Walking between stations is recorded for the whole workout, so the
        // bench can replay the free-lifting listener with the same signal.
        if (recording || activityFeeds > 0) != activityOn {
            activityOn.toggle()
            if !activityOn {
                activityManager.stopActivityUpdates()
                queue.async { self.lastActivity = nil }
            } else if CMMotionActivityManager.isActivityAvailable() {
                activityManager.startActivityUpdates(to: delivery) { [weak self] activity in self?.receive(activity) }
            }
        }
    }

    private func receive(_ motion: CMDeviceMotion?, _ error: Error?) {
        guard let motion, error == nil else {
            for reader in motionReaders { reader.deliver(motion, error) }
            write(fields("motion_error"))
            DispatchQueue.main.async { self.restartMotion() }
            return
        }
        lastSample = motion.timestamp
        if writer != nil {
            waiting.append(sample(motion))
            if waiting.count >= Int(MotionRecordingFormat.sampleRate) { flush() }
        }
        for reader in motionReaders where reader.decimator.passes(motion.timestamp) { reader.deliver(motion, nil) }
    }

    /// Core Motion reported a failure and every reader has been told. Try
    /// again shortly if the samples are still wanted.
    private func restartMotion() {
        guard motionOn else { return }
        manager.stopDeviceMotionUpdates()
        motionOn = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { self.switchSensors() }
    }

    private func sample(_ motion: CMDeviceMotion) -> MotionRecordingSample {
        let g = motion.gravity, a = motion.userAcceleration, r = motion.rotationRate
        for value in [g.x, g.y, g.z, a.x, a.y, a.z, r.x, r.y, r.z] where Double(Float(value)) != value { narrowed += 1 }
        return MotionRecordingSample(time: motion.timestamp, gravity: SIMD3(Float(g.x), Float(g.y), Float(g.z)),
                                     acceleration: SIMD3(Float(a.x), Float(a.y), Float(a.z)),
                                     rotation: SIMD3(Float(r.x), Float(r.y), Float(r.z)))
    }

    private func flush() {
        guard let writer, !waiting.isEmpty else { return }
        do {
            try writer.append(samples: waiting)
            waiting.removeAll(keepingCapacity: true)
            batches += 1
            // Once a minute, make room. The oldest recordings go first, and a
            // recording that fills the cap by itself stops there.
            if batches % 60 == 0 {
                store.prune(keeping: writer.url)
                if writer.bytes > store.capBytes { throw CocoaError(.fileWriteOutOfSpace) }
            }
        } catch {
            stop(error)
        }
    }

    private func receive(_ activity: CMMotionActivity?) {
        for reader in activityReaders { reader.deliver(activity) }
        guard let activity else { return }
        lastActivity = activity
        var event = fields("activity")
        // The free-lifting listener's own rule for moving about, not lifting.
        event["locomotion"] = activity.confidence == .high &&
            (activity.walking || activity.running || activity.cycling || activity.automotive)
        event["confidence"] = activity.confidence.rawValue
        event["state"] = [("stationary", activity.stationary), ("walking", activity.walking), ("running", activity.running),
                          ("cycling", activity.cycling), ("automotive", activity.automotive), ("unknown", activity.unknown)]
            .filter(\.1).map(\.0).joined(separator: " ")
        write(event)
    }

    // MARK: - Readers

    var isDeviceMotionAvailable: Bool { manager.isDeviceMotionAvailable }

    fileprivate func join(_ reader: MotionRecorderReader) {
        onMain {
            self.motionFeeds += 1
            self.queue.async { self.motionReaders.append(reader) }
            self.switchSensors()
        }
    }

    fileprivate func leave(_ reader: MotionRecorderReader) {
        // Which samples reached the reader, so the bench replays exactly those.
        var event = fields("feed")
        event.merge(reader.close()) { $1 }
        onMain {
            self.motionFeeds -= 1
            self.queue.async {
                self.motionReaders.removeAll { $0 === reader }
                self.write(event)
            }
            self.switchSensors()
        }
    }

    fileprivate func join(_ reader: MotionRecorderActivityReader) {
        onMain {
            self.activityFeeds += 1
            self.queue.async {
                self.activityReaders.append(reader)
                // A manager of its own would tell a new listener what the
                // athlete is doing now. The updates may have started long ago.
                if let current = self.lastActivity { reader.deliver(current) }
            }
            self.switchSensors()
        }
    }

    fileprivate func leave(_ reader: MotionRecorderActivityReader) {
        reader.close()
        onMain {
            self.activityFeeds -= 1
            self.queue.async { self.activityReaders.removeAll { $0 === reader } }
            self.switchSensors()
        }
    }

    // MARK: - To the iPhone

    private func isRecording(_ transfer: WCSessionFileTransfer) -> Bool {
        transfer.file.metadata?["motionRecording"] != nil
    }

    /// Hands finished recordings to the iPhone app: the one a workout just
    /// closed, or with no argument every one not already on its way. A
    /// recording stays on the Watch until the iPhone answers that it has
    /// stored it. An iPhone app without the recorder never answers.
    func export(_ only: URL? = nil) {
        onMain {
            guard WCSession.isSupported(), WCSession.default.activationState == .activated else {
                self.refreshStatus()
                return
            }
            let session = WCSession.default
            let sending = Set(session.outstandingFileTransfers.compactMap { $0.file.metadata?["motionRecording"] as? String })
            self.queue.async {
                let open = self.file?.lastPathComponent
                let files = (only.map { [$0] } ?? self.store.recordings())
                    .filter { $0.lastPathComponent != open && !sending.contains($0.lastPathComponent) }
                    .map { (url: $0, bytes: self.store.bytes(of: $0)) }
                DispatchQueue.main.async {
                    for file in files where file.bytes > 0 {
                        session.transferFile(file.url, metadata: ["motionRecording": file.url.lastPathComponent, "bytes": file.bytes])
                    }
                    self.refreshStatus()
                }
            }
        }
    }

    /// True for a recording's transfer. The store deletes every other file
    /// it has sent; a recording must outlive its transfer.
    func finished(_ transfer: WCSessionFileTransfer, error: Error?) -> Bool {
        guard isRecording(transfer) else { return false }
        if let error { report("Couldn't send a recording: \(error.localizedDescription)") }
        refreshStatus()
        return true
    }

    /// The iPhone's receipt for a recording, the one thing that removes the
    /// Watch's copy. False when the message is about something else.
    func stored(_ userInfo: [String: Any]) -> Bool {
        guard let name = userInfo["motionRecordingStored"] as? String else { return false }
        let bytes = userInfo["bytes"] as? Int
        queue.async {
            guard name != self.file?.lastPathComponent,
                  let url = self.store.recordings().first(where: { $0.lastPathComponent == name }),
                  self.store.bytes(of: url) == bytes else { return }
            try? FileManager.default.removeItem(at: url)
            self.refreshStatus()
        }
        return true
    }

    /// Deletes every finished recording here and asks the iPhone app to
    /// delete the ones it holds from before now, and to keep none of them
    /// that reaches it later.
    func deleteAll() {
        onMain {
            let linked = WCSession.isSupported() && WCSession.default.activationState == .activated
            if linked {
                for transfer in WCSession.default.outstandingFileTransfers where self.isRecording(transfer) { transfer.cancel() }
            }
            // A request that arrives late must not take newer recordings.
            let before = MotionRecordingStore.name(start: Date(), workoutID: "")
            self.queue.async {
                // The open workout's recording began before now and is sent
                // when it ends. The request names it, so the iPhone keeps it.
                var request: [String: Any] = ["motionRecordingsDelete": before]
                request["motionRecordingsKeep"] = self.file?.lastPathComponent
                if linked { WCSession.default.transferUserInfo(request) }
                self.store.removeAll(keeping: self.file)
                self.refreshStatus()
            }
        }
    }

    func refreshStatus() {
        onMain {
            let open = self.workoutID != nil
            let linked = WCSession.isSupported() && WCSession.default.activationState == .activated
            let sending = linked ? WCSession.default.outstandingFileTransfers.filter(self.isRecording).count : 0
            self.queue.async {
                // An open workout is being recorded only while its file is being written.
                let writing = self.writer != nil
                let files = self.store.recordings()
                let bytes = files.reduce(0) { $0 + self.store.bytes(of: $1) }
                DispatchQueue.main.async {
                    self.status.recording = open && writing
                    self.status.stopped = open && !writing
                    self.status.count = files.count
                    self.status.bytes = bytes
                    self.status.sending = sending
                }
            }
        }
    }
}

/// One reader's place in the stream. The recorder's queue thins the samples
/// and the reader's own queue receives them, as it would from Core Motion.
fileprivate final class MotionRecorderReader {
    private let name: String
    private let interval: TimeInterval
    private let queue: OperationQueue
    private let handler: CMDeviceMotionHandler
    /// Touched on the recorder's queue only.
    var decimator: MotionRecordingDecimator
    private let lock = NSLock()
    private var open = true
    private var first: Double?
    private var last: Double?
    private var count = 0

    init(name: String, interval: TimeInterval, queue: OperationQueue, handler: @escaping CMDeviceMotionHandler) {
        self.name = name
        self.interval = interval
        self.queue = queue
        self.handler = handler
        decimator = MotionRecordingDecimator(interval: interval)
    }

    func deliver(_ motion: CMDeviceMotion?, _ error: Error?) {
        queue.addOperation { [self] in
            lock.lock()
            let wanted = open
            if wanted, let motion {
                first = first ?? motion.timestamp
                last = motion.timestamp
                count += 1
            }
            lock.unlock()
            if wanted { handler(motion, error) }
        }
    }

    func close() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        open = false
        var seen: [String: Any] = ["reader": name, "interval": interval, "count": count]
        seen["first"] = first
        seen["last"] = last
        return seen
    }
}

fileprivate final class MotionRecorderActivityReader {
    private let queue: OperationQueue
    private let handler: CMMotionActivityHandler
    private let lock = NSLock()
    private var open = true

    init(queue: OperationQueue, handler: @escaping CMMotionActivityHandler) {
        self.queue = queue
        self.handler = handler
    }

    func deliver(_ activity: CMMotionActivity?) {
        queue.addOperation { [self] in
            lock.lock()
            let wanted = open
            lock.unlock()
            if wanted { handler(activity) }
        }
    }

    func close() {
        lock.lock()
        open = false
        lock.unlock()
    }
}

/// Stands in for a reader's own CMMotionManager in this build. It answers
/// the same calls, so the reader's code is the public build's code, and it
/// passes on Core Motion's own sample objects.
final class MotionRecorderFeed {
    private let reader: String
    private var place: MotionRecorderReader?
    var deviceMotionUpdateInterval: TimeInterval = 1 / 25
    var isDeviceMotionAvailable: Bool { MotionRecorder.shared.isDeviceMotionAvailable }

    init(_ reader: String) { self.reader = reader }

    func startDeviceMotionUpdates(to queue: OperationQueue, withHandler handler: @escaping CMDeviceMotionHandler) {
        stopDeviceMotionUpdates()
        let place = MotionRecorderReader(name: reader, interval: deviceMotionUpdateInterval, queue: queue, handler: handler)
        self.place = place
        MotionRecorder.shared.join(place)
    }

    func stopDeviceMotionUpdates() {
        guard let place else { return }
        self.place = nil
        MotionRecorder.shared.leave(place)
    }
}

/// The same for the free-lifting listener's CMMotionActivityManager.
final class MotionRecorderActivityFeed {
    private var place: MotionRecorderActivityReader?

    func startActivityUpdates(to queue: OperationQueue, withHandler handler: @escaping CMMotionActivityHandler) {
        stopActivityUpdates()
        let place = MotionRecorderActivityReader(queue: queue, handler: handler)
        self.place = place
        MotionRecorder.shared.join(place)
    }

    func stopActivityUpdates() {
        guard let place else { return }
        self.place = nil
        MotionRecorder.shared.leave(place)
    }
}

/// The recorder's one row on the Watch's first screen: what is stored here,
/// and the ways to send it or delete it. It adds no labels.
struct MotionRecorderLink: View {
    @ObservedObject private var recorder = MotionRecorder.shared
    @State private var confirmingDelete = false

    var body: some View {
        NavigationLink {
            List {
                let status = recorder.status
                Text(status.recording ? "Recording this workout's wrist motion." :
                        status.stopped ? "Not recording this workout." : "Records wrist motion during lifting workouts.")
                Text("\(status.count) on this Watch · \(status.bytes / 1_000_000) MB" + (status.sending > 0 ? " · \(status.sending) sending" : ""))
                    .font(.footnote).foregroundStyle(Ledger.ink2)
                if let problem = status.problem { Text(problem).font(.footnote) }
                Button("Send to iPhone") { recorder.export() }
                Button("Delete recordings", role: .destructive) { confirmingDelete = true }
            }
            .navigationTitle("Motion recorder")
            .onAppear { recorder.refreshStatus() }
            .confirmationDialog("Delete motion recordings?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete from Watch and iPhone", role: .destructive) { recorder.deleteAll() }
                Button("Cancel", role: .cancel) {}
            }
        } label: {
            Label("Motion recorder", systemImage: "waveform.path")
        }
    }
}
#elseif MOTION_RECORDER
#error("MOTION_RECORDER is for the personal debug build only. Take it out of this build configuration.")
#endif
