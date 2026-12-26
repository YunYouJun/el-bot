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
                    AIStatusOrb(mood: store.aiMood, size: 10, isConnected: store.connectionState.isConnected || store.previewAIGlow)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)

                List(ConsoleSection.allCases, selection: Binding(
                    get: { store.activeSection },
                    set: { if let v = $0 { store.activeSection = v } }
                )) { section in
                    Label(section.title, systemImage: section.symbol)
                        .badge(section == .tasks ? store.pendingApprovalCount : 0)
                        .tag(section)
                }
                .listStyle(.sidebar)
                .controlSize(.large)

                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(store.connectionState.isConnected ? (store.paused ? .orange : .green) : .red)
                            .frame(width: 8, height: 8)
                        Text(store.connectionState.label)
                            .font(.caption.weight(.medium))
                    }
                    if let port = store.port {
                        Text("127.0.0.1:\(port)" + (store.pid.map { " · PID \($0)" } ?? ""))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    if !store.connectionState.isConnected {
                        Button(store.isStartingDaemon ? "启动中…" : "启动后台") {
                            Task { await store.ensureDaemonAndConnect() }
                        }
                        .consoleButton(prominent: true)
                        .disabled(store.isStartingDaemon)
                    }
                }
                .padding(16)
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
                        withAnimation(.easeInOut(duration: 0.3)) {
                            store.previewAIGlow.toggle()
                        }
                    } label: {
                        Label(store.previewAIGlow ? "关闭 AI 渐变光效预览" : "预览 AI 渐变光效", systemImage: "sparkles")
                            .foregroundStyle(store.previewAIGlow ? Color.purple : Color.primary)
                    }
                    .help(store.previewAIGlow ? "关闭 AI 渐变光效预览 (⌘⇧G)" : "预览 AI 渐变光效 (⌘⇧G)")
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
                        Task { await store.togglePause() }
                    } label: {
                        Label(
                            store.paused ? "恢复派单" : "暂停派单",
                            systemImage: store.paused ? "play.circle" : "pause.circle"
                        )
                    }
                    .disabled(!store.connectionState.isConnected)
                    .help("全局暂停/恢复派单 (⌘P)")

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
        .overlay {
            AIGradientBorderOverlay(
                mood: store.aiMood,
                cornerRadius: windowRadius,
                isWorkspace: true,
                pulseID: store.activeAITask.map { "\($0.id):\($0.status.rawValue)" }
            )
            .padding(1)
            .ignoresSafeArea(.container)
            .allowsHitTesting(false)
        }
    }

    private var windowRadius: CGFloat {
        if #available(macOS 26, *) { return 25 }
        return 10
    }

    private var aiOperatingBanner: some View {
        HStack(spacing: 10) {
            AIStatusOrb(mood: .operating, size: 12)
            if let task = store.activeAITask {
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
