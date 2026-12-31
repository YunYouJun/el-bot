import AppKit
import ElBotConsoleCore
import Foundation
import Observation

public enum ConsoleSection: String, CaseIterable, Identifiable {
    case runner
    case tasks
    case health
    case routing
    case personas
    case cloudDSH
    case ai

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .runner: "AI 执行预览"
        case .tasks: "任务流水线"
        case .health: "通道与健康"
        case .routing: "路由与策略"
        case .personas: "人物卡"
        case .cloudDSH: "云端 DSH"
        case .ai: "AI / CLI 接入"
        }
    }

    public var symbol: String {
        switch self {
        case .runner: "sparkles.rectangle.stack"
        case .tasks: "tray.full"
        case .health: "waveform.path.ecg"
        case .routing: "arrow.triangle.branch"
        case .personas: "person.text.rectangle"
        case .cloudDSH: "cloud"
        case .ai: "terminal"
        }
    }
}

public enum ConsoleSectionGroup: String, CaseIterable, Identifiable {
    case workspace
    case configuration
    case extensions

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .workspace: "工作台"
        case .configuration: "配置"
        case .extensions: "扩展"
        }
    }

    public var sections: [ConsoleSection] {
        switch self {
        case .workspace: [.runner, .tasks, .health]
        case .configuration: [.routing, .personas]
        case .extensions: [.cloudDSH, .ai]
        }
    }
}

public enum LogSourceTab: String, CaseIterable, Identifiable {
    case runner
    case daemon
    case codex

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .runner: "AI Runner"
        case .daemon: "Daemon"
        case .codex: "el-bot Codex"
        }
    }
}

public enum TaskFilter: String, CaseIterable, Identifiable {
    case all
    case pendingApproval = "pending_approval"
    case active
    case completed
    case failed
    case cancelled

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .all: "全部"
        case .pendingApproval: "待审批"
        case .active: "执行中"
        case .completed: "已完成"
        case .failed: "失败"
        case .cancelled: "已取消"
        }
    }
}

public enum RunnerInspectorTab: String, CaseIterable, Identifiable {
    case output
    case worktree
    case logs

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .output: "实时输出"
        case .worktree: "Worktree 改动"
        case .logs: "Runner 日志"
        }
    }
}

public enum SettingsTab: String, CaseIterable, Hashable, Identifiable {
    case general
    case paths
    case execution

    public var id: String { rawValue }
}

public enum ConnectionState: Equatable {
    case disconnected
    case connecting
    case connected
    case error(String)

    public var isConnected: Bool {
        if case .connected = self { return true }
        return false
    }

    public var label: String {
        switch self {
        case .disconnected: "Daemon 未启动"
        case .connecting: "连接中…"
        case .connected: "实时已连接"
        case .error: "连接异常"
        }
    }
}

@MainActor
@Observable
public final class ConsoleStore {
    public private(set) var paths: DaemonPaths
    public private(set) var launcher: DaemonLauncher
    public private(set) var runnerBridge: RunnerBridge
    public private(set) var codexBridge: CodexBridge
    public private(set) var personaBridge: PersonaBridge
    private let notifications = NotificationService()

    private static let suppressAIGlowKey = "elbot.suppressAIGlow"
    private static let hideDockWhenWindowsClosedKey = "elbot.hideDockWhenWindowsClosed"

    public var pathOverrides: ConsolePathOverrides
    var dshStore: DSHCompanionStore?
    public var connectionState: ConnectionState = .disconnected
    public var isStartingDaemon = false
    public var isRunnerActionBusy = false
    public var isCodexActionBusy = false
    public var suppressAIGlow: Bool {
        didSet {
            UserDefaults.standard.set(suppressAIGlow, forKey: Self.suppressAIGlowKey)
        }
    }
    public var hideDockWhenWindowsClosed: Bool {
        didSet {
            UserDefaults.standard.set(hideDockWhenWindowsClosed, forKey: Self.hideDockWhenWindowsClosedKey)
            syncActivationPolicy()
        }
    }
    public private(set) var loginItemState: LoginItemState = .unavailable
    public private(set) var loginItemError: String?
    public var isLoginItemEnabled: Bool { loginItemState.isActive }
    public var activeOperationsCount = 0
    public var activeSection: ConsoleSection = .runner {
        didSet {
            if activeSection == .cloudDSH {
                ensureDSHStore()
            } else {
                dshStore?.suspendForLowMemory()
            }
        }
    }
    public var selectedSettingsTab: SettingsTab = .general
    public var runnerInspectorTab: RunnerInspectorTab = .output
    public var statusFilter: TaskFilter = .all
    public var searchText = ""
    public var logLevelFilter = "all"
    public var showingNewTaskSheet = false
    public var isMainWindowVisible = false
    public var isLogsWindowVisible = false
    public var isSettingsWindowVisible = false
    public var activeLogSource: LogSourceTab = .runner
    public var isAppActive = false

    public var runnerStatus: RunnerStatusSnapshot = .stopped
    public var runnerConfig: RunnerConfigSummary?
    public var runnerLogs: [String] = []
    public var runnerLogsText = ""
    public var selectedRecentRunID: String?
    public var worktreePreview: WorktreePreview?

    public var codexStatus: CodexStatusSnapshot = .stopped
    public var codexLogsText = ""
    public var codexPreferences: CodexReplyPreferences?
    public var isLoadingCodexPreferences = false
    public var codexPreferencesError: String?

    public var personaLibrary: PersonaLibraryState = .empty
    public var selectedPersonaID: String?
    public var selectedPersonaRevisionHash: String?
    public var selectedPersonaMarkdown: String?
    public var isPersonaBusy = false
    public var personaError: String?

    var desktopTools: [DesktopToolEntry] = []

    public var paused = false
    public var pid: Int?
    public var port: Int?
    public var baseURL = ""
    public var configPath = ""
    public var tokenFile = ""
    public var channels: [ChannelHealth] = []
    public var paseo = PaseoHealth(available: false)
    public var tasks: [TaskRecord] = []
    public var selectedTaskID: String?
    public var selectedTaskEvents: [TaskTimelineEvent] = []
    public var routing = RoutingConfig()
    public var routingDraft = RoutingConfig()
    public var hasUnsavedRouting = false
    public var logs: [DaemonLogEntry] = []
    public var projectGitHubURLs: [String: String] = [:]
    public var isInspectingSmartsheet = false
    public var smartsheetPickerProjectName: String?
    public var smartsheetInspection: SmartsheetInspectResponse?
    public var selectedSmartsheetSheetTitle: String = ""

    public var toastMessage: String?

    private var client: DaemonAPIClient?
    private var monitorTask: Task<Void, Never>?
    private var runnerMonitorTask: Task<Void, Never>?
    private var runnerSleepTask: Task<Void, Never>?
    private var notificationTasks: [Task<Void, Never>] = []
    private var toastTask: Task<Void, Never>?
    private var lastTaskStates: [String: (TaskStatus, String?)] = [:]
    private var runnerCompletionTracker = RunnerCompletionTracker()
    private var hydratedOnce = false
    private var lastInspectedWorkdir: String?
    private var lastConfigFingerprint: FileFingerprint?
    private var lastLogFingerprint: FileFingerprint?
    private var lastCodexLogFingerprint: FileFingerprint?
    private var lastWorktreeInspectAt: Date = .distantPast
    private var isRefreshingRunner = false
    private var pendingRunnerRefresh: (includeWorktree: Bool, force: Bool)?
    private var resolvedGitHubPaths: Set<String> = []
    private var inFlightGitHubPaths: Set<String> = []

