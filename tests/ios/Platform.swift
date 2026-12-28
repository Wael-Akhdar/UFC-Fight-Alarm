import Foundation

// Only the surface used by Alerts.swift. Everything stays local to the test process.
enum UserDefaults {
    static let suite = "Ringside.Tests." + UUID().uuidString
    static let standard = Foundation.UserDefaults(suiteName: suite)!
}

@MainActor enum Server {
    struct HTTPError: Error { let status: Int }
    struct Receipt: Decodable { let id: String }
    static var events = Data()
    static var rejection: Int?
    static var deleted = [String]()

    static func request(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        switch (path, method) {
        case ("api/events", "GET"): return events
        case ("api/alerts", "DELETE"):
            deleted.append(body!["id"] as! String)
            return Data()
        case ("api/alerts", "POST"):
            let target = body!["target"] as! [String: Any]
            precondition(target["liveOnly"] as? Bool == true && target["channel"] as? String == "ios")
            if let rejection { throw HTTPError(status: rejection) }
            return try JSONSerialization.data(withJSONObject: ["id": UUID().uuidString])
        default: fatalError("Unexpected \(method) \(path)")
        }
    }
}

@MainActor final class AlarmManager {
    static let shared = AlarmManager()
    enum Authorization { case authorized, denied }
    var authorizationState = Authorization.authorized
    func requestAuthorization() async throws -> Authorization { authorizationState }

    struct Alarm { let id: UUID }
    var alarms: [Alarm] { get throws { active.map { Alarm(id: $0) } } }
    var alarmUpdates: AsyncStream<[Alarm]> { AsyncStream { $0.finish() } }
    var active = Set<UUID>()
    var attempts = 0
    var duringSchedule: (() async throws -> Void)?
    func cancel(id: UUID) throws { active.remove(id) }
    func schedule<T>(id: UUID, configuration: AlarmConfiguration<T>) async throws -> Alarm {
        attempts += 1
        try await duringSchedule?()
        active.insert(id)
        return Alarm(id: id)
    }
    enum Time { case fixed(Date) }
    enum AlarmConfiguration<T> { case alarm(schedule: Time, attributes: AlarmAttributes<T>) }
}

protocol AlarmMetadata {}
enum Color { case lime, white }
struct AlarmButton { let text: String, textColor: Color, systemImageName: String }
struct AlarmPresentation {
    struct Alert { let title: String, stopButton: AlarmButton }
    let alert: Alert
}
struct AlarmAttributes<T> { let presentation: AlarmPresentation, metadata: T, tintColor: Color }
protocol ObservableObject {}
@propertyWrapper struct Published<T> { var wrappedValue: T }
final class NWPathMonitor {
    struct Path { enum Status { case satisfied, unsatisfied }; let status: Status }
    var pathUpdateHandler: ((Path) -> Void)?
    func start(queue: DispatchQueue) {}
    func cancel() {}
}

protocol UIApplicationDelegate {}
protocol UNUserNotificationCenterDelegate {}
enum UIBackgroundFetchResult { case newData, noData, failed }
enum Option { case banner, sound, list, alert }
typealias UNNotificationPresentationOptions = Set<Option>
struct UNNotification {
    var request: Self { self }
    var content: Self { self }
    let userInfo: [AnyHashable: Any]
}
final class UNUserNotificationCenter {
    private static let instance = UNUserNotificationCenter()
    static func current() -> UNUserNotificationCenter { instance }
    var delegate: Notifications?
    func requestAuthorization(options: Set<Option>) async throws -> Bool { true }
    func removePendingNotificationRequests(withIdentifiers: [String]) {}
}
@MainActor final class UIApplication {
    static let shared = UIApplication()
    typealias LaunchOptionsKey = String
    enum State { case active, background }
    var applicationState = State.background
    func registerForRemoteNotifications() {
        let token = Data(repeating: 0x11, count: 32)
        UNUserNotificationCenter.current().delegate!.application(self, didRegisterForRemoteNotificationsWithDeviceToken: token)
    }
}
