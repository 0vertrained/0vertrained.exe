import Foundation

@main
struct RepCalibrationStoreTests {
    static func main() {
        let suite = "rep-learning-fixture-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        let storage = PrivateWorkoutStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent(suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: storage.directory)
        }
        let store = RepCalibrationStore(defaults: defaults, storage: storage)
        let id = RepMotionExercise.curl.rawValue
        let other = RepMotionExercise.hammerCurl.rawValue
        let date = Date()
        let repeated = RepMotionEvidence(exercise: .curl, counts: [10,10,8,7,6], detected: 8, uninterrupted: true)
        var profile = store.profile(owner: "athleteA", exerciseID: id)
        precondition(!store.isLearningEnabled(owner: nil, exerciseID: id))
        for i in 1...3 { precondition(profile.review(repeated, confirmed: 10, setID: "set-\(i)", on: date)) }
        store.save(profile, owner: "athleteA", exerciseID: id)
        store.save(profile, owner: "athleteA", exerciseID: other)
        let reopened = RepCalibrationStore(defaults: UserDefaults(suiteName: suite)!, storage: storage)
        precondition(reopened.profile(owner: "athleteA", exerciseID: id).setting(asOf: date) < 0)
        precondition(reopened.profile(owner: "athleteB", exerciseID: id).reviewCount() == 0)
        precondition(reopened.profile(owner: "athleteA", exerciseID: other).reviewCount() == 0)
        let legacyJSON = """
        {"exercise":"Dumbbell Curl","reviews":[{"id":"legacy","date":\(date.timeIntervalSinceReferenceDate),"counts":[10,10,8,7,6],"detected":8,"confirmed":10}]}
        """
        let legacyProfile = try! JSONDecoder().decode(RepCalibrationProfile.self, from: Data(legacyJSON.utf8))
        precondition(legacyProfile.reviewCount(asOf: date) == 1 && legacyProfile.lastTempo(asOf: date) == nil)
        var timed = RepMotionEvidence(exercise: .curl, counts: [6,6,6,6,6], detected: 6, uninterrupted: true)
        timed.tempos = Array(repeating: RepTempo(lift: 1, lower: 1.2), count: 6)
        timed.correctedTempo = RepTempo(lift: 1.2, lower: 1.4)
        var isolated = RepCalibrationProfile()
        for i in 0..<3 { precondition(isolated.review(timed, confirmed: 6, setID: "rep-\(i)", on: date)) }
        store.save(isolated, owner: "athleteB", exerciseID: id)
        precondition(reopened.profile(owner: "athleteB", exerciseID: id).tempoScale(asOf: date).lift == 1.2)
        precondition(reopened.profile(owner: "athleteA", exerciseID: id).tempoScale(asOf: date) == .unchanged)
        store.undo(setID: "rep-1", owner: "athleteB", exerciseName: "DB Curl")
        precondition(reopened.profile(owner: "athleteB", exerciseID: id).tempoScale(asOf: date) == .unchanged)
        store.undo(setID: "set-1", owner: "athleteA", exerciseName: "DB Curl")
        let afterUndo = reopened.profile(owner: "athleteA", exerciseID: id)
        precondition(afterUndo.reviewCount() == 2 && afterUndo.setting() == 0)
        store.setLearningEnabled(false, owner: "athleteA", exerciseID: id)
        store.reset(owner: "athleteA", exerciseID: id)
        precondition(reopened.profile(owner: "athleteA", exerciseID: id).reviewCount() == 0)
        precondition(!reopened.isLearningEnabled(owner: "athleteA", exerciseID: id))
        precondition(reopened.isLearningEnabled(owner: "athleteB", exerciseID: id))
        let legacy = "repMotion.v1.athleteA.db curl"
        defaults.set(6, forKey: legacy + ".reviews")
        defaults.set(4, forKey: legacy + ".exact")
        let counts = store.legacyCounts(owner: "athleteA", exerciseName: "DB Curl")
        precondition(counts == (6, 4) && defaults.object(forKey: legacy + ".reviews") == nil)
        precondition(reopened.legacyCounts(owner: "athleteA", exerciseName: "DB Curl") == (6, 4))
        store.erase(owner: "athleteA")
        precondition(reopened.legacyCounts(owner: "athleteA", exerciseName: "DB Curl") == (0, 0))
        print("Watch learning persists per athlete and movement; undo and reset passed")
    }
}