    public init(
        paths: DaemonPaths? = nil,
        runnerPaths: RunnerPaths? = nil,
        codexPaths: CodexPaths? = nil,
        overrides: ConsolePathOverrides? = nil
    ) {
        let loadedOverrides = overrides ?? ConsolePathOverrides.load()
        self.pathOverrides = loadedOverrides
        let resolvedDaemonPaths = paths ?? loadedOverrides.resolvedDaemonPaths()
        let resolvedRunnerPaths = runnerPaths ?? loadedOverrides.resolvedRunnerPaths()
        let resolvedCodexPaths = codexPaths ?? loadedOverrides.resolvedCodexPaths()
        let resolvedLauncher = loadedOverrides.makeLauncher()
        let finalLauncher = DaemonLauncher(
            paths: resolvedDaemonPaths,
            customNodePath: resolvedLauncher.customNodePath,
            customCliPath: resolvedLauncher.customCliPath
        )
        self.paths = resolvedDaemonPaths
        self.launcher = finalLauncher
        self.runnerBridge = RunnerBridge(paths: resolvedRunnerPaths, launcher: finalLauncher)
        self.codexBridge = CodexBridge(paths: resolvedCodexPaths, launcher: finalLauncher)
        self.personaBridge = PersonaBridge(paths: resolvedCodexPaths, launcher: finalLauncher)
        self.configPath = resolvedDaemonPaths.configFile.path
        self.tokenFile = resolvedDaemonPaths.tokenFile.path
        self.suppressAIGlow = UserDefaults.standard.bool(forKey: Self.suppressAIGlowKey)
        self.hideDockWhenWindowsClosed = UserDefaults.standard.object(forKey: Self.hideDockWhenWindowsClosedKey) == nil
            ? true
            : UserDefaults.standard.bool(forKey: Self.hideDockWhenWindowsClosedKey)
        self.loginItemState = LoginItemManager.currentState()
        self.dshStore = nil
        self.isAppActive = NSApp?.isActive ?? false
        self.runnerConfig = runnerBridge.readConfigSummary()
        self.lastConfigFingerprint = runnerBridge.fileFingerprint(at: resolvedRunnerPaths.configFile)
    }

    // MARK: - Derived State

    public var pendingApprovalTasks: [TaskRecord] {
        tasks.filter { $0.status == .pendingApproval }
    }

    public var pendingApprovalCount: Int {
        pendingApprovalTasks.count
    }

    public var runningCount: Int {
        tasks.filter { $0.status.isActive }.count
    }

    public var completedCount: Int {
        tasks.filter { $0.status == .completed }.count
    }

    public var wecomChannel: ChannelHealth? {
        channels.first { $0.channel == .wecom }
    }

    public var hasNeedsInput: Bool {
        tasks.contains { ($0.needsInputPrompt?.isEmpty == false) }
    }

    public var isRunnerConnected: Bool {
        runnerStatus.isRunning
    }

    public var isAgyAutoApproveEnabled: Bool {
        runnerStatus.isRunning ? runnerStatus.agyAutoApprove : (runnerConfig?.agyAutoApprove ?? false)
    }

    public var canToggleAgyAutoApprove: Bool {
        (runnerConfig?.listScope ?? "personal") == "personal"
    }

    public var selectedRecentRun: RunnerRecentRun? {
        guard let selectedRecentRunID else { return nil }
        return runnerStatus.recentRuns?.first { $0.id == selectedRecentRunID }
    }

    public var isAIOperating: Bool {
        isStartingDaemon || activeOperationsCount > 0 || runningCount > 0 || runnerStatus.busy || codexStatus.busy
    }

    public var activeAITask: TaskRecord? {
        tasks.first { $0.status.isActive }
    }

    public var aiMood: AIActivityMood {
        if isAIOperating { return .operating }
        if hasNeedsInput || pendingApprovalCount > 0 { return .waiting }
        if case .error = connectionState, !runnerStatus.isRunning, !codexStatus.isRunning { return .error }
        return .idle
    }

    public var effectiveAIMood: AIActivityMood {
        if suppressAIGlow && aiMood == .operating { return .idle }
        return aiMood
    }

    public var showsAIGlow: Bool {
        get { !suppressAIGlow }
        set { suppressAIGlow = !newValue }
    }

    public var menuBarIconState: MenuBarIconState {
        MenuBarIconState.resolve(
            runnerPaused: runnerStatus.paused,
            isAIOperating: isAIOperating,
            isDaemonConnected: connectionState.isConnected,
            isRunnerRunning: runnerStatus.isRunning || codexStatus.isRunning,
            daemonPaused: paused,
            pendingApprovalCount: pendingApprovalCount
        )
    }

    public var filteredTasks: [TaskRecord] {
        tasks.filter { task in
            switch statusFilter {
            case .all:
                break
            case .pendingApproval:
                if task.status != .pendingApproval { return false }
            case .active:
                if !task.status.isActive { return false }
            case .completed:
                if task.status != .completed { return false }
            case .failed:
                if task.status != .failed { return false }
            case .cancelled:
                if task.status != .cancelled { return false }
            }
            let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !query.isEmpty {
                let hay = "\(task.shortId) \(task.title) \(task.targetProject ?? "") \(task.rawText)".lowercased()
                if !hay.contains(query) { return false }
            }
            return true
        }
    }

    public var selectedTask: TaskRecord? {
        guard let selectedTaskID else { return nil }
        return tasks.first { $0.id == selectedTaskID }
    }

    public var filteredLogs: [DaemonLogEntry] {
        if logLevelFilter == "all" { return logs }
        return logs.filter { $0.level == logLevelFilter }
    }

    // MARK: - Lifecycle

    public func start() {
        notifications.requestPermissionIfNeeded()
        refreshLoginItemStatus()
        if notificationTasks.isEmpty {
            notificationTasks.append(Task { [weak self] in
                for await _ in NotificationCenter.default.notifications(named: NSApplication.didBecomeActiveNotification) {
                    guard let self else { break }
                    self.isAppActive = true
                    self.refreshLoginItemStatus()
                    self.wakeRunnerMonitor()
                }
            })
            notificationTasks.append(Task { [weak self] in
                for await _ in NotificationCenter.default.notifications(named: NSApplication.didResignActiveNotification) {
                    guard let self else { break }
                    self.isAppActive = false
                }
            })
            notificationTasks.append(Task { [weak self] in
                for await note in NotificationCenter.default.notifications(named: NSWindow.willCloseNotification) {
                    guard let self else { break }
                    if let window = note.object as? NSWindow, WindowResidencyHelper.isStandardAppWindow(window) {
                        self.syncActivationPolicy(excluding: window)
                        self.scheduleActivationPolicySync()
                    }
                }
            })
        }
        if monitorTask == nil {
            monitorTask = Task { [weak self] in
                await self?.runMonitorLoop()
            }
        }
        if runnerMonitorTask == nil {
            runnerMonitorTask = Task { [weak self] in
                await self?.runRunnerMonitorLoop()
            }
        }
        resolveKnownGitHubURLs()
    }

    public func stopMonitoring() {
        monitorTask?.cancel()
        monitorTask = nil
        runnerSleepTask?.cancel()
        runnerSleepTask = nil
        runnerMonitorTask?.cancel()
        runnerMonitorTask = nil
        for task in notificationTasks {
            task.cancel()
        }
        notificationTasks.removeAll()
    }

