import AppKit
import ElBotConsoleCore
import Foundation
import Observation

public enum ConsoleSection: String, CaseIterable, Identifiable {
    case runner
    case tasks
    case health
    case routing
    case ai

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .runner: "AI 执行预览"
        case .tasks: "任务流水线"
        case .health: "通道与健康"
        case .routing: "路由与策略"
        case .ai: "AI / CLI 接入"
        }
    }

    public var symbol: String {
        switch self {
        case .runner: "sparkles.rectangle.stack"
        case .tasks: "tray.full"
        case .health: "waveform.path.ecg"
        case .routing: "arrow.triangle.branch"
        case .ai: "terminal"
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
    public let paths: DaemonPaths
    public let launcher: DaemonLauncher
    public let runnerBridge: RunnerBridge
    private let notifications = NotificationService()

    private static let suppressAIGlowKey = "elbot.suppressAIGlow"

    public var connectionState: ConnectionState = .disconnected
    public var isStartingDaemon = false
    public var isRunnerActionBusy = false
    public var suppressAIGlow: Bool {
        didSet {
            UserDefaults.standard.set(suppressAIGlow, forKey: Self.suppressAIGlowKey)
        }
    }
    public var activeOperationsCount = 0
    public var activeSection: ConsoleSection = .runner
    public var runnerInspectorTab: RunnerInspectorTab = .output
    public var statusFilter: TaskFilter = .all
    public var searchText = ""
    public var logLevelFilter = "all"
    public var showingNewTaskSheet = false
    public var isMainWindowVisible = false
    public var isAppActive = false

    public var runnerStatus: RunnerStatusSnapshot = .stopped
    public var runnerConfig: RunnerConfigSummary?
    public var runnerLogs: [String] = []
    public var runnerLogsText = ""
    public var selectedRecentRunID: String?
    public var worktreePreview: WorktreePreview?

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
    private var lastWorktreeInspectAt: Date = .distantPast
    private var isRefreshingRunner = false
    private var pendingRunnerRefresh: (includeWorktree: Bool, force: Bool)?
    private var resolvedGitHubPaths: Set<String> = []
    private var inFlightGitHubPaths: Set<String> = []

    public init(paths: DaemonPaths = DaemonPaths(), runnerPaths: RunnerPaths = RunnerPaths()) {
        self.paths = paths
        let launcher = DaemonLauncher(paths: paths)
        self.launcher = launcher
        self.runnerBridge = RunnerBridge(paths: runnerPaths, launcher: launcher)
        self.configPath = paths.configFile.path
        self.tokenFile = paths.tokenFile.path
        self.suppressAIGlow = UserDefaults.standard.bool(forKey: Self.suppressAIGlowKey)
        self.isAppActive = NSApp?.isActive ?? false
        self.runnerConfig = runnerBridge.readConfigSummary()
        self.lastConfigFingerprint = runnerBridge.fileFingerprint(at: runnerPaths.configFile)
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
        isStartingDaemon || activeOperationsCount > 0 || runningCount > 0 || runnerStatus.busy
    }

    public var activeAITask: TaskRecord? {
        tasks.first { $0.status.isActive }
    }

    public var aiMood: AIActivityMood {
        if isAIOperating { return .operating }
        if hasNeedsInput || pendingApprovalCount > 0 { return .waiting }
        if case .error = connectionState, !runnerStatus.isRunning { return .error }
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
            isRunnerRunning: runnerStatus.isRunning,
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
        if notificationTasks.isEmpty {
            notificationTasks.append(Task { [weak self] in
                for await _ in NotificationCenter.default.notifications(named: NSApplication.didBecomeActiveNotification) {
                    guard let self else { break }
                    self.isAppActive = true
                    self.wakeRunnerMonitor()
                }
            })
            notificationTasks.append(Task { [weak self] in
                for await _ in NotificationCenter.default.notifications(named: NSApplication.didResignActiveNotification) {
                    guard let self else { break }
                    self.isAppActive = false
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

    public func setMainWindowVisible(_ visible: Bool) {
        let changed = isMainWindowVisible != visible
        isMainWindowVisible = visible
        if visible && changed {
            wakeRunnerMonitor()
            Task { await refreshRunnerNow(force: true) }
        }
    }

    public func selectRunnerInspectorTab(_ tab: RunnerInspectorTab) {
        runnerInspectorTab = tab
        if tab == .logs || tab == .worktree {
            Task { await refreshRunnerNow(includeWorktree: tab == .worktree) }
        }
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

        let shouldReadLogs = force || (isMainWindowVisible && activeSection == .runner && runnerInspectorTab == .logs)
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
