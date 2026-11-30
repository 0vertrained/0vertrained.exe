import Foundation

@main
struct NativePrivacyStorageTests {
    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let domain = "ot.private-storage.tests." + UUID().uuidString
        let defaults = UserDefaults(suiteName: domain)!
        defer {
            try? FileManager.default.removeItem(at: root)
            defaults.removePersistentDomain(forName: domain)
        }
        let store = PrivateWorkoutStorage(directory: root)
        let first = Data("first workout".utf8), next = Data("second workout".utf8)
        let key = "legacy/workouts/athlete"
        defaults.set(first, forKey: key)
        let migrated = try store.read(key, migrating: defaults)
        precondition(migrated == first && defaults.object(forKey: key) == nil)
        func assertExcluded() throws {
            let files = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            precondition(files.count == 1)
            for url in [root] + files {
                let excluded = try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
                precondition(excluded == true, "A workout file or its parent is included in backups")
            }
        }
        try assertExcluded()
        try store.write(next, for: key, replacing: defaults)
        let restored = try PrivateWorkoutStorage(directory: root).read(key)
        precondition(restored == next)
        try assertExcluded()
        defaults.set(first, forKey: key) // Prior version stopped after the atomic write.
        let recovered = try store.read(key, migrating: defaults)
        precondition(recovered == next && defaults.object(forKey: key) == nil)
        precondition(store.keys(withPrefix: "legacy/", including: defaults) == [key])
        try store.remove(key, from: defaults)
        try store.remove(key, from: defaults)
        let removed = try store.read(key)
        precondition(removed == nil)

        // Fail migration with an existing file at the directory location. Never
        // discard an athlete's only saved copy when local storage is unavailable.
        let sandbox = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: sandbox) }
        let library = sandbox.appendingPathComponent("Library", isDirectory: true)
        let web = library.appendingPathComponent("WebKit", isDirectory: true)
        let origin = web.appendingPathComponent("WebsiteData/Default/example", isDirectory: true)
        try FileManager.default.createDirectory(at: origin, withIntermediateDirectories: true)
        let sentinel = origin.appendingPathComponent("existing-log")
        try first.write(to: sentinel)
        let before = try URL(fileURLWithPath: library.path).resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        try PrivateWorkoutStorage.excludeWebData(in: library)
        // Model a mature origin re-included by WebKit. The enclosing directory
        // must still carry its own exclusion after a second launch.
        var originURL = origin, flags = URLResourceValues()
        flags.isExcludedFromBackup = false
        try originURL.setResourceValues(flags)
        try PrivateWorkoutStorage.excludeWebData(in: library)
        let parentFlags = try URL(fileURLWithPath: web.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
        let libraryFlags = try URL(fileURLWithPath: library.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
        let bytes = try Data(contentsOf: sentinel)
        precondition(parentFlags.isExcludedFromBackup == true && libraryFlags.isExcludedFromBackup == before && bytes == first)
        let blockedLibrary = root.appendingPathComponent("unavailable-library")
        try Data().write(to: blockedLibrary)
        do {
            try PrivateWorkoutStorage.excludeWebData(in: blockedLibrary)
            preconditionFailure("Opening a blocked Library must report the failure")
        } catch {}
        let blocked = root.appendingPathComponent("occupied")
        try Data().write(to: blocked)
        defaults.set(first, forKey: key)
        do {
            try PrivateWorkoutStorage(directory: blocked).write(next, for: key, replacing: defaults)
            preconditionFailure("A file cannot be used as the workout directory")
        } catch { precondition(defaults.data(forKey: key) == first) }
        print("Backup exclusion, migration, durable replacement, deletion and failure recovery passed")
    }
}
