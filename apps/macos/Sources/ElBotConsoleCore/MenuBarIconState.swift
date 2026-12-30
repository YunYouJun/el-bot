import Foundation

public enum MenuBarIconState: String, CaseIterable, Equatable, Hashable, Sendable {
    case idle
    case operating
    case paused
    case pendingApproval
    case offline

    public static func resolve(
        runnerPaused: Bool,
        isAIOperating: Bool,
        isDaemonConnected: Bool,
        isRunnerRunning: Bool,
        daemonPaused: Bool,
        pendingApprovalCount: Int
    ) -> MenuBarIconState {
        if runnerPaused { return .paused }
        if isAIOperating { return .operating }
        if !isDaemonConnected && !isRunnerRunning { return .offline }
        if daemonPaused { return .paused }
        if pendingApprovalCount > 0 { return .pendingApproval }
        return .idle
    }

    public var accessibilityLabel: String {
        switch self {
        case .idle:
            "el-bot 在线"
        case .operating:
            "el-bot 正在执行 AI 任务"
        case .paused:
            "el-bot 已暂停"
        case .pendingApproval:
            "el-bot 有待审批任务"
        case .offline:
            "el-bot 离线"
        }
    }
}
