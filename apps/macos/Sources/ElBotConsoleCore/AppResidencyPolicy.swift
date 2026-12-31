import Foundation

public enum AppDockMode: Equatable, Sendable {
    case regular
    case accessory
}

public enum LoginItemState: Equatable, Sendable {
    case enabled
    case notRegistered
    case requiresApproval
    case unavailable

    public var isActive: Bool {
        self == .enabled || self == .requiresApproval
    }

    public var needsSystemApproval: Bool {
        self == .requiresApproval
    }

    public var label: String {
        switch self {
        case .enabled: "已开启"
        case .notRegistered: "未开启"
        case .requiresApproval: "需在系统设置允许"
        case .unavailable: "需从 .app 启动"
        }
    }
}

public enum AppResidencyPolicy {
    public static func desiredDockMode(
        hideDockWhenWindowsClosed: Bool,
        hasVisibleOrMiniaturizedStandardWindow: Bool
    ) -> AppDockMode {
        if hideDockWhenWindowsClosed && !hasVisibleOrMiniaturizedStandardWindow {
            return .accessory
        }
        return .regular
    }
}
