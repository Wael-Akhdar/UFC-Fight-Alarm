import Foundation

enum ProgrammeTests {
    static func check() throws {
        let data = Data("""
        {"apns":true, "missing":[], "events":[
          {"id":"card","sport":"mma","league":"UFC","name":"UFC: Test","city":"Dallas",
          "date":"2027-01-16T22:00Z","tracking":"results","fights":[
            {"id":"one","names":["First","Second"],"signal":"over","cardSegment":"prelims"},
            {"id":"two","names":["Third","Fourth"],"signal":"cancel","cardSegment":"prelims"},
            {"id":"three","names":["Yair Rodriguez","Steve Garcia"],"signal":"wait","cardSegment":"main"},
            {"id":"four","names":["Quillan Salkilld","Benoît Saint Denis"],"signal":"wait","cardSegment":"main"}]}
        ]}
        """.utf8)
        let programme = try JSONDecoder().decode(Schedule.self, from: data)
        let card = programme.visible[0]
        let first = card.fights[2], last = card.fights[3]
        precondition(card.main == last && card.start != nil && card.rank == 1)
        precondition(card.before(last).count == 2 && card.progress(for: last).contains("1 combat"))
        precondition(card.guidance(for: first).contains("entrée"))
        precondition(card.guidance(for: last).contains("entrée"))
        precondition(Match.results([card], "dallas benoit").first?.fight.shortTitle == "Salkilld vs Saint Denis")
        precondition(Match.results([card], "garcia").map(\.id) == [first.id])
        precondition(Match.results([card], "Fourth").isEmpty)
        precondition(programme.refreshInterval(at: card.start!) == 4)
        precondition(programme.refreshInterval(at: card.start!.addingTimeInterval(-86400)) == 60)
        print("PASS  Search, chronological progress, cancelled fights and segment breaks")
    }
}
