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
    /// as soon as the delegate call returns, so it is moved before that. A
    /// recording the Watch has already asked to have deleted is not kept:
    /// the request can get here before the file does.
    static func receive(_ file: WCSessionFile) -> Bool {
        guard let name = file.metadata?["motionRecording"] as? String else { return false }
        guard let destination = store.destination(named: name), store.deletion?.covers(name) != true else { return true }
        do {
            try store.adopt(file.fileURL, as: destination)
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
    /// recordings alone, and the recording of the workout that was open
    /// then, which is kept whichever of the two gets here first.
    static func handle(_ userInfo: [String: Any]) -> Bool {
        guard let before = userInfo["motionRecordingsDelete"] as? String else { return false }
        store.delete(MotionRecordingDeletion(before: before, keep: userInfo["motionRecordingsKeep"] as? String))
        return true
    }
}
#elseif MOTION_RECORDER
#error("MOTION_RECORDER is for the personal debug build only. Take it out of this build configuration.")
#endif
