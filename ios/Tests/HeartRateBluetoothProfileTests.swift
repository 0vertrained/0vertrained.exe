import Foundation

@main
enum HeartRateBluetoothProfileTests {
    static func main() throws {
        let personal = CommandLine.arguments[1] == "personal"
        typealias Profile = HeartRateBluetoothProfile
        let vendorService = "61080001-8d6d-82b8-614a-1c8cb0f8dcc6"
        precondition(Profile.personalSync == personal)
        precondition(Profile.discoveryServices == (personal ? ["180D", vendorService] : ["180D"]))
        precondition(Profile.scanServices == (personal ? nil : ["180D"]))
        precondition(Profile.accepts(services: ["180D"], names: ["WHOOP"], saved: false))
        precondition(Profile.accepts(services: ["180D"], names: ["Polar"], saved: false) == !personal)
        precondition(Profile.accepts(services: [vendorService.uppercased()], names: [nil], saved: false) == personal)
        precondition(Profile.accepts(services: [], names: ["my whoop"], saved: false) == personal)
        precondition(Profile.accepts(services: [], names: [], saved: true) == personal)
        precondition(!Profile.accepts(services: ["180F"], names: [nil], saved: false))

        let suite = "heart-rate-profile-test-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = WhoopPairings(defaults: defaults)
        let legacy = "ot.whoopBluetooth.selected.v1"
        let full = "ot.whoopBluetooth.pairing.v2.A"
        let broadcast = "ot.heartRateBluetooth.pairing.v1.A"
        let strap = WhoopPairing(id: UUID(), name: "Personal strap", reconnect: true)
        let monitor = WhoopPairing(id: UUID(), name: "Gym monitor", reconnect: true)
        defaults.set(["owner": "A", "id": strap.id.uuidString, "name": strap.name], forKey: legacy)
        precondition(store.load(owner: "A") == (personal ? strap : nil))
        precondition((defaults.object(forKey: legacy) == nil) == personal)
        defaults.set(try JSONEncoder().encode(strap), forKey: full)
        defaults.set(try JSONEncoder().encode(monitor), forKey: broadcast)
        precondition(store.load(owner: "A") == (personal ? strap : monitor))
        store.save(nil, owner: "A")
        precondition(defaults.object(forKey: personal ? full : broadcast) == nil)
        precondition(defaults.object(forKey: personal ? broadcast : full) != nil)
        store.erase(owner: "B")
        precondition(defaults.object(forKey: personal ? broadcast : full) != nil)
        store.erase(owner: "A")
        precondition([legacy, full, broadcast].allSatisfy { defaults.object(forKey: $0) == nil })

        #if os(macOS)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let archive = root.appendingPathComponent(WhoopHistoryStore.key("A") + ".sqlite")
        try Data([1]).write(to: archive)
        try WhoopHistoryStore.erase(owner: "B", directory: root)
        precondition(FileManager.default.fileExists(atPath: archive.path))
        try WhoopHistoryStore.erase(owner: "A", directory: root)
        precondition(!FileManager.default.fileExists(atPath: archive.path))
        #endif
        print("Bluetooth discovery, pairing isolation and account erasure passed (\(personal ? "personal" : "broadcast-only"))")
    }
}
