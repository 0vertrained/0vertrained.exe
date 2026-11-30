import Foundation

enum HeartRateBluetoothProfile {
    static let heartRateService = "180D"
    #if PERSONAL_WHOOP_SYNC && DEBUG
    static let personalSync = true
    static let discoveryServices = [heartRateService, WhoopLiveProtocol.serviceUUID]
    static let scanServices: [String]? = nil // Some WHOOP firmware advertises only its name.
    static let deviceName = "WHOOP"
    static let emptyScanMessage = "No WHOOP found. Wake your strap and scan again."

    static func accepts(services: [String], names: [String?], saved: Bool) -> Bool {
        services.contains { $0.caseInsensitiveCompare(WhoopLiveProtocol.serviceUUID) == .orderedSame } ||
            names.contains { $0?.localizedCaseInsensitiveContains("whoop") == true } || saved
    }
    #else
    static let personalSync = false
    static let discoveryServices = [heartRateService]
    static let scanServices: [String]? = discoveryServices
    static let deviceName = "heart-rate monitor"
    static let emptyScanMessage = "No heart-rate monitor found. Turn on heart-rate broadcasting and scan again."

    static func accepts(services: [String], names: [String?], saved: Bool) -> Bool {
        services.contains { $0.caseInsensitiveCompare(heartRateService) == .orderedSame }
    }
    #endif
}

struct WhoopPairing: Codable, Equatable {
    let id: UUID
    var name: String
    var reconnect: Bool

    func automaticTarget(foreground: Bool, authorized: Bool) -> UUID? {
        reconnect && foreground && authorized ? id : nil
    }
}

/// Only an explicitly selected strap that completed a connection is stored.
/// An auth transition drops the live link; each athlete keeps their own choice.
struct WhoopPairings {
    let defaults: UserDefaults
    private let legacyKey = "ot.whoopBluetooth.selected.v1"

    private func key(_ owner: String) -> String {
        (HeartRateBluetoothProfile.personalSync ? "ot.whoopBluetooth.pairing.v2." : "ot.heartRateBluetooth.pairing.v1.") + owner
    }

    func load(owner: String) -> WhoopPairing? {
        if let data = defaults.data(forKey: key(owner)) {
            return try? JSONDecoder().decode(WhoopPairing.self, from: data)
        }
        guard HeartRateBluetoothProfile.personalSync, let old = defaults.dictionary(forKey: legacyKey) as? [String: String],
              old["owner"] == owner, let text = old["id"], let id = UUID(uuidString: text) else { return nil }
        let pairing = WhoopPairing(id: id, name: old["name"] ?? "WHOOP", reconnect: true)
        save(pairing, owner: owner)
        defaults.removeObject(forKey: legacyKey)
        return pairing
    }

    func save(_ pairing: WhoopPairing?, owner: String) {
        if let pairing, let data = try? JSONEncoder().encode(pairing) {
            defaults.set(data, forKey: key(owner))
        } else {
            defaults.removeObject(forKey: key(owner))
        }
        if HeartRateBluetoothProfile.personalSync, defaults.dictionary(forKey: legacyKey)?["owner"] as? String == owner {
            defaults.removeObject(forKey: legacyKey)
        }
    }

    func erase(owner: String) {
        defaults.removeObject(forKey: "ot.heartRateBluetooth.pairing.v1." + owner)
        defaults.removeObject(forKey: "ot.whoopBluetooth.pairing.v2." + owner)
        if defaults.dictionary(forKey: legacyKey)?["owner"] as? String == owner {
            defaults.removeObject(forKey: legacyKey)
        }
    }

    static func historyDue(now: Int64, lastCompleted: Int64?) -> Bool {
        guard let lastCompleted, lastCompleted <= now else { return true }
        return now - lastCompleted >= 5 * 60 * 1000
    }

    static func retryDelay(failures: Int) -> TimeInterval {
        [3, 8, 20, 45, 90][min(4, max(0, failures))]
    }
}
