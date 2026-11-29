import Foundation

/// Queue entry IDs identify one request. Requeueing a template after starting
/// or removing it creates a new ID, so a delayed receipt cannot consume it.
struct FreeLiftQueueItem: Codable, Equatable, Identifiable {
    let id: UUID
    let templateID: String
}

struct FreeLiftQueuePacket: Codable, Equatable {
    let owner: String
    let revision: Int64
    let items: [FreeLiftQueueItem]
}

struct FreeLiftQueueReceipt: Codable, Equatable {
    let owner: String
    let ready: Set<UUID>
    let started: Set<UUID>
}

struct PhoneFreeLiftQueue: Codable, Equatable {
    var revision: Int64 = 0
    var items: [FreeLiftQueueItem] = []
    var ready: Set<UUID> = []

    private mutating func advance() {
        revision = max(revision + 1, Int64(Date().timeIntervalSince1970 * 1000))
    }

    mutating func enqueue(_ templateID: String) {
        guard !items.contains(where: { $0.templateID == templateID }), items.count < 64 else { return }
        items.append(FreeLiftQueueItem(id: UUID(), templateID: templateID))
        advance()
    }

    mutating func remove(_ id: UUID) {
        guard items.contains(where: { $0.id == id }) else { return }
        items.removeAll { $0.id == id }
        ready.remove(id)
        advance()
    }

    mutating func receive(_ receipt: FreeLiftQueueReceipt, owner: String) {
        guard receipt.owner == owner else { return }
        let oldReady = ready
        let started = Set(items.map(\.id)).intersection(receipt.started)
        if !started.isEmpty {
            items.removeAll { started.contains($0.id) }
            ready.subtract(started)
        }
        ready.formUnion(receipt.ready.intersection(items.map(\.id)))
        if !started.isEmpty || ready != oldReady { advance() }
    }

    mutating func changeWatch() {
        guard !items.isEmpty else { return }
        items = items.map { FreeLiftQueueItem(id: UUID(), templateID: $0.templateID) }
        ready.removeAll()
        advance()
    }

    func packet(owner: String) -> FreeLiftQueuePacket {
        FreeLiftQueuePacket(owner: owner, revision: revision, items: items)
    }
}

struct WristFreeLiftQueue: Codable, Equatable {
    var revision: Int64 = 0
    var items: [FreeLiftQueueItem] = []
    var started: Set<UUID> = []

    /// A consumed request remains a tombstone until the iPhone sends its next
    /// authoritative list without that entry. Replaying a packet is harmless.
    mutating func receive(_ packet: FreeLiftQueuePacket, owner: String, known: Set<String>) -> Bool {
        guard packet.owner == owner, packet.revision >= revision, packet.items.count <= 64,
              Set(packet.items.map(\.id)).count == packet.items.count else { return false }
        started.formIntersection(packet.items.map(\.id))
        items = packet.items.filter { !started.contains($0.id) && known.contains($0.templateID) }
        revision = packet.revision
        return true
    }

    mutating func start(_ id: UUID) -> Bool {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return false }
        items.remove(at: i)
        started.insert(id)
        return true
    }

    func receipt(owner: String) -> FreeLiftQueueReceipt {
        FreeLiftQueueReceipt(owner: owner, ready: Set(items.map(\.id)), started: started)
    }
}
