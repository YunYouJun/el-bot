import SwiftUI

struct AiIntegrationView: View {
    @Bindable var store: ConsoleStore

    private let commands: [(String, String)] = [
        ("AI 幂等拉起后台（无明文 Token）", "el-bot daemon ensure --ui --discover-paseo --json"),
        ("查看健康与通道状态", "el-bot daemon status --json"),
        ("查看本地任务流水线", "el-bot daemon tasks --json"),
        ("批准指定任务派发 Paseo", "el-bot daemon approve <shortId> --json"),
        ("向任务 Agent 发送追问", "el-bot daemon send <shortId> \"补充测试并校验\" --json"),
        ("查看脱敏后台日志", "el-bot daemon logs --lines 80"),
        ("打开浏览器兜底 Dashboard", "el-bot daemon dashboard"),
        ("生成 macOS launchd 常驻配置", "el-bot daemon launchd"),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("本地接口与路径")
                            .font(.headline)
                        Spacer()
                        ConsoleGlassGroup(spacing: 8) {
                            HStack(spacing: 8) {
                                Button("打开数据目录") {
                                    store.openDirectory(store.paths.baseDir.path)
                                }
                                .consoleButton()
                                Button("打开待办目录") {
                                    store.openDirectory(store.paths.todosDir.path)
                                }
                                .consoleButton()
                            }
                        }
                        .controlSize(.small)
                    }
                    Divider()
                    infoRow(label: "本地控制 API", value: store.baseURL.isEmpty ? "http://127.0.0.1:8790" : store.baseURL)
                    Divider()
                    infoRow(label: "配置文件", value: store.configPath)
                    Divider()
                    infoRow(label: "私有凭据文件 (.env)", value: store.paths.envFile.path)
                    Divider()
                    infoRow(label: "Bearer Token 文件", value: store.tokenFile)
                }
                .padding(12)
                .consolePanel()

                VStack(alignment: .leading, spacing: 10) {
                    Text("常用 CLI 命令")
                        .font(.headline)
                    ForEach(commands, id: \.1) { item in
                        Divider()
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.0)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Text(item.1)
                                    .font(.caption.monospaced())
                                    .textSelection(.enabled)
                            }
                            Spacer()
                            copyButton(item.1, label: item.0)
                        }
                    }
                }
                .padding(12)
                .consolePanel()
            }
            .padding(16)
        }
    }

    private func infoRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: 140, alignment: .leading)
            Text(value)
                .font(.caption.monospaced())
                .textSelection(.enabled)
            Spacer()
            copyButton(value, label: label)
        }
    }

    private func copyButton(_ value: String, label: String) -> some View {
        Button {
            store.copyToPasteboard(value)
        } label: {
            Label("复制\(label)", systemImage: "doc.on.doc")
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .controlSize(.small)
        .help("复制\(label)")
    }
}