    @discardableResult
    func ensureDSHStore() -> DSHCompanionStore {
        if let existing = dshStore {
            return existing
        }
        let created = DSHCompanionStore(
            defaultServer: pathOverrides.dshServerURL,
            defaultSSHHost: pathOverrides.dshSSHHost,
            excludedSSHHosts: pathOverrides.dshExcludedSSHHosts
        )
        dshStore = created
        return created
    }

    func unloadDSH(silent: Bool = false) {
        let previous = dshStore
        dshStore = nil
        if activeSection == .cloudDSH {
            activeSection = .runner
        }
        if let previous {
            Task { await previous.shutdown() }
        }
        if !silent {
            showToast("已卸载云端 DSH 模块并释放内存")
        }
    }

    public func setMainWindowVisible(_ visible: Bool) {
        let changed = isMainWindowVisible != visible
        isMainWindowVisible = visible
        if visible && changed {
            wakeRunnerMonitor()
            Task { await refreshRunnerNow(force: true) }
        } else if !visible {
            unloadDSH(silent: true)
        }
        scheduleActivationPolicySync()
    }

    public func selectRunnerInspectorTab(_ tab: RunnerInspectorTab) {
        runnerInspectorTab = tab
        if tab == .logs || tab == .worktree {
            Task { await refreshRunnerNow(includeWorktree: tab == .worktree) }
        }
    }

    public func setLogsWindowVisible(_ visible: Bool) {
        let changed = isLogsWindowVisible != visible
        isLogsWindowVisible = visible
        if visible && changed {
            wakeRunnerMonitor()
            Task { await refreshRunnerNow(force: true) }
        }
        scheduleActivationPolicySync()
    }

    public func setSettingsWindowVisible(_ visible: Bool) {
        isSettingsWindowVisible = visible
        scheduleActivationPolicySync()
    }

    public func prepareForWindowPresentation() {
        if let app = NSApp, app.activationPolicy() != .regular {
            app.setActivationPolicy(.regular)
        }
    }

    public func syncActivationPolicy(excluding closingWindow: NSWindow? = nil) {
        guard let app = NSApp else { return }
        let hasWindow: Bool
        if let closingWindow {
            hasWindow = WindowResidencyHelper.hasActiveStandardWindow(excluding: closingWindow)
        } else {
            hasWindow = isMainWindowVisible
                || isLogsWindowVisible
                || isSettingsWindowVisible
                || WindowResidencyHelper.hasActiveStandardWindow()
        }
        let desired = AppResidencyPolicy.desiredDockMode(
            hideDockWhenWindowsClosed: hideDockWhenWindowsClosed,
            hasVisibleOrMiniaturizedStandardWindow: hasWindow
        )
        let policy: NSApplication.ActivationPolicy = desired == .accessory ? .accessory : .regular
        if app.activationPolicy() != policy {
            app.setActivationPolicy(policy)
        }
    }

    private func scheduleActivationPolicySync() {
        Task { @MainActor [weak self] in
            await Task.yield()
            self?.syncActivationPolicy()
        }
    }

    public func refreshLoginItemStatus() {
        let state = LoginItemManager.currentState()
        loginItemState = state
        if state == .enabled {
            loginItemError = nil
        }
    }

    public func setLoginItemEnabled(_ enabled: Bool) {
        do {
            let next = try LoginItemManager.setEnabled(enabled)
            loginItemState = next
            loginItemError = nil
            switch next {
            case .enabled:
                showToast("已开启开机自动启动")
            case .requiresApproval:
                showToast("已注册开机自启，请在系统设置「登录项」中允许")
            case .notRegistered:
                showToast("已关闭开机自动启动")
            case .unavailable:
                showToast("当前环境不支持注册登录项，请从 .app 启动")
            }
        } catch {
            loginItemState = LoginItemManager.currentState()
            loginItemError = error.localizedDescription
            showToast("设置开机自启失败：\(error.localizedDescription)")
        }
    }

    public func openLoginItemSettings() {
        LoginItemManager.openSystemSettings()
    }

    public func selectLogSource(_ source: LogSourceTab) {
        activeLogSource = source
        if isLogsWindowVisible {
            Task { await refreshRunnerNow(force: source != .daemon) }
        }
    }

    public func applyPathOverrides(_ next: ConsolePathOverrides) {
        next.save()
        pathOverrides = next
        let resolvedDaemonPaths = next.resolvedDaemonPaths()
        let resolvedRunnerPaths = next.resolvedRunnerPaths()
        let resolvedCodexPaths = next.resolvedCodexPaths()
        let resolvedLauncher = next.makeLauncher()
        paths = resolvedDaemonPaths
        launcher = resolvedLauncher
        runnerBridge = RunnerBridge(paths: resolvedRunnerPaths, launcher: resolvedLauncher)
        codexBridge = CodexBridge(paths: resolvedCodexPaths, launcher: resolvedLauncher)
        personaBridge = PersonaBridge(paths: resolvedCodexPaths, launcher: resolvedLauncher)
        configPath = resolvedDaemonPaths.configFile.path
        tokenFile = resolvedDaemonPaths.tokenFile.path
        lastConfigFingerprint = nil
        lastLogFingerprint = nil
        lastCodexLogFingerprint = nil
        lastInspectedWorkdir = nil
        worktreePreview = nil
        codexPreferences = nil
        codexPreferencesError = nil
        if !desktopTools.isEmpty {
            refreshDesktopTools()
        }
        dshStore?.updateDefaults(
            server: next.dshServerURL,
            sshHost: next.dshSSHHost,
            excludedSSHHosts: next.dshExcludedSSHHosts
        )
        reconnectNow()
        Task { await refreshRunnerNow(force: true) }
        if activeSection == .personas {
            Task { await loadPersonas() }
        }
        showToast("已保存并应用本机路径设置")
    }

    private func wakeRunnerMonitor() {
        runnerSleepTask?.cancel()
    }

    private func runnerPollIntervalNanoseconds() -> UInt64 {
        if isMainWindowVisible {
            if isAppActive {
                return runnerStatus.busy ? 2_500_000_000 : 5_000_000_000
            }
            return 8_000_000_000
        }
        return runnerStatus.busy ? 6_000_000_000 : 12_000_000_000
    }

    private func runRunnerMonitorLoop() async {
        await refreshRunnerNow(force: isMainWindowVisible)
        while !Task.isCancelled {
            let delayNs = runnerPollIntervalNanoseconds()
            let sleeper = Task<Void, Never> {
                try? await Task.sleep(nanoseconds: delayNs)
            }
            runnerSleepTask = sleeper
            await sleeper.value
            runnerSleepTask = nil
            if Task.isCancelled { break }
            await refreshRunnerNow()
        }
    }

    public func refreshRunnerNow(includeWorktree: Bool = false, force: Bool = false) async {
        if isRefreshingRunner {
            let prev = pendingRunnerRefresh ?? (includeWorktree: false, force: false)
            pendingRunnerRefresh = (includeWorktree: prev.includeWorktree || includeWorktree, force: prev.force || force)
            return
        }
        isRefreshingRunner = true
        defer { isRefreshingRunner = false }

        var nextIncludeWorktree = includeWorktree
        var nextForce = force
        while true {
            await performRunnerRefreshPass(includeWorktree: nextIncludeWorktree, force: nextForce)
            guard let pending = pendingRunnerRefresh else { break }
            pendingRunnerRefresh = nil
            nextIncludeWorktree = pending.includeWorktree
            nextForce = pending.force
        }
    }

    private func applyRunnerStatus(_ status: RunnerStatusSnapshot, reachable: Bool) {
        if runnerStatus != status {
            runnerStatus = status
        }
        let alerts = runnerCompletionTracker.observe(snapshot: status, reachable: reachable)
        for alert in alerts {
            notifications.notify(title: alert.title, body: alert.body, identifier: alert.identifier)
        }
    }

