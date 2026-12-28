import AlarmKit
import Network
import SwiftUI
import UIKit
import UserNotifications

struct FightMetadata: AlarmMetadata { let fight: String }

// Keep only value types across the notification delegate / MainActor boundary.
private struct FightSignal: Sendable {
    let receipt: String
    let fight: String
    let action: String
    let sentAt: Date?

    init?(_ info: [AnyHashable: Any]) {
        guard let receipt = info["receipt"] as? String, !receipt.isEmpty,
              let fight = info["fight"] as? String, let action = info["action"] as? String else { return nil }
        self.receipt = receipt
        self.fight = fight
        self.action = action
        self.sentAt = (info["sentAt"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000) }
    }
}

@MainActor
final class Notifications: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private var timeout: Task<Void, Never>?
    private var registration: CheckedContinuation<String, Error>?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        guard let signal = FightSignal(notification.request.content.userInfo) else { return [.banner, .sound, .list] }
        // Keep the audible push as a fallback when AlarmKit can't schedule.
        switch await Store.shared.receive(signal) {
        case .noData: return []
        case .newData: return [.banner, .list]
        default: return [.banner, .sound, .list]
        }
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completion: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let signal = FightSignal(userInfo) else {
            completion(.noData)
            return
        }
        Task {
            let result = await Store.shared.receive(signal)
            completion(result)
        }
    }

    func watch(_ fight: String) async throws -> String {
        // Registration is independent of whether notification banners are enabled.
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        let token = try await deviceToken()
        let target: [String: Any] = ["channel": "ios", "sandbox": sandbox, "token": token, "liveOnly": true, "fallbackSound": true]
        let data = try await Server.request("api/alerts", method: "POST", body: ["fight": fight, "target": target])
        let receipt = try JSONDecoder().decode(Server.Receipt.self, from: data).id
        guard !receipt.isEmpty else { throw URLError(.badServerResponse) }
        return receipt
    }

    func deviceToken() async throws -> String {
        guard registration == nil else { throw URLError(.resourceUnavailable) }
        return try await withCheckedThrowingContinuation { continuation in
            registration = continuation
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                self?.finishRegistration(.failure(URLError(.timedOut)))
            }
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    private func finishRegistration(_ result: Result<String, Error>) {
        timeout?.cancel()
        timeout = nil
        let pending = registration
        registration = nil
        pending?.resume(with: result)
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
        finishRegistration(.success(data.map { String(format: "%02x", $0) }.joined()))
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        finishRegistration(.failure(error))
    }
}

@MainActor
final class Store: ObservableObject {
    static let shared = Store()

    @Published var confirmation: String?
    @Published private(set) var lastSuccessfulTest: Date?
    @Published var schedule: Schedule?
    @Published var error: String? {
        didSet { if error == nil && showSettings { showSettings = false } }
    }
    @Published private(set) var showSettings = false
    @Published var busy = false
    @Published var offline = false
    @Published private(set) var lastUpdated: Date?
    @Published private(set) var pendingFightID: String?
    @Published private(set) var pendingCancellations = 0
    @Published private(set) var reminders: [Reminder] = [] {
        didSet {
            if oldValue != reminders, let data = try? JSONEncoder().encode(reminders) {
                UserDefaults.standard.set(data, forKey: "reminders")
            }
        }
    }

    private let network = NWPathMonitor()
    private var disconnected = false
    private var refreshTask: Task<Void, Never>?
    private var persistedAt: Date?
    private var ringing: [UUID: Task<UIBackgroundFetchResult, Never>] = [:]
    private var failedAlarms = Set<UUID>()
    private var pendingSignal: FightSignal?
    private var testTimeout: Task<Void, Never>?
    private let testLifetime: TimeInterval = 90
    private let watchGrace: TimeInterval = 12 * 60 * 60
    private let maxSignalAge: TimeInterval = 5 * 60
    private var deletionQueue: [String: Date] = [:]
    private var retryAfter = Date.distantPast
    private var deleting = false

