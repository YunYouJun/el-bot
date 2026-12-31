import ElBotConsoleCore
import SwiftUI

struct MainWindowView: View {
    @Bindable var store: ConsoleStore
    @Environment(\.openSettings) private var openSettings

    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    if let icon = NSApp.applicationIconImage {
                        Image(nsImage: icon)
                            .resizable()
                            .frame(width: 28, height: 28)
                            .accessibilityHidden(true)
                    }
                    Text("el-bot")
                        .font(.headline.weight(.semibold))
                    Spacer()
                    AIStatusOrb(mood: store.effectiveAIMood, size: 9, isConnected: store.connectionState.isConnected || store.runnerStatus.isRunning)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)

                List(selection: Binding(
                    get: { store.activeSection },
                    set: { if let v = $0 { store.activeSection = v } }
                )) {
                    ForEach(ConsoleSectionGroup.allCases) { group in
                        Section(group.title) {
                            ForEach(group.sections) { section in
                                sidebarRow(for: section)
                                    .badge(badge(for: section))
                                    .tag(section)
                            }
                        }
                    }
                }
                .listStyle(.sidebar)
                .controlSize(.large)

                sidebarFooter
                    .padding(12)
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
                        case .personas:
                            PersonasView(store: store)
                        case .cloudDSH:
                            if let dsh = store.dshStore {
                                DSHCompanionView(dsh: dsh) { url in
                                    store.openURL(url)
                                }
                            } else {
                                Color.clear.onAppear { _ = store.ensureDSHStore() }
                            }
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
            .navigationSubtitle(navigationSubtitle)
            .toolbar {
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

                ToolbarItem(placement: .primaryAction) {
                    Button {
                        store.prepareForWindowPresentation()
                        openSettings()
                        NSApp.activate(ignoringOtherApps: true)
                    } label: {
                        Label("设置", systemImage: "gearshape")
                    }
                    .help("打开设置 (⌘,)")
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

    @ViewBuilder
    private func sidebarRow(for section: ConsoleSection) -> some View {
        if section == .cloudDSH {
            Label {
                Text(section.title)
            } icon: {
                Image(nsImage: DeepSeekHarnessIcon.sidebarTemplateImage())
                    .renderingMode(.template)
            }
        } else {
            Label(section.title, systemImage: section.symbol)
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

    private var navigationSubtitle: String {
        switch store.activeSection {
        case .runner:
            let listTitle = store.runnerConfig?.listTitle ?? "AI 自动化"
            let agent = RunnerAgentDisplay.displayName(store.runnerConfig?.defaultAgent ?? "agy")
            let profile = store.runnerStatus.qqModelProfile ?? store.runnerConfig?.qqModelProfile
            return "监听「\(listTitle)」· \(agent)" + (profile.map { " · \($0)" } ?? "")
        case .tasks:
            return store.pendingApprovalCount > 0
                ? "\(store.tasks.count) 条任务 · \(store.pendingApprovalCount) 待审批"
                : "\(store.tasks.count) 条任务"
        case .health:
            return "本地后台、Runner 与消息通道状态"
        case .routing:
            return "高风险或未匹配项目将自动降级为人工审批"
        case .personas:
            return "仅管理本机人物卡目录，不连接远程 DSH"
        case .cloudDSH:
            return "按需加载 · 离开 Web 页签或关闭窗口自动释放内存"
        case .ai:
            return "本机 127.0.0.1 HTTP + SSE 共享接口"
        }
    }

    private var sidebarFooter: some View {
        let runnerColor: Color = store.runnerStatus.isRunning
            ? (store.runnerStatus.paused ? .orange : (store.runnerStatus.busy ? .purple : .green))
            : .red
        let runnerState = if !store.runnerStatus.isRunning {
            "未运行"
        } else if store.runnerStatus.paused {
            "已暂停"
        } else if store.runnerStatus.busy {
            "执行中"
        } else {
            "就绪"
        }

        let daemonColor: Color = switch store.connectionState {
        case .connected:
            store.paused ? .orange : .green
        case .connecting:
            .orange
        case .error:
            .red
        case .disconnected:
            .secondary
        }
        let daemonState: String = switch store.connectionState {
        case .connected:
            if store.paused {
                "已暂停"
            } else if let port = store.port {
                ":\(port)"
            } else {
                "在线"
            }
        case .connecting:
            "连接中"
        case .error:
            "异常"
        case .disconnected:
            "未启动"
        }

        return VStack(spacing: 6) {
            HStack(spacing: 6) {
                Button {
                    store.activeSection = .runner
                } label: {
                    StatusDotLabel(dotColor: runnerColor, title: "Runner", detail: runnerState)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .help("el-bot runner：监听云待办 / QQ 自动领单并调用 agy / codex，与 Daemon 独立运行")

                if store.runnerStatus.isRunning {
                    Button {
                        Task { await store.toggleRunnerPause() }
                    } label: {
                        Image(systemName: store.runnerStatus.paused ? "play.circle" : "pause.circle")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(store.isRunnerActionBusy)
                    .help(store.runnerStatus.paused ? "恢复 Runner 自动领单" : "暂停 Runner 自动领单")
                } else {
                    Button {
                        Task { await store.startRunner() }
                    } label: {
                        Image(systemName: "play.fill")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(store.isRunnerActionBusy)
                    .help("启动 Runner")
                }
            }

            Divider()

            let codexColor: Color = switch store.codexStatus.phase {
            case "running":
                store.codexStatus.busy ? .purple : .green
            case "starting", "stopping", "unmanaged":
                .orange
            default:
                .secondary
            }
            let codexState: String = switch store.codexStatus.phase {
            case "running":
                store.codexStatus.busy ? "执行中" : "就绪"
            case "starting":
                "启动中"
            case "stopping":
                "停止中"
            case "unmanaged":
                "待核验"
            default:
                "未运行"
            }

            HStack(spacing: 6) {
                Button {
                    store.activeSection = .health
                } label: {
                    StatusDotLabel(dotColor: codexColor, title: "Codex", detail: codexState)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)

                if store.codexStatus.isRunning {
                    Button {
                        if store.codexStatus.busy {
                            store.activeSection = .health
                            store.showToast("Codex 任务执行中，请在「通道与健康」确认中断停止")
                        } else {
                            Task { await store.stopCodex() }
                        }
                    } label: {
                        Image(systemName: "stop.circle")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(store.isCodexActionBusy)
                    .help("停止 el-bot codex")
                } else {
                    Button {
                        Task { await store.startCodex() }
                    } label: {
                        Image(systemName: "play.fill")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(store.isCodexActionBusy || store.codexStatus.phase == "unmanaged")
                    .help("启动 el-bot codex")
                }
            }

            Divider()

            HStack(spacing: 6) {
                Button {
                    store.activeSection = .health
                } label: {
                    StatusDotLabel(dotColor: daemonColor, title: "Daemon", detail: daemonState)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .help("el-bot daemon：可选本机闭环后台（企微 / Paseo / 本地任务流），未启动不影响 Runner")

                if store.connectionState.isConnected {
                    Button {
                        Task { await store.togglePause() }
                    } label: {
                        Image(systemName: store.paused ? "play.circle" : "pause.circle")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .help(store.paused ? "恢复 Daemon 派单" : "暂停 Daemon 派单")
                } else {
                    Button {
                        Task { await store.ensureDaemonAndConnect() }
                    } label: {
                        Image(systemName: "play.fill")
                    }
                    .buttonStyle(.borderless)
                    .controlSize(.small)
                    .disabled(store.isStartingDaemon)
                    .help("启动可选后台 Daemon（用于企微 / Paseo）")
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .consolePanel(cornerRadius: 10)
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
            } else {
                Text("AI 正在调度执行本地任务…")
                    .font(.caption.weight(.semibold))
                Spacer()
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .consoleFloatingSurface(cornerRadius: 14)
    }
}