    private func performRunnerRefreshPass(includeWorktree: Bool, force: Bool) async {
        let statusResult = await runnerBridge.fetchStatusResult()
        let status = statusResult.snapshot
        applyRunnerStatus(status, reachable: statusResult.reachable)

        // Piggyback Codex status on the existing monitor pass (single stat syscall when stopped).
        let nextCodexStatus = await codexBridge.fetchStatus()
        if codexStatus != nextCodexStatus {
            codexStatus = nextCodexStatus
        }

        let cfgFingerprint = runnerBridge.fileFingerprint(at: runnerBridge.paths.configFile)
        if force || cfgFingerprint != lastConfigFingerprint {
            lastConfigFingerprint = cfgFingerprint
            let config = await runnerBridge.readConfigSummaryAsync()
            if runnerConfig != config {
                runnerConfig = config
            }
            if let repos = runnerConfig?.repos {
                resolveGitHubURLs(forPaths: Array(repos.values), force: force)
            }
        }

        let shouldReadLogs = force
            || (isMainWindowVisible && activeSection == .runner && runnerInspectorTab == .logs)
            || (isLogsWindowVisible && activeLogSource == .runner)
        if shouldReadLogs {
            let logFingerprint = runnerBridge.fileFingerprint(at: runnerBridge.paths.logFile)
            if force || logFingerprint != lastLogFingerprint {
                lastLogFingerprint = logFingerprint
                let tail = await runnerBridge.readLogTailAsync(maxLines: 120)
                if runnerLogs != tail {
                    runnerLogs = tail
                    runnerLogsText = tail.joined(separator: "\n")
                }
            }
        }

        let shouldReadCodexLogs = force || (isLogsWindowVisible && activeLogSource == .codex)
        if shouldReadCodexLogs {
            let codexFingerprint = codexBridge.fileFingerprint(at: codexBridge.paths.logFile)
            if force || codexFingerprint != lastCodexLogFingerprint {
                lastCodexLogFingerprint = codexFingerprint
                let tail = await codexBridge.readLogTailAsync(maxLines: 160)
                let joined = tail.joined(separator: "\n")
                if codexLogsText != joined {
                    codexLogsText = joined
                }
            }
        }

        if let selectedRecentRunID, !(status.recentRuns?.contains(where: { $0.id == selectedRecentRunID }) ?? false) {
            self.selectedRecentRunID = nil
        }

        let targetWorkdir = selectedRecentRun != nil ? selectedRecentRun?.workdir : status.currentTask?.workdir
        guard let targetWorkdir else {
            lastInspectedWorkdir = nil
            lastWorktreeInspectAt = .distantPast
            if worktreePreview != nil {
                worktreePreview = nil
            }
            return
        }
        resolveGitHubURLs(forPaths: [targetWorkdir])

        let isCompletedSelection = selectedRecentRun != nil || status.currentTask == nil
        let canInspectWorktree = isMainWindowVisible && activeSection == .runner
        let shouldInspect: Bool
        if !canInspectWorktree && !force {
            shouldInspect = false
        } else if force || includeWorktree || targetWorkdir != lastInspectedWorkdir {
            shouldInspect = true
        } else if !isCompletedSelection && runnerInspectorTab == .worktree && Date().timeIntervalSince(lastWorktreeInspectAt) >= 8 {
            shouldInspect = true
        } else {
            shouldInspect = false
        }

        if shouldInspect {
            lastInspectedWorkdir = targetWorkdir
            lastWorktreeInspectAt = Date()
            let preview = await runnerBridge.inspectWorktree(at: targetWorkdir)
            // Only publish if the user has not switched to a different task/run while git was running.
            let currentTarget = selectedRecentRun != nil ? selectedRecentRun?.workdir : runnerStatus.currentTask?.workdir
            if currentTarget == targetWorkdir, worktreePreview != preview {
                worktreePreview = preview
            }
        }
    }

    public func selectRecentRun(_ id: String?) {
        selectedRecentRunID = id
        Task { await refreshRunnerNow(includeWorktree: true) }
    }

    public func startRunner() async {
        guard !isRunnerActionBusy else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        do {
            let status = try await runnerBridge.startRunner()
            applyRunnerStatus(status, reachable: true)
            await refreshRunnerNow(includeWorktree: true, force: true)
            showToast("el-bot runner 已启动")
        } catch {
            showToast("启动 Runner 失败：\(error.localizedDescription)")
        }
    }

    public func stopRunner() async {
        guard !isRunnerActionBusy else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        do {
            let status = try await runnerBridge.stopRunner()
            applyRunnerStatus(status, reachable: status.isRunning)
            await refreshRunnerNow(includeWorktree: false, force: true)
            if status.phase == "stopped" {
                showToast("el-bot runner 已停止")
            } else {
                showToast("el-bot runner 正在停止（等待后台收尾），请稍后刷新确认")
            }
        } catch {
            showToast("停止 Runner 失败：\(error.localizedDescription)")
        }
    }

    public func triggerRunnerReconcile() async {
        guard !isRunnerActionBusy else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        do {
            let status = try await runnerBridge.triggerReconcile()
            applyRunnerStatus(status, reachable: true)
            await refreshRunnerNow(includeWorktree: true)
            showToast("已触发 Runner 对账检查")
        } catch {
            showToast("触发对账失败：\(error.localizedDescription)")
        }
    }

    public func toggleRunnerPause() async {
        guard !isRunnerActionBusy else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        do {
            let next: RunnerStatusSnapshot
            if runnerStatus.paused {
                next = try await runnerBridge.resumeRunner()
                showToast("已恢复自动领单")
            } else {
                next = try await runnerBridge.pauseRunner()
                showToast("已暂停自动领单（SSE / QQ 保持在线）")
            }
            applyRunnerStatus(next, reachable: true)
            await refreshRunnerNow()
        } catch {
            showToast("切换领单状态失败：\(error.localizedDescription)")
        }
    }

    public func abortRunnerTask(taskId: String? = nil, pauseAfter: Bool) async {
        guard !isRunnerActionBusy else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        let expectedTaskId = taskId ?? runnerStatus.currentTask?.id
        do {
            let status = try await runnerBridge.abortRunnerTask(taskId: expectedTaskId, pauseAfter: pauseAfter)
            applyRunnerStatus(status, reachable: true)
            wakeRunnerMonitor()
            showToast(pauseAfter ? "已发送中止信号并暂停自动领单（退出接管）" : "已发送中止信号，等待当前任务回写")
        } catch {
            let detail = error.localizedDescription
            if detail.contains("task_mismatch") {
                showToast("当前任务已切换，未中止新任务")
            } else {
                showToast("中止任务失败：\(detail)")
            }
            await refreshRunnerNow()
        }
    }

    public func toggleActiveTakeoverPause() async {
        if runnerStatus.isRunning {
            await toggleRunnerPause()
        } else if connectionState.isConnected {
            await togglePause()
        }
    }

    public func toggleAgyAutoApprove() async {
        guard !isRunnerActionBusy, canToggleAgyAutoApprove else { return }
        isRunnerActionBusy = true
        defer { isRunnerActionBusy = false }
        let nextEnabled = !isAgyAutoApproveEnabled
        do {
            let status = try await runnerBridge.setAgyAutoApprove(nextEnabled)
            applyRunnerStatus(status, reachable: true)
            await refreshRunnerNow(force: true)
            showToast(nextEnabled ? "已开启 agy #ai-fix 无人值守模式（#ai-plan 仍保持沙箱）" : "已关闭无人值守，agy 恢复沙箱模式")
        } catch {
            showToast("切换无人值守失败：\(error.localizedDescription)")
        }
    }

