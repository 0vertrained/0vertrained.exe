import Foundation

/// A day of the plan at a glance, for the widgets: the Home and Lock Screen
/// widget on the iPhone and the complication on the watch. The iPhone app
/// writes the week's cards from the page (App/WidgetPlugin.swift), the watch
/// app from the week the phone sends it (WatchApp/SessionStore.swift), and
/// the widgets read them from the app group they share.
struct DayCard: Codable, Equatable {
    /// "2026-11-26", in the device's time zone.
    var date: String
    /// "Upper B — Pull + Biceps", or "Rest day".
    var title: String
    /// "8 exercises · Easy Run, 30 min"; empty on a rest day.
    var detail: String
    /// "lift", "run", "both" or "rest", for the symbol beside it.
    var kind: String?
}

enum DayCards {
    private static let key = "ovt.dayCards"

    /// The container the app and its widgets share, named in Info.plist
    /// (OTAppGroup). Nil when the build has no app group.
    private static var group: String? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OTAppGroup") as? String,
              group.hasPrefix("group.") else { return nil }
        return group
    }

    static var storage: PrivateWorkoutStorage? {
        guard let group, let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return PrivateWorkoutStorage(directory: container.appendingPathComponent("PrivateDayCards", isDirectory: true))
    }

    static func load() -> [DayCard] {
        guard let storage, let group, let defaults = UserDefaults(suiteName: group) else { return [] }
        // Widgets only read. The host is the sole writer during upgrades.
        guard let data = (try? storage.read(key)) ?? defaults.data(forKey: key),
              let cards = try? JSONDecoder().decode([DayCard].self, from: data) else { return [] }
        return cards
    }

    /// Saves the cards. False when they're unchanged or can't be shared.
    @discardableResult
    static func save(_ cards: [DayCard]) -> Bool {
        guard let storage, let group, let defaults = UserDefaults(suiteName: group),
              let data = try? JSONEncoder().encode(cards) else { return false }
        if (try? storage.read(key)).flatMap({ try? JSONDecoder().decode([DayCard].self, from: $0) }) == cards {
            defaults.removeObject(forKey: key)
            return false
        }
        do {
            try storage.write(data, for: key, replacing: defaults)
            return true
        } catch { return false }
    }

    /// "2026-11-26" for a date in the device's time zone.
    static func dateKey(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// Midnight at the start of a card's day.
    static func startOfDay(_ key: String) -> Date? {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// The SF Symbol for a day's kind of training.
    static func symbol(_ kind: String?) -> String {
        switch kind {
        case "run": return "figure.run"
        case "bike": return "figure.outdoor.cycle"
        case "row": return "figure.rower"
        case "elliptical": return "figure.elliptical"
        case "stair": return "figure.stair.stepper"
        case "walk": return "figure.walk"
        case "hike": return "figure.hiking"
        case "rope": return "figure.jumprope"
        case "cross", "cardio": return "heart.fill"
        case "swim": return "figure.pool.swim"
        case "ski": return "figure.skiing.crosscountry"
        case "rest": return "bed.double.fill"
        default: return "dumbbell.fill"
        }
    }
}
