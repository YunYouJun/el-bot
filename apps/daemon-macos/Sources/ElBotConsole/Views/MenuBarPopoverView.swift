import ElBotConsoleCore
import SwiftUI

struct MenuBarPopoverView: View {
    @Bindable var store: ConsoleStore
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header
            HStack(spacing: 8) {
                AIStatusOrb(mood: store.aiMood, size: 14, isConnected: store.connectionState.isConnected)
                VStack(alignment: .leading, spacing: 1) {
                    Text("el-bot")
                        .font(.headline)
                    Text(store.connectionState.label + (store.port.map { " · :\($0)" } ?? ""))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if store.connectionState.isConnected {
                    Button(store.paused ? "恢复" : "暂停") {
                        Task { await store.togglePause() }
                    }
                    .consoleButton()
                    .controlSize(.small)
                }
            }

            // Live channel pills
            HStack(spacing: 6) {
                StatusPill(
                    text: store.paseo.available ? "Paseo 在线" : "Paseo 离线",
                    tint: store.paseo.available ? .green : .red
                )
                let wecomStatus = store.wecomChannel?.status ?? "disabled"
                StatusPill(
                    text: "企微 \(wecomStatus)",
                    tint: channelTint(wecomStatus)
                )
                if store.pendingApprovalCount > 0 {
                    StatusPill(text: "\(store.pendingApprovalCount) 待审批", tint: .orange)
                }
            }

            Divider()

            if !store.connectionState.isConnected {
                VStack(alignment: .leading, spacing: 8) {
                    Text("后台守护进程未运行或未连接")
                        .font(.subheadline.weight(.medium))
                    Text("点击下方按钮将自动初始化并拉起 127.0.0.1 无头后台。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button {
                        Task { await store.ensureDaemonAndConnect() }
                    } label: {
                        HStack {
                            if store.isStartingDaemon {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "play.fill")
                            }
                            Text(store.isStartingDaemon ? "正在启动后台…" : "启动后台守护进程")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .consoleButton(prominent: true)
                    .disabled(store.isStartingDaemon)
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
            AIGradientBorderOverlay(mood: store.aiMood, cornerRadius: 18)
                .padding(2)
        )
    }
}