    private func runMonitorLoop() async {
        var backoffSeconds: UInt64 = 1
        while !Task.isCancelled {
            let endpoint: DaemonEndpoint
            do {
                endpoint = try paths.resolveEndpoint()
            } catch {
                if Task.isCancelled { break }
                self.client = nil
                if connectionState != .disconnected {
                    connectionState = .disconnected
                }
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                continue
            }
            do {
                connectionState = .connecting
                let api = DaemonAPIClient(endpoint: endpoint)
                self.client = api
                self.port = endpoint.port
                self.pid = endpoint.pid
                self.baseURL = endpoint.baseURL.absoluteString

                let health = try await api.fetchHealth()
                applyHealth(health)
                let initialTasks = try await api.fetchTasks()
                let initialRouting = try await api.fetchRouting()
                applyInitialTasks(initialTasks)
                applyRouting(initialRouting, forceDraft: !hasUnsavedRouting)
                connectionState = .connected
                backoffSeconds = 1

                for try await event in api.streamEvents() {
                    if Task.isCancelled { break }
                    applyEvent(event)
                }
            } catch {
                if Task.isCancelled { break }
                connectionState = .error(error.localizedDescription)
                self.client = nil
            }
            try? await Task.sleep(nanoseconds: backoffSeconds * 1_000_000_000)
            backoffSeconds = min(backoffSeconds * 2, 10)
        }
    }

    public func reconnectNow() {
        stopMonitoring()
        start()
    }

    public func ensureDaemonAndConnect() async {
        guard !isStartingDaemon else { return }
        isStartingDaemon = true
        defer { isStartingDaemon = false }
        do {
            _ = try await launcher.ensureBackgroundDaemon(discoverPaseo: true)
            showToast("后台守护进程已就绪")
            reconnectNow()
        } catch {
            showToast("启动后台失败：\(error.localizedDescription)")
            connectionState = .error(error.localizedDescription)
        }
    }

    public func stopDaemon() async {
        guard let client else { return }
        do {
            try await client.shutdownDaemon()
            connectionState = .disconnected
            self.client = nil
            self.pid = nil
            showToast("后台已优雅停止")
        } catch {
            showToast("停止后台失败：\(error.localizedDescription)")
        }
    }

    public func refreshAll() async {
        Task { await refreshRunnerNow(force: true) }
        guard let client else {
            reconnectNow()
            return
        }
        do {
            async let h = client.fetchHealth()
            async let t = client.fetchTasks()
            async let r = client.fetchRouting()
            let (health, taskList, routingCfg) = try await (h, t, r)
            applyHealth(health)
            applyInitialTasks(taskList)
            applyRouting(routingCfg, forceDraft: !hasUnsavedRouting)
            if let selectedTaskID {
                await loadDetail(for: selectedTaskID)
            }
            resolveKnownGitHubURLs(force: true)
            connectionState = .connected
        } catch {
            showToast("刷新失败：\(error.localizedDescription)")
        }
    }

    // MARK: - Event Application

    private func applyHealth(_ health: HealthResponse) {
        paused = health.paused
        pid = health.pid ?? pid
        port = health.port ?? port
        if let url = health.url { baseURL = url }
        if let cfg = health.configPath { configPath = cfg }
        if let tok = health.tokenFile { tokenFile = tok }
        channels = health.channels
        paseo = health.paseo
        logs = health.logs
    }

    private func applyInitialTasks(_ list: [TaskRecord]) {
        tasks = list
        for task in list {
            lastTaskStates[task.id] = (task.status, task.needsInputPrompt)
        }
        hydratedOnce = true
        if selectedTaskID == nil, let first = list.first {
            selectedTaskID = first.id
            Task { await loadDetail(for: first.id) }
        }
    }

    private func applyRouting(_ cfg: RoutingConfig, forceDraft: Bool) {
        routing = cfg
        if forceDraft {
            routingDraft = cfg
            hasUnsavedRouting = false
        }
        resolveGitHubURLs(forPaths: cfg.projects.map(\.path) + routingDraft.projects.map(\.path))
    }

    private func applyEvent(_ event: DaemonSSEEvent) {
        switch event {
        case .snapshot(let snapshot):
            paused = snapshot.paused
            pid = snapshot.pid ?? pid
            port = snapshot.port ?? port
            if let url = snapshot.url { baseURL = url }
            if let cfg = snapshot.configPath { configPath = cfg }
            if let tok = snapshot.tokenFile { tokenFile = tok }
            channels = snapshot.channels
            paseo = snapshot.paseo
            logs = snapshot.logs
            applyInitialTasks(snapshot.tasks)
            applyRouting(snapshot.routing, forceDraft: !hasUnsavedRouting)
        case .taskUpdated(let task):
            let previous = lastTaskStates[task.id]
            lastTaskStates[task.id] = (task.status, task.needsInputPrompt)
            if let idx = tasks.firstIndex(where: { $0.id == task.id }) {
                tasks[idx] = task
            } else {
                tasks.insert(task, at: 0)
            }
            if selectedTaskID == task.id {
                Task { await loadDetail(for: task.id) }
            }
            if hydratedOnce {
                maybeNotify(task: task, previous: previous)
            }
        case .taskEvent(let ev):
            if ev.taskId == selectedTaskID, !selectedTaskEvents.contains(where: { $0.id == ev.id }) {
                selectedTaskEvents.append(ev)
            }
        case .channelHealth(let channel):
            if let idx = channels.firstIndex(where: { $0.channel == channel.channel }) {
                channels[idx] = channel
            } else {
                channels.append(channel)
            }
        case .paseoHealth(let health):
            paseo = health
        case .daemonState(let isPaused):
            paused = isPaused
        case .routingUpdated(let cfg):
            applyRouting(cfg, forceDraft: !hasUnsavedRouting)
        case .log(let entry):
            logs.append(entry)
            if logs.count > 200 {
                logs.removeFirst(logs.count - 200)
            }
        }
    }

    private func maybeNotify(task: TaskRecord, previous: (TaskStatus, String?)?) {
        let prevStatus = previous?.0
        let prevPrompt = previous?.1
        if task.status == .pendingApproval && prevStatus != .pendingApproval {
            notifications.notify(
                title: "待审批任务 #\(task.shortId)",
                body: "\(task.title)（\(task.targetProject ?? "未指定")）",
                identifier: "pending-\(task.id)"
            )
        } else if let prompt = task.needsInputPrompt, prompt != prevPrompt {
            notifications.notify(
                title: "Paseo 等待确认 #\(task.shortId)",
                body: prompt,
                identifier: "input-\(task.id)"
            )
        } else if task.status == .completed && prevStatus != .completed && prevStatus != nil {
            notifications.notify(
                title: "任务已完成 #\(task.shortId)",
                body: task.title,
                identifier: "done-\(task.id)"
            )
        } else if task.status == .failed && prevStatus != .failed {
            notifications.notify(
                title: "任务执行失败 #\(task.shortId)",
                body: task.errorMessage ?? task.title,
                identifier: "fail-\(task.id)"
            )
        }
    }

    // MARK: - Actions

    private func upsertTask(_ task: TaskRecord) {
        lastTaskStates[task.id] = (task.status, task.needsInputPrompt)
        if let idx = tasks.firstIndex(where: { $0.id == task.id }) {
            tasks[idx] = task
        } else {
            tasks.insert(task, at: 0)
        }
        if selectedTaskID == task.id {
            Task { await loadDetail(for: task.id) }
        }
    }

