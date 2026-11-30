import Foundation

/// Learning stays on this Watch. Profiles are separated by signed-in athlete
/// and the canonical performed lift, including when an exercise is swapped.
struct RepCalibrationStore {
    let defaults: UserDefaults
    var storage: PrivateWorkoutStorage = .local

    private func key(owner: String?, exerciseID: String) -> String? {
        guard let owner, !owner.isEmpty, RepMotionExercise(rawValue: exerciseID) != nil else { return nil }
        return "repCalibration.v1." + String(owner.utf8.count) + "." + owner + "." + exerciseID
    }

    func profile(owner: String?, exerciseID: String) -> RepCalibrationProfile {
        guard let key = key(owner: owner, exerciseID: exerciseID), let data = try? storage.read(key, migrating: defaults),
              let profile = try? JSONDecoder().decode(RepCalibrationProfile.self, from: data),
              profile.exercise?.rawValue == exerciseID else { return .init() }
        return profile
    }

    func save(_ profile: RepCalibrationProfile, owner: String?, exerciseID: String) {
        guard let key = key(owner: owner, exerciseID: exerciseID),
              profile.exercise?.rawValue == exerciseID, let data = try? JSONEncoder().encode(profile) else { return }
        try? storage.write(data, for: key, replacing: defaults)
    }

    func isLearningEnabled(owner: String?, exerciseID: String) -> Bool {
        guard let key = key(owner: owner, exerciseID: exerciseID) else { return false }
        return defaults.object(forKey: key + ".enabled") as? Bool ?? true
    }

    func setLearningEnabled(_ enabled: Bool, owner: String?, exerciseID: String) {
        guard let key = key(owner: owner, exerciseID: exerciseID) else { return }
        defaults.set(enabled, forKey: key + ".enabled")
    }

    func reset(owner: String?, exerciseID: String) {
        guard let key = key(owner: owner, exerciseID: exerciseID) else { return }
        try? storage.remove(key, from: defaults)
    }

    /// Earlier Watch versions kept integer counters instead of raw motion examples.
    func legacyCounts(owner: String, exerciseName: String) -> (Int, Int) {
        let key = "repMotion.history." + owner
        let prefix = "repMotion.v1." + owner + "."
        let entries = defaults.dictionaryRepresentation().filter { $0.key.hasPrefix(prefix) }
        var counts = (try? storage.read(key)).flatMap { try? JSONDecoder().decode([String: Int].self, from: $0) } ?? [:]
        if !entries.isEmpty {
            for (old, value) in entries {
                if let value = value as? Int { counts[String(old.dropFirst(prefix.count))] = value }
            }
            if let data = try? JSONEncoder().encode(counts),
               (try? storage.write(data, for: key, replacing: defaults)) != nil {
                for old in entries.keys { defaults.removeObject(forKey: old) }
            }
        }
        let exercise = exerciseName.lowercased()
        return (counts[exercise + ".reviews"] ?? 0, counts[exercise + ".exact"] ?? 0)
    }

    func erase(owner: String) {
        for exercise in RepMotionExercise.allCases { reset(owner: owner, exerciseID: exercise.rawValue) }
        try? storage.remove("repMotion.history." + owner, from: defaults)
    }

    func undo(setID: String, owner: String?, exerciseName: String) {
        guard let id = RepMotionExercise(name: exerciseName)?.rawValue,
              let key = key(owner: owner, exerciseID: id), (try? storage.read(key, migrating: defaults)) != nil else { return }
        var saved = profile(owner: owner, exerciseID: id)
        saved.remove(setID: setID)
        save(saved, owner: owner, exerciseID: id)
    }
}
