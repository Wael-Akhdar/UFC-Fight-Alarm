import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct Schedule: Decodable, Equatable {
    let now: Double?
    let events: [Card]
    let apns: Bool
    let missing: [String]
}

struct Card: Decodable, Identifiable, Equatable {
    let id, sport, name, city, tracking: String
    let artwork, venue, date, league, broadcast: String?
    let stale: Bool?
    let fights: [Fight]

    func supportsLive(_ fight: Fight) -> Bool {
        tracking == "results" && (sport == "mma" || fights.first?.id != fight.id)
    }

    var discipline: String {
        ["mma": "MMA", "boxing": "Boxe", "kickboxing": "Kick-boxing", "muaythai": "Muay-thaï"][sport] ?? sport
    }
}

struct Fight: Decodable, Identifiable, Equatable {
    let id, signal: String
    let names: [String]
    let photos: [String]?
    let est: Double?
    var weight, clock, cardSegment: String?
    var cardTimeOnly, timeline, entering: Bool?
    var round: Int?
    var records: [String]?
    var winner: Int?
    var title: String { names.joined(separator: " vs ") }
    var date: Date? { est.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var status: String {
        switch signal {
        case "live": entering == true ? "Entrée des combattants" : "En direct"
        case "next": "Prochain combat"
        case "cancel": "Annulé"
        case "over": "Terminé"
        case "time": "Imminent"
        default: "À venir"
        }
    }
}

struct Reminder: Identifiable, Codable, Equatable {
    enum Kind: String, Codable { case alarm, local, push, tracking }
    let id: UUID
    let title, fight: String
    let kind: Kind
    let date: Date
    var watchID: String?
    var button: String {
        switch kind {
        case .tracking: "Réveil en direct"
        case .alarm: "Réveil iPhone"
        case .local: "Notification programmée"
        case .push: "Notification en direct"
        }
    }
}

enum Server {
    static let url = URL(string: "https://ufc-reveil.ufc-reveil.workers.dev")!
    struct HTTPError: Error { let status: Int }
    struct Receipt: Decodable { let id: String }

    static func request(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        var req = URLRequest(url: url.appendingPathComponent(path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        req.httpMethod = method
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(http.statusCode) else { throw HTTPError(status: http.statusCode) }
        return data
    }
}
