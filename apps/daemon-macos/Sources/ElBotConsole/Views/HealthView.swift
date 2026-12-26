import SwiftUI

struct HealthView: View {
    @Bindable var store: ConsoleStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("通道与后台健康")
                        .font(.title2.weight(.bold))
                    Spacer()
                    Button {
                        Task { await store.refreshPaseo() }
                    } label: {
                        Label("刷新 Paseo 状态", systemImage: "arrow.clockwise")
                    }
                    .consoleButton()
                    .disabled(!store.connectionState.isConnected)
                }

                LazyVGrid(columns: [GridItem(.adaptive(minimum: 240), spacing: 12)], spacing: 12) {
                    // Daemon card
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("el-bot 无头后台")
                                .font(.headline)
                            Spacer()
                            StatusPill(
                                text: store.connectionState.isConnected ? "运行中" : "未连接",
                                tint: store.connectionState.isConnected ? .green : .red
                            )
                        }
                        Text("地址：\(store.baseURL.isEmpty ? "127.0.0.1" : store.baseURL)")
                            .font(.caption.monospaced())
                        Text("PID：\(store.pid.map(String.init) ?? "-")")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack {
                            if store.connectionState.isConnected {
                                Button("停止后台", role: .destructive) {
                                    Task { await store.stopDaemon() }
                                }
                                .consoleButton()
                                .controlSize(.small)
                            } else {
                                Button("启动后台") {
                                    Task { await store.ensureDaemonAndConnect() }
                                }
                                .consoleButton(prominent: true)
                                .controlSize(.small)
                            }
                        }
                        .padding(.top, 4)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .consolePanel()

                    // Paseo card
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("Paseo Daemon")
                                .font(.headline)
                            Spacer()
                            StatusPill(
                                text: store.paseo.available ? "在线" : "离线",
                                tint: store.paseo.available ? .green : .red
                            )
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
                    .padding(14)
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
                        .padding(14)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .consolePanel()
                    }
                }

                // Logs
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("实时脱敏日志")
                            .font(.headline)
                        Spacer()
                        Picker("级别", selection: $store.logLevelFilter) {
                            Text("全部").tag("all")
                            Text("info").tag("info")
                            Text("warn").tag("warn")
                            Text("error").tag("error")
                        }
                        .frame(width: 110)
                    }

                    Divider()
                    let text = store.filteredLogs.suffix(100)
                        .map { "[\($0.timestamp)] [\($0.level)] [\($0.scope)] \($0.message)" }
                        .joined(separator: "\n")
                    ScrollView {
                        Text(text.isEmpty ? "暂无匹配日志" : text)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 4)
                    }
                    .frame(minHeight: 240, maxHeight: 380)
                }
                .padding(14)
                .consolePanel()
            }
            .padding(18)
        }
    }
}
