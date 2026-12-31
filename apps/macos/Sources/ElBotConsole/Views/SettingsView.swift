import ElBotConsoleCore
import SwiftUI

struct SettingsView: View {
    private static let fieldGroupWidth: CGFloat = 380

    @Bindable var store: ConsoleStore

    var body: some View {
        TabView(selection: $store.selectedSettingsTab) {
            generalTab
                .tabItem {
                    Label("通用与工具", systemImage: "gearshape")
                }
                .tag(SettingsTab.general)

            pathsTab
                .tabItem {
                    Label("本机路径", systemImage: "folder")
                }
                .tag(SettingsTab.paths)

            executionTab
                .tabItem {
                    Label("执行与回复", systemImage: "text.bubble")
                }
                .tag(SettingsTab.execution)
        }
        .frame(width: 640, height: 560)
        .onAppear { store.setSettingsWindowVisible(true) }
        .onDisappear { store.setSettingsWindowVisible(false) }
    }

    private func displayDefaultPath(_ path: String) -> String {
        (path as NSString).abbreviatingWithTildeInPath
    }

    private var generalTab: some View {
        Form {
            Section("常驻与启动") {
                HStack(spacing: 10) {
                    Toggle(isOn: Binding(
                        get: { store.isLoginItemEnabled },
                        set: { store.setLoginItemEnabled($0) }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("登录 macOS 时自动启动")
                            Text("开启后将在登录后自动启动菜单栏控制台；若需无头后台常驻，请使用 el-bot daemon launchd。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .disabled(store.loginItemState == .unavailable)

                    StatusPill(
                        text: store.loginItemState.label,
                        tint: store.loginItemState == .enabled ? .green : (store.loginItemState.needsSystemApproval ? .orange : .secondary)
                    )
                }

                if store.loginItemState.needsSystemApproval || store.loginItemError != nil {
                    HStack(spacing: 8) {
                        if let error = store.loginItemError {
                            Text(error)
                                .font(.caption)
                                .foregroundStyle(.red)
                        } else {
                            Text("系统要求在「系统设置 → 通用 → 登录项」中手动允许。")
                                .font(.caption)
                                .foregroundStyle(.orange)
                        }
                        Spacer()
                        Button("打开系统登录项") {
                            store.openLoginItemSettings()
                        }
                        .controlSize(.small)
                    }
                }

                Toggle(isOn: $store.hideDockWhenWindowsClosed) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("关闭所有窗口时隐藏 Dock 图标（仅菜单栏常驻）")
                        Text("关闭主窗口、日志与设置后切为纯菜单栏常驻并释放页面内存；从菜单栏重新打开窗口时自动恢复 Dock 图标。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section("外观与提醒") {
                Toggle(isOn: Binding(
                    get: { store.showsAIGlow },
                    set: { store.showsAIGlow = $0 }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("执行任务时显示窗口 AI 光效")
                        Text("关闭后仅在空闲/等待审批时保留轻提示，可降低常驻动画功耗。退出控制台窗口不会停止后台进程。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section("云端 DSH（按需加载）") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("侧边栏默认显示「云端 DSH」，仅在首次点击进入时按需加载；离开 Web 子页签、切换页面或关闭主窗口时自动停止轮询并释放 WKWebView 与本地代理。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        if let dsh = store.dshStore {
                            StatusPill(
                                text: dsh.webController.isActive ? "WebView 驻留内存中" : "已按需加载（WebView 已释放）",
                                tint: dsh.webController.isActive ? .orange : .green
                            )
                            Spacer()
                            if dsh.webController.isActive {
                                Button("释放 WebView") {
                                    dsh.releaseWebView()
                                }
                                .controlSize(.small)
                            }
                            Button("完全卸载") {
                                store.unloadDSH()
                            }
                            .controlSize(.small)
                        } else {
                            StatusPill(text: "未加载（零内存占用）", tint: .secondary)
                            Spacer()
                        }
                    }
                }
            }

            Section {
                let tools = store.desktopTools.filter { $0.id != "terminal" }
                if tools.isEmpty {
                    Text("正在检测本机应用…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(tools) { tool in
                        HStack(spacing: 10) {
                            Image(nsImage: tool.icon)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(width: 24, height: 24)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(tool.name)
                                    .font(.callout.weight(.medium))
                                Text(tool.appURL.map { displayDefaultPath($0.path) } ?? "未检测到（可在「本机路径」中手动指定）")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            Spacer()
                            if tool.isInstalled {
                                Button("打开") {
                                    store.launchDesktopTool(tool)
                                }
                                .controlSize(.small)
                            } else {
                                StatusPill(text: "未安装", tint: .secondary)
                            }
                        }
                    }
                }
            } header: {
                HStack {
                    Text("常用工具应用")
                    Spacer()
                    Button("重新检测") {
                        store.refreshDesktopTools()
                    }
                    .buttonStyle(.link)
                    .font(.caption)
                }
            }
        }
        .formStyle(.grouped)
        .task {
            store.refreshLoginItemStatus()
            if store.desktopTools.isEmpty {
                store.refreshDesktopTools()
            }
        }
    }

    @State private var draft = ConsolePathOverrides.empty
    @State private var draftLoaded = false

    private var pathsTab: some View {
        let hasChanges = draft != store.pathOverrides
        return VStack(spacing: 0) {
            Form {
                Section {
                    pathRow(
                        label: "Node 可执行文件",
                        placeholder: "留空自动探测",
                        text: $draft.nodePath,
                        directoriesOnly: false
                    )
                    pathRow(
                        label: "el-bot CLI 路径",
                        placeholder: "留空自动定位 dist/cli.mjs 或 PATH",
                        text: $draft.cliPath,
                        directoriesOnly: false
                    )
                } header: {
                    Text("CLI 与运行时")
                } footer: {
                    Text("留空时将自动使用系统环境或仓库构建产物。")
                }

                Section {
                    pathRow(
                        label: "Daemon 数据目录",
                        placeholder: displayDefaultPath(DaemonPaths.defaultBaseDir().path),
                        text: $draft.daemonDir,
                        directoriesOnly: true
                    )
                    pathRow(
                        label: "Runner 配置",
                        placeholder: displayDefaultPath(RunnerPaths.defaultBaseDir().appendingPathComponent("config.json").path),
                        text: $draft.runnerConfigPath,
                        directoriesOnly: false,
                        extensions: ["json"]
                    )
                    pathRow(
                        label: "Runner 状态文件",
                        placeholder: displayDefaultPath(RunnerPaths.defaultBaseDir().appendingPathComponent("state.json").path),
                        text: $draft.runnerStatePath,
                        directoriesOnly: false,
                        extensions: ["json"]
                    )
                    pathRow(
                        label: "Codex 配置",
                        placeholder: displayDefaultPath(CodexPaths.defaultBaseDir().appendingPathComponent("qq-codex.json").path),
                        text: $draft.codexConfigPath,
                        directoriesOnly: false,
                        extensions: ["json"]
                    )
                    pathRow(
                        label: "Codex 凭据 (.env)",
                        placeholder: displayDefaultPath(CodexPaths.defaultBaseDir().appendingPathComponent("qq-codex.env").path),
                        text: $draft.codexCredentialsPath,
                        directoriesOnly: false
                    )
                    pathRow(
                        label: "Codex 状态文件",
                        placeholder: displayDefaultPath(CodexPaths.defaultBaseDir().appendingPathComponent("qq-codex-state.json").path),
                        text: $draft.codexStatePath,
                        directoriesOnly: false,
                        extensions: ["json"]
                    )
                } header: {
                    Text("本地后台目录与文件")
                } footer: {
                    Text("留空时使用 ~/.el-bot 下的默认路径，支持填写 ~ 缩写。")
                }

                Section {
                    pathRow(
                        label: "Codex.app",
                        placeholder: "留空自动查找",
                        text: $draft.codexAppPath,
                        directoriesOnly: false,
                        appBundle: true
                    )
                    pathRow(
                        label: "Antigravity.app",
                        placeholder: "留空自动查找",
                        text: $draft.antigravityAppPath,
                        directoriesOnly: false,
                        appBundle: true
                    )
                    pathRow(
                        label: "Paseo.app",
                        placeholder: "留空自动查找",
                        text: $draft.paseoAppPath,
                        directoriesOnly: false,
                        appBundle: true
                    )
                    pathRow(
                        label: "QQ.app",
                        placeholder: "留空自动查找",
                        text: $draft.qqAppPath,
                        directoriesOnly: false,
                        appBundle: true
                    )
                } header: {
                    Text("桌面应用覆盖")
                } footer: {
                    Text("仅在应用未安装于默认位置时手动指定。")
                }

                Section {
                    LabeledContent {
                        TextField("", text: $draft.dshServerURL, prompt: Text("https://dsh.yunle.fun"))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                            .accessibilityLabel("HTTPS 服务地址")
                            .frame(width: Self.fieldGroupWidth)
                    } label: {
                        Text("HTTPS 服务地址")
                            .lineLimit(1)
                    }
                    LabeledContent {
                        TextField("", text: $draft.dshSSHHost, prompt: Text("例如 yunlefun"))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                            .accessibilityLabel("SSH 主机别名")
                            .frame(width: Self.fieldGroupWidth)
                    } label: {
                        Text("SSH 主机别名")
                            .lineLimit(1)
                    }
                    LabeledContent {
                        TextField("", text: $draft.dshExcludedSSHHosts, prompt: Text("例如 *.internal, bastion-*"))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                            .accessibilityLabel("忽略 SSH 主机")
                            .frame(width: Self.fieldGroupWidth)
                    } label: {
                        Text("忽略 SSH 主机")
                            .lineLimit(1)
                    }
                } header: {
                    Text("云端 DSH 默认连接")
                } footer: {
                    Text("仅在点击侧边栏「云端 DSH」后按需加载，未打开时不占用内存。")
                }
            }
            .formStyle(.grouped)

            Divider()

            HStack(spacing: 10) {
                Button("恢复默认") {
                    draft = .empty
                }
                .disabled(draft == .empty)

                if hasChanges {
                    Text("有未保存的更改")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer()

                if hasChanges {
                    Button("放弃更改") {
                        draft = store.pathOverrides
                    }
                }

                Button("保存并重新连接") {
                    store.applyPathOverrides(draft)
                }
                .consoleButton(prominent: true)
                .disabled(!hasChanges)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(.bar)
        }
        .onAppear {
            if !draftLoaded {
                draft = store.pathOverrides
                draftLoaded = true
            }
        }
        .onChange(of: store.pathOverrides) { _, newValue in
            draft = newValue
        }
    }

    @State private var selectedFormat = "markdown"
    @State private var selectedTheme = "light"
    @State private var syncedPrefs = false

    private var executionTab: some View {
        Form {
            Section("Runner 默认策略") {
                Toggle(isOn: Binding(
                    get: { store.isAgyAutoApproveEnabled },
                    set: { newValue in
                        if newValue != store.isAgyAutoApproveEnabled {
                            Task { await store.toggleAgyAutoApprove() }
                        }
                    }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("无人值守模式 (agy #ai-fix)")
                        if !store.canToggleAgyAutoApprove {
                            Text("仅个人清单 (listScope = personal) 允许切换无人值守；#ai-plan 始终保持只读沙箱。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            Text("开启后 agy 在 #ai-fix 任务中自动执行并生成草稿改动；#ai-plan 仍保持只读沙箱。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .disabled(store.isRunnerActionBusy || !store.canToggleAgyAutoApprove)
            }

            Section("el-bot Codex 回复偏好") {
                if !store.codexBridge.paths.isConfigured {
                    Text("未检测到 \(store.codexBridge.paths.configFile.path)，请先运行 el-bot codex init 或在「本机路径」中指定配置文件。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    Picker("QQ 回复格式", selection: $selectedFormat) {
                        Text("Markdown").tag("markdown")
                        Text("图片卡片").tag("image")
                        Text("纯文本").tag("text")
                    }
                    .disabled(store.isLoadingCodexPreferences)

                    Picker("图片卡片主题", selection: $selectedTheme) {
                        Text("浅色").tag("light")
                        Text("深色").tag("dark")
                    }
                    .disabled(store.isLoadingCodexPreferences)

                    if let error = store.codexPreferencesError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(.red)
                    }

                    if store.codexPreferences?.restartRequired == true {
                        HStack {
                            Label("修改已写入配置，重启 Codex 后生效。", systemImage: "arrow.clockwise.circle")
                                .font(.caption)
                                .foregroundStyle(.orange)
                            Spacer()
                            Button("重启 Codex") {
                                Task {
                                    await store.restartCodex(interrupt: false)
                                    await store.loadCodexPreferences()
                                    syncPreferenceDraft()
                                }
                            }
                            .controlSize(.small)
                            .disabled(store.isCodexActionBusy || store.codexStatus.busy)
                        }
                    }

                    HStack {
                        Button("读取") {
                            Task {
                                await store.loadCodexPreferences()
                                syncPreferenceDraft()
                            }
                        }
                        .disabled(store.isLoadingCodexPreferences)

                        Spacer()

                        Button(store.isLoadingCodexPreferences ? "处理中…" : "保存偏好") {
                            Task {
                                await store.saveCodexPreferences(messageFormat: selectedFormat, imageTheme: selectedTheme)
                                syncPreferenceDraft()
                            }
                        }
                        .consoleButton(prominent: true)
                        .disabled(store.isLoadingCodexPreferences)
                    }
                }
            }
        }
        .formStyle(.grouped)
        .task {
            if store.codexBridge.paths.isConfigured && store.codexPreferences == nil && !store.isLoadingCodexPreferences {
                await store.loadCodexPreferences()
            }
            if !syncedPrefs {
                syncPreferenceDraft()
                syncedPrefs = true
            }
        }
    }

    private func syncPreferenceDraft() {
        if let prefs = store.codexPreferences {
            selectedFormat = prefs.messageFormat
            selectedTheme = prefs.imageTheme
        }
    }

    private func pathRow(
        label: String,
        placeholder: String,
        text: Binding<String>,
        directoriesOnly: Bool,
        appBundle: Bool = false,
        extensions: [String] = []
    ) -> some View {
        LabeledContent {
            HStack(spacing: 8) {
                TextField("", text: text, prompt: Text(placeholder))
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .accessibilityLabel(label)
                    .frame(maxWidth: .infinity)
                Button {
                    if let picked = DesktopToolsDetector.choosePath(
                        title: "选择\(label)",
                        directoriesOnly: directoriesOnly,
                        allowedAppBundles: appBundle,
                        allowedExtensions: extensions
                    ) {
                        text.wrappedValue = picked
                    }
                } label: {
                    Image(systemName: "folder")
                        .frame(width: 14, height: 14)
                }
                .buttonStyle(.bordered)
                .help("浏览选择\(label)…")
                .accessibilityLabel("浏览选择\(label)")
            }
            .frame(width: Self.fieldGroupWidth)
        } label: {
            Text(label)
                .lineLimit(1)
        }
    }
}
