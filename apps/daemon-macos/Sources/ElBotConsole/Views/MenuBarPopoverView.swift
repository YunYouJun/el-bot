import ElBotConsoleCore
import SwiftUI

struct MenuBarPopoverView: View {
    @Bindable var store: ConsoleStore
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header
            HStack(spacing: 8) {
                AIStatusOrb(mood: store.effectiveAIMood, size: 14, isConnected: store.connectionState.isConnected || store.runnerStatus.isRunning)
                VStack(alignment: .leading, spacing: 1) {
                    Text("el-bot")
                        .font(.headline)
                    Text(store.connectionState.label + (store.port.map { " · :\($0)" } ?? ""))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }

            // Live service status rows
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    StatusDotLabel(
                        dotColor: !store.runnerStatus.isRunning ? .red : (store.runnerStatus.paused ? .orange : (store.runnerStatus.busy ? .purple : .green)),
                        title: !store.runnerStatus.isRunning ? "Runner 已停" : (store.runnerStatus.paused ? "Runner 暂停" : (store.runnerStatus.busy ? "Runner 执行中" : "Runner 在线"))
                    )
                    StatusDotLabel(
                        dotColor: store.runnerStatus.sse == "connected" ? .green : .secondary,
                        title: "SSE"
                    )
                    StatusDotLabel(
                        dotColor: store.runnerStatus.qq == "connected" ? .green : .secondary,
                        title: "QQ"
                    )
                    if store.isAgyAutoApproveEnabled {
                        StatusPill(text: "无人值守", tint: .teal)
                    }
                    Spacer()
                    if store.runnerStatus.isRunning {
                        Button(store.runnerStatus.paused ? "恢复领单" : "暂停领单") {
                            Task { await store.toggleRunnerPause() }
                        }
                        .consoleButton(prominent: store.runnerStatus.paused)
                        .controlSize(.small)
                        .disabled(store.isRunnerActionBusy)
                    }
                }
                .help("el-bot runner：云待办 / QQ 自动领单后台")

