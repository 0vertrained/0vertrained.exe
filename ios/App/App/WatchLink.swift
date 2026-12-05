import Foundation
import WatchConnectivity

/// The phone's end of the watch connection.
///
/// It starts at launch, before the page loads, so sets logged on the watch
/// are kept even when they arrive with the app in the background. They wait
/// in backup-excluded storage until the page has written them into the log and confirms
/// them (src/watch/useWatchBridge.js). The week's plans go the other way as
/// the application context, which holds only the latest copy, compressed so
/// a full week fits.
final class WatchLink: NSObject {
    static let shared = WatchLink()
    static let inboxChanged = Notification.Name("ovt.watchInboxChanged")

    static let freeQueueChanged = Notification.Name("ovt.freeLiftQueueChanged")
    private let freeQueuePrefix = "ovt.freeLiftQueue.v1."
    private let planOwnerKey = "ovt.watch.latestPlanOwner"

    private let privateStorage = PrivateWorkoutStorage.local
    private let journalKey = "ovt.watch.inbox.v2"
    private let queue = DispatchQueue(label: "ovt.watch.link")
    /// The newest week of plans, until the watch can take it.
    private var unsentPlan: String?

    func activate() {
        guard WCSession.isSupported() else { return }
        queue.async {
            self.privateStorage.migrateData(in: .standard) { key in
                key.hasPrefix(self.journalKey + ".athlete.") || key.hasPrefix(self.freeQueuePrefix)
            }
            _ = self.readInbox(owner: nil)
        }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func sendPlan(_ json: String) {
        queue.async {
            if self.wasErased(WatchInbox.owner(json)) { return }
            UserDefaults.standard.set(WatchInbox.owner(json), forKey: self.planOwnerKey)
            self.unsentPlan = json
            self.flushPlan()
        }
    }

    /// The events waiting, oldest first, each as the JSON the watch sent.
    func pendingPayload(owner: String?) -> [String: Any] {
        queue.sync {
            let accounts = partitions(for: owner)
            return ["events": accounts.flatMap { readInbox(owner: $0)?.events ?? [] }, "acceptLegacy": accounts.contains(nil)]
        }
    }

    // Old watch apps omitted the athlete ID. Keep those events with the first
    // account that claims this pairing, including across iPhone relaunches.
    private func partitions(for owner: String?) -> [String?] {
        let key = journalKey + ".legacyOwner"
        guard let owner else { return UserDefaults.standard.string(forKey: key) == nil ? [nil] : [] }
        if UserDefaults.standard.string(forKey: key) == nil { UserDefaults.standard.set(owner, forKey: key) }
        return UserDefaults.standard.string(forKey: key) == owner ? [nil, owner] : [owner]
    }

    func acknowledge(ids: Set<String>, owner: String?) {
        queue.sync {
            for partition in partitions(for: owner) {
                guard var inbox = readInbox(owner: partition) else { continue }
                let accepted = Set(inbox.events.compactMap(WatchInbox.id)).intersection(ids)
                guard !accepted.isEmpty else { continue }
                inbox.confirm(accepted)
                guard writeInbox(inbox, owner: partition) else { continue }
                sendReceipts(Array(accepted), owner: partition)
            }
        }
    }

    // Keep a small deletion marker so a delayed workout from an offline Watch
    // cannot recreate the inbox. The same marker follows it to the Watch.
    private let erasedKey = "ovt.watch.erasedAthletes"
    private let pendingEraseKey = "ovt.watch.eraseToSend"
    func eraseAccount(_ owner: String) {
        queue.sync {
            let defaults = UserDefaults.standard
            var erased = Set(defaults.stringArray(forKey: erasedKey) ?? [])
            erased.insert(owner)
            defaults.set(Array(erased), forKey: erasedKey)
            var pending = Set(defaults.stringArray(forKey: pendingEraseKey) ?? [])
            pending.insert(owner)
            defaults.set(Array(pending), forKey: pendingEraseKey)
            try? privateStorage.remove(freeQueuePrefix + owner, from: defaults)
            if defaults.string(forKey: planOwnerKey) == owner { defaults.removeObject(forKey: planOwnerKey) }
            try? privateStorage.remove(inboxKey(owner), from: defaults)
            if defaults.string(forKey: journalKey + ".legacyOwner") == owner {
                try? privateStorage.remove(inboxKey(nil), from: defaults)
                defaults.removeObject(forKey: "ovt.watch.inbox")
            }
            if let plan = unsentPlan, WatchInbox.owner(plan) == owner { unsentPlan = nil }
            flushErases()
        }
    }

    private func wasErased(_ owner: String?) -> Bool {
        guard let target = owner ?? UserDefaults.standard.string(forKey: journalKey + ".legacyOwner") else { return false }
        return UserDefaults.standard.stringArray(forKey: erasedKey)?.contains(target) == true
    }

    private func flushErases() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isPaired,
              WCSession.default.isWatchAppInstalled else { return }
        for owner in UserDefaults.standard.stringArray(forKey: pendingEraseKey) ?? [] {
            if !WCSession.default.outstandingUserInfoTransfers.contains(where: { $0.userInfo["eraseOwner"] as? String == owner }) {
                WCSession.default.transferUserInfo(["eraseOwner": owner])
            }
        }
    }