    public func selectTask(_ id: String?) {
        selectedTaskID = id
        selectedTaskEvents = []
        guard let id else { return }
        Task { await loadDetail(for: id) }
    }

    public func loadDetail(for id: String) async {
        guard let client else { return }
        do {
            let detail = try await client.fetchTaskDetail(id: id)
            if selectedTaskID == id {
                selectedTaskEvents = detail.events
                if let idx = tasks.firstIndex(where: { $0.id == detail.task.id }) {
                    tasks[idx] = detail.task
                }
            }
        } catch {
            // Transient fetch failure should not interrupt browsing.
        }
    }

    private func withOperation<T>(_ work: () async throws -> T) async rethrows -> T {
        activeOperationsCount += 1
        defer { activeOperationsCount = max(0, activeOperationsCount - 1) }
        return try await work()
    }

    public func approveTask(id: String, project: String? = nil) async {
        guard let client else { return }
        do {
            let updated = try await withOperation { try await client.approveTask(id: id, project: project) }
            upsertTask(updated)
            showToast("已批准任务 #\(updated.shortId) 并入队派发")
        } catch {
            showToast("批准失败：\(error.localizedDescription)")
        }
    }

    public func reassignTask(id: String, project: String) async {
        guard let client else { return }
        do {
            let updated = try await client.reassignTask(id: id, project: project)
            upsertTask(updated)
            showToast("已改派至 \(project)")
        } catch {
            showToast("改派失败：\(error.localizedDescription)")
        }
    }

    public func archiveTodoOnly(id: String) async {
        guard let client else { return }
        do {
            let updated = try await client.markTodoOnly(id: id)
            upsertTask(updated)
            showToast("已归档为本地待办")
        } catch {
            showToast("归档失败：\(error.localizedDescription)")
        }
    }

    public func retryTask(id: String) async {
        guard let client else { return }
        do {
            let updated = try await client.retryTask(id: id)
            upsertTask(updated)
            showToast("已重新入队")
        } catch {
            showToast("重试失败：\(error.localizedDescription)")
        }
    }

    public func cancelTask(id: String) async {
        guard let client else { return }
        do {
            let updated = try await client.cancelTask(id: id)
            upsertTask(updated)
            showToast("任务已取消")
        } catch {
            showToast("取消失败：\(error.localizedDescription)")
        }
    }

    public func openInPaseo(id: String) async {
        guard let client else { return }
        do {
            let result = try await client.openInPaseo(id: id)
            showToast("已在 Paseo 中打开 \(result.agentId)")
        } catch {
            showToast("跳转 Paseo 失败：\(error.localizedDescription)")
        }
    }

    public func sendFollowup(id: String, prompt: String) async -> Bool {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let client else { return false }
        do {
            let updated = try await withOperation { try await client.sendFollowup(id: id, prompt: trimmed) }
            upsertTask(updated)
            showToast("追问已排队发送至 Paseo")
            return true
        } catch {
            showToast("追问失败：\(error.localizedDescription)")
            return false
        }
    }

