#if MOTION_RECORDER && DEBUG
import Foundation
import WatchConnectivity

/// Personal build only (docs/personal-motion-recorder.md). Keeps the wrist
/// motion recordings the Watch hands over inside this app's own container,
/// where Xcode can copy them to the Mac. Nothing here sends them anywhere.
enum MotionRecordingInbox {
    /// Four times what the Watch holds, so a full Watch always fits.
    static let store = MotionRecordingStore.local(capBytes: 1 << 30)

    /// True when the file is a recording. The system removes a received file
    /// as soon as the delegate call returns, so it is moved before that.
    static func receive(_ file: WCSessionFile) -> Bool {
        guard let name = file.metadata?["motionRecording"] as? String else { return false }
        guard let destination = store.destination(named: name) else { return true }
        do {
            try store.prepare()
            if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
            try FileManager.default.moveItem(at: file.fileURL, to: destination)
            try store.exclude(destination)
            store.prune(keeping: destination)
            // The Watch removes its copy on this receipt, if the sizes agree.
            WCSession.default.transferUserInfo(["motionRecordingStored": name, "bytes": store.bytes(of: destination)])
        } catch {
            // No receipt goes back, so the Watch keeps its copy to send again.
        }
        return true
    }

    /// True when the message is the Watch's request to delete recordings. It
    /// names the moment it was made, so one that arrives late leaves newer
    /// recordings alone.
    static func handle(_ userInfo: [String: Any]) -> Bool {
        guard let before = userInfo["motionRecordingsDelete"] as? String else { return false }
        for url in store.recordings() where url.lastPathComponent < before {
            try? FileManager.default.removeItem(at: url)
        }
        return true
    }
}
#elseif MOTION_RECORDER
#error("MOTION_RECORDER is for the personal debug build only. Take it out of this build configuration.")
#endif