    func status() -> [String: Any] {
        guard WCSession.isSupported() else {
            return ["supported": false, "paired": false, "installed": false, "reachable": false]
        }
        let session = WCSession.default
        let active = session.activationState == .activated
        return [
            "supported": true,
            "paired": active && session.isPaired,
            "installed": active && session.isWatchAppInstalled,
            "reachable": active && session.isReachable
        ]
    }

    private func freeQueue(_ owner: String) throws -> PhoneFreeLiftQueue {
        guard let data = try privateStorage.read(freeQueuePrefix + owner, migrating: .standard) else { return PhoneFreeLiftQueue() }
        return try JSONDecoder().decode(PhoneFreeLiftQueue.self, from: data)
    }

    private func saveQueue(_ state: PhoneFreeLiftQueue, owner: String) throws {
        let data = try JSONEncoder().encode(state)
        try privateStorage.write(data, for: freeQueuePrefix + owner, replacing: .standard)
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.freeQueueChanged, object: nil) }
    }

    func queuePayload(owner: String, add templateID: String? = nil, remove id: UUID? = nil) throws -> [String: Any] {
        try queue.sync {
            guard !wasErased(owner) else { throw CocoaError(.userCancelled) }
            var state = try freeQueue(owner)
            let old = state
            if let templateID {
                // Earlier native builds did not remember the last plan owner.
                // An explicitly queued workout from the trusted local profile
                // can reach its already-paired Watch on the first offline open.
                if UserDefaults.standard.string(forKey: planOwnerKey) == nil {
                    UserDefaults.standard.set(owner, forKey: planOwnerKey)
                }
                state.enqueue(templateID)
                guard state.items.contains(where: { $0.templateID == templateID }) else { throw CocoaError(.fileWriteOutOfSpace) }
            }
            if let id { state.remove(id) }
            if state != old { try saveQueue(state, owner: owner) }
            if state != old || !state.items.isEmpty { flushQueue(owner: owner) }
            return ["revision": state.revision, "items": state.items.map { item in
                ["id": item.id.uuidString, "templateID": item.templateID, "ready": state.ready.contains(item.id)] as [String: Any]
            }]
        }
    }

    private func acceptQueueReceipt(_ data: Data) {
        guard let receipt = try? JSONDecoder().decode(FreeLiftQueueReceipt.self, from: data),
              !wasErased(receipt.owner) else { return }
        guard var state = try? freeQueue(receipt.owner) else { return }
        let old = state
        state.receive(receipt, owner: receipt.owner)
        if state != old, (try? saveQueue(state, owner: receipt.owner)) != nil {
            flushQueue(owner: receipt.owner)
        }
    }

    private func queueData(owner: String?) -> Data? {
        guard let owner, !wasErased(owner) else { return nil }
        guard let state = try? freeQueue(owner), state.revision > 0 else { return nil }
        return try? JSONEncoder().encode(state.packet(owner: owner))
    }

    private func flushQueue(owner: String?) {
        let wc = WCSession.default
        guard let owner, owner == UserDefaults.standard.string(forKey: planOwnerKey),
              wc.activationState == .activated, wc.isPaired, wc.isWatchAppInstalled, let data = queueData(owner: owner) else { return }
        var context = wc.applicationContext
        context["freeLiftQueue"] = data
        try? wc.updateApplicationContext(context)
        if wc.isReachable {
            wc.sendMessage(["freeLiftQueue": data], replyHandler: { reply in
                if let ack = reply["freeLiftQueueReceipt"] as? Data { self.queue.async { self.acceptQueueReceipt(ack) } }
            }, errorHandler: { _ in /* The latest application context still delivers offline. */ })
        }
    }

    private func invalidateReadyQueues(all: Bool) {
        for key in privateStorage.keys(withPrefix: freeQueuePrefix, including: .standard) {
            let owner = String(key.dropFirst(freeQueuePrefix.count))
            guard var state = try? freeQueue(owner), !state.items.isEmpty, all || !state.ready.isEmpty else { continue }
            state.changeWatch()
            try? saveQueue(state, owner: owner)
        }
    }

    private func resumeTransfers() {
        let wc = WCSession.default
        guard wc.activationState == .activated else { return }
        if !wc.isPaired || !wc.isWatchAppInstalled { invalidateReadyQueues(all: false) }
        flushErases()
        flushPlan()
        flushQueue(owner: UserDefaults.standard.string(forKey: planOwnerKey))
    }

    private func flushPlan() {
        guard let json = unsentPlan, WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        guard let week = Self.pack(json) else {
            unsentPlan = nil
            return
        }
        // Weeks still waiting to transfer are older than this one. Cancel them
        // once it is on its way, so they stop queueing behind it.
        let stale = session.outstandingFileTransfers.filter { $0.file.metadata?["week"] as? Bool == true }
        do {
            var context: [String: Any] = ["journalVersion": 1]
            context["freeLiftQueue"] = queueData(owner: WatchInbox.owner(json))
            if week.count > 50_000 {
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("week-" + UUID().uuidString)
                try week.write(to: url, options: .atomic)
                session.transferFile(url, metadata: ["week": true])
            } else {
                context["week"] = week
            }
            try session.updateApplicationContext(context)
            unsentPlan = nil
            for transfer in stale {
                transfer.cancel()
                try? FileManager.default.removeItem(at: transfer.file.fileURL)
            }
        } catch {
            // Kept, and tried again when the watch's state changes or the
            // next plan comes.
        }
    }

    private func inboxKey(_ owner: String?) -> String { owner.map { journalKey + ".athlete." + $0 } ?? journalKey }

    private func readInbox(owner: String?) -> WatchInbox? {
        let key = inboxKey(owner)
        do {
            if let saved = try privateStorage.read(key, migrating: .standard) {
                return try JSONDecoder().decode(WatchInbox.self, from: saved)
            }
        } catch { return nil } // Leave an unreadable inbox untouched for redelivery.
        guard owner == nil, let legacy = UserDefaults.standard.stringArray(forKey: "ovt.watch.inbox") else { return WatchInbox() }
        let inbox = WatchInbox(events: legacy)
        _ = writeInbox(inbox, owner: nil)
        return inbox
    }

    private func writeInbox(_ inbox: WatchInbox, owner: String?) -> Bool {
        do {
            let data = try JSONEncoder().encode(inbox)
            try privateStorage.write(data, for: inboxKey(owner), replacing: .standard)
            if owner == nil { UserDefaults.standard.removeObject(forKey: "ovt.watch.inbox") }
            return true
        } catch { return false }
    }

    private func sendReceipts(_ ids: [String], owner: String?) {
        guard !ids.isEmpty, WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        var message: [String: Any] = ["receipts": ids]
        message["owner"] = owner
        WCSession.default.transferUserInfo(message)
    }

    /// The week's JSON, zlib-compressed: the watch unpacks it the same way.
    private static func pack(_ json: String) -> Data? {
        guard let compressed = try? (Data(json.utf8) as NSData).compressed(using: .zlib) else { return nil }
        return compressed as Data
    }


}

