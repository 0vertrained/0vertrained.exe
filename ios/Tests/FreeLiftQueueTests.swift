import Foundation

@main
struct FreeLiftQueueTests {
    static func roundTrip<T: Codable>(_ state: T) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONEncoder().encode(state))
    }

    static func main() throws {
        let owner = "athlete-a", other = "athlete-b"
        let known: Set<String> = ["upper", "lower"]
        var phone = PhoneFreeLiftQueue(), wrist = WristFreeLiftQueue()
        phone.enqueue("upper")
        let first = phone.items[0]
        let old = phone.packet(owner: owner)
        phone.enqueue("upper")
        phone.enqueue("lower")
        phone.enqueue("new-library-template")
        phone = try roundTrip(phone)
        let ordered = phone.packet(owner: owner)
        precondition(ordered.items.map(\.templateID) == ["upper", "lower", "new-library-template"] && phone.ready.isEmpty)
        precondition(!wrist.receive(ordered, owner: other, known: known) && wrist.items.isEmpty)
        precondition(wrist.receive(ordered, owner: owner, known: known))
        precondition(!wrist.receive(old, owner: owner, known: known))
        wrist = try roundTrip(wrist)
        precondition(wrist.items.map(\.templateID) == ["upper", "lower"])
        let ready = wrist.receipt(owner: owner)
        phone.receive(ready, owner: other)
        precondition(phone.ready.isEmpty)
        phone.receive(ready, owner: owner)
        let acknowledged = phone
        phone.receive(ready, owner: owner)
        precondition(phone == acknowledged && phone.ready == Set(ordered.items.prefix(2).map(\.id)))
        precondition(wrist.start(first.id) && !wrist.start(first.id))
        wrist = try roundTrip(wrist)
        precondition(wrist.receive(phone.packet(owner: owner), owner: owner, known: known))
        precondition(wrist.items.map(\.templateID) == ["lower"])
        let started = wrist.receipt(owner: owner)
        phone.receive(started, owner: owner)
        phone.enqueue("upper")
        let fresh = phone.items.last!
        phone.receive(ready, owner: owner)
        phone.receive(started, owner: owner)
        precondition(fresh.id != first.id && phone.items.last == fresh && !phone.ready.contains(fresh.id))
        precondition(wrist.receive(phone.packet(owner: owner), owner: owner, known: known))
        precondition(wrist.items.map(\.id) == [phone.items[0].id, fresh.id] && wrist.started.isEmpty)
        phone.remove(fresh.id)
        phone.enqueue(fresh.templateID)
        phone.remove(fresh.id)
        precondition(phone.items.last?.templateID == "upper" && phone.items.last?.id != fresh.id)
        let beforeChange = phone.items
        phone.changeWatch()
        phone.receive(started, owner: owner)
        precondition(phone.ready.isEmpty && phone.items.map(\.templateID) == beforeChange.map(\.templateID))
        precondition(Set(phone.items.map(\.id)).isDisjoint(with: beforeChange.map(\.id)))
        print("Free lifting queue order, durable readiness, offline start, retries, replacement, pairing and athlete isolation passed")
    }
}
