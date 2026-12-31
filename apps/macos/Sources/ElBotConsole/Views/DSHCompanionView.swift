import AppKit
import ElBotConsoleCore
import SwiftUI
import WebKit

struct DSHCompanionView: View {
    let dsh: DSHCompanionStore
    let openExternalURL: (String) -> Void

    @State private var draftMessage = ""
    @State private var serverInput = ""
    @State private var pairingCodeInput = ""
    @State private var sshHostInput = ""
    @State private var showingRestartConfirm = false
    @State private var pendingDeleteSession: DSHSessionSummary?
    @State private var inputsLoaded = false
    @State private var showManualConnect = false

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider()

            if let error = dsh.errorMessage {
                HStack(spacing: 8) {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                    Spacer()
                    Button("清除") { dsh.errorMessage = nil }
                        .buttonStyle(.borderless)
                        .font(.caption)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 7)
                .background(Color.red.opacity(0.08))
            } else if let notice = dsh.statusNotice {
                HStack(spacing: 8) {
                    Label(notice, systemImage: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.green)
                    Spacer()
                    Button("关闭") { dsh.statusNotice = nil }
                        .buttonStyle(.borderless)
                        .font(.caption)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 7)
                .background(Color.green.opacity(0.08))
            }

            Group {
                switch dsh.activeSubTab {
                case .chat:
                    chatTab
                case .web:
                    webTab
                case .connection:
                    connectionTab
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onAppear {
            if !inputsLoaded {
                serverInput = dsh.serverURL
                sshHostInput = dsh.sshHost
                inputsLoaded = true
            }
            dsh.updateVisibility(isVisible: true, subTab: dsh.activeSubTab)
        }
        .onChange(of: dsh.sshHost) { _, next in
            sshHostInput = next
        }
        .onDisappear {
            dsh.suspendForLowMemory()
        }
        .task {
            await dsh.restoreIfNeeded()
        }
        .alert("确认重启云端 DSH 服务？", isPresented: $showingRestartConfirm) {
            Button("取消", role: .cancel) {}
            Button("重启服务", role: .destructive) {
                Task { await dsh.restartRemoteBot() }
            }
        } message: {
            Text("远程服务将短暂中断并重新拉起。")
        }
        .alert(
            "确认删除此会话？",
            isPresented: Binding(
                get: { pendingDeleteSession != nil },
                set: { if !$0 { pendingDeleteSession = nil } }
            ),
            presenting: pendingDeleteSession
        ) { session in
            Button("取消", role: .cancel) {
                pendingDeleteSession = nil
            }
            Button("删除", role: .destructive) {
                Task { await dsh.deleteSession(session) }
                pendingDeleteSession = nil
            }
        } message: { session in
            Text("将永久删除「\(session.displayTitle)」，此操作不可撤销。")
        }
    }

    private var headerBar: some View {
        HStack(spacing: 10) {
            Picker("DSH 视图", selection: Binding(
                get: { dsh.activeSubTab },
                set: { dsh.updateVisibility(isVisible: true, subTab: $0) }
            )) {
                ForEach(DSHSubTab.allCases) { tab in
                    Text(tab.label).tag(tab)
                }
            }
            .labelsHidden()
            .pickerStyle(.segmented)
            .frame(maxWidth: 320)

            StatusPill(
                text: dsh.device == nil ? "未配对" : (dsh.online ? "在线" : "离线"),
                tint: dsh.device == nil ? .secondary : (dsh.online ? .green : .orange)
            )

            Spacer()

            if dsh.webController.isActive {
                Button("释放 WebView") {
                    dsh.releaseWebView()
                }
                .controlSize(.small)
                .help("立即销毁内嵌 WebView 与本地代理以回收内存")
            } else {
                Text("WebView 已释放（低内存）")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            if dsh.device != nil {
                Button {
                    openExternalURL(dsh.serverURL)
                } label: {
                    Label("浏览器打开", systemImage: "arrow.up.right.square")
                }
                .controlSize(.small)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    // MARK: - Native Chat Tab

    private var chatTab: some View {
        Group {
            if dsh.device == nil {
                oneClickConnectView(
                    icon: "bubble.left.and.bubble.right",
                    description: "首次连接自动通过免密 SSH 获取配对码并保存到本机私有配置，无需钥匙串密码，后续打开直连。"
                )
            } else {
                HSplitView {
                    sessionListPane
                        .frame(minWidth: 250, idealWidth: 290, maxWidth: 360, maxHeight: .infinity)
                    conversationPane
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
    }

    private var sessionListPane: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                Picker("分类", selection: Binding(
                    get: { dsh.category },
                    set: { dsh.category = $0 }
                )) {
                    ForEach(DSHSessionCategory.allCases) { cat in
                        Text(cat.label).tag(cat)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)

                Button {
                    dsh.selectSession(nil)
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .buttonStyle(.borderless)
                .help("新对话")
            }
            .padding(.horizontal, 10)
            .padding(.top, 10)

            TextField("搜索会话", text: Binding(
                get: { dsh.searchText },
                set: { dsh.searchText = $0 }
            ))
            .textFieldStyle(.roundedBorder)
            .padding(.horizontal, 10)

            if dsh.filteredSessions.isEmpty {
                ContentUnavailableView(
                    "暂无会话",
                    systemImage: "bubble.left.and.bubble.right",
                    description: Text("点击右上角新对话按钮开始聊天。")
                )
            } else {
                List(dsh.filteredSessions, selection: Binding(
                    get: { dsh.selectedSessionID },
                    set: { dsh.selectSession($0) }
                )) { session in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            if session.running {
                                Circle()
                                    .fill(.purple)
                                    .frame(width: 7, height: 7)
                            }
                            Text(session.displayTitle)
                                .font(.subheadline.weight(.medium))
                                .lineLimit(1)
                            Spacer()
                            if let platform = session.source?.platform, platform == "qq" {
                                StatusPill(text: "QQ", tint: .blue)
                            }
                        }
                        HStack(spacing: 6) {
                            if let model = session.model {
                                Text(model)
                                    .font(.caption2.monospaced())
                                    .lineLimit(1)
                            }
                            Spacer()
                            Text(session.updatedAt, style: .time)
                                .font(.caption2)
                                .monospacedDigit()
                        }
                        .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 3)
                    .tag(session.id)
                    .contextMenu {
                        Button(session.archived == true ? "取消归档" : "归档") {
                            Task { await dsh.toggleArchive(session: session) }
                        }
                        Divider()
                        Button("删除", role: .destructive) {
                            pendingDeleteSession = session
                        }
                    }
                }
                .listStyle(.inset)
                .scrollContentBackground(.hidden)
            }
        }
    }

    private var conversationPane: some View {
        VStack(spacing: 0) {
            if let session = dsh.selectedSession {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(session.displayTitle)
                            .font(.headline)
                            .lineLimit(1)
                        if let workspace = session.workspace, !workspace.isEmpty {
                            Text(workspace)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Spacer()

                    if let catalog = dsh.modelCatalog, !catalog.groups.isEmpty {
                        Menu {
                            ForEach(catalog.groups) { group in
                                Section(group.name) {
                                    ForEach(group.models) { option in
                                        let isCurrent = catalog.current?.provider == group.id && catalog.current?.model == option.id
                                        Button {
                                            Task {
                                                await dsh.selectModel(DSHModelRoute(provider: group.id, model: option.id))
                                            }
                                        } label: {
                                            Label(option.name, systemImage: isCurrent ? "checkmark" : "circle")
                                        }
                                    }
                                }
                            }
                        } label: {
                            Label(catalog.displayName(for: catalog.current) ?? session.model ?? "选择模型", systemImage: "cpu")
                        }
                        .controlSize(.small)
                    } else if let model = session.model {
                        StatusPill(text: model, tint: .indigo)
                    }

                    Button {
                        Task { await dsh.loadConversation(id: session.id, loadCatalog: true) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .controlSize(.small)
                    .help("刷新当前会话")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                Divider()
            } else {
                HStack {
                    Text("新对话")
                        .font(.headline)
                    Spacer()
                    Text("发送首条消息时自动创建云端会话")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                Divider()
            }

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if dsh.hasMoreMessages {
                        HStack {
                            Spacer()
                            Button("加载更早消息") {
                                Task { await dsh.loadOlderMessages() }
                            }
                            .controlSize(.small)
                            Spacer()
                        }
                    }

                    if dsh.selectedSession == nil && dsh.activeMessages.isEmpty {
                        Text("在下方输入内容开始新的 DSH 对话，或从左侧选择已有会话。")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, minHeight: 160, alignment: .center)
                    } else {
                        ForEach(dsh.activeMessages) { message in
                            messageBubble(message)
                        }
                    }
                }
                .padding(14)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Divider()

            HStack(spacing: 8) {
                TextField(
                    dsh.selectedSession?.readOnly == true ? "历史只读会话不支持发送" : "输入消息，按 Enter 发送",
                    text: $draftMessage
                )
                .textFieldStyle(.roundedBorder)
                .disabled(dsh.isSending || dsh.selectedSession?.readOnly == true || dsh.selectedSession?.archived == true)
                .onSubmit {
                    submitMessage()
                }

                Button(dsh.isSending ? "发送中…" : "发送") {
                    submitMessage()
                }
                .consoleButton(prominent: true)
                .disabled(
                    dsh.isSending
                        || draftMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        || dsh.selectedSession?.readOnly == true
                        || dsh.selectedSession?.archived == true
                )
            }
            .padding(12)
        }
    }

    private func messageBubble(_ message: DSHChatMessage) -> some View {
        let isUser = message.role == "user"
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(isUser ? "我" : "助手")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(isUser ? .blue : .purple)
                Text(message.createdAt, style: .time)
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .monospacedDigit()
                Spacer()
            }
            Text(message.text)
                .font(.callout)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(10)
        .background(
            isUser ? Color.accentColor.opacity(0.08) : Color.secondary.opacity(0.08),
            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
        )
    }

    private func submitMessage() {
        let text = draftMessage.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        Task {
            let ok = await dsh.sendMessage(text: text)
            if ok { draftMessage = "" }
        }
    }

    // MARK: - Embedded DSH Web Tab (Lazy WKWebView)

    private var webTab: some View {
        Group {
            if dsh.device == nil {
                oneClickConnectView(
                    icon: "globe",
                    description: "点击下方按钮将自动通过免密 SSH 完成首次授权，并直接打开完整 DSH Web。"
                )
            } else {
                VStack(spacing: 0) {
                    HStack(spacing: 8) {
                        Button {
                            dsh.webController.webView?.goBack()
                        } label: {
                            Image(systemName: "chevron.left")
                        }
                        .disabled(!dsh.webController.canGoBack)

                        Button {
                            dsh.webController.webView?.goForward()
                        } label: {
                            Image(systemName: "chevron.right")
                        }
                        .disabled(!dsh.webController.canGoForward)

                        Button {
                            if dsh.webController.errorMessage != nil {
                                Task { await dsh.connectWeb(force: true) }
                            } else {
                                dsh.webController.webView?.reload()
                            }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }

                        Button("重新连接") {
                            Task { await dsh.connectWeb(force: true) }
                        }
                        .disabled(dsh.webController.loading)

                        Spacer()

                        Text("离开此页或关闭主窗口会自动释放 WebView 与代理")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    .controlSize(.small)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(.quaternary.opacity(0.3))

                    Divider()

                    ZStack {
                        if let webView = dsh.webController.webView {
                            DSHWebSurface(webView: webView)
                        }
                        if let error = dsh.webController.errorMessage {
                            ContentUnavailableView {
                                Label("无法加载 DSH Web", systemImage: "network.slash")
                            } description: {
                                Text(error)
                            } actions: {
                                Button("重新连接") {
                                    Task { await dsh.connectWeb(force: true) }
                                }
                                .consoleButton(prominent: true)
                            }
                            .background(.background)
                        } else if dsh.webController.loading {
                            ProgressView("正在建立安全回环连接…")
                                .padding()
                                .consoleFloatingSurface(cornerRadius: 12)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
    }

    private func oneClickConnectView(icon: String, description: String) -> some View {
        let host = sshHostInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let actionLabel = dsh.activeSubTab == .web ? "一键直连 DSH Web" : "一键直连云端 DSH"
        let primaryTitle = dsh.busy
            ? "正在连接…"
            : (host.isEmpty ? actionLabel : "\(actionLabel)（\(host)）")

        return ScrollView {
            VStack(spacing: 16) {
                DeepSeekHarnessMarkShape()
                    .fill(.secondary, style: FillStyle(eoFill: false))
                    .frame(width: 44, height: 44)
                    .padding(.top, 24)
                    .accessibilityLabel("DeepSeek Harness")

                VStack(spacing: 6) {
                    Text("连接云端 DSH")
                        .font(.title2.weight(.semibold))
                    Text(description)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 440)
                }

                if dsh.discoveredSSHHosts.count > 1 {
                    Picker("SSH 主机", selection: $sshHostInput) {
                        ForEach(dsh.discoveredSSHHosts, id: \.self) { alias in
                            Text(alias).tag(alias)
                        }
                    }
                    .frame(maxWidth: 260)
                } else if dsh.discoveredSSHHosts.isEmpty {
                    TextField("SSH 主机别名（例如 yunlefun）", text: $sshHostInput)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        .frame(maxWidth: 280)
                }

                Button {
                    Task { await dsh.pairViaSSH(server: serverInput, sshHost: sshHostInput) }
                } label: {
                    Label(primaryTitle, systemImage: "bolt.fill")
                        .frame(minWidth: 220)
                }
                .controlSize(.large)
                .consoleButton(prominent: true)
                .disabled(dsh.busy || host.isEmpty)

                Text(serverInput)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.tertiary)

                DisclosureGroup("其他连接方式（自定义地址 / 手动配对码）", isExpanded: $showManualConnect) {
                    VStack(alignment: .leading, spacing: 10) {
                        TextField("HTTPS 服务端地址（例如 https://dsh.yunle.fun）", text: $serverInput)
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                        HStack(spacing: 8) {
                            TextField("8 位配对码（如 ABCD-EF23）", text: $pairingCodeInput)
                                .textFieldStyle(.roundedBorder)
                                .autocorrectionDisabled()
                            Button(dsh.busy ? "配对中…" : "配对连接") {
                                Task {
                                    await dsh.pairWithCode(server: serverInput, code: pairingCodeInput)
                                    if dsh.device != nil { pairingCodeInput = "" }
                                }
                            }
                            .consoleButton()
                            .disabled(dsh.busy || pairingCodeInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                    .padding(.top, 8)
                }
                .font(.caption)
                .frame(maxWidth: 420)
                .padding(12)
                .consolePanel()
            }
            .frame(maxWidth: .infinity)
            .padding(24)
        }
    }

    // MARK: - Connection & Cloud Status Tab

    private var connectionTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("设备配对")
                            .font(.headline)
                        Spacer()
                        if let device = dsh.device {
                            StatusPill(text: "已配对：\(device.name)", tint: .green)
                        }
                    }

                    TextField("HTTPS 服务端地址（例如 https://dsh.yunle.fun）", text: $serverInput)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()

                    HStack(spacing: 8) {
                        TextField("8 位配对码（如 ABCD-EF23）", text: $pairingCodeInput)
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                        Button(dsh.busy ? "配对中…" : "配对连接") {
                            Task {
                                await dsh.pairWithCode(server: serverInput, code: pairingCodeInput)
                                if dsh.device != nil { pairingCodeInput = "" }
                            }
                        }
                        .consoleButton(prominent: dsh.device == nil)
                        .disabled(dsh.busy || pairingCodeInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    Divider()

                    HStack(spacing: 8) {
                        TextField("SSH 主机别名（例如 yunlefun）", text: $sshHostInput)
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                        Button("SSH 一键配对") {
                            Task { await dsh.pairViaSSH(server: serverInput, sshHost: sshHostInput) }
                        }
                        .consoleButton()
                        .disabled(dsh.busy || sshHostInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                        if dsh.device != nil {
                            Button("生成手机配对码") {
                                Task { await dsh.generatePhonePairingCode(sshHost: sshHostInput) }
                            }
                            .consoleButton()
                            .disabled(dsh.busy || sshHostInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }

                    if let pairing = dsh.phonePairing {
                        HStack(spacing: 10) {
                            Text(pairing.code)
                                .font(.title2.monospaced().weight(.semibold))
                                .textSelection(.enabled)
                            Text("剩余 \(pairing.expiresAt, style: .timer)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("隐藏") { dsh.hidePhonePairingCode() }
                                .controlSize(.small)
                        }
                        .padding(10)
                        .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    }

                    if let device = dsh.device {
                        Divider()
                        HStack {
                            Text("设备 ID：\(device.id) · 到期：\(device.expiresAt.formatted(date: .abbreviated, time: .shortened))")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("断开并撤销授权", role: .destructive) {
                                Task { await dsh.disconnect() }
                            }
                            .controlSize(.small)
                            .disabled(dsh.busy)
                        }
                    }
                }
                .padding(14)
                .consolePanel()

                if let status = dsh.status {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("云端 Bot 与主机状态")
                                .font(.headline)
                            Spacer()
                            StatusPill(text: status.state, tint: status.state == "connected" ? .green : .orange)
                            Button("刷新") {
                                Task { await dsh.refreshSessionsAndStatus() }
                            }
                            .controlSize(.small)
                            Button("重启云端服务", role: .destructive) {
                                showingRestartConfirm = true
                            }
                            .controlSize(.small)
                            .disabled(dsh.busy)
                        }

                        Text("Bot：\(status.name) · AppID：\(status.appId)")
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)

                        if let runtime = status.runtime {
                            let rssMB = Double(runtime.memoryRSSBytes) / 1_048_576.0
                            Text(String(
                                format: "运行时：%@ · %@/%@ · Node %@ · RSS %.1f MB · 运行 %.0f 秒",
                                runtime.hostname,
                                runtime.platform,
                                runtime.arch,
                                runtime.nodeVersion,
                                rssMB,
                                runtime.uptimeSeconds
                            ))
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                        }

                        if let host = status.host {
                            let memUsedGB = Double(host.memory.usedBytes) / 1_073_741_824.0
                            let memTotalGB = Double(host.memory.totalBytes) / 1_073_741_824.0
                            Text(String(
                                format: "主机 %@ · CPU %.1f%% (%d 核) · 内存 %.1f / %.1f GB (%.1f%%)%@",
                                host.hostname,
                                host.cpu.usagePercent,
                                host.cpu.count,
                                memUsedGB,
                                memTotalGB,
                                host.memory.usagePercent,
                                host.stale ? " · 数据滞后" : ""
                            ))
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)

                            ForEach(host.disks) { disk in
                                let usedGB = Double(disk.usedBytes) / 1_073_741_824.0
                                let totalGB = Double(disk.totalBytes) / 1_073_741_824.0
                                Text(String(
                                    format: "磁盘 %@：%.1f / %.1f GB (%.1f%%)",
                                    disk.mountPoint,
                                    usedGB,
                                    totalGB,
                                    disk.usagePercent
                                ))
                                .font(.caption2.monospaced())
                                .foregroundStyle(.tertiary)
                            }
                        }
                    }
                    .padding(14)
                    .consolePanel()
                }
            }
            .padding(16)
        }
    }
}

private struct DSHWebSurface: NSViewRepresentable {
    let webView: WKWebView
    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