extension WatchLink: WCSessionDelegate {
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        queue.async { self.resumeTransfers() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        // New request IDs keep receipts from the previous Watch from marking
        // a workout ready on the new device before it has received a copy.
        queue.async {
            self.invalidateReadyQueues(all: true)
            WCSession.default.activate()
        }
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        queue.async { self.resumeTransfers() }
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        #if MOTION_RECORDER && DEBUG
        if MotionRecordingInbox.handle(userInfo) { return }
        #endif
        if let data = userInfo["freeLiftQueueReceipt"] as? Data {
            queue.async { self.acceptQueueReceipt(data) }
            return
        }
        if let owner = userInfo["erasedOwner"] as? String {
            queue.async {
                let pending = UserDefaults.standard.stringArray(forKey: self.pendingEraseKey) ?? []
                UserDefaults.standard.set(pending.filter { $0 != owner }, forKey: self.pendingEraseKey)
            }
        }
        let events = userInfo["events"] as? [String] ?? (userInfo["event"] as? String).map { [$0] } ?? []
        receiveBatch(events)
    }

    func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
    }

    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        #if MOTION_RECORDER && DEBUG
        if MotionRecordingInbox.receive(file) { return }
        #endif
        guard file.metadata?["batchID"] != nil, let data = try? Data(contentsOf: file.fileURL),
              let events = try? JSONDecoder().decode([String].self, from: data) else { return }
        receiveBatch(events)
    }

    private func receiveBatch(_ events: [String]) {
        guard !events.isEmpty else { return }
        queue.async {
            for (owner, batch) in Dictionary(grouping: events, by: WatchInbox.owner) {
                if self.wasErased(owner) { continue }
                guard var inbox = self.readInbox(owner: owner) else { continue }
                let alreadySaved = inbox.receive(batch)
                guard self.writeInbox(inbox, owner: owner) else { continue }
                self.sendReceipts(alreadySaved, owner: owner)
            }
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: WatchLink.inboxChanged, object: nil)
            }
        }
    }
}
