import SwiftUI

struct HealthView: View {
    @Bindable var store: ConsoleStore
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings
    @State private var pendingCodexInterrupt: CodexInterruptAction?

    private enum CodexInterruptAction {
        case stop
        case restart

        var title: String {
            switch self {
            case .stop: "确认中断任务并停止 Codex？"
            case .restart: "确认中断任务并重启 Codex？"
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 240), spacing: 12)], spacing: 12) {
                    // AI Runner card
                    runnerCard

                    // el-bot Codex card
                    codexCard

                    // Daemon card
                    daemonCard

                    // Paseo card
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text("Paseo Daemon")
                                .font(.headline)
                            Spacer()
                            StatusPill(
                                text: store.paseo.available ? "在线" : "离线",
                                tint: store.paseo.available ? .green : .red
                            )
                            Button {
                                Task { await store.refreshPaseo() }
                            } label: {
                                Image(systemName: "arrow.clockwise")
                            }
                            .buttonStyle(.borderless)
                            .controlSize(.small)
                            .disabled(!store.connectionState.isConnected)
                            .help("刷新 Paseo 状态")
                        }
                        Text("版本：\(store.paseo.version ?? "-")")
                            .font(.caption)
                        Text("Server ID：\(store.paseo.serverId ?? "-")")
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                        if let err = store.paseo.lastError {
                            Text("错误：\(err)")
                                .font(.caption2)
                                .foregroundStyle(.red)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .consolePanel()

                    // Channel cards
                    ForEach(store.channels) { ch in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("通道：\(ch.channel.label)")
                                    .font(.headline)
                                Spacer()
                                StatusPill(text: ch.status, tint: channelTint(ch.status))
                            }
                            Text("心跳：\(ch.lastHeartbeatAt ?? "-")")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                            Text("消息：\(ch.lastEventAt ?? "-")")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                            Text("重连次数：\(ch.reconnectCount)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                            if let err = ch.lastError {
                                Text("错误：\(err)")
                                    .font(.caption2)
                                    .foregroundStyle(.red)
                            }
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .consolePanel()
                    }
                }

                // Quick launch tools
                desktopToolsPanel

                // Logs
                let logsText = store.filteredLogs.suffix(100)
                    .map { "[\($0.timestamp)] [\($0.level)] [\($0.scope)] \($0.message)" }
                    .joined(separator: "\n")

                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        Text("实时脱敏日志")
                            .font(.headline)
                        Spacer()
                        Picker("级别", selection: $store.logLevelFilter) {
                            Text("全部").tag("all")
                            Text("info").tag("info")
                            Text("warn").tag("warn")
                            Text("error").tag("error")
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                        .frame(maxWidth: 220)
                        Button("独立日志窗口") {
                            store.selectLogSource(.daemon)
                            store.prepareForWindowPresentation()
                            openWindow(id: "logs")
                            NSApp.activate(ignoringOtherApps: true)
                        }
                        .controlSize(.small)
                        Button("复制") {
                            store.copyToPasteboard(logsText)
                        }
                        .controlSize(.small)
                        .disabled(logsText.isEmpty)
                    }

                    Text(logsText.isEmpty ? "暂无匹配日志" : logsText)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .padding(12)
                .consolePanel()
            }
            .padding(16)
        }
        .task {
            if store.desktopTools.isEmpty {
                store.refreshDesktopTools()
            }
        }
        .alert(
            pendingCodexInterrupt?.title ?? "",
            isPresented: Binding(
                get: { pendingCodexInterrupt != nil },
                set: { if !$0 { pendingCodexInterrupt = nil } }
            ),
            presenting: pendingCodexInterrupt
        ) { action in
            Button("取消", role: .cancel) {
                pendingCodexInterrupt = nil
            }
            Button(action == .stop ? "中断并停止" : "中断并重启", role: .destructive) {
                Task {
                    switch action {
                    case .stop: await store.stopCodex(interrupt: true)
                    case .restart: await store.restartCodex(interrupt: true)
                    }
                }
                pendingCodexInterrupt = nil
            }
        } message: { _ in
            Text("当前有正在执行的 Codex 任务，继续操作将发送中断信号。")
        }
    }

    private var codexCard: some View {
        let status = store.codexStatus
        let stateText: String
        let stateTint: Color
        switch status.phase {
        case "running":
            stateText = status.busy ? "执行中" : "运行中"
            stateTint = status.busy ? .purple : .green
        case "starting", "stopping":
            stateText = status.phase == "starting" ? "启动中" : "停止中"
            stateTint = .orange
        case "unmanaged":
            stateText = "状态未知"
            stateTint = .orange
        default:
            stateText = "已停止"
            stateTint = .red
        }

        let agentName = status.agent ?? "codex"
        let projectText = status.project.map { " · \($0)" } ?? ""

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("el-bot Codex")
                    .font(.headline)
                Spacer()
                StatusPill(text: stateText, tint: stateTint)
            }
            Text("PID：\(status.pid.map(String.init) ?? "-") · \(agentName)\(projectText)")
                .font(.caption.monospaced())
            Text("QQ：\(status.qq) · 宿主：\(status.codex)")
                .font(.caption)
                .foregroundStyle(.secondary)
            if let message = status.message, !message.isEmpty {
                Text(message)
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .lineLimit(2)
            }
            HStack(spacing: 6) {
                if status.isRunning {
                    Button("重启") {
                        if status.busy {
                            pendingCodexInterrupt = .restart
                        } else {
                            Task { await store.restartCodex() }
                        }
                    }
                    .consoleButton()
                    .disabled(store.isCodexActionBusy)

                    Button("停止", role: .destructive) {
                        if status.busy {
                            pendingCodexInterrupt = .stop
                        } else {
                            Task { await store.stopCodex() }
                        }
                    }
                    .consoleButton()
                    .disabled(store.isCodexActionBusy)
                } else {
                    Button(store.isCodexActionBusy ? "启动中…" : "启动 Codex") {
                        Task { await store.startCodex() }
                    }
                    .consoleButton(prominent: true)
                    .disabled(store.isCodexActionBusy || status.phase == "unmanaged")
                }

                Button("日志") {
                    store.selectLogSource(.codex)
                    store.prepareForWindowPresentation()
                    openWindow(id: "logs")
                    NSApp.activate(ignoringOtherApps: true)
                }
                .consoleButton()
            }
            .controlSize(.small)
            .padding(.top, 4)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .consolePanel()
    }

    private var desktopToolsPanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("常用工具快捷启动")
                    .font(.headline)
                Spacer()
                Button("刷新检测") {
                    store.refreshDesktopTools()
                }
                .controlSize(.small)
                Button("设置路径") {
                    store.selectedSettingsTab = .paths
                    store.prepareForWindowPresentation()
                    openSettings()
                    NSApp.activate(ignoringOtherApps: true)
                }
                .controlSize(.small)
            }

            if store.desktopTools.isEmpty {
                Text("正在检测本机应用…")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10)], spacing: 10) {
                    ForEach(store.desktopTools) { tool in
                        Button {
                            store.launchDesktopTool(tool)
                        } label: {
                            HStack(spacing: 10) {
                                Image(nsImage: tool.icon)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                    .frame(width: 28, height: 28)
                                    .opacity(tool.isInstalled ? 1 : 0.45)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(tool.name)
                                        .font(.caption.weight(.semibold))
                                        .lineLimit(1)
                                    Text(tool.isInstalled ? tool.subtitle : "未安装")
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(!tool.isInstalled)
                        .help(tool.appURL?.path ?? "未检测到 \(tool.name)，可在设置中手动指定")
                    }
                }
            }
        }
        .padding(12)
        .consolePanel()
    }

    private var runnerCard: some View {
        let stateText: String
        let stateTint: Color
        if !store.runnerStatus.isRunning {
            stateText = "已停止"
            stateTint = .red
        } else if store.runnerStatus.busy {
            stateText = store.runnerStatus.paused ? "已暂停" : "执行中"
            stateTint = store.runnerStatus.paused ? .orange : .purple
        } else if store.runnerStatus.paused {
            stateText = "已暂停"
            stateTint = .orange
        } else {
            stateText = "运行中"
            stateTint = .green
        }

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("AI Runner")
                    .font(.headline)
                Spacer()
                StatusPill(text: stateText, tint: stateTint)
            }
            Text("云待办 / QQ 自动领单 → agy / codex（独立运行）")
                .font(.caption)
                .foregroundStyle(.secondary)
            Text("PID：\(store.runnerStatus.pid.map(String.init) ?? "-") · SSE \(store.runnerStatus.sse)")
                .font(.caption.monospaced())
            Text("QQ：\(store.runnerStatus.qq ?? "disabled") · 已处理 \(store.runnerStatus.processedCount)")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(spacing: 6) {
                if store.runnerStatus.isRunning {
                    Button(store.runnerStatus.paused ? "恢复" : "暂停") {
                        Task { await store.toggleRunnerPause() }
                    }
                    .consoleButton(prominent: store.runnerStatus.paused)
                    .disabled(store.isRunnerActionBusy)

                    Button("对账") {
                        Task { await store.triggerRunnerReconcile() }
                    }
                    .consoleButton()
                    .disabled(store.isRunnerActionBusy || store.runnerStatus.paused)

                    Button("停止", role: .destructive) {
                        Task { await store.stopRunner() }
                    }
                    .consoleButton()
                    .disabled(store.isRunnerActionBusy)
                } else {
                    Button(store.isRunnerActionBusy ? "启动中…" : "启动 Runner") {
                        Task { await store.startRunner() }
                    }
                    .consoleButton(prominent: true)
                    .disabled(store.isRunnerActionBusy)
                }
            }
            .controlSize(.small)
            .padding(.top, 4)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .consolePanel()
    }

    private var daemonCard: some View {
        let (daemonPillText, daemonPillTint): (String, Color) = switch store.connectionState {
        case .connected:
            store.paused ? ("已暂停", .orange) : ("运行中", .green)
        case .connecting:
            ("连接中", .orange)
        case .error:
            ("连接异常", .red)
        case .disconnected:
            ("未启动", .secondary)
        }

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("el-bot 无头后台")
                    .font(.headline)
                Spacer()
                StatusPill(
                    text: daemonPillText,
                    tint: daemonPillTint
                )
            }
            Text("企微 / 本地建单 → Paseo 闭环后台（可选，与 Runner 独立）")
                .font(.caption)
                .foregroundStyle(.secondary)
            Text("地址：\(store.baseURL.isEmpty ? "127.0.0.1" : store.baseURL)")
                .font(.caption.monospaced())
            Text("PID：\(store.pid.map(String.init) ?? "-")")
                .font(.caption)
                .foregroundStyle(.secondary)
            if case .error(let msg) = store.connectionState {
                Text("错误：\(msg)")
                    .font(.caption2)
                    .foregroundStyle(.red)
            }
            HStack(spacing: 6) {
                if store.connectionState.isConnected {
                    Button(store.paused ? "恢复派单" : "暂停派单") {
                        Task { await store.togglePause() }
                    }
                    .consoleButton(prominent: store.paused)
                    Button("停止", role: .destructive) {
                        Task { await store.stopDaemon() }
                    }
                    .consoleButton()
                } else {
                    Button(store.isStartingDaemon ? "启动中…" : "启动 Daemon") {
                        Task { await store.ensureDaemonAndConnect() }
                    }
                    .consoleButton(prominent: true)
                    .disabled(store.isStartingDaemon)
                }
            }
            .controlSize(.small)
            .padding(.top, 4)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .consolePanel()
    }
}