    public func submitManualTask(text: String, project: String?) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let client else { return false }
        do {
            let task = try await withOperation { try await client.submitManualTask(text: trimmed, project: project) }
            upsertTask(task)
            selectTask(task.id)
            showToast("已投递任务 #\(task.shortId)")
            return true
        } catch {
            showToast("投递失败：\(error.localizedDescription)")
            return false
        }
    }

    public func togglePause() async {
        guard let client else { return }
        do {
            let next = try await client.setPaused(!paused)
            paused = next
            showToast(next ? "已全局暂停派单" : "已恢复全局派单")
        } catch {
            showToast("切换失败：\(error.localizedDescription)")
        }
    }

    public func refreshPaseo() async {
        guard let client else { return }
        do {
            paseo = try await client.refreshPaseoHealth()
            showToast(paseo.available ? "Paseo 在线" : "Paseo 离线")
        } catch {
            showToast("刷新 Paseo 失败：\(error.localizedDescription)")
        }
    }

    public func syncPaseoProjects() async {
        guard let client else { return }
        do {
            let remote = try await client.fetchPaseoProjects()
            let existingNames = Set(routingDraft.projects.map(\.name))
            var added = 0
            for project in remote where !existingNames.contains(project.name) {
                routingDraft.projects.append(
                    ProjectMapping(name: project.name, path: project.path, paseoProjectId: project.projectId)
                )
                added += 1
            }
            if added > 0 {
                hasUnsavedRouting = true
                resolveGitHubURLs(forPaths: remote.map(\.path))
            }
            showToast("已同步 \(added) 个新 Paseo 项目，请保存配置")
        } catch {
            showToast("同步失败：\(error.localizedDescription)")
        }
    }

    public func syncCraftHubProjects(direction: String = "both", trustedOnly: Bool = true) async {
        guard let client else { return }
        do {
            let result = try await client.syncCraftHub(direction: direction, trustedOnly: trustedOnly)
            guard result.available else {
                showToast("未检测到本地 Craft Hub projects.json")
                return
            }
            applyRouting(result.routing, forceDraft: true)
            resolveGitHubURLs(forPaths: result.routing.projects.map(\.path))
            showToast("Craft Hub 双向同步完成：导入 \(result.imported.count) 个，反向注册 \(result.exported.count) 个，跳过重复 \(result.skipped.count) 个")
        } catch {
            showToast("Craft Hub 同步失败：\(error.localizedDescription)")
        }
    }

    public func pickLocalProjectDirectory(replacingIndex: Int? = nil) {
        let panel = NSOpenPanel()
        panel.title = replacingIndex == nil ? "选择本地项目目录" : "更改项目目录"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let selectedURL = panel.url else { return }
        let chosenPath = selectedURL.resolvingSymlinksInPath().path

        if let idx = replacingIndex, routingDraft.projects.indices.contains(idx) {
            routingDraft.projects[idx].path = chosenPath
            if routingDraft.projects[idx].executor == nil && routingDraft.projects[idx].sshHost == nil && routingDraft.projects[idx].paseoProjectId == nil {
                routingDraft.projects[idx].executor = "local"
            }
            hasUnsavedRouting = true
            resolveGitHubURLs(forPaths: [chosenPath])
            showToast("已更新目录：\(selectedURL.lastPathComponent)")
            return
        }

        let alreadyExists = routingDraft.projects.contains { project in
            URL(fileURLWithPath: project.path).resolvingSymlinksInPath().path == chosenPath
        }
        if alreadyExists {
            showToast("该项目目录已绑定，无需重复添加")
            return
        }

        let base = selectedURL.lastPathComponent
            .lowercased()
            .replacingOccurrences(of: #"[^a-z0-9._-]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let normalized = base.isEmpty ? "project" : String(base.prefix(56))
        let existingNames = Set(routingDraft.projects.map(\.name))
        var slug = normalized
        var suffix = 2
        while existingNames.contains(slug) {
            slug = "\(normalized)-\(suffix)"
            suffix += 1
        }
        routingDraft.projects.append(ProjectMapping(name: slug, path: chosenPath, executor: "local"))
        hasUnsavedRouting = true
        resolveGitHubURLs(forPaths: [chosenPath])
        showToast("已添加本地目录「\(slug)」，保存后将自动同步到 Craft Hub")
    }

    public func quickBindSmartsheet(projectName: String, docUrl: String) async {
        guard let client else {
            showToast("请先启动并连接 daemon")
            return
        }
        let cleanUrl = docUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanUrl.isEmpty else {
            showToast("请先粘贴企微智能表格链接")
            return
        }
        isInspectingSmartsheet = true
        defer { isInspectingSmartsheet = false }
        do {
            let inspection = try await client.inspectSmartsheet(docUrl: cleanUrl)
            guard !inspection.sheets.isEmpty else {
                showToast("未在该智能表格中发现可用数据子表")
                return
            }
            if inspection.sheets.count == 1, let only = inspection.sheets.first {
                let bound = try await client.bindSmartsheet(
                    project: projectName,
                    docUrl: inspection.docUrl ?? cleanUrl,
                    sheetTitle: only.title,
                    binding: only.suggestedBinding
                )
                applyRouting(bound.routing, forceDraft: true)
                showToast("\(bound.replaced ? "已更新" : "已快捷绑定")「\(only.title)」到 \(projectName) 并热生效")
                return
            }
            smartsheetPickerProjectName = projectName
            smartsheetInspection = inspection
            selectedSmartsheetSheetTitle = inspection.sheets[0].title
        } catch {
            showToast("识别智能表格失败：\(error.localizedDescription)")
        }
    }

    public func confirmQuickBindSmartsheet() async {
        guard let client,
              let projectName = smartsheetPickerProjectName,
              let inspection = smartsheetInspection,
              let picked = inspection.sheets.first(where: { $0.title == selectedSmartsheetSheetTitle }) ?? inspection.sheets.first
        else { return }
        isInspectingSmartsheet = true
        defer { isInspectingSmartsheet = false }
        do {
            let bound = try await client.bindSmartsheet(
                project: projectName,
                docUrl: inspection.docUrl ?? picked.suggestedBinding.docUrl ?? inspection.docId,
                sheetTitle: picked.title,
                binding: picked.suggestedBinding
            )
            applyRouting(bound.routing, forceDraft: true)
            smartsheetInspection = nil
            smartsheetPickerProjectName = nil
            showToast("\(bound.replaced ? "已更新" : "已快捷绑定")「\(picked.title)」到 \(projectName) 并热生效")
        } catch {
            showToast("绑定智能表格失败：\(error.localizedDescription)")
        }
    }

    public func dismissSmartsheetPicker() {
        smartsheetInspection = nil
        smartsheetPickerProjectName = nil
    }

    public func detectSmartsheetColumns(projectIdx: Int, sheetIdx: Int) async {
        guard let client,
              routingDraft.projects.indices.contains(projectIdx),
              let binding = routingDraft.projects[projectIdx].smartsheets?[sheetIdx]
        else { return }
        let target = binding.docUrl ?? binding.docId ?? ""
        guard !target.isEmpty else {
            showToast("请先填写智能表格链接")
            return
        }
        isInspectingSmartsheet = true
        defer { isInspectingSmartsheet = false }
        do {
            let sheetTitle = binding.sheetTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            let inspection = try await client.inspectSmartsheet(
                docUrl: target,
                sheetTitle: sheetTitle.isEmpty ? nil : sheetTitle
            )
            guard let picked = inspection.sheets.first else {
                showToast("未找到匹配的子表")
                return
            }
            routingDraft.projects[projectIdx].smartsheets?[sheetIdx].sheetTitle = picked.title
            routingDraft.projects[projectIdx].smartsheets?[sheetIdx].docId = picked.suggestedBinding.docId
            if routingDraft.projects[projectIdx].smartsheets?[sheetIdx].docUrl == nil {
                routingDraft.projects[projectIdx].smartsheets?[sheetIdx].docUrl = inspection.docUrl
            }
            routingDraft.projects[projectIdx].smartsheets?[sheetIdx].fields = picked.suggestedBinding.fields
            routingDraft.projects[projectIdx].smartsheets?[sheetIdx].statusValues = picked.suggestedBinding.statusValues
            routingDraft.projects[projectIdx].smartsheets?[sheetIdx].whereSql = picked.suggestedBinding.whereSql
            hasUnsavedRouting = true
            showToast("已自动识别「\(picked.title)」列名与筛选条件，请保存配置")
        } catch {
            showToast("自动识别失败：\(error.localizedDescription)")
        }
    }

    public func saveRouting() async {
        guard let client else { return }
        do {
            let saved = try await client.updateRouting(routingDraft)
            applyRouting(saved, forceDraft: true)
            showToast("路由与策略配置已保存")
        } catch {
            showToast("保存失败：\(error.localizedDescription)")
        }
    }

    public func copyToPasteboard(_ text: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(text, forType: .string)
        showToast("已复制到剪贴板")
    }

    public func revealInFinder(_ path: String) {
        let url = URL(fileURLWithPath: path)
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    public func openDirectory(_ path: String) {
        let url = URL(fileURLWithPath: path)
        NSWorkspace.shared.open(url)
    }

    public func openInTerminal(_ path: String) {
        let terminalURL = URL(fileURLWithPath: "/System/Applications/Utilities/Terminal.app")
        let dirURL = URL(fileURLWithPath: path)
        let config = NSWorkspace.OpenConfiguration()
        NSWorkspace.shared.open([dirURL], withApplicationAt: terminalURL, configuration: config) { _, _ in }
    }

    public func openURL(_ urlString: String) {
        guard let url = URL(string: urlString), url.scheme == "https" || url.scheme == "http" else { return }
        NSWorkspace.shared.open(url)
    }

    public func githubURL(forPath path: String) -> String? {
        let normalized = GitHubRepoResolver.normalizePath(path)
        guard !normalized.isEmpty else { return nil }
        return projectGitHubURLs[normalized]
    }

    public func githubURL(forProject projectName: String?, fallbackPath: String? = nil) -> String? {
        if let projectName, !projectName.isEmpty {
            if let path = runnerConfig?.repos[projectName], let url = githubURL(forPath: path) {
                return url
            }
            if let path = routing.projects.first(where: { $0.name == projectName })?.path, let url = githubURL(forPath: path) {
                return url
            }
            if let path = routingDraft.projects.first(where: { $0.name == projectName })?.path, let url = githubURL(forPath: path) {
                return url
            }
        }
        if let fallbackPath, let url = githubURL(forPath: fallbackPath) {
            return url
        }
        return nil
    }

    public func resolveGitHubURLs(forPaths rawPaths: [String], force: Bool = false) {
        var uniquePaths: [String] = []
        var seen = Set<String>()
        for raw in rawPaths {
            let normalized = GitHubRepoResolver.normalizePath(raw)
            guard normalized.hasPrefix("/"), seen.insert(normalized).inserted else { continue }
            if inFlightGitHubPaths.contains(normalized) { continue }
            if !force && resolvedGitHubPaths.contains(normalized) { continue }
            uniquePaths.append(normalized)
        }
        guard !uniquePaths.isEmpty else { return }

        for path in uniquePaths {
            inFlightGitHubPaths.insert(path)
        }
        Task { [weak self] in
            let resolved = await GitHubRepoResolver.resolveGitHubURLs(for: uniquePaths)
            guard let self else { return }
            for path in uniquePaths {
                self.inFlightGitHubPaths.remove(path)
                self.resolvedGitHubPaths.insert(path)
                if let url = resolved[path] {
                    self.projectGitHubURLs[path] = url
                } else if force {
                    self.projectGitHubURLs.removeValue(forKey: path)
                }
            }
        }
    }

    private func resolveKnownGitHubURLs(force: Bool = false) {
        var paths: [String] = []
        if let repos = runnerConfig?.repos {
            paths.append(contentsOf: repos.values)
        }
        paths.append(contentsOf: routing.projects.map(\.path))
        paths.append(contentsOf: routingDraft.projects.map(\.path))
        resolveGitHubURLs(forPaths: paths, force: force)
    }

    // MARK: - Codex

    public func startCodex() async {
        guard !isCodexActionBusy else { return }
        isCodexActionBusy = true
        defer { isCodexActionBusy = false }
        do {
            codexStatus = try await codexBridge.startBackground()
            await refreshRunnerNow(force: isLogsWindowVisible && activeLogSource == .codex)
            showToast("el-bot codex 已启动")
        } catch {
            showToast("启动 Codex 失败：\(error.localizedDescription)")
        }
    }

    public func stopCodex(interrupt: Bool = false) async {
        guard !isCodexActionBusy else { return }
        isCodexActionBusy = true
        defer { isCodexActionBusy = false }
        do {
            codexStatus = try await codexBridge.stopBackground(interrupt: interrupt)
            await refreshRunnerNow()
            showToast("el-bot codex 已停止")
        } catch {
            showToast("停止 Codex 失败：\(error.localizedDescription)")
        }
    }

    public func restartCodex(interrupt: Bool = false) async {
        guard !isCodexActionBusy else { return }
        isCodexActionBusy = true
        defer { isCodexActionBusy = false }
        do {
            codexStatus = try await codexBridge.restartBackground(interrupt: interrupt)
            await refreshRunnerNow(force: isLogsWindowVisible && activeLogSource == .codex)
            showToast("el-bot codex 已重启")
        } catch {
            showToast("重启 Codex 失败：\(error.localizedDescription)")
        }
    }

    public func loadCodexPreferences() async {
        guard !isLoadingCodexPreferences else { return }
        isLoadingCodexPreferences = true
        codexPreferencesError = nil
        defer { isLoadingCodexPreferences = false }
        do {
            codexPreferences = try await codexBridge.fetchPreferences()
        } catch {
            codexPreferencesError = error.localizedDescription
        }
    }

    public func saveCodexPreferences(messageFormat: String, imageTheme: String) async {
        guard !isLoadingCodexPreferences else { return }
        isLoadingCodexPreferences = true
        codexPreferencesError = nil
        defer { isLoadingCodexPreferences = false }
        do {
            let saved = try await codexBridge.savePreferences(messageFormat: messageFormat, imageTheme: imageTheme)
            codexPreferences = saved
            showToast(saved.restartRequired ? "回复偏好已保存（重启 Codex 后生效）" : "回复偏好已保存")
        } catch {
            codexPreferencesError = error.localizedDescription
            showToast("保存回复偏好失败：\(error.localizedDescription)")
        }
    }

    // MARK: - Personas

    public var selectedPersonaCard: PersonaCard? {
        guard let selectedPersonaID else { return nil }
        return personaLibrary.cards.first { $0.id == selectedPersonaID }
    }

    public func loadPersonas() async {
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let library = try await personaBridge.loadLibrary()
            applyPersonaLibrary(library)
        } catch {
            personaError = error.localizedDescription
        }
    }

    public func selectPersonaCard(_ id: String?, revision: String? = nil) {
        selectedPersonaID = id
        guard let id, let card = personaLibrary.cards.first(where: { $0.id == id }) else {
            selectedPersonaRevisionHash = nil
            selectedPersonaMarkdown = nil
            return
        }
        let targetHash = revision ?? card.hash
        selectedPersonaRevisionHash = targetHash
        selectedPersonaMarkdown = nil
        let bridge = personaBridge
        Task { [weak self] in
            let text = await bridge.loadMarkdown(forHash: targetHash)
            guard let self, self.selectedPersonaID == id, self.selectedPersonaRevisionHash == targetHash else { return }
            self.selectedPersonaMarkdown = text
        }
    }

    public func activatePersona(id: String, revision: String? = nil) async {
        guard !isPersonaBusy else { return }
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let library = try await personaBridge.selectPersona(id: id, revision: revision)
            applyPersonaLibrary(library, preferredID: id, preferredRevision: revision)
            showToast("已启用人物卡「\(id)」（下一条任务生效）")
        } catch {
            personaError = error.localizedDescription
            showToast("启用人物卡失败：\(error.localizedDescription)")
        }
    }

    public func disablePersona() async {
        guard !isPersonaBusy else { return }
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let library = try await personaBridge.disablePersona()
            applyPersonaLibrary(library)
            showToast("已停用人物卡（下一条任务恢复默认设定）")
        } catch {
            personaError = error.localizedDescription
            showToast("停用人物卡失败：\(error.localizedDescription)")
        }
    }

    public func importPersonaFile(path: String, id: String? = nil) async -> Bool {
        guard !isPersonaBusy else { return false }
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let result = try await personaBridge.importFromFile(path: path, id: id)
            applyPersonaLibrary(result.library, preferredID: result.preview?.metadata.id, preferredRevision: result.preview?.hash)
            showToast("已导入人物卡「\(result.preview?.metadata.name ?? "")」")
            return true
        } catch {
            personaError = error.localizedDescription
            showToast("导入失败：\(error.localizedDescription)")
            return false
        }
    }

    public func importPersonaURL(url: String, id: String? = nil) async -> Bool {
        guard !isPersonaBusy else { return false }
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let result = try await personaBridge.importFromURL(url: url, id: id)
            applyPersonaLibrary(result.library, preferredID: result.preview?.metadata.id, preferredRevision: result.preview?.hash)
            showToast("已从链接导入人物卡「\(result.preview?.metadata.name ?? "")」")
            return true
        } catch {
            personaError = error.localizedDescription
            showToast("导入失败：\(error.localizedDescription)")
            return false
        }
    }

    public func updatePersona(id: String) async {
        guard !isPersonaBusy else { return }
        isPersonaBusy = true
        personaError = nil
        defer { isPersonaBusy = false }
        do {
            let result = try await personaBridge.updatePersona(id: id)
            applyPersonaLibrary(result.library, preferredID: id, preferredRevision: result.preview?.hash)
            showToast("已拉取人物卡「\(id)」最新版本（需手动启用）")
        } catch {
            personaError = error.localizedDescription
            showToast("更新人物卡失败：\(error.localizedDescription)")
        }
    }

    private func applyPersonaLibrary(
        _ library: PersonaLibraryState,
        preferredID: String? = nil,
        preferredRevision: String? = nil
    ) {
        personaLibrary = library
        let candidateID = preferredID ?? selectedPersonaID ?? library.active?.id ?? library.cards.first?.id
        if let candidateID, let card = library.cards.first(where: { $0.id == candidateID }) {
            let targetHash: String
            if let preferredRevision, card.revisions.contains(where: { $0.hash == preferredRevision }) {
                targetHash = preferredRevision
            } else if let currentHash = selectedPersonaRevisionHash,
                      selectedPersonaID == candidateID,
                      card.revisions.contains(where: { $0.hash == currentHash }) {
                targetHash = currentHash
            } else {
                targetHash = card.hash
            }
            selectPersonaCard(candidateID, revision: targetHash)
        } else {
            selectPersonaCard(nil)
        }
    }

    // MARK: - Desktop Tools

    public func refreshDesktopTools() {
        desktopTools = DesktopToolsDetector.detect(overrides: pathOverrides)
    }

    func launchDesktopTool(_ tool: DesktopToolEntry) {
        if !DesktopToolsDetector.launch(tool) {
            showToast("未找到 \(tool.name)，可在设置（⌘,）中指定应用路径")
        }
    }

    public func showToast(_ message: String) {
        toastMessage = message
        toastTask?.cancel()
        toastTask = Task {
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            if !Task.isCancelled {
                toastMessage = nil
            }
        }
    }
}
