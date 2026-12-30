import SwiftUI

struct LogsWindowView: View {
    @Bindable var store: ConsoleStore
    @State private var query = ""

    private var currentLogFilePath: String {
        switch store.activeLogSource {
        case .runner: store.runnerBridge.paths.logFile.path
        case .daemon: store.paths.logFile.path
        case .codex: store.codexBridge.paths.logFile.path
        }
    }

    private var rawLogsText: String {
        switch store.activeLogSource {
        case .runner:
            store.runnerLogsText
        case .daemon:
            store.filteredLogs.suffix(200)
                .map { "[\($0.timestamp)] [\($0.level)] [\($0.scope)] \($0.message)" }
                .joined(separator: "\n")
        case .codex:
            store.codexLogsText
        }
    }

    private var displayedText: String {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return rawLogsText }
        return rawLogsText
            .split(whereSeparator: \.isNewline)
            .filter { $0.localizedCaseInsensitiveContains(trimmed) }
            .joined(separator: "\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Picker("日志源", selection: Binding(
                    get: { store.activeLogSource },
                    set: { store.selectLogSource($0) }
                )) {
                    ForEach(LogSourceTab.allCases) { tab in
                        Text(tab.label).tag(tab)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .frame(maxWidth: 300)

                if store.activeLogSource == .daemon {
                    Picker("级别", selection: $store.logLevelFilter) {
                        Text("全部").tag("all")
                        Text("info").tag("info")
                        Text("warn").tag("warn")
                        Text("error").tag("error")
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .frame(maxWidth: 200)
                }

                Spacer()

                TextField("筛选关键词", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 200)
            }

            HStack(spacing: 8) {
                Text(currentLogFilePath)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer()
                Button("在 Finder 显示") {
                    store.revealInFinder(currentLogFilePath)
                }
                Button("复制") {
                    store.copyToPasteboard(displayedText)
                }
                .disabled(displayedText.isEmpty)
                Button("刷新") {
                    Task { await store.refreshRunnerNow(force: true) }
                }
            }
            .controlSize(.small)

            Divider()

            ScrollView {
                Text(displayedText.isEmpty ? "暂无匹配日志" : displayedText)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .padding(14)
        .frame(minWidth: 640, minHeight: 380)
        .onAppear { store.setLogsWindowVisible(true) }
        .onDisappear { store.setLogsWindowVisible(false) }
    }
}
