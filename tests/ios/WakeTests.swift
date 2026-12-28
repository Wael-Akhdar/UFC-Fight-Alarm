import Foundation

@main @MainActor
struct WakeTests {
    static let app = UIApplication.shared
    static let delegate = Notifications()
    static let alarms = AlarmManager.shared

    static func programme(_ signal: String, stale: Bool = false, now: Date = Date()) -> Data {
        Data("""
        {"now":\(now.timeIntervalSince1970 * 1000),"apns":true,"missing":[],"events":[
          {"id":"card","sport":"mma","name":"Test","city":"","tracking":"results","stale":\(stale),
           "fights":[{"id":"fight","names":["A","B"],"signal":"\(signal)"}]}]}
        """.utf8)
    }

    static func push(_ item: Reminder, action: String = "next", sent: Date = Date()) async -> UIBackgroundFetchResult {
        let payload: [AnyHashable: Any] = ["receipt": item.watchID!, "action": action,
                                          "fight": item.fight, "sentAt": sent.timeIntervalSince1970 * 1000]
        return await withCheckedContinuation { continuation in
            delegate.application(app, didReceiveRemoteNotification: payload) { continuation.resume(returning: $0) }
        }
    }

    static func main() async throws {
        try ProgrammeTests.check()
        defer { UserDefaults.standard.removePersistentDomain(forName: UserDefaults.suite) }
        _ = delegate.application(app, didFinishLaunchingWithOptions: nil)
        let watch = Reminder(id: UUID(), title: "A vs B", fight: "fight", kind: .tracking,
                             date: Date().addingTimeInterval(3600), watchID: "opaque-receipt")
        let expired = Reminder(id: UUID(), title: "Test", fight: "test", kind: .tracking,
                               date: Date().addingTimeInterval(-91), watchID: "expired-test")
        UserDefaults.standard.set(try JSONEncoder().encode([watch, expired]), forKey: "reminders")
        UserDefaults.standard.set(programme("next"), forKey: "schedule")
        let store = Store.shared
        precondition(store.schedule != nil && store.reminders == [watch, expired])

        // Returning to the app must expire a missed test, never ring from cache.
        let late = await push(expired)
        precondition(late == .noData)
        app.applicationState = .active
        Server.events = programme("next", now: Date().addingTimeInterval(-360))
        await store.refresh()
        precondition(store.error != nil && store.reminders == [watch] && store.offline)
        store.error = nil
        for feed in [programme("next", stale: true), programme("time"), programme("wait")] {
            Server.events = feed
            await store.refresh()
        }
        var obsolete = watch
        obsolete.watchID = "old-receipt"
        let wrong = await push(obsolete)
        let delayed = await push(watch, sent: Date().addingTimeInterval(-360))
        precondition(wrong == .noData && delayed == .noData && alarms.attempts == 0)
        print("PASS  No alarms from cache, stale results, estimates or expired signals")

        app.applicationState = .background
        async let first = push(watch)
        async let duplicate = push(watch)
        let results = await [first, duplicate]
        precondition(results.contains(.newData) && alarms.active == [watch.id])
        app.applicationState = .active
        Server.events = programme("live")
        await store.refresh()
        precondition(alarms.attempts == 1 && store.reminders.first?.kind == .alarm)
        precondition(store.reminders.first!.date.timeIntervalSinceNow < 10)
        await store.remove(watch)
        precondition(store.reminders.isEmpty && alarms.active.isEmpty)
        print("PASS  Concurrent signals and a foreground refresh produce one immediate alarm")

        let test = Fight(id: "test", signal: "wait", names: ["Test"], photos: nil, est: nil)
        alarms.authorizationState = .denied
        await store.create(test, delegate: delegate)
        precondition(store.showSettings && store.reminders.isEmpty)
        alarms.authorizationState = .authorized
        for status in [409, 429, 503] {
            store.error = nil
            Server.rejection = status
            await store.create(test, delegate: delegate)
            precondition(store.error != nil && !store.showSettings && store.reminders.isEmpty && !store.busy)
        }
        store.error = nil
        Server.rejection = nil
        await store.create(test, delegate: delegate)
        let probe = store.reminders.first!
        precondition(probe.kind == .tracking && alarms.attempts == 1)
        alarms.duringSchedule = { await store.remove(probe) }
        let cancelled = await push(probe)
        let retry = await push(probe)
        precondition(cancelled == .noData && retry == .noData && alarms.attempts == 2)
        precondition(alarms.active.isEmpty && store.reminders.isEmpty)
        print("PASS  Failed activation, manual test awaiting APNs and cancellation while scheduling")

        await store.create(test, delegate: delegate)
        let receipt = store.reminders.first!.watchID!
        alarms.duringSchedule = { throw URLError(.timedOut) }
        let notification = UNNotification(userInfo: ["receipt": receipt, "fight": "test", "action": "next"])
        let fallback = await delegate.userNotificationCenter(.current(), willPresent: notification)
        precondition(fallback.contains(.sound) && store.error != nil && store.reminders.isEmpty)
        precondition(Server.deleted.filter { $0 == watch.watchID }.count == 1)
        print("PASS  Audible fallback if AlarmKit fails and one acknowledgement per successful watch")

        alarms.duringSchedule = nil
        store.error = nil
        Server.events = programme("wait")
        await store.refresh()
        let fight = store.schedule!.events[0].fights[0]
        await store.create(fight, delegate: delegate)
        await store.refresh()
        precondition(alarms.active.isEmpty && store.reminders.first?.kind == .tracking)
        Server.events = programme("live")
        await store.refresh()
        precondition(alarms.active.count == 1 && store.reminders.first?.kind == .alarm)
        print("PASS  A fresh live result wakes the phone without a push")
    }
}
