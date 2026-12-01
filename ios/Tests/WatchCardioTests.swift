import Foundation

@main
struct WatchCardioTests {
    static func main() throws {
        let json = """
        {"id":"1","date":"2026-11-27","name":"Stair intervals","activity":"stair",
         "warmup":{"goal":{"kind":"time","seconds":60}},
         "blocks":[{"iterations":2,"steps":[{"purpose":"work","goal":{"kind":"time","seconds":90}},
         {"purpose":"recovery","goal":{"kind":"open"}}]}],"cooldown":{"goal":{"kind":"time","seconds":60}}}
        """
        let spec = try JSONDecoder().decode(RunSpec.self, from: Data(json.utf8))
        let start = Date(timeIntervalSince1970: 0)
        var progress = CardioProgress(spec: spec, start: start, index: 0, beganStep: start, owner: "athlete")
        precondition(!progress.catchUp(at: start.addingTimeInterval(59)))
        precondition(progress.catchUp(at: start.addingTimeInterval(160)))
        precondition(progress.index == 2 && progress.durations == [60, 90])
        let restored = try JSONDecoder().decode(CardioProgress.self, from: JSONEncoder().encode(progress))
        precondition(restored.owner == "athlete")
        progress = restored
        precondition(!progress.catchUp(at: start.addingTimeInterval(190)))
        precondition(progress.next(at: start.addingTimeInterval(200)))
        let segments = progress.segments(until: start.addingTimeInterval(230))
        precondition(segments.count == 4)
        precondition(segments[2]["label"] as? String == "Recover" && segments[2]["seconds"] as? Int == 50)
        precondition(segments[3]["seconds"] as? Int == 30 && segments[3]["targetSeconds"] as? Int == 90)
        precondition(progress.catchUp(at: start.addingTimeInterval(310)))
        precondition(progress.next(at: start.addingTimeInterval(320)))
        precondition(progress.catchUp(at: start.addingTimeInterval(400)))
        precondition(!progress.next(at: start.addingTimeInterval(420)))
        precondition(progress.segments(until: start.addingTimeInterval(420)).count == 6)
        // The wire format is elapsed whole seconds. Accept one haptic only for a
        // continuous excursion; gaps, changed targets, and pauses never create coverage.
        var trace = WorkoutZoneReplay()
        var coach = WorkoutZoneCoach()
        func read(_ zone: Int, _ target: Int, _ second: Double) -> Bool {
            coach.observe(zone: zone, target: target, at: second, replay: &trace)
        }
        precondition(!read(2, 2, 2))
        precondition(!read(3, 2, 7))
        precondition(!read(3, 2, 17))
        precondition(read(4, 2, 27))
        precondition(!read(4, 2, 30))
        precondition(!read(4, 2, 30) && !read(4, 2, 21))
        precondition(!read(4, 0, 32))
        precondition(!read(2, 0, 90))
        precondition(!read(2, 0, 93))
        precondition(trace.spans == [[2,7,2,2], [7,27,3,2], [27,30,4,2], [30,32,4,0], [90,93,2,0]])
        precondition(!coach.isFresh(at: 109))
        progress.zoneReplay = trace
        let recovery = try JSONDecoder().decode(CardioProgress.self, from: JSONEncoder().encode(progress))
        precondition(recovery.zoneReplay == trace)
        var persisted = try JSONSerialization.jsonObject(with: JSONEncoder().encode(progress)) as! [String: Any]
        let badTraces: [Any] = [
            ["version": 1, "spans": [[0, 5, 2, 0], [5]]],
            ["version": 1, "spans": [[0, 5, 2, 0], [4, 8, 2, 0]]],
            ["version": 1, "spans": [[0, 5, 0, 0]]],
            ["version": 2, "spans": [[0, 5, 2, 0]]],
            "unreadable"
        ]
        for badTrace in badTraces {
            persisted["zoneReplay"] = badTrace
            var kept = try JSONDecoder().decode(CardioProgress.self, from: JSONSerialization.data(withJSONObject: persisted))
            precondition(kept.owner == recovery.owner && kept.start == recovery.start && kept.durations == recovery.durations)
            precondition(kept.zoneReplay?.spans.isEmpty == true)
            kept.zoneReplay?.append(from: 20, to: 25, zone: 2, target: 2)
            precondition(kept.zoneReplay?.spans == [[20, 25, 2, 2]])
        }
        coach = WorkoutZoneCoach()  // process relaunch
        precondition(!read(2, 2, 100))
        precondition(!read(3, 2, 106))
        precondition(trace.spans.last == [100,106,2,2])
        let jsonTrace = try JSONSerialization.jsonObject(with: JSONEncoder().encode(trace)) as! [String: Any]
        precondition(jsonTrace["version"] as? Int == 1 && jsonTrace["spans"] as? [[Int]] == trace.spans)
        let identity = CardioRecoveryIdentity(progress, generation: 4, account: "athlete")
        precondition(identity.canClear(recoveredSession: false, error: nil, current: identity))
        precondition(!identity.canClear(recoveredSession: true, error: nil, current: identity))
        precondition(!identity.canClear(recoveredSession: false, error: CocoaError(.fileReadUnknown), current: identity))
        precondition(!identity.canClear(recoveredSession: false, error: nil, current: nil))
        for changed in [CardioRecoveryIdentity(progress, generation: 5, account: "athlete"),
                        CardioRecoveryIdentity(progress, generation: 4, account: "another")] {
            precondition(!identity.canClear(recoveredSession: false, error: nil, current: changed))
        }
        progress.workoutID = "new-start-while-recovering"
        precondition(!identity.canClear(recoveredSession: false, error: nil,
                                       current: CardioRecoveryIdentity(progress, generation: 4, account: "athlete")))
        var truncated = WorkoutZoneReplay()
        for i in 0..<2055 { truncated.append(from: i, to: i+1, zone: i % 2 + 1, target: 0) }
        precondition(truncated.spans.count == 2048 && truncated.spans.last?[1] == 2048)
        print("Watch cardio timer, recovery and segment fixtures passed")
    }
}
