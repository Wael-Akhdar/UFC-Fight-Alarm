import Foundation

extension Schedule {
    var visible: [Card] { events.filter { $0.main != nil } }

    func card(for id: String) -> Card? { events.first { $0.fights.contains { $0.id == id } } }

    func refreshInterval(at date: Date) -> Int {
        for event in visible where event.tracking == "results" {
            if event.current != nil || event.stale == true { return 4 }
            if let first = event.start, first.timeIntervalSince(date) < (event.league == "PFL" ? 18000 : 5400) {
                return 4
            }
        }
        return missing.isEmpty ? 60 : 12
    }
}

extension Card {
    var start: Date? {
        if let date {
            // ESPN sometimes supplies UTC times without the seconds component.
            let iso = date.count == 17 && date.hasSuffix("Z") ? String(date.dropLast()) + ":00Z" : date
            if let parsed = try? Date(iso, strategy: .iso8601) { return parsed }
        }
        return fights.compactMap(\.date).min()
    }
    var main: Fight? { fights.last { !$0.closed } }
    var current: Fight? { fights.first { $0.signal == "live" || $0.signal == "next" } }
    var eventName: String {
        let base = String(name.prefix { $0 != ":" }).trimmingCharacters(in: .whitespaces)
        return base.isEmpty ? (league ?? discipline) : base
    }
    var label: String {
        [league, city].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var rank: Int {
        if current != nil && stale != true { return 0 }
        if let main, supportsLive(main) && stale != true { return 1 }
        return 2
    }
    func before(_ fight: Fight) -> [Fight] {
        fights.prefix { $0.id != fight.id }.filter { $0.signal != "cancel" }
    }
    func progress(for fight: Fight) -> String {
        if fight.signal != "wait" { return fight.status }
        let previous = before(fight)
        let count = previous.filter { !$0.closed }.count
        if count == 0 {
            if previous.isEmpty { return "En ouverture" }
            return previous.last?.cardSegment == fight.cardSegment ? "Ton combat est le prochain" : "À l’ouverture de la prochaine partie"
        }
        return count == 1 ? "Encore 1 combat avant le tien" : "\(count) combats avant le tien"
    }
    func guidance(for fight: Fight) -> String {
        if let previous = before(fight).last, previous.cardSegment == fight.cardSegment {
            if league == "UFC" {
                return "Réveil à l’entrée des combattants. Si les entrées ne sont pas suivies, la fin du combat précédent sert de signal."
            }
            return "Réveil dès que la fin de \(previous.title) est confirmée."
        }
        return "Réveil dès que l’entrée ou le début du combat est signalé."
    }
}

extension Fight {
    var closed: Bool { signal == "over" || signal == "cancel" }
    var surnames: [String] {
        names.map { name in
            let tokens = name.split(separator: " ")
            if name.hasSuffix("Saint Denis") { return "Saint Denis" }
            if name.hasPrefix("Yod-IQ ") { return "Yod-IQ" }
            if tokens.count > 1 && ["Jr.", "Jr", "III", "II"].contains(String(tokens.last ?? "")) {
                return tokens.suffix(2).joined(separator: " ")
            }
            return tokens.last.map(String.init) ?? name
        }
    }
    var shortTitle: String { surnames.joined(separator: " vs ") }
    var segmentName: String {
        switch cardSegment {
        case "early": "Premiers préliminaires"
        case "prelims": "Préliminaires"
        case "main": "Carte principale"
        default: "Combats"
        }
    }
    var when: String {
        if signal != "wait" && signal != "unknown" { return status }
        guard let date else { return "Horaire à confirmer" }
        return (cardTimeOnly == true ? "Début de soirée · " : "") + date.formatted(.dateTime.locale(Locale(identifier: "fr_FR")).weekday(.abbreviated).day().month(.abbreviated)) +
          " · vers " + date.formatted(.dateTime.locale(Locale(identifier: "fr_FR")).hour().minute())
    }
    var category: String? {
        guard let weight, !weight.isEmpty else { return nil }
        return [
            "Flyweight": "Poids mouches", "Bantamweight": "Poids coqs", "Featherweight": "Poids plumes",
            "Lightweight": "Poids légers", "Welterweight": "Poids mi-moyens", "Middleweight": "Poids moyens",
            "Light Heavyweight": "Poids mi-lourds", "Heavyweight": "Poids lourds",
            "Women's Strawweight": "Poids pailles F", "Women's Flyweight": "Poids mouches F",
            "Women's Bantamweight": "Poids coqs F"
        ][weight] ?? weight
    }
}

struct Match: Identifiable {
    let card: Card
    let fight: Fight
    var id: String { fight.id }

    static func results(_ cards: [Card], _ query: String) -> [Match] {
        let terms = query.normalized.split(separator: " ")
        guard !terms.isEmpty else { return [] }
        return cards.flatMap { card -> [Match] in
            let base = (card.label + " " + card.discipline + " " + (card.venue ?? "")).normalized
            func matches(_ value: String) -> Bool { terms.allSatisfy { value.contains($0) } }
            let bouts = card.fights.reversed().filter { !$0.closed && matches(base + " " + $0.title.normalized) }
            if let main = card.main, matches(base) || (bouts.isEmpty && matches(card.name.normalized)) {
                return [Match(card: card, fight: main)]
            }
            return bouts.map { Match(card: card, fight: $0) }
        }
    }
}

private extension String {
    var normalized: String {
        folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "fr_FR"))
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: " ")
    }
}
