@main
struct MotionAccessTests {
    static func main() {
        typealias Answer = MotionAccess.Answer
        // Every pair of system answers, the sensors answer absent included,
        // against the rule written out a second way.
        let sensorAnswers: [Answer?] = Answer.allCases + [nil]
        precondition(Answer.allCases == [.notAsked, .restricted, .refused, .allowed] && sensorAnswers.count == 5)
        var seen = [MotionAccess: Int]()
        for activity in Answer.allCases {
            for sensors in sensorAnswers {
                let no = activity == .refused || activity == .restricted || sensors == .refused || sensors == .restricted
                let yes = activity == .allowed || sensors == .allowed
                let expected: MotionAccess = no ? .off : yes ? .allowed : .notAsked
                let decided = MotionAccess.decide(activity: activity, sensors: sensors)
                precondition(decided == expected, "\(activity) with \(String(describing: sensors)) gave \(decided)")
                seen[decided, default: 0] += 1
            }
        }
        precondition(seen == [.off: 14, .allowed: 4, .notAsked: 2])
        // The cases that matter most, spelled out: one no wins over a yes, a
        // system-wide restriction counts as a no, and one yes is enough.
        precondition(MotionAccess.decide(activity: .allowed, sensors: .refused) == .off)
        precondition(MotionAccess.decide(activity: .refused, sensors: .allowed) == .off)
        precondition(MotionAccess.decide(activity: .restricted, sensors: nil) == .off)
        precondition(MotionAccess.decide(activity: .notAsked, sensors: .restricted) == .off)
        precondition(MotionAccess.decide(activity: .refused, sensors: nil) == .off)
        precondition(MotionAccess.decide(activity: .allowed, sensors: nil) == .allowed)
        precondition(MotionAccess.decide(activity: .notAsked, sensors: .allowed) == .allowed)
        precondition(MotionAccess.decide(activity: .allowed, sensors: .notAsked) == .allowed)
        precondition(MotionAccess.decide(activity: .notAsked, sensors: nil) == .notAsked)
        precondition(MotionAccess.decide(activity: .notAsked, sensors: .notAsked) == .notAsked)

        // Off never reads. A reader that can put the system's question waits
        // for the answer; one that can't reads until the answer is no.
        precondition(MotionAccess.off.step(canAsk: true) == .stop && MotionAccess.off.step(canAsk: false) == .stop)
        precondition(MotionAccess.allowed.step(canAsk: true) == .read && MotionAccess.allowed.step(canAsk: false) == .read)
        precondition(MotionAccess.notAsked.step(canAsk: true) == .wait && MotionAccess.notAsked.step(canAsk: false) == .read)

        precondition(MotionAccess.offText == "Motion & Fitness is off for this app, so wrist motion isn’t read. Turn it on in privacy settings to count reps and find sets.")
        precondition(MotionAccess.waitingText == "Allow Motion & Fitness to find sets, or log sets manually.")
        print("Motion & Fitness answers, the step each reader takes and both texts passed")
    }
}
