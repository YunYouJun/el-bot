import AppKit
import ElBotConsoleCore
import ServiceManagement

@MainActor
enum LoginItemManager {
    static var isAppBundle: Bool {
        Bundle.main.bundlePath.hasSuffix(".app")
    }

    static func currentState() -> LoginItemState {
        guard isAppBundle else { return .unavailable }
        switch SMAppService.mainApp.status {
        case .enabled:
            return .enabled
        case .requiresApproval:
            return .requiresApproval
        case .notRegistered:
            return .notRegistered
        case .notFound:
            return .unavailable
        @unknown default:
            return .notRegistered
        }
    }

    static func setEnabled(_ enabled: Bool) throws -> LoginItemState {
        guard isAppBundle else { return .unavailable }
        if enabled {
            try SMAppService.mainApp.register()
        } else {
            try SMAppService.mainApp.unregister()
        }
        return currentState()
    }

    static func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}

@MainActor
enum WindowResidencyHelper {
    static func isStandardAppWindow(_ window: NSWindow) -> Bool {
        guard window.level == .normal,
              !(window is NSPanel),
              window.styleMask.contains(.titled),
              window.canBecomeMain || window.canBecomeKey
        else {
            return false
        }
        let className = NSStringFromClass(type(of: window))
        if className.contains("StatusBar") || className.contains("MenuBarExtra") || className.contains("Popover") {
            return false
        }
        return true
    }

    static func hasActiveStandardWindow(excluding closingWindow: NSWindow? = nil) -> Bool {
        NSApp?.windows.contains {
            $0 !== closingWindow && isStandardAppWindow($0) && ($0.isVisible || $0.isMiniaturized)
        } ?? false
    }
}