    init() {
        let defaults = UserDefaults.standard
        // Draw the previous schedule immediately. Only fresh responses can trigger alarms.
        if let data = defaults.data(forKey: "schedule"),
           let cached = try? JSONDecoder().decode(Schedule.self, from: data) {
            schedule = cached
            lastUpdated = cached.now.map { Date(timeIntervalSince1970: $0 / 1000) }
            persistedAt = lastUpdated
        }
        if let data = defaults.data(forKey: "reminders"),
           let saved = try? JSONDecoder().decode([Reminder].self, from: data) { reminders = saved }
        deletionQueue = defaults.dictionary(forKey: "pendingDeletes") as? [String: Date] ?? [:]
        pendingCancellations = deletionQueue.count
        if let test = reminders.first(where: { $0.fight == "test" && $0.kind == .tracking }) {
            monitorTest(test)
        }

        network.pathUpdateHandler = { [weak self] path in
            let disconnected = path.status == .unsatisfied
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.disconnected = disconnected
                if disconnected {
                    if !self.offline { self.offline = true }
                } else if self.offline && UIApplication.shared.applicationState == .active {
                    // An in-flight request may still be failing on the old connection.
                    await self.refreshTask?.value
                    self.retryAfter = .distantPast
                    if self.offline { await self.refresh() }
                }
            }
        }
        network.start(queue: .main)
        Task { [weak self] in
            for await _ in AlarmManager.shared.alarmUpdates {
                guard let self else { return }
                self.reconcileAlarms()
            }
        }
    }

    deinit {
        network.cancel()
        testTimeout?.cancel()
    }

    // Foreground polling, pull-to-refresh and network recovery share one request.
    func refresh() async {
        // A request started before suspension can still be running on resume.
        await expireTestIfNeeded()
        if let current = refreshTask { return await current.value }
        let current = Task {
            defer { refreshTask = nil }
            await loadSchedule()
        }
        refreshTask = current
        await current.value
    }

    private func loadSchedule() async {
        reconcileAlarms()
        let now = Date()
        let expired = reminders.filter { item in
            switch item.kind {
            case .alarm: return false
            case .local: return item.date < now
            case .push, .tracking: return item.fight != "test" && item.date.addingTimeInterval(watchGrace) < now
            }
        }
        if !expired.isEmpty {
            reminders.removeAll { expired.contains($0) }
            failedAlarms.subtract(expired.map(\.id))
        }
        guard !disconnected else { return }
        retryDeletions()
        do {
            let data = try await Server.request("api/events")
            guard !disconnected else { return }
            let snapshot = try JSONDecoder().decode(Schedule.self, from: data)
            let timestamp = snapshot.now.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
            guard timestamp.timeIntervalSinceNow >= -maxSignalAge else {
                if !offline { offline = true }
                return
            }
            if offline { offline = false }
            if let lastUpdated, timestamp < lastUpdated, lastUpdated <= Date() { return }
            let changed = schedule?.events != snapshot.events || schedule?.apns != snapshot.apns ||
                schedule?.missing != snapshot.missing
            if changed { schedule = snapshot }
            if changed || timestamp.timeIntervalSince(persistedAt ?? .distantPast) >= 300 {
                UserDefaults.standard.set(data, forKey: "schedule")
                persistedAt = timestamp
            }
            if lastUpdated != timestamp { lastUpdated = timestamp }
            for item in reminders where item.fight != "test" {
                guard let card = snapshot.events.first(where: { $0.fights.contains { $0.id == item.fight } }),
                      card.stale != true, let fight = card.fights.first(where: { $0.id == item.fight }) else { continue }
                if item.kind == .tracking {
                    await handle(item, action: fight.signal)
                } else if ["cancel", "over"].contains(fight.signal) && (item.kind == .push || item.date > Date()) {
                    await remove(item)
                }
            }
        } catch {
            if !offline { offline = true }
        }
    }

    // A test follows the exact same APNs → AlarmKit path as a fight. This timer
    // only reports missing delivery. Recheck on resume in case iOS suspended us.
    private func monitorTest(_ item: Reminder) {
        testTimeout?.cancel()
        let remaining = max(0, item.date.addingTimeInterval(testLifetime).timeIntervalSinceNow)
        testTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            await self?.expireTestIfNeeded()
        }
    }

    private func expireTestIfNeeded() async {
        guard UIApplication.shared.applicationState == .active,
              let test = reminders.first(where: { $0.fight == "test" && $0.kind == .tracking }),
              test.date.addingTimeInterval(testLifetime) <= Date(), ringing[test.id] == nil else { return }
        await remove(test)
        report("Le signal de test n’est pas arrivé à temps. Vérifie ta connexion et l’actualisation en arrière-plan de Ringside, puis réessaie sans fermer l’app.", settings: true)
    }

    private func reconcileAlarms() {
        guard reminders.contains(where: { $0.kind == .alarm }),
              let alarms = try? AlarmManager.shared.alarms else { return }
        let ids = Set(alarms.map(\.id))
        let removed = reminders.filter { $0.kind == .alarm && !ids.contains($0.id) }
        guard !removed.isEmpty else { return }
        reminders.removeAll { removed.contains($0) }
        for item in removed { enqueueDeletion(item) }
    }

    private func scheduleAlarm(_ item: Reminder) async throws {
        let alert = AlarmPresentation.Alert(title: "\(item.title)",
            stopButton: AlarmButton(text: "Arrêter", textColor: .white, systemImageName: "stop.fill"))
        let attributes = AlarmAttributes(presentation: AlarmPresentation(alert: alert),
            metadata: FightMetadata(fight: item.fight), tintColor: Color.lime)
        let configuration = AlarmManager.AlarmConfiguration<FightMetadata>.alarm(
            schedule: .fixed(item.date), attributes: attributes)
        guard item.date > Date() else { throw URLError(.timedOut) }
        _ = try await AlarmManager.shared.schedule(id: item.id, configuration: configuration)
    }

    fileprivate func receive(_ signal: FightSignal) async -> UIBackgroundFetchResult {
        if let sent = signal.sentAt, sent.timeIntervalSinceNow < -maxSignalAge { return .noData }
        guard let item = reminders.first(where: {
            $0.kind == .tracking && $0.watchID == signal.receipt && $0.fight == signal.fight
        }) else {
            // A very fast result can arrive before the enrollment response.
            if pendingFightID == signal.fight {
                pendingSignal = signal
                return .failed
            }
            return .noData
        }
        return await handle(item, action: signal.action)
    }

    @discardableResult
    func handle(_ item: Reminder, action: String) async -> UIBackgroundFetchResult {
        guard item.kind == .tracking, reminders.contains(item) else { return .noData }
        if item.fight == "test" && item.date.addingTimeInterval(testLifetime) <= Date() {
            await expireTestIfNeeded()
            return .noData
        }
        if ["cancel", "over"].contains(action) || item.date.addingTimeInterval(watchGrace) < Date() {
            await remove(item)
            return .newData
        }
        guard ["next", "live"].contains(action) else { return .noData }
        if let current = ringing[item.id] { return await current.value }
        if failedAlarms.contains(item.id) && AlarmManager.shared.authorizationState == .denied { return .failed }
        // APNs and the foreground refresh can report the same result concurrently.
        let task = Task<UIBackgroundFetchResult, Never> {
            defer { ringing[item.id] = nil }
            guard reminders.contains(item) else { return .noData }
            let alarm = Reminder(id: item.id, title: item.title, fight: item.fight, kind: .alarm,
                                 date: Date().addingTimeInterval(3))
            do {
                try await scheduleAlarm(alarm)
                guard let index = reminders.firstIndex(of: item) else {
                    try? AlarmManager.shared.cancel(id: alarm.id)
                    return .noData
                }
                reminders[index] = alarm
                failedAlarms.remove(item.id)
                if item.fight == "test" {
                    lastSuccessfulTest = Date()
                    finishTest()
                }
                enqueueDeletion(item)
                return .newData
            } catch {
                guard reminders.contains(item) else { return .noData }
                // Polling can retry transient failures without repeating the same dialog.
                guard failedAlarms.insert(item.id).inserted else { return .failed }
                if item.fight == "test" { await remove(item) }
                if AlarmManager.shared.authorizationState == .denied {
                    reportAlarmPermission()
                } else {
                    report("Signal reçu, mais l’iPhone n’a pas pu lancer le réveil. Vérifie les alarmes de Ringside dans Réglages.", settings: true)
                }
                return .failed
            }
        }
        ringing[item.id] = task
        return await task.value
    }

    func create(_ fight: Fight, delegate: Notifications) async {
        guard !busy else { return }
        reconcileAlarms()
        let test = fight.id == "test"
        guard !reminders.contains(where: { $0.fight == fight.id && (test || $0.kind == .tracking) }) else { return }
        busy = true
        pendingFightID = fight.id
        defer {
            busy = false
            pendingFightID = nil
            pendingSignal = nil
        }
        do {
            guard try await AlarmManager.shared.requestAuthorization() == .authorized else {
                reportAlarmPermission()
                return
            }
            let receipt = try await delegate.watch(fight.id)
            let item = Reminder(id: UUID(), title: fight.title, fight: fight.id, kind: .tracking,
                                date: test ? Date() : (fight.date ?? Date()), watchID: receipt)
            reminders.append(item)
            if test {
                lastSuccessfulTest = nil
                monitorTest(item)
                confirmation = "Verrouille ton iPhone maintenant. Ringside enverra le signal de test dans environ 20 secondes."
            }
            // Existing fixed alarms are only replaced after live tracking was accepted.
            for old in reminders where old.fight == fight.id && old.id != item.id {
                await remove(old)
            }
            if let signal = pendingSignal, signal.receipt == receipt {
                _ = await receive(signal)
            }
            if !test { Task { await refresh() } }
        } catch let failure as Server.HTTPError {
            switch failure.status {
            case 409:
                report(test ? "Le test n’a pas pu démarrer. Réessaie dans un instant." :
                    "Ce combat est peut-être déjà en cours ou son suivi est indisponible. Le programme va s’actualiser.")
                if !test { Task { await refresh() } }
            case 429:
                report("Trop de demandes en peu de temps. Attends une minute avant de réessayer.")
            case 503:
                report("Le service de réveil est temporairement indisponible. Réessaie dans quelques minutes.")
            default:
                report("Le serveur n’a pas confirmé l’activation du réveil. Réessaie dans un instant.")
            }
        } catch {
            if AlarmManager.shared.authorizationState == .denied {
                reportAlarmPermission()
            } else {
                report("Réveil non activé. Vérifie ta connexion et réessaie.")
            }
        }
    }

    private func report(_ message: String, settings: Bool = false) {
        showSettings = settings
        error = message
    }

    private func reportAlarmPermission() {
        report("Autorise les alarmes de Ringside dans Réglages pour que ton iPhone puisse sonner.", settings: true)
    }

    private func finishTest() {
        testTimeout?.cancel()
        testTimeout = nil
        confirmation = nil
    }

    func remove(_ item: Reminder) async {
        guard let current = reminders.first(where: { $0.id == item.id }) else { return }
        if current.kind == .alarm {
            do {
                try AlarmManager.shared.cancel(id: current.id)
            } catch {
                if (try? AlarmManager.shared.alarms.contains { $0.id == current.id }) != false {
                    report("L’iPhone n’a pas pu annuler ce réveil. Réessaie dans un instant.")
                    return
                }
            }
        } else if current.kind == .local {
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [current.id.uuidString])
        }
        // Invalidate locally before any suspension. A late push must never restore a cancelled alarm.
        reminders.removeAll { $0.id == current.id }
        failedAlarms.remove(current.id)
        if current.fight == "test" { finishTest() }
        enqueueDeletion(current)
    }

    private func enqueueDeletion(_ item: Reminder) {
        guard let receipt = item.watchID, !receipt.isEmpty,
              !reminders.contains(where: { $0.watchID == receipt }) else { return }
        deletionQueue[receipt] = max(item.date, Date()).addingTimeInterval(watchGrace)
        UserDefaults.standard.set(deletionQueue, forKey: "pendingDeletes")
        retryAfter = .distantPast
        if disconnected { pendingCancellations = deletionQueue.count }
        retryDeletions()
    }

    private func retryDeletions() {
        guard !deleting, !disconnected, !deletionQueue.isEmpty, retryAfter <= Date() else { return }
        deleting = true
        Task {
            defer {
                deleting = false
                if pendingCancellations != deletionQueue.count { pendingCancellations = deletionQueue.count }
            }
            var attempted = Set<String>()
            while let receipt = deletionQueue.keys.first(where: { !attempted.contains($0) }) {
                attempted.insert(receipt)
                if let expiry = deletionQueue[receipt], expiry > Date() {
                    do {
                        _ = try await Server.request("api/alerts", method: "DELETE", body: ["id": receipt])
                    } catch is Server.HTTPError {
                        retryAfter = Date().addingTimeInterval(30)
                        continue
                    } catch { continue }
                }
                deletionQueue.removeValue(forKey: receipt)
                UserDefaults.standard.set(deletionQueue, forKey: "pendingDeletes")
            }
        }
    }
}
