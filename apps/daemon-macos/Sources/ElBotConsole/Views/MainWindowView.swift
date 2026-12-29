import ElBotConsoleCore
import SwiftUI

struct MainWindowView: View {
    @Bindable var store: ConsoleStore

    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    if let icon = NSApp.applicationIconImage {
                        Image(nsImage: icon)
                            .resizable()
                            .frame(width: 38, height: 38)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text("el-bot")
                            .font(.headline.weight(.bold))
                        Text("Local Agent Bridge")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    AIStatusOrb(mood: store.effectiveAIMood, size: 10, isConnected: store.connectionState.isConnected || store.runnerStatus.isRunning || store.previewAIGlow)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)

                List(ConsoleSection.allCases, selection: Binding(
                    get: { store.activeSection },
                    set: { if let v = $0 { store.activeSection = v } }
                )) { section in
                    Label(section.title, systemImage: section.symbol)
                        .badge(badge(for: section))
                        .tag(section)
                }
                .listStyle(.sidebar)
                .controlSize(.large)

                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(store.runnerStatus.isRunning ? (store.runnerStatus.paused ? .orange : (store.runnerStatus.busy ? .purple : .green)) : .red)
                                .frame(width: 8, height: 8)
                            let stateLabel = if !store.runnerStatus.isRunning {
                                "未运行"
                            } else if store.runnerStatus.paused {
                                "已暂停（人工接管）"
                            } else if store.runnerStatus.busy {
                                "执行中"
                            } else {
                                "已就绪"
                            }
                            Text("Runner：\(stateLabel)")
                                .font(.caption.weight(.medium))
                        }
                        Text("SSE \(store.runnerStatus.sse) · QQ \(store.runnerStatus.qq ?? "off")")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 6) {
                            if store.runnerStatus.isRunning {
                                Button(store.runnerStatus.paused ? "恢复" : "暂停") {
                                    Task { await store.toggleRunnerPause() }
                                }
                                .consoleButton(prominent: store.runnerStatus.paused)
                                .controlSize(.small)
                                .disabled(store.isRunnerActionBusy)
                                Button("停止") {
                                    Task { await store.stopRunner() }
                                }
                                .consoleButton()
                                .controlSize(.small)
                                .disabled(store.isRunnerActionBusy)
                                Button("对账") {
                                    Task { await store.triggerRunnerReconcile() }
                                }
                                .consoleButton()
                                .controlSize(.small)
                                .disabled(store.isRunnerActionBusy || store.runnerStatus.paused)
                            } else {
                                Button(store.isRunnerActionBusy ? "启动中…" : "启动 Runner") {
                                    Task { await store.startRunner() }
                                }
                                .consoleButton(prominent: true)
                                .controlSize(.small)
                                .disabled(store.isRunnerActionBusy)
                            }
                        }
                    }

                    Divider()

                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(store.connectionState.isConnected ? (store.paused ? .orange : .green) : .secondary)
                                .frame(width: 8, height: 8)
                            Text("Daemon：\(store.connectionState.label)")
                                .font(.caption.weight(.medium))
                        }
                        if let port = store.port {
                            Text("127.0.0.1:\(port)" + (store.pid.map { " · PID \($0)" } ?? ""))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                        if !store.connectionState.isConnected {
                            Button(store.isStartingDaemon ? "启动中…" : "启动 Daemon") {
                                Task { await store.ensureDaemonAndConnect() }
                            }
                            .consoleButton()
                            .controlSize(.small)
                            .disabled(store.isStartingDaemon)
                        } else {
                            Button(store.paused ? "恢复 Daemon 派单" : "暂停 Daemon 派单") {
                                Task { await store.togglePause() }
                            }
                            .consoleButton(prominent: store.paused)
                            .controlSize(.small)
                        }
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationSplitViewColumnWidth(min: 190, ideal: 215, max: 260)
        } detail: {
            ZStack(alignment: .bottomTrailing) {
                VStack(spacing: 0) {
                    if store.isAIOperating {
                        aiOperatingBanner
                            .padding(.horizontal, 16)
                            .padding(.top, 14)
                            .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    Group {
                        switch store.activeSection {
                        case .runner:
                            RunnerPreviewView(store: store)
                        case .tasks:
                            TasksWorkspaceView(store: store)
                        case .health:
                            HealthView(store: store)
                        case .routing:
                            RoutingView(store: store)
                        case .ai:
                            AiIntegrationView(store: store)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }

                if let toast = store.toastMessage {
                    Text(toast)
                        .font(.callout.weight(.medium))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .consoleFloatingSurface(cornerRadius: 16)
                        .padding(18)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.easeInOut(duration: 0.25), value: store.isAIOperating)
            .animation(.easeInOut(duration: 0.2), value: store.toastMessage)
            .navigationTitle(store.activeSection.title)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        withAnimation(.easeInOut(duration: 0.25)) {
                            store.toggleAIGlow()
                        }
                    } label: {
                        Label(store.isAuraVisible ? "隐藏 AI 光效" : "显示 AI 光效", systemImage: "sparkles")
                            .foregroundStyle(store.isAuraVisible ? Color.purple : Color.primary)
                    }
                    .help(store.isAuraVisible ? "隐藏 AI 光效 (⌘⇧G)" : "显示/预览 AI 光效 (⌘⇧G)")
                }

                if #available(macOS 26, *) {
                    ToolbarSpacer(.fixed, placement: .primaryAction)
                }

                ToolbarItemGroup(placement: .primaryAction) {
                    Button {
                        store.showingNewTaskSheet = true
                    } label: {
                        Label("新建任务", systemImage: "plus")
                    }
                    .disabled(!store.connectionState.isConnected)
                    .help("本地快速投递任务 (⌘N)")

                    Button {
                        Task { await store.toggleActiveTakeoverPause() }
                    } label: {
                        let isPaused = store.runnerStatus.isRunning ? store.runnerStatus.paused : store.paused
                        Label(
                            isPaused ? "恢复领单" : "暂停领单",
                            systemImage: isPaused ? "play.circle" : "pause.circle"
                        )
                    }
                    .disabled(!store.runnerStatus.isRunning && !store.connectionState.isConnected)
                    .help("暂停/恢复自动领单或派单 (⌘P)")

                    Button {
                        Task { await store.refreshAll() }
                    } label: {
                        Label("刷新", systemImage: "arrow.clockwise")
                    }
                    .help("刷新状态 (⌘R)")
                }
            }
            .sheet(isPresented: $store.showingNewTaskSheet) {
                NewTaskSheet(store: store)
            }
        }
        .onAppear { store.setMainWindowVisible(true) }
        .onDisappear { store.setMainWindowVisible(false) }
        .overlay {
            AIGradientBorderOverlay(
                mood: store.effectiveAIMood,
                cornerRadius: windowRadius,
                isWorkspace: true,
                pulseID: store.activeAITask.map { "\($0.id):\($0.status.rawValue)" }
            )
            .padding(1)
            .ignoresSafeArea(.container)
            .allowsHitTesting(false)
        }
    }

    private func badge(for section: ConsoleSection) -> Int {
        switch section {
        case .runner: store.runnerStatus.busy ? 1 : 0
        case .tasks: store.pendingApprovalCount
        default: 0
        }
    }

    private var windowRadius: CGFloat {
        if #available(macOS 26, *) { return 25 }
        return 10
    }

    private var aiOperatingBanner: some View {
        HStack(spacing: 10) {
            AIStatusOrb(mood: store.effectiveAIMood == .idle ? .idle : .operating, size: 12)
            if let current = store.runnerStatus.currentTask {
                Text("\(RunnerAgentDisplay.displayName(current.executor)) 正在执行 #\(current.shortId) · \(current.title)")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                StatusPill(text: current.project, tint: .purple)
                if let branch = current.branch {
                    StatusPill(text: branch, tint: .blue)
                }
                Spacer()
                Button("退出接管") {
                    Task { await store.abortRunnerTask(taskId: current.id, pauseAfter: true) }
                }
                .controlSize(.small)
                .disabled(store.isRunnerActionBusy)
                Button(store.suppressAIGlow ? "显示光效" : "隐藏光效") {
                    store.toggleAIGlow()
                }
                .controlSize(.small)
                if store.activeSection != .runner {
                    Button("查看实时预览") {
                        store.activeSection = .runner
                    }
                    .controlSize(.small)
                }
            } else if let task = store.activeAITask {
                Text("AI 正在处理 #\(task.shortId) · \(task.title)")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                if let project = task.targetProject {
                    StatusPill(text: project, tint: .purple)
                }
                Spacer()
                if task.paseoAgentId != nil {
                    Button("跳转 Paseo") {
                        Task { await store.openInPaseo(id: task.id) }
                    }
                    .controlSize(.small)
                }
            } else if store.isStartingDaemon {
                Text("正在初始化并启动本地无头守护进程…")
                    .font(.caption.weight(.semibold))
                Spacer()
            } else if store.previewAIGlow {
                Text("AI 渐变光效预览中")
                    .font(.callout.weight(.semibold))
                Spacer()
                Button("关闭预览") {
                    withAnimation { store.previewAIGlow = false }
                }
                .controlSize(.small)
            } else {
                Text("AI 正在调度执行本地任务…")
                    .font(.caption.weight(.semibold))
                Spacer()
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .consoleFloatingSurface(cornerRadius: 18)
    }
}