                HStack(spacing: 10) {
                    StatusDotLabel(
                        dotColor: store.paseo.available ? .green : .secondary,
                        title: "Paseo"
                    )
                    let wecomStatus = store.wecomChannel?.status ?? "disabled"
                    StatusDotLabel(
                        dotColor: channelTint(wecomStatus),
                        title: "企微",
                        detail: wecomStatus
                    )
                    if store.pendingApprovalCount > 0 {
                        StatusPill(text: "\(store.pendingApprovalCount) 待审批", tint: .orange)
                    }
                    Spacer()
                    if store.connectionState.isConnected {
                        Button(store.paused ? "恢复 Daemon" : "暂停 Daemon") {
                            Task { await store.togglePause() }
                        }
                        .consoleButton()
                        .controlSize(.small)
                    }
                }
                .help("由可选后台 el-bot daemon 提供（与 Runner 独立）")
            }
            .padding(8)
            .consolePanel(cornerRadius: 10)

            if let current = store.runnerStatus.currentTask {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        AIStatusOrb(mood: store.effectiveAIMood == .idle ? .idle : .operating, size: 8)
                        Text("#\(current.shortId) \(current.title)")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        Spacer()
                    }
                    HStack(spacing: 6) {
                        StatusPill(text: RunnerAgentDisplay.shortName(current.executor), tint: RunnerAgentDisplay.isCodex(current.executor) ? .indigo : .teal)
                        StatusPill(text: current.project, tint: .blue)
                        StatusPill(text: current.action, tint: .orange)
                    }
                    if let preview = current.outputPreview, !preview.isEmpty {
                        Text(preview.split(whereSeparator: \.isNewline).last.map(String.init) ?? preview)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    HStack(spacing: 6) {
                        Button("查看实时预览") {
                            store.activeSection = .runner
                            openWindow(id: "main")
                            NSApp.activate(ignoringOtherApps: true)
                        }
                        .consoleButton(prominent: true)
                        .controlSize(.small)
                        Button("退出接管") {
                            Task { await store.abortRunnerTask(taskId: current.id, pauseAfter: true) }
                        }
                        .consoleButton()
                        .controlSize(.small)
                        .disabled(store.isRunnerActionBusy)
                    }
                }
                .padding(8)
                .consolePanel(cornerRadius: 10)
            }

            Divider()

            if !store.connectionState.isConnected && !store.runnerStatus.isRunning {
                VStack(alignment: .leading, spacing: 8) {
                    Text("本地无头后台均未运行")
                        .font(.subheadline.weight(.medium))
                    Text("可启动 Runner 监听云待办 / QQ，或拉起 Daemon 接入企微 / Paseo。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Button(store.isRunnerActionBusy ? "启动中…" : "启动 Runner") {
                            Task { await store.startRunner() }
                        }
                        .consoleButton(prominent: true)
                        .disabled(store.isRunnerActionBusy)
                        Button(store.isStartingDaemon ? "启动中…" : "启动 Daemon") {
                            Task { await store.ensureDaemonAndConnect() }
                        }
                        .consoleButton()
                        .disabled(store.isStartingDaemon)
                    }
                }
            } else if !store.connectionState.isConnected {
                HStack(spacing: 8) {
                    Image(systemName: "bolt.circle.fill")
                        .foregroundStyle(.green)
                    if case .error = store.connectionState {
                        Text("Runner 在线 · Daemon 连接异常")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .help("Daemon 连接异常，可在「通道与健康」查看详情；不影响 Runner 运行")
                    } else {
                        Text("Runner 在线 · Daemon 未启动（可选）")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .help("Daemon 仅用于企微 / Paseo 本机流水线，未启动不影响 Runner")
                    }
                    Spacer()
                    Button("停止 Runner") {
                        Task { await store.stopRunner() }
                    }
                    .consoleButton()
                    .controlSize(.small)
                    .disabled(store.isRunnerActionBusy)
                }
            } else if store.pendingApprovalTasks.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                    Text("当前没有待审批任务")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 6)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text("待审批任务（最近 3 条）")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    ForEach(store.pendingApprovalTasks.prefix(3)) { task in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("#\(task.shortId) \(task.title)")
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                Spacer()
                                StatusPill(text: task.riskLevel.label, tint: task.riskLevel.tint)
                            }
                            Text("项目：\(task.targetProject ?? "未指定") · \(task.channel.label)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                            HStack(spacing: 6) {
                                Button("批准") {
                                    Task { await store.approveTask(id: task.id) }
                                }
                                .consoleButton(prominent: true)
                                .controlSize(.small)
                                Button("仅待办") {
                                    Task { await store.archiveTodoOnly(id: task.id) }
                                }
                                .controlSize(.small)
                                Button("取消") {
                                    Task { await store.cancelTask(id: task.id) }
                                }
                                .controlSize(.small)
                            }
                        }
                        .padding(8)
                        .consolePanel(cornerRadius: 10)
                    }
                }
            }

            Divider()

            ConsoleGlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    Button("打开主控制台") {
                        openWindow(id: "main")
                        NSApp.activate(ignoringOtherApps: true)
                    }
                    .consoleButton(prominent: store.connectionState.isConnected)
                    Spacer()
                    if store.connectionState.isConnected {
                        Button("停止后台", role: .destructive) {
                            Task { await store.stopDaemon() }
                        }
                        .consoleButton()
                    }
                    Button("退出界面") {
                        NSApp.terminate(nil)
                    }
                    .consoleButton()
                }
            }
            .controlSize(.small)
        }
        .padding(14)
        .frame(width: 360)
        .overlay(
            AIGradientBorderOverlay(mood: store.effectiveAIMood, cornerRadius: 18)
                .padding(2)
        )
    }
}
