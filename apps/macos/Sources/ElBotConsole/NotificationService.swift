import Foundation
import UserNotifications

@MainActor
public final class NotificationService {
    private let isBundledApp: Bool
    private var requested = false

    public init() {
        self.isBundledApp = Bundle.main.bundleURL.pathExtension == "app"
            && Bundle.main.bundleIdentifier != nil
    }

    public func requestPermissionIfNeeded() {
        guard isBundledApp, !requested else { return }
        requested = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    public func notify(title: String, body: String, identifier: String) {
        guard isBundledApp else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }
}
