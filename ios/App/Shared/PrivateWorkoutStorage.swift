import Foundation

/// The application's own durable, backup-excluded workout records. The OS owns
/// the defaults database, so migrate individual values through its public API.
struct PrivateWorkoutStorage {
    let directory: URL

    static var local: PrivateWorkoutStorage {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return PrivateWorkoutStorage(directory: support.appendingPathComponent("PrivateWorkouts", isDirectory: true))
    }

    private func file(for key: String) -> URL {
        // Account keys contain UUIDs and catalog IDs. Encode them as a single
        // filename even if a legacy exercise name contains a path separator.
        let name = Data(key.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "+", with: "-")
        return directory.appendingPathComponent(name)
    }

    /// Mark the sandbox's WebKit directory before opening the persistent web
    /// view. A long-lived origin may lose its own exclusion inside this parent.
    /// Leave WebKit's databases and its origin-level metadata under WebKit's control.
    static func excludeWebData(in library: URL) throws {
        let root = library.appendingPathComponent("WebKit", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try exclude(root)
    }

    private static func exclude(_ url: URL) throws {
        #if canImport(Darwin)
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try target.setResourceValues(values)
        let verified = try URL(fileURLWithPath: target.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
        guard verified.isExcludedFromBackup == true else { throw CocoaError(.fileWriteUnknown) }
        #endif
    }

    func read(_ key: String) throws -> Data? {
        do { return try Data(contentsOf: file(for: key)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
    }

    /// When migration fails, retain the original so the next launch can retry.
    func read(_ key: String, migrating defaults: UserDefaults,
              legacyData: (UserDefaults, String) -> Data? = { $0.data(forKey: $1) }) throws -> Data? {
        if let saved = try read(key) {
            // A previous launch can stop between an atomic write and defaults cleanup.
            if defaults.object(forKey: key) != nil {
                try Self.exclude(directory)
                try Self.exclude(file(for: key))
                defaults.removeObject(forKey: key)
            }
            return saved
        }
        guard let old = legacyData(defaults, key) else { return nil }
        try? write(old, for: key, replacing: defaults)
        return old
    }

    func migrateData(in defaults: UserDefaults, matching matches: (String) -> Bool) {
        for (key, value) in defaults.dictionaryRepresentation() where matches(key) && value is Data {
            _ = try? read(key, migrating: defaults)
        }
    }

    func keys(withPrefix prefix: String, including defaults: UserDefaults) -> Set<String> {
        let files = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        var keys = Set(defaults.dictionaryRepresentation().keys.filter { $0.hasPrefix(prefix) })
        for name in files {
            let encoded = name.replacingOccurrences(of: "_", with: "/").replacingOccurrences(of: "-", with: "+")
            if let data = Data(base64Encoded: encoded), let key = String(data: data, encoding: .utf8),
               key.hasPrefix(prefix) { keys.insert(key) }
        }
        return keys
    }

    func write(_ data: Data, for key: String, replacing defaults: UserDefaults) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Self.exclude(directory)
        let target = file(for: key)
        try data.write(to: target, options: .atomic)
        try Self.exclude(target)
        defaults.removeObject(forKey: key)
    }

    func remove(_ key: String, from defaults: UserDefaults) throws {
        do { try FileManager.default.removeItem(at: file(for: key)) }
        catch let error as CocoaError where error.code == .fileNoSuchFile { }
        defaults.removeObject(forKey: key)
    }
}
